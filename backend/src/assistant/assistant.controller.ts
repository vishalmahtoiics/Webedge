import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req,
} from '@nestjs/common';
import { Realm } from '@prisma/client';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, Public, RequirePermissions, RequireRealm } from '../common/decorators/auth.decorators';
import type { AuthenticatedRequest, Principal } from '../common/principal';
import { AssistantConversationsService } from './conversations.service';
import { AssistantDevicesService } from './devices.service';
import {
  DeleteConversationsDto, ListConversationsDto, PairDto, ReadConversationDto, RenameDto, UpdateProfileDto,
} from './dto/assistant.dto';
import { AssistantNearbyService } from './nearby.service';
import { AssistantSettingsService } from './settings.service';
import { upstream } from './upstream';

/**
 * What a person does with their own assistant, from a paired device or from
 * the panel. This prefix is the only part of the API published to the internet
 * (see frontend/next.config.mjs), so nothing that configures the assistant
 * belongs here.
 */
@Controller('assistant')
@RequireRealm(Realm.ADMIN)
export class AssistantController {
  constructor(
    private readonly devices: AssistantDevicesService,
    private readonly settings: AssistantSettingsService,
    private readonly conversations: AssistantConversationsService,
    private readonly nearby: AssistantNearbyService,
  ) {}

  /** Trades a code shown in the panel for a device token. */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 900_000 } })
  @Post('pair')
  @HttpCode(200)
  pair(@Body() dto: PairDto, @Req() req: AuthenticatedRequest) {
    return this.devices.pair(dto.code, dto.device, req.ip);
  }

  @Get('config')
  @RequirePermissions('admin.assistant.use')
  config(@CurrentUser() principal: Principal) {
    return this.settings.deviceConfig(principal);
  }

  @Patch('profile')
  @RequirePermissions('admin.assistant.use')
  @HttpCode(204)
  async profile(@CurrentUser() principal: Principal, @Body() dto: UpdateProfileDto): Promise<void> {
    await this.settings.updateProfile(principal, dto);
  }

  @Get('devices')
  @RequirePermissions('admin.assistant.use')
  listDevices(@CurrentUser() principal: Principal) {
    return this.devices.listOwn(principal);
  }

  @Delete('devices/:id')
  @RequirePermissions('admin.assistant.use')
  @HttpCode(204)
  async revokeDevice(@CurrentUser() principal: Principal, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.devices.revoke(principal, id, principal.userId);
  }

  @Get('conversations')
  @RequirePermissions('admin.assistant.use')
  list(@CurrentUser() principal: Principal, @Query() query: ListConversationsDto) {
    return this.conversations.list(principal, query);
  }

  @Delete('conversations')
  @RequirePermissions('admin.assistant.use')
  removeAll(@CurrentUser() principal: Principal, @Query() query: DeleteConversationsDto) {
    return this.conversations.removeAll(principal, query.kind);
  }

  @Get('conversations/:id')
  @RequirePermissions('admin.assistant.use')
  read(@CurrentUser() principal: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() query: ReadConversationDto) {
    return this.conversations.read(principal, id, query);
  }

  @Patch('conversations/:id')
  @RequirePermissions('admin.assistant.use')
  @HttpCode(204)
  async rename(@CurrentUser() principal: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RenameDto): Promise<void> {
    await this.conversations.rename(principal, id, dto.title);
  }

  @Delete('conversations/:id')
  @RequirePermissions('admin.assistant.use')
  @HttpCode(204)
  async remove(@CurrentUser() principal: Principal, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.conversations.remove(principal, id);
  }

  @Post('conversations/:id/summary')
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @RequirePermissions('admin.assistant.use')
  async summarize(@CurrentUser() principal: Principal, @Param('id', ParseUUIDPipe) id: string) {
    const { summary, keyPoints } = await upstream(this.nearby.summarize(principal, id));
    return { summary, keyPoints };
  }

  @Get('memories')
  @RequirePermissions('admin.assistant.use')
  memories(@CurrentUser() principal: Principal) {
    return this.conversations.memories(principal.userId);
  }

  @Delete('memories/:id')
  @RequirePermissions('admin.assistant.use')
  @HttpCode(204)
  async forget(@CurrentUser() principal: Principal, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.conversations.forget(principal, id);
  }
}
