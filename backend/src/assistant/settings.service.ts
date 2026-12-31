import { Injectable } from '@nestjs/common';
import {
  AssistantCredentialKind,
  AssistantSpeechEngine,
  type AssistantPersona,
  type AssistantSettings,
  type Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ActivityService } from '../activity/activity.service';
import { CredentialCipherService } from '../providers/credential-cipher.service';
import { resolvePublicAddress } from '../checks/ssrf-guard';
import { AppError, invalidRequest, notFound } from '../common/errors';
import type { Principal } from '../common/principal';
import { CAPABILITIES, CAPABILITY_BY_KEY, resolveCapability, type CapabilityOverrides } from './capabilities';
import { AssistantHub } from './live/hub';
import type { PersonaDto, UpdateSettingsDto } from './dto/assistant.dto';

export type StoredKey = { apiKey: string; baseUrl?: string };

/** Settings, API keys, personalities, and what each device is told of them. */
@Injectable()
export class AssistantSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cipher: CredentialCipherService,
    private readonly activity: ActivityService,
    private readonly hub: AssistantHub,
  ) {}

  /** The migration creates the row; upsert covers a table someone truncated. */
  get(): Promise<AssistantSettings> {
    return this.prisma.assistantSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
  }

  overrides(settings: AssistantSettings): CapabilityOverrides {
    return (settings.capabilities ?? {}) as CapabilityOverrides;
  }

  /** The whole admin page in one read. Never a decrypted key. */
  async overview() {
    const [settings, personas, credentials] = await Promise.all([
      this.get(),
      this.prisma.assistantPersona.findMany({ orderBy: { createdAt: 'asc' }, take: 100 }),
      this.prisma.assistantCredential.findMany({
        select: { kind: true, baseUrl: true, lastFour: true, lastVerifiedAt: true, updatedAt: true },
      }),
    ]);
    const overrides = this.overrides(settings);
    return {
      settings,
      personas,
      credentials,
      capabilities: CAPABILITIES.map((c) => ({
        key: c.key,
        label: c.label,
        group: c.group,
        needs: c.needs ?? null,
        confirmPolicy: c.confirm,
        ...resolveCapability(c, overrides),
      })),
    };
  }

  /** What a device needs to run, and nothing about how it is provided. */
  async deviceConfig(principal: Principal) {
    const [settings, personas, profile, credentials, owner] = await Promise.all([
      this.get(),
      this.prisma.assistantPersona.findMany({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, take: 100 }),
      this.prisma.assistantProfile.findUnique({ where: { adminUserId: principal.userId } }),
      this.prisma.assistantCredential.findMany({ select: { kind: true } }),
      this.prisma.adminUser.findUniqueOrThrow({ where: { id: principal.userId }, select: { fullName: true } }),
    ]);
    const has = (kind: AssistantCredentialKind) => credentials.some((c) => c.kind === kind);
    const overrides = this.overrides(settings);
    const persona = pickPersona(personas, profile?.personaId, settings.defaultPersonaId);

    return {
      enabled: settings.enabled,
      ready: has(settings.llmProvider),
      assistantName: settings.assistantName,
      nameAliases: settings.nameAliases,
      ownerName: owner.fullName,
      preferredName: profile?.preferredName ?? null,
      language: settings.language,
      // An engine without a key cannot be used, so it is not offered.
      speechToText: settings.sttEngine === 'CLOUD' && has('ELEVENLABS') ? 'cloud' : 'device',
      textToSpeech: settings.ttsEngine === 'CLOUD' && has('ELEVENLABS') && persona?.voiceId ? 'cloud' : 'device',
      nearby: {
        enabled: settings.nearbyEnabled,
        speakers: settings.sttEngine === 'CLOUD' && has('ELEVENLABS') && settings.sttModel.startsWith('scribe_v3'),
      },
      persona: persona
        ? { id: persona.id, name: persona.name, voiceGender: persona.voiceGender, speed: persona.speed, pitch: persona.pitch }
        : null,
      personas: personas.map((p) => ({ id: p.id, name: p.name, description: p.description, voiceGender: p.voiceGender })),
      capabilities: CAPABILITIES.map((c) => ({
        key: c.key,
        label: c.label,
        group: c.group,
        needs: c.needs ?? null,
        ...resolveCapability(c, overrides),
      })),
    };
  }

  async personaFor(userId: string, settings: AssistantSettings): Promise<AssistantPersona | null> {
    const [personas, profile] = await Promise.all([
      this.prisma.assistantPersona.findMany({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, take: 100 }),
      this.prisma.assistantProfile.findUnique({ where: { adminUserId: userId } }),
    ]);
    return pickPersona(personas, profile?.personaId, settings.defaultPersonaId);
  }

  async update(principal: Principal, dto: UpdateSettingsDto): Promise<void> {
    const before = await this.get();
    const { capabilities, ...fields } = dto;

    if (dto.defaultPersonaId) await this.requirePersona(dto.defaultPersonaId);
    const data: Prisma.AssistantSettingsUpdateInput = { ...fields };

    if (capabilities) {
      const next: CapabilityOverrides = { ...this.overrides(before) };
      for (const change of capabilities) {
        const capability = CAPABILITY_BY_KEY.get(change.key);
        if (!capability) throw invalidRequest(`There is no capability called ${change.key}.`);
        if (capability.confirm === 'always' && change.confirm === false) {
          throw invalidRequest(`${capability.label} always asks first. That cannot be switched off.`);
        }
        next[change.key] = { ...next[change.key], ...definedOnly({ enabled: change.enabled, confirm: change.confirm }) };
      }
      data.capabilities = next as Prisma.InputJsonValue;
    }

    const after = await this.prisma.assistantSettings.update({ where: { id: 1 }, data });
    await this.activity.record(principal, {
      action: 'assistant.settings.updated',
      resourceType: 'assistant',
      oldValue: pick(before, Object.keys(dto)),
      newValue: pick(after, Object.keys(dto)),
    });
    this.hub.configChanged();
  }

  async updateProfile(principal: Principal, change: { personaId?: string; preferredName?: string | null }): Promise<void> {
    if (change.personaId) await this.requirePersona(change.personaId);
    await this.prisma.assistantProfile.upsert({
      where: { adminUserId: principal.userId },
      create: { adminUserId: principal.userId, ...change },
      update: change,
    });
    this.hub.configChanged(principal.userId);
  }

  // ── API keys ──

  async setCredential(principal: Principal, input: { kind: AssistantCredentialKind; token: string; baseUrl?: string }) {
    const baseUrl = input.kind === 'OPENAI_COMPATIBLE' ? await safeBaseUrl(input.baseUrl) : null;
    const encrypted = this.cipher.encrypt(input.token.trim());
    const data = { ...encrypted, baseUrl, lastVerifiedAt: null };
    await this.prisma.assistantCredential.upsert({
      where: { kind: input.kind },
      create: { kind: input.kind, ...data },
      update: data,
    });
    await this.activity.record(principal, {
      action: 'assistant.credential.saved',
      resourceType: 'assistant_credential',
      newValue: { kind: input.kind, baseUrl, lastFour: encrypted.lastFour },
    });
    this.hub.configChanged();
  }

  async removeCredential(principal: Principal, kind: AssistantCredentialKind): Promise<void> {
    const { count } = await this.prisma.assistantCredential.deleteMany({ where: { kind } });
    if (count === 0) throw notFound('key');
    await this.activity.record(principal, {
      action: 'assistant.credential.removed',
      resourceType: 'assistant_credential',
      oldValue: { kind },
    });
    this.hub.configChanged();
  }

  async markVerified(kind: AssistantCredentialKind): Promise<void> {
    await this.prisma.assistantCredential.updateMany({ where: { kind }, data: { lastVerifiedAt: new Date() } });
  }

  /** Server-side only. No controller returns this. */
  async key(kind: AssistantCredentialKind): Promise<StoredKey | null> {
    const row = await this.prisma.assistantCredential.findUnique({ where: { kind } });
    if (!row) return null;
    return { apiKey: this.cipher.decrypt(row), ...(row.baseUrl ? { baseUrl: row.baseUrl } : {}) };
  }

  // ── Personalities ──

  async createPersona(principal: Principal, dto: PersonaDto) {
    await this.requireFreeName(dto.name);
    const persona = await this.prisma.assistantPersona.create({ data: dto });
    await this.recordPersona(principal, 'created', persona);
    return persona;
  }

  async updatePersona(principal: Principal, id: string, dto: PersonaDto) {
    await this.requirePersona(id);
    await this.requireFreeName(dto.name, id);
    const persona = await this.prisma.assistantPersona.update({ where: { id }, data: dto });
    await this.recordPersona(principal, 'updated', persona);
    return persona;
  }

  async deletePersona(principal: Principal, id: string): Promise<void> {
    const persona = await this.requirePersona(id);
    const settings = await this.get();
    if (settings.defaultPersonaId === id) {
      throw new AppError('CONFLICT', 'This is the default personality. Choose another default first.');
    }
    await this.prisma.assistantPersona.delete({ where: { id } });
    await this.recordPersona(principal, 'deleted', persona);
  }

  private async recordPersona(principal: Principal, verb: string, persona: AssistantPersona): Promise<void> {
    await this.activity.record(principal, {
      action: `assistant.personality.${verb}`,
      resourceType: 'assistant_persona',
      resourceId: persona.id,
      newValue: { name: persona.name },
    });
    this.hub.configChanged();
  }

  private async requirePersona(id: string): Promise<AssistantPersona> {
    const persona = await this.prisma.assistantPersona.findUnique({ where: { id } });
    if (!persona) throw notFound('personality');
    return persona;
  }

  private async requireFreeName(name: string, except?: string): Promise<void> {
    const taken = await this.prisma.assistantPersona.findUnique({ where: { name }, select: { id: true } });
    if (taken && taken.id !== except) throw new AppError('CONFLICT', 'A personality with that name already exists.');
  }

  /** Whether the cloud voice can speak as this persona right now. */
  static usesCloudVoice(settings: AssistantSettings, persona: AssistantPersona | null): persona is AssistantPersona {
    return settings.ttsEngine === AssistantSpeechEngine.CLOUD && Boolean(persona?.voiceId);
  }
}

function pickPersona(personas: AssistantPersona[], ...ids: Array<string | null | undefined>): AssistantPersona | null {
  for (const id of ids) {
    const found = personas.find((p) => p.id === id);
    if (found) return found;
  }
  return personas[0] ?? null;
}

async function safeBaseUrl(raw: string | undefined): Promise<string> {
  let url: URL;
  try {
    url = new URL(raw ?? '');
  } catch {
    throw invalidRequest('Enter the full address of the AI service, starting with https://.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search) {
    throw invalidRequest('The address must start with https:// and carry no sign-in details or query.');
  }
  // The key is sent here on every request, and the server makes the call.
  const guard = await resolvePublicAddress(url.hostname);
  if (!guard.ok) throw invalidRequest(guard.reason);
  return url.toString().replace(/\/+$/, '');
}

const pick = (row: object, keys: string[]) =>
  Object.fromEntries(keys.map((k) => [k, (row as Record<string, unknown>)[k] ?? null]));

const definedOnly = <T extends object>(value: T): Partial<T> =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
