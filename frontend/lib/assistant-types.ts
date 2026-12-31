/** Shapes the assistant's API returns, shared by its pages and forms. */
export type AssistantSettings = {
  enabled: boolean;
  llmProvider: 'ANTHROPIC' | 'OPENAI_COMPATIBLE';
  model: string;
  effort: string | null;
  maxOutputTokens: number;
  dailyTurnLimit: number | null;
  historyMessages: number;
  assistantName: string;
  nameAliases: string[];
  systemPrompt: string;
  defaultPersonaId: string | null;
  sttEngine: 'DEVICE' | 'CLOUD';
  ttsEngine: 'DEVICE' | 'CLOUD';
  sttModel: string;
  ttsModel: string;
  language: string | null;
  nearbyEnabled: boolean;
};

export type Persona = {
  id: string;
  name: string;
  description: string;
  prompt: string;
  voiceGender: string;
  voiceId: string | null;
  stability: number;
  style: number;
  speed: number;
  pitch: number;
  isActive: boolean;
};

export type CredentialKind = 'ANTHROPIC' | 'OPENAI_COMPATIBLE' | 'ELEVENLABS';

export type AssistantCredential = {
  kind: CredentialKind;
  baseUrl: string | null;
  lastFour: string | null;
  lastVerifiedAt: string | null;
  updatedAt: string;
};

export type Capability = {
  key: string;
  label: string;
  group: string;
  needs: string | null;
  confirmPolicy: 'always' | 'default' | 'never';
  enabled: boolean;
  confirm: boolean;
};

export type AssistantOverview = {
  settings: AssistantSettings;
  personas: Persona[];
  credentials: AssistantCredential[];
  capabilities: Capability[];
};

export type AssistantDevice = {
  id: string;
  name: string;
  model: string | null;
  formFactor: string | null;
  osVersion: string | null;
  appVersion: string | null;
  permissions: Record<string, boolean>;
  lastSeenAt: string | null;
  online: boolean;
  ownerEmail: string;
};

export type Voice = { id: string; name: string; description: string; previewUrl: string | null };

export type ActionResult<T = undefined> =
  | (T extends undefined ? { ok: true } : { ok: true; data: T })
  | { ok: false; message: string };
