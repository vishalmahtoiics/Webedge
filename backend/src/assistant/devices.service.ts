import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { randomInt } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { ActivityService } from '../activity/activity.service';
import { DeviceTokenService, type DevicePrincipal } from '../auth/device-token.service';
import { AppError, notFound } from '../common/errors';
import type { Principal } from '../common/principal';
import { AssistantHub } from './live/hub';
import type { DeviceInfoDto } from './dto/assistant.dto';

/** No 0/O, 1/I/L or U: the code is read off one screen and typed on another. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 8;
const CODE_MINUTES = 10;

@Injectable()
export class AssistantDevicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
    private readonly tokens: DeviceTokenService,
    private readonly hub: AssistantHub,
  ) {}

  /** Replaces any unused code, so only the one on screen works. */
  async createPairingCode(principal: Principal) {
    const code = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    const expiresAt = new Date(Date.now() + CODE_MINUTES * 60_000);
    await this.prisma.$transaction([
      this.prisma.assistantPairingCode.deleteMany({
        where: { OR: [{ adminUserId: principal.userId }, { expiresAt: { lt: new Date() } }] },
      }),
      this.prisma.assistantPairingCode.create({
        data: { adminUserId: principal.userId, codeHash: DeviceTokenService.hash(code), expiresAt },
      }),
    ]);
    return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt };
  }

  /** The only place a device token exists in the clear. */
  async pair(rawCode: string, info: DeviceInfoDto, ipAddress?: string) {
    const refused = () => new AppError('UNAUTHENTICATED', 'That code is wrong or has expired. Create a new one in the panel.');
    const codeHash = DeviceTokenService.hash(rawCode.toUpperCase().replace(/[^A-Z0-9]/g, ''));

    // The claim is the UPDATE itself, so one code cannot pair two devices.
    const { count } = await this.prisma.assistantPairingCode.updateMany({
      where: { codeHash, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (count !== 1) throw refused();
    const { adminUserId } = await this.prisma.assistantPairingCode.findUniqueOrThrow({ where: { codeHash } });

    const token = DeviceTokenService.generate();
    const device = await this.prisma.assistantDevice.create({
      data: { ...info, adminUserId, tokenHash: DeviceTokenService.hash(token), lastSeenAt: new Date() },
    });

    let principal: DevicePrincipal;
    try {
      principal = await this.tokens.verify(token);
    } catch {
      // Suspended, or no longer allowed the assistant, since the code was made.
      await this.prisma.assistantDevice.delete({ where: { id: device.id } });
      throw refused();
    }
    await this.activity.record(principal, {
      action: 'assistant.device_credential.issued',
      resourceType: 'assistant_device',
      resourceId: device.id,
      newValue: { name: device.name, model: device.model },
      ipAddress,
    });
    this.hub.devicesChanged(adminUserId);
    return { deviceToken: token, deviceId: device.id };
  }

  async listOwn(principal: Principal) {
    return this.view(
      await this.prisma.assistantDevice.findMany({
        where: { adminUserId: principal.userId, revokedAt: null },
        orderBy: { createdAt: 'asc' },
        take: 50,
        include: { adminUser: { select: { email: true } } },
      }),
    );
  }

  /** Every paired device, for whoever manages the assistant. */
  async listAll() {
    return this.view(
      await this.prisma.assistantDevice.findMany({
        where: { revokedAt: null },
        orderBy: { createdAt: 'asc' },
        take: 200,
        include: { adminUser: { select: { email: true } } },
      }),
    );
  }

  private view(rows: Array<Prisma.AssistantDeviceGetPayload<{ include: { adminUser: { select: { email: true } } } }>>) {
    return rows.map((d) => ({
      id: d.id,
      name: d.name,
      model: d.model,
      formFactor: d.formFactor,
      osVersion: d.osVersion,
      appVersion: d.appVersion,
      permissions: d.permissions,
      lastSeenAt: d.lastSeenAt,
      createdAt: d.createdAt,
      online: this.hub.isOnline(d.id),
      ownerEmail: d.adminUser.email,
    }));
  }

  /** `ownerId` limits it to one person's devices; managers pass none. */
  async revoke(principal: Principal, id: string, ownerId?: string): Promise<void> {
    const device = await this.prisma.assistantDevice.findFirst({
      where: { id, revokedAt: null, ...(ownerId ? { adminUserId: ownerId } : {}) },
    });
    if (!device) throw notFound('device');
    await this.prisma.assistantDevice.update({ where: { id }, data: { revokedAt: new Date() } });
    // After the row, so a reconnect that races the close is refused.
    this.hub.disconnect(id, 'revoked');
    await this.activity.record(principal, {
      action: 'assistant.device_credential.revoked',
      resourceType: 'assistant_device',
      resourceId: id,
      oldValue: { name: device.name },
    });
    this.hub.devicesChanged(device.adminUserId);
  }

  async seen(id: string, info?: Prisma.AssistantDeviceUpdateInput): Promise<void> {
    await this.prisma.assistantDevice.updateMany({ where: { id }, data: { ...info, lastSeenAt: new Date() } as Prisma.AssistantDeviceUpdateManyMutationInput });
  }
}
