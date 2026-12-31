import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Post, Put, Query,
} from '@nestjs/common';
import { AssistantCredentialKind, Realm } from '@prisma/client';
import { CurrentUser, RequirePermissions, RequireRealm } from '../common/decorators/auth.decorators';
import { AppError } from '../common/errors';
import type { Principal } from '../common/principal';
import { AssistantDevicesService } from './devices.service';
import { PersonaDto, SetCredentialDto, UpdateSettingsDto, UsageDto } from './dto/assistant.dto';
import { AssistantSettingsService } from './settings.service';
import { SpeechService } from './speech/speech.service';
import { AssistantTurnService } from './turn.service';
import { upstream } from './upstream';
import { AssistantUsageService } from './usage.service';

/**
 * Configuring the assistant. Keys sit behind their own permission, as provider
 * credentials do, and no route returns one.
 */
@Controller('admin/assistant')
@RequireRealm(Realm.ADMIN)
export class AdminAssistantController {
  constructor(
    private readonly settings: AssistantSettingsService,
    private readonly devices: AssistantDevicesService,
    private readonly usage: AssistantUsageService,
    private readonly speech: SpeechService,
    private readonly turns: AssistantTurnService,
  ) {}

  @Get()
  @RequirePermissions('admin.assistant')
  overview() {
    return this.settings.overview();
  }

  @Patch('settings')
  @RequirePermissions('admin.assistant')
  @HttpCode(204)
  async update(@CurrentUser() principal: Principal, @Body() dto: UpdateSettingsDto): Promise<void> {
    await this.settings.update(principal, dto);
  }

  @Put('credentials')
  @RequirePermissions('admin.assistant.credentials')
  @HttpCode(204)
  async setCredential(@CurrentUser() principal: Principal, @Body() dto: SetCredentialDto): Promise<void> {
    await this.settings.setCredential(principal, dto);
  }

  @Delete('credentials/:kind')
  @RequirePermissions('admin.assistant.credentials')
  @HttpCode(204)
  async removeCredential(
    @CurrentUser() principal: Principal,
    @Param('kind', new ParseEnumPipe(AssistantCredentialKind)) kind: AssistantCredentialKind,
  ): Promise<void> {
    await this.settings.removeCredential(principal, kind);
  }

  /** One short real request, so "working" means it answered. */
  @Post('test')
  @RequirePermissions('admin.assistant')
  @HttpCode(200)
  async test(@CurrentUser() principal: Principal) {
    const settings = await this.settings.get();
    const reply = await upstream(
      this.turns.complete(principal, {
        system: 'Reply with one short, friendly sentence.',
        prompt: 'Say hello so I know you are working.',
        signal: AbortSignal.timeout(45_000),
      }),
    );
    await this.settings.markVerified(settings.llmProvider);
    return { reply, model: settings.model };
  }

  /** A live call, made when the voice picker is opened. */
  @Get('voices')
  @RequirePermissions('admin.assistant')
  async voices() {
    const key = await this.settings.key('ELEVENLABS');
    if (!key) throw new AppError('CONFLICT', 'Add a voice service key first.');
    const voices = await upstream(this.speech.voices(key.apiKey));
    await this.settings.markVerified('ELEVENLABS');
    return voices;
  }

  @Post('personalities')
  @RequirePermissions('admin.assistant')
  createPersona(@CurrentUser() principal: Principal, @Body() dto: PersonaDto) {
    return this.settings.createPersona(principal, dto);
  }

  @Put('personalities/:id')
  @RequirePermissions('admin.assistant')
  updatePersona(@CurrentUser() principal: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PersonaDto) {
    return this.settings.updatePersona(principal, id, dto);
  }

  @Delete('personalities/:id')
  @RequirePermissions('admin.assistant')
  @HttpCode(204)
  async deletePersona(@CurrentUser() principal: Principal, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.settings.deletePersona(principal, id);
  }

  /** For the person asking: the device it pairs will be theirs. */
  @Post('pairing-codes')
  @RequirePermissions('admin.assistant')
  pairingCode(@CurrentUser() principal: Principal) {
    return this.devices.createPairingCode(principal);
  }

  @Get('devices')
  @RequirePermissions('admin.assistant')
  listDevices() {
    return this.devices.listAll();
  }

  @Delete('devices/:id')
  @RequirePermissions('admin.assistant')
  @HttpCode(204)
  async revokeDevice(@CurrentUser() principal: Principal, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.devices.revoke(principal, id);
  }

  @Get('usage')
  @RequirePermissions('admin.assistant')
  usageSummary(@Query() query: UsageDto) {
    return this.usage.summary(query.days ?? 30);
  }
}
