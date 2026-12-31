import { Injectable } from '@nestjs/common';
import { Realm } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { unauthenticated } from '../common/errors';
import type { AdminPrincipal } from '../common/principal';

export const DEVICE_TOKEN_PREFIX = 'wed_';
export const DEVICE_PERMISSION = 'admin.assistant.use';

export type DevicePrincipal = AdminPrincipal & { deviceId: string };

/**
 * Tokens for paired assistant devices.
 *
 * A tablet that lives on a kitchen counter should not hold a staff session: a
 * staff session opens customers, billing and provider accounts. A device token
 * acts for its owner but its principal carries exactly one permission, whatever
 * the owner's role holds, so every other route refuses it through the ordinary
 * guard and no route has to remember that devices exist.
 *
 * The owner's status and role are read on every call, as they are for staff
 * sessions: suspending the person, or taking the assistant permission from
 * their role, stops their devices at once.
 */
@Injectable()
export class DeviceTokenService {
  constructor(private readonly prisma: PrismaService) {}

  static isDeviceToken(raw: string): boolean {
    return raw.startsWith(DEVICE_TOKEN_PREFIX);
  }

  static generate(): string {
    return DEVICE_TOKEN_PREFIX + randomBytes(32).toString('base64url');
  }

  static hash(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
  }

  async verify(raw: string): Promise<DevicePrincipal> {
    const device = await this.prisma.assistantDevice.findUnique({
      where: { tokenHash: DeviceTokenService.hash(raw) },
      include: {
        adminUser: {
          include: { role: { include: { permissions: { include: { permission: true } } } } },
        },
      },
    });

    if (!device || device.revokedAt || device.adminUser.status !== 'ACTIVE') throw unauthenticated();

    const owner = device.adminUser;
    const allowed = owner.role.permissions.some((rp) => rp.permission.key === DEVICE_PERMISSION);
    if (!allowed) throw unauthenticated();

    return {
      realm: Realm.ADMIN,
      userId: owner.id,
      email: owner.email,
      roleId: owner.roleId,
      roleName: owner.role.name,
      permissions: new Set([DEVICE_PERMISSION]),
      deviceId: device.id,
    };
  }
}
