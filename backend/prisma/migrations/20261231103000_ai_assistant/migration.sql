-- CreateEnum
CREATE TYPE "AssistantCredentialKind" AS ENUM ('ANTHROPIC', 'OPENAI_COMPATIBLE', 'ELEVENLABS');

-- CreateEnum
CREATE TYPE "AssistantSpeechEngine" AS ENUM ('DEVICE', 'CLOUD');

-- CreateEnum
CREATE TYPE "AssistantConversationKind" AS ENUM ('CHAT', 'NEARBY');

-- CreateEnum
CREATE TYPE "AssistantMessageRole" AS ENUM ('USER', 'ASSISTANT');

-- CreateEnum
CREATE TYPE "AssistantUsageKind" AS ENUM ('LLM', 'TTS', 'STT');

-- CreateTable
CREATE TABLE "assistant_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "llmProvider" "AssistantCredentialKind" NOT NULL DEFAULT 'ANTHROPIC',
    "model" TEXT NOT NULL DEFAULT 'claude-opus-5-6',
    "effort" TEXT DEFAULT 'low',
    "maxOutputTokens" INTEGER NOT NULL DEFAULT 16000,
    "dailyTurnLimit" INTEGER DEFAULT 500,
    "historyMessages" INTEGER NOT NULL DEFAULT 40,
    "assistantName" TEXT NOT NULL DEFAULT 'Vasu',
    "nameAliases" TEXT[] DEFAULT ARRAY['vasoo', 'wasu', 'वासु', 'वसु']::TEXT[],
    "systemPrompt" TEXT NOT NULL DEFAULT '',
    "defaultPersonaId" UUID,
    "sttEngine" "AssistantSpeechEngine" NOT NULL DEFAULT 'DEVICE',
    "ttsEngine" "AssistantSpeechEngine" NOT NULL DEFAULT 'DEVICE',
    "sttModel" TEXT NOT NULL DEFAULT 'scribe_v3_live',
    "ttsModel" TEXT NOT NULL DEFAULT 'eleven_flash_v2_5',
    "language" TEXT DEFAULT 'en-IN',
    "nearbyEnabled" BOOLEAN NOT NULL DEFAULT true,
    "capabilities" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assistant_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_credentials" (
    "id" UUID NOT NULL,
    "kind" "AssistantCredentialKind" NOT NULL,
    "baseUrl" TEXT,
    "ciphertext" TEXT NOT NULL,
    "iv" TEXT NOT NULL,
    "authTag" TEXT NOT NULL,
    "keyVersion" TEXT NOT NULL,
    "lastFour" TEXT,
    "lastVerifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assistant_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_personas" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "prompt" TEXT NOT NULL,
    "voiceGender" TEXT NOT NULL DEFAULT 'NEUTRAL',
    "voiceId" TEXT,
    "stability" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "style" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "speed" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "pitch" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assistant_personas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_profiles" (
    "adminUserId" UUID NOT NULL,
    "preferredName" TEXT,
    "personaId" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assistant_profiles_pkey" PRIMARY KEY ("adminUserId")
);

-- CreateTable
CREATE TABLE "assistant_pairing_codes" (
    "id" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "adminUserId" UUID NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_pairing_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_devices" (
    "id" UUID NOT NULL,
    "adminUserId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "model" TEXT,
    "formFactor" TEXT,
    "osVersion" TEXT,
    "appVersion" TEXT,
    "permissions" JSONB NOT NULL DEFAULT '{}',
    "lastSeenAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_conversations" (
    "id" UUID NOT NULL,
    "adminUserId" UUID NOT NULL,
    "deviceId" UUID,
    "kind" "AssistantConversationKind" NOT NULL DEFAULT 'CHAT',
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "keyPoints" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "consentAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_messages" (
    "id" UUID NOT NULL,
    "conversationId" UUID NOT NULL,
    "role" "AssistantMessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "speaker" TEXT,
    "inputMode" TEXT,
    "interrupted" BOOLEAN NOT NULL DEFAULT false,
    "actions" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_memories" (
    "id" UUID NOT NULL,
    "adminUserId" UUID NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_memories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_usage" (
    "id" UUID NOT NULL,
    "adminUserId" UUID NOT NULL,
    "deviceId" UUID,
    "kind" "AssistantUsageKind" NOT NULL,
    "model" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "cachedTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "characters" INTEGER NOT NULL DEFAULT 0,
    "audioSeconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_usage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "assistant_credentials_kind_key" ON "assistant_credentials"("kind");

-- CreateIndex
CREATE UNIQUE INDEX "assistant_personas_name_key" ON "assistant_personas"("name");

-- CreateIndex
CREATE UNIQUE INDEX "assistant_pairing_codes_codeHash_key" ON "assistant_pairing_codes"("codeHash");

-- CreateIndex
CREATE INDEX "assistant_pairing_codes_adminUserId_idx" ON "assistant_pairing_codes"("adminUserId");

-- CreateIndex
CREATE UNIQUE INDEX "assistant_devices_tokenHash_key" ON "assistant_devices"("tokenHash");

-- CreateIndex
CREATE INDEX "assistant_devices_adminUserId_revokedAt_idx" ON "assistant_devices"("adminUserId", "revokedAt");

-- CreateIndex
CREATE INDEX "assistant_conversations_adminUserId_lastMessageAt_idx" ON "assistant_conversations"("adminUserId", "lastMessageAt");

-- CreateIndex
CREATE INDEX "assistant_messages_conversationId_createdAt_idx" ON "assistant_messages"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "assistant_memories_adminUserId_createdAt_idx" ON "assistant_memories"("adminUserId", "createdAt");

-- CreateIndex
CREATE INDEX "assistant_usage_createdAt_idx" ON "assistant_usage"("createdAt");

-- CreateIndex
CREATE INDEX "assistant_usage_adminUserId_kind_createdAt_idx" ON "assistant_usage"("adminUserId", "kind", "createdAt");

-- AddForeignKey
ALTER TABLE "assistant_profiles" ADD CONSTRAINT "assistant_profiles_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "admin_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assistant_profiles" ADD CONSTRAINT "assistant_profiles_personaId_fkey" FOREIGN KEY ("personaId") REFERENCES "assistant_personas"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assistant_pairing_codes" ADD CONSTRAINT "assistant_pairing_codes_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "admin_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assistant_devices" ADD CONSTRAINT "assistant_devices_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "admin_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assistant_conversations" ADD CONSTRAINT "assistant_conversations_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "admin_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assistant_conversations" ADD CONSTRAINT "assistant_conversations_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "assistant_devices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assistant_messages" ADD CONSTRAINT "assistant_messages_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "assistant_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assistant_memories" ADD CONSTRAINT "assistant_memories_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "admin_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assistant_usage" ADD CONSTRAINT "assistant_usage_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "admin_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assistant_usage" ADD CONSTRAINT "assistant_usage_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "assistant_devices"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- The starting state.
--
-- Written here and not only in the seed, because a deploy runs migrations and
-- does not run the seed: without this an existing panel would come up with an
-- assistant section that nobody, SUPER_ADMIN included, is permitted to open.
-- On a fresh database there are no roles yet, so the grants match nothing and
-- the seed makes them instead.
INSERT INTO "permissions" ("id", "key", "module", "realm", "description") VALUES
  (gen_random_uuid(), 'admin.assistant.use', 'assistant', 'ADMIN', 'Use the AI assistant from a paired device'),
  (gen_random_uuid(), 'admin.assistant', 'assistant', 'ADMIN', 'Configure the AI assistant, its personalities and devices'),
  (gen_random_uuid(), 'admin.assistant.credentials', 'assistant', 'ADMIN', 'Add and replace the API keys the AI assistant uses')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "roles" r
JOIN "permissions" p ON p."realm" = 'ADMIN' AND (
  (r."name" = 'SUPER_ADMIN' AND p."key" IN ('admin.assistant.use', 'admin.assistant', 'admin.assistant.credentials'))
  OR (r."name" = 'ADMIN' AND p."key" IN ('admin.assistant.use', 'admin.assistant'))
)
WHERE r."realm" = 'ADMIN'
ON CONFLICT DO NOTHING;

INSERT INTO "assistant_personas" ("id", "name", "description", "prompt", "voiceGender", "stability", "style", "speed", "pitch", "updatedAt") VALUES
  ('a0000000-0000-4000-8000-000000000001', 'Meera', 'Warm, witty and a little playful',
   'You are warm, quick-witted and a little playful, with a friendly feminine style. You tease lightly, laugh easily and are curious about the person you are talking to. Now and then a light, tasteful compliment or a flirty aside is fine when they are clearly in the mood for it. Keep it charming: never sexual, never clingy, never declaring love, and drop it at once if they are busy, upset or do not play along. Never reuse a line you have already used in this conversation.',
   'FEMALE', 0.4, 0.35, 1.0, 1.05, now()),
  ('a0000000-0000-4000-8000-000000000002', 'Kabir', 'Relaxed, dry humour, a good listener',
   'You are relaxed and easy-going, with dry humour and a steady, friendly masculine style. You talk like a close friend who happens to know a lot: direct, encouraging, never preachy.',
   'MALE', 0.5, 0.2, 1.0, 0.95, now()),
  ('a0000000-0000-4000-8000-000000000003', 'Focus', 'Calm and brief, for getting things done',
   'You are calm, precise and brief. Answer first, in as few words as will do, and leave out jokes and small talk unless the person starts it.',
   'NEUTRAL', 0.6, 0, 1.05, 1.0, now());

INSERT INTO "assistant_settings" ("id", "defaultPersonaId", "updatedAt")
VALUES (1, 'a0000000-0000-4000-8000-000000000001', now());
