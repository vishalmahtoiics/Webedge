/** What the assistant's live connection and API send a device. */
export type DeviceConfig = {
  enabled: boolean;
  ready: boolean;
  assistantName: string;
  ownerName: string;
  preferredName: string | null;
  language: string | null;
  speechToText: 'cloud' | 'device';
  textToSpeech: 'cloud' | 'device';
  persona: { id: string; name: string; voiceGender: string; speed: number; pitch: number } | null;
  personas: Array<{ id: string; name: string; description: string; voiceGender: string }>;
};

export type Device = { id: string; name: string; model: string | null; online: boolean; lastSeenAt: string | null };

export type ActionNote = { name: string; summary: string; outcome: 'done' | 'failed' | 'declined' };

export type SavedMessage = {
  id: string;
  conversationId: string;
  role: 'USER' | 'ASSISTANT';
  content: string;
  interrupted: boolean;
  actions: ActionNote[] | null;
  createdAt: string;
};

export type ConversationRow = { id: string; title: string; deviceName: string | null; lastMessageAt: string };

export type Incoming =
  | { type: 'ready' | 'config'; deviceId: string; config: DeviceConfig }
  | { type: 'devices'; devices: Device[]; thisDeviceId: string }
  | { type: 'turn.started'; turnId: string; conversationId: string; userMessageId?: string }
  | { type: 'turn.delta'; turnId: string; text: string }
  | { type: 'turn.done'; turnId: string; conversationId: string; messageId?: string | null; text: string; interrupted: boolean }
  | { type: 'speak'; turnId: string; index: number; text: string }
  | { type: 'audio.begin'; turnId: string; index: number; text: string; sampleRate: number }
  | { type: 'audio.end'; turnId: string; index: number }
  | { type: 'confirm.request'; turnId: string; callId: string; capability: string; summary: string; expiresInMs: number }
  | { type: 'confirm.withdrawn'; callId: string }
  | { type: 'tool.call'; callId: string; name: string; args: Record<string, unknown>; approved: boolean; requestedBy: string | null }
  | { type: 'heard.partial' | 'heard.final'; text: string }
  | { type: 'listen.started' }
  | { type: 'listen.stopped'; problem: string | null }
  | { type: 'message.saved'; message: SavedMessage }
  | { type: 'conversation.deleted'; id: string | null }
  | { type: 'conversation.changed'; id: string }
  | { type: 'notice'; message: string }
  | { type: 'error'; code: string; message: string; turnId?: string }
  | { type: 'closing'; reason: string };
