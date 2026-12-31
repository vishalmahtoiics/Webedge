import { Injectable } from '@nestjs/common';

export type DeviceCall = {
  name: string;
  args: Record<string, unknown>;
  /** The person approved exactly these arguments. */
  approved: boolean;
  /** Set when the request came from another of the owner's devices. */
  requestedBy: string | null;
};
export type DeviceCallResult = { ok: boolean; result: string };

/** One connected device, as the rest of the server sees it. */
export interface DeviceLink {
  readonly deviceId: string;
  readonly ownerId: string;
  readonly name: string;
  send(message: Record<string, unknown>): void;
  call(call: DeviceCall): Promise<DeviceCallResult>;
  refreshConfig(): void;
  refreshDevices(): void;
  close(reason: string): void;
}

/**
 * Which devices are connected, and how to reach them.
 *
 * Held in memory, so it is right for one API process, which is how WebEdge is
 * deployed. A second process would need these messages relayed between them.
 */
@Injectable()
export class AssistantHub {
  private readonly links = new Map<string, DeviceLink>();

  /** A device has one connection: the newest. */
  add(link: DeviceLink): void {
    const previous = this.links.get(link.deviceId);
    this.links.set(link.deviceId, link);
    previous?.close('replaced');
    this.devicesChanged(link.ownerId);
  }

  remove(link: DeviceLink): void {
    // The old connection closing must not remove the one that replaced it.
    if (this.links.get(link.deviceId) !== link) return;
    this.links.delete(link.deviceId);
    this.devicesChanged(link.ownerId);
  }

  isOnline(deviceId: string): boolean {
    return this.links.has(deviceId);
  }

  ofOwner(ownerId: string): DeviceLink[] {
    return [...this.links.values()].filter((l) => l.ownerId === ownerId);
  }

  toOwner(ownerId: string, message: Record<string, unknown>): void {
    for (const link of this.ofOwner(ownerId)) link.send(message);
  }

  configChanged(ownerId?: string): void {
    for (const link of this.links.values()) if (!ownerId || link.ownerId === ownerId) link.refreshConfig();
  }

  devicesChanged(ownerId: string): void {
    for (const link of this.ofOwner(ownerId)) link.refreshDevices();
  }

  disconnect(deviceId: string, reason: string): void {
    this.links.get(deviceId)?.close(reason);
  }

  closeAll(): void {
    for (const link of [...this.links.values()]) link.close('restarting');
  }
}
