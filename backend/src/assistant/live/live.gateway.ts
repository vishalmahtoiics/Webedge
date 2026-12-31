import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { DeviceTokenService } from '../../auth/device-token.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AssistantConversationsService } from '../conversations.service';
import { AssistantDevicesService } from '../devices.service';
import { ASSISTANT_ENDPOINTS, type AssistantEndpoints } from '../endpoints';
import { AssistantNearbyService } from '../nearby.service';
import { AssistantSettingsService } from '../settings.service';
import { AssistantTurnService } from '../turn.service';
import { AssistantUsageService } from '../usage.service';
import { deviceTokenFrom } from './browser-credential';
import { AssistantHub } from './hub';
import { LiveConnection } from './live-connection';

export const LIVE_PATH = '/api/v1/assistant/live';

/**
 * Accepts devices' live connections.
 *
 * A WebSocket upgrade never passes through Nest's guards, so this is the one
 * place that authenticates by itself. The token is checked before the upgrade
 * completes: an unauthenticated caller gets a plain 401 and no socket.
 */
@Injectable()
export class AssistantLiveGateway implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AssistantLiveGateway.name);
  private readonly server = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false });

  constructor(
    private readonly adapter: HttpAdapterHost,
    private readonly prisma: PrismaService,
    private readonly tokens: DeviceTokenService,
    private readonly hub: AssistantHub,
    private readonly devices: AssistantDevicesService,
    private readonly settings: AssistantSettingsService,
    private readonly conversations: AssistantConversationsService,
    private readonly turns: AssistantTurnService,
    private readonly nearby: AssistantNearbyService,
    private readonly usage: AssistantUsageService,
    @Inject(ASSISTANT_ENDPOINTS) private readonly endpoints: AssistantEndpoints,
  ) {}

  onApplicationBootstrap(): void {
    const http = this.adapter.httpAdapter?.getHttpServer() as Server | undefined;
    http?.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      void this.upgrade(request, socket, head);
    });
  }

  onApplicationShutdown(): void {
    this.hub.closeAll();
    this.server.close();
  }

  private async upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    // Node leaves an errored socket to crash the process if nobody listens.
    socket.on('error', () => socket.destroy());
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);

    if ((request.url ?? '').split('?')[0] !== LIVE_PATH) return void refuse('404 Not Found');
    // Never from the URL: that ends up in every access log on the way.
    const raw = deviceTokenFrom(request.headers);
    if (!raw || !DeviceTokenService.isDeviceToken(raw)) return void refuse('401 Unauthorized');

    try {
      const principal = await this.tokens.verify(raw);
      const device = await this.prisma.assistantDevice.findUniqueOrThrow({ where: { id: principal.deviceId } });
      this.server.handleUpgrade(request, socket, head, (ws) => {
        const connection = new LiveConnection(ws, principal, device.name, {
          hub: this.hub,
          devices: this.devices,
          settings: this.settings,
          conversations: this.conversations,
          turns: this.turns,
          nearby: this.nearby,
          usage: this.usage,
          speechWs: this.endpoints.speechWs,
          verify: () => this.tokens.verify(raw),
        });
        connection.start().catch((error: unknown) => {
          this.logger.error('Could not start a device connection', error instanceof Error ? error.stack : String(error));
          ws.close(1011);
        });
      });
    } catch {
      refuse('401 Unauthorized');
    }
  }
}
