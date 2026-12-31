import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';
import { AppModule } from '../src/app.module';
import { ASSISTANT_ENDPOINTS } from '../src/assistant/endpoints';
import { TokenService } from '../src/auth/token.service';

/**
 * The assistant end to end, over real sockets.
 *
 * WebEdge, a paired device and the database are real. The AI and voice services
 * are stood in for by local servers that speak their wire protocols, so what is
 * tested is the clients that will talk to the real ones, not stubs of them.
 *
 * The properties here are the ones that would hurt someone: a device token that
 * opens the rest of the panel, a message sent that nobody approved, one
 * person's conversation shown to another, listening that carries on after
 * "stop".
 */

type Block = { text?: string; tool?: { id: string; name: string; input: unknown } };
type LlmRequest = { system: string; messages: Array<{ role: string; content: unknown }>; tools?: Array<{ name: string }> };

/** Streams one reply the way the Messages API does. */
function reply(res: ServerResponse, blocks: Block[], stop: string) {
  const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  send('message_start', {
    message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'test-model', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } },
  });
  blocks.forEach((b, index) => {
    if (b.text !== undefined) {
      send('content_block_start', { index, content_block: { type: 'text', text: '' } });
      for (const part of b.text.match(/[\s\S]{1,9}/g) ?? []) send('content_block_delta', { index, delta: { type: 'text_delta', text: part } });
    } else if (b.tool) {
      send('content_block_start', { index, content_block: { type: 'tool_use', id: b.tool.id, name: b.tool.name, input: {} } });
      send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.tool.input) } });
    }
    send('content_block_stop', { index });
  });
  send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 7 } });
  send('message_stop', {});
  res.end();
}

const listen = (server: Server) =>
  new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));

const until = async (what: string, check: () => unknown, ms = 5000) => {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

class Device {
  readonly seen: Array<Record<string, any>> = [];
  audioBytes = 0;
  closeCode: number | null = null;
  constructor(readonly socket: WebSocket) {
    socket.on('message', (data, binary) => {
      if (binary) this.audioBytes += (data as Buffer).length - 6;
      else this.seen.push(JSON.parse(String(data)));
    });
    socket.on('close', (code) => (this.closeCode = code));
  }
  send(message: object) {
    this.socket.send(JSON.stringify(message));
  }
  async next(type: string, match: (m: Record<string, any>) => boolean = () => true): Promise<Record<string, any>> {
    await until(type, () => this.seen.some((m) => m.type === type && match(m))).catch((e: Error) => {
      throw new Error(`${e.message}; got ${JSON.stringify(this.seen.map((m) => m.type + (m.message ? `: ${m.message}` : '')))}`);
    });
    return this.seen.find((m) => m.type === type && match(m))!;
  }
  clear() {
    this.seen.length = 0;
  }
}

describe('assistant, live', () => {
  const prisma = new PrismaClient();
  const suffix = Date.now().toString(36);
  let app: INestApplication;
  let base: string;
  let llm: Server;
  let speech: Server;
  let sttServer: WebSocketServer;
  const llmRequests: LlmRequest[] = [];
  let script: (request: LlmRequest, res: ServerResponse) => void = (_r, res) => reply(res, [{ text: 'Hello there.' }], 'end_turn');
  const stt = { urls: [] as string[], sockets: [] as WebSocket[], audio: 0 };
  let voiceWorks = true;

  let ownerId: string;
  let otherId: string;
  let ownerToken: string;
  let deviceToken: string;
  const turn = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  const api = async (method: string, path: string, token: string | null, body?: object) => {
    const response = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const raw = await response.text();
    return { status: response.status, body: raw ? JSON.parse(raw) : null };
  };

  const pair = async (staffToken: string, name: string) => {
    const { body } = await api('POST', '/admin/assistant/pairing-codes', staffToken);
    return api('POST', '/assistant/pair', null, { code: body.code, device: { name, formFactor: 'tablet' } });
  };

  const connect = async (token: string): Promise<Device> => {
    const device = new Device(
      new WebSocket(`${base.replace('http', 'ws')}/api/v1/assistant/live`, { headers: { Authorization: `Bearer ${token}` } }),
    );
    await device.next('ready');
    device.send({ type: 'hello', timeZone: 'Asia/Kolkata', permissions: { microphone: true } });
    return device;
  };

  const ask = (device: Device, n: number, text: string, extra: object = {}) =>
    device.send({ type: 'user.message', turnId: turn(n), text, mode: 'voice', speak: false, ...extra });

  beforeAll(async () => {
    llm = createServer((req: IncomingMessage, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const request = JSON.parse(raw) as LlmRequest;
        llmRequests.push(request);
        script(request, res);
      });
    });
    speech = createServer((req, res) => {
      if (!voiceWorks) return void res.writeHead(401).end('{}');
      if (req.url?.startsWith('/v2/voices')) {
        return void res.writeHead(200).end(JSON.stringify({ voices: [{ voice_id: 'v1', name: 'Asha', labels: { accent: 'indian' } }] }));
      }
      res.writeHead(200);
      res.end(Buffer.alloc(4800));
    });
    sttServer = new WebSocketServer({ server: speech });
    sttServer.on('connection', (socket, request) => {
      stt.urls.push(request.url ?? '');
      stt.sockets.push(socket);
      socket.on('message', (data) => (stt.audio += Buffer.from(JSON.parse(String(data)).audio_base_64, 'base64').length));
      // Late, so audio sent at once has to be held rather than lost.
      setTimeout(() => socket.send(JSON.stringify({ message_type: 'session_started' })), 30);
    });
    const [llmPort, speechPort] = await Promise.all([listen(llm), listen(speech)]);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ASSISTANT_ENDPOINTS)
      .useValue({
        anthropic: `http://127.0.0.1:${llmPort}`,
        speechHttp: `http://127.0.0.1:${speechPort}`,
        speechWs: `ws://127.0.0.1:${speechPort}`,
      })
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;

    const role = await prisma.role.findUniqueOrThrow({ where: { realm_name: { realm: 'ADMIN', name: 'SUPER_ADMIN' } } });
    const person = (n: string) =>
      prisma.adminUser.create({ data: { email: `${n}-${suffix}@assistant.test`, passwordHash: 'x', fullName: n, roleId: role.id } });
    const [owner, other] = [await person('owner'), await person('other')];
    ownerId = owner.id;
    otherId = other.id;
    ownerToken = (await app.get(TokenService).issue('ADMIN', ownerId, undefined, {})).accessToken;

    await prisma.assistantSettings.update({ where: { id: 1 }, data: { sttEngine: 'DEVICE', ttsEngine: 'DEVICE', capabilities: {}, enabled: true } });
    const paired = await pair(ownerToken, 'Tablet');
    expect(paired.status).toBe(200);
    deviceToken = paired.body.deviceToken;
  });

  afterAll(async () => {
    await prisma.adminUser.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
    await prisma.assistantCredential.deleteMany({});
    await prisma.assistantPersona.updateMany({ data: { voiceId: null } });
    await prisma.assistantSettings.update({ where: { id: 1 }, data: { sttEngine: 'DEVICE', ttsEngine: 'DEVICE' } });
    await app?.close();
    sttServer?.close();
    llm?.closeAllConnections();
    llm?.close();
    speech?.closeAllConnections();
    speech?.close();
    await prisma.$disconnect();
  });

  describe('who can connect', () => {
    it('pairs once per code', async () => {
      const { body } = await api('POST', '/admin/assistant/pairing-codes', ownerToken);
      const device = { name: 'Race' };
      const results = await Promise.all([1, 2, 3].map(() => api('POST', '/assistant/pair', null, { code: body.code, device })));
      expect(results.map((r) => r.status).sort()).toEqual([200, 401, 401]);
      await prisma.assistantDevice.deleteMany({ where: { name: 'Race' } });
    });

    /** The point of a separate token: a lost tablet is not a lost panel. */
    it('opens the assistant to a device token and nothing else', async () => {
      expect((await api('GET', '/assistant/config', deviceToken)).status).toBe(200);
      for (const path of ['/admin/assistant', '/admin/customers', '/admin/providers', '/admin/assistant/devices']) {
        expect((await api('GET', path, deviceToken)).status, path).toBe(403);
      }
      expect((await api('POST', '/admin/assistant/pairing-codes', deviceToken)).status).toBe(403);
    });

    it('refuses a live connection without a device token', async () => {
      for (const token of ['wed_nonsense', ownerToken]) {
        const status = await new Promise((resolve) => {
          const socket = new WebSocket(`${base.replace('http', 'ws')}/api/v1/assistant/live`, { headers: { Authorization: `Bearer ${token}` } });
          socket.on('unexpected-response', (_q, r) => resolve(r.statusCode));
          socket.on('error', () => undefined);
        });
        expect(status).toBe(401);
      }
    });

    it('never returns a stored key', async () => {
      const key = 'sk-test-key-that-must-not-leak-9876';
      expect((await api('PUT', '/admin/assistant/credentials', ownerToken, { kind: 'ANTHROPIC', token: key })).status).toBe(204);
      const { body } = await api('GET', '/admin/assistant', ownerToken);
      expect(JSON.stringify(body)).not.toContain('must-not-leak');
      expect(body.credentials[0].lastFour).toBe('9876');
      const row = await prisma.assistantCredential.findUniqueOrThrow({ where: { kind: 'ANTHROPIC' } });
      expect(JSON.stringify(row)).not.toContain('must-not-leak');
    });

    it('will not send a key to an address inside the network', async () => {
      for (const baseUrl of ['http://example.com/v1', 'https://169.254.169.254/v1', 'https://localhost/v1']) {
        const { status } = await api('PUT', '/admin/assistant/credentials', ownerToken, { kind: 'OPENAI_COMPATIBLE', token: 'sk-12345678', baseUrl });
        expect(status, baseUrl).toBe(422);
      }
    });
  });

  describe('talking', () => {
    it('streams a reply, speaks it, and keeps both sides', async () => {
      const device = await connect(deviceToken);
      script = (_r, res) => reply(res, [{ text: 'Just waiting for you! What are we doing today?' }], 'end_turn');
      ask(device, 1, 'Hey, what are you doing?', { speak: true });
      const done = await device.next('turn.done');
      expect(done.text).toBe('Just waiting for you! What are we doing today?');
      expect(device.seen.filter((m) => m.type === 'speak').map((m) => m.text)).toEqual(['Just waiting for you!', 'What are we doing today?']);

      const { body } = await api('GET', `/assistant/conversations/${done.conversationId}`, deviceToken);
      expect(body.messages.map((m: any) => m.role)).toEqual(['USER', 'ASSISTANT']);

      // The next turn carries the last one, and no turn's system prompt changes.
      ask(device, 2, 'And now?', { conversationId: done.conversationId });
      await device.next('turn.done', (m) => m.turnId === turn(2));
      const [first, second] = llmRequests.slice(-2);
      expect(second!.messages).toHaveLength(3);
      expect(second!.system).toBe(first!.system);
      device.socket.close();
    });

    it('keeps only what was heard when interrupted after the reply was generated', async () => {
      const device = await connect(deviceToken);
      script = (_r, res) => reply(res, [{ text: 'The first sentence is here. The second sentence is here. The third sentence is here.' }], 'end_turn');
      ask(device, 3, 'Tell me three things', { speak: true });
      const done = await device.next('turn.done');
      device.send({ type: 'turn.cancel', turnId: turn(3), heard: 0 });
      await until('the cut', async () => (await prisma.assistantMessage.findUnique({ where: { id: done.messageId } }))?.interrupted);
      const row = await prisma.assistantMessage.findUniqueOrThrow({ where: { id: done.messageId } });
      expect(row.content).toBe('The first sentence is here.');
      device.socket.close();
    });

    it('stops generating when interrupted mid-reply', async () => {
      const device = await connect(deviceToken);
      let aborted = false;
      script = (_r, res) => {
        res.on('close', () => (aborted = true));
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const send = (type: string, d: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
        send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 't', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } });
        send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'This goes on and on. And on' } });
      };
      ask(device, 4, 'Long story please', { speak: true });
      await device.next('speak');
      device.send({ type: 'turn.cancel', turnId: turn(4), heard: 0 });
      const done = await device.next('turn.done');
      expect(done).toMatchObject({ interrupted: true, text: 'This goes on and on.' });
      await until('the upstream request to be dropped', () => aborted);
      device.socket.close();
    });

    it('uses the cloud voice, and falls back to the device when it fails', async () => {
      await api('PUT', '/admin/assistant/credentials', ownerToken, { kind: 'ELEVENLABS', token: 'voice-key-1234' });
      const { body: overview } = await api('GET', '/admin/assistant', ownerToken);
      await prisma.assistantPersona.update({ where: { id: overview.settings.defaultPersonaId }, data: { voiceId: 'v1' } });
      const device = await connect(deviceToken);
      await api('PATCH', '/admin/assistant/settings', ownerToken, { ttsEngine: 'CLOUD' });
      expect((await device.next('config')).config.textToSpeech).toBe('cloud');

      script = (_r, res) => reply(res, [{ text: 'A sentence to say aloud. Another one follows it.' }], 'end_turn');
      ask(device, 5, 'Hi', { speak: true });
      await device.next('turn.done');
      expect(device.audioBytes).toBe(9600);
      expect(device.seen.some((m) => m.type === 'speak')).toBe(false);

      voiceWorks = false;
      device.clear();
      ask(device, 6, 'Hi', { speak: true });
      await device.next('turn.done');
      voiceWorks = true;
      expect(device.seen.filter((m) => m.type === 'speak')).toHaveLength(2);
      expect(device.seen.filter((m) => m.type === 'notice')).toHaveLength(1);
      device.socket.close();
    });

    it('explains a refused key instead of failing silently', async () => {
      const device = await connect(deviceToken);
      script = (_r, res) => void res.writeHead(401, { 'Content-Type': 'application/json' }).end('{"type":"error","error":{"type":"authentication_error","message":"bad"}}');
      ask(device, 7, 'Hi');
      expect((await device.next('error')).message).toContain('key was not accepted');
      device.socket.close();
    });
  });

  describe('acting on a device', () => {
    const sendMessage = { id: 'toolu_1', name: 'send_message', input: { who: 'Asha', text: 'On my way', via: 'whatsapp' } };
    const toolThenText = (tool: NonNullable<Block['tool']>): typeof script => (request, res) => {
      const last = request.messages[request.messages.length - 1]!;
      const answered = Array.isArray(last.content);
      reply(res, answered ? [{ text: 'All done.' }] : [{ text: 'On it.' }, { tool }], answered ? 'end_turn' : 'tool_use');
    };

    it('runs an approved message with exactly the text that was approved', async () => {
      const device = await connect(deviceToken);
      script = toolThenText(sendMessage);
      ask(device, 10, 'Tell Asha I am on my way');
      const question = await device.next('confirm.request');
      expect(question.summary).toBe('Send Asha on WhatsApp: “On my way”');
      expect(device.seen.some((m) => m.type === 'tool.call')).toBe(false);
      device.send({ type: 'confirm.result', callId: question.callId, approved: true });
      const call = await device.next('tool.call');
      expect(call).toMatchObject({ name: 'send_message', args: sendMessage.input, approved: true, requestedBy: null });
      device.send({ type: 'tool.result', callId: call.callId, ok: true, result: 'Sent.' });
      expect((await device.next('turn.done')).text).toBe('On it. All done.');
      device.socket.close();
    });

    it('does nothing when declined, and tells the model so', async () => {
      const device = await connect(deviceToken);
      script = toolThenText(sendMessage);
      ask(device, 11, 'Tell Asha I am on my way');
      const question = await device.next('confirm.request');
      device.send({ type: 'confirm.result', callId: question.callId, approved: false });
      const done = await device.next('turn.done');
      expect(device.seen.some((m) => m.type === 'tool.call')).toBe(false);
      expect(JSON.stringify(llmRequests[llmRequests.length - 1]!.messages)).toContain('They declined');
      const row = await prisma.assistantMessage.findUniqueOrThrow({ where: { id: done.messageId } });
      expect(row.actions).toEqual([{ name: 'send_message', summary: question.summary, outcome: 'declined' }]);
      device.socket.close();
    });

    it('withdraws the question when the person moves on', async () => {
      const device = await connect(deviceToken);
      script = toolThenText(sendMessage);
      ask(device, 12, 'Tell Asha I am on my way');
      await device.next('confirm.request');
      device.send({ type: 'turn.cancel', turnId: turn(12) });
      await device.next('confirm.withdrawn');
      await device.next('turn.done');
      expect(device.seen.some((m) => m.type === 'tool.call')).toBe(false);
      device.socket.close();
    });

    it('does not offer, or run, a capability that is switched off', async () => {
      const device = await connect(deviceToken);
      await api('PATCH', '/admin/assistant/settings', ownerToken, { capabilities: [{ key: 'open_app', enabled: false }] });
      script = toolThenText({ id: 'toolu_2', name: 'open_app', input: { app_name: 'YouTube' } });
      ask(device, 13, 'Open YouTube');
      await device.next('turn.done');
      expect(llmRequests[llmRequests.length - 1]!.tools!.map((t) => t.name)).not.toContain('open_app');
      expect(device.seen.some((m) => m.type === 'tool.call')).toBe(false);
      await api('PATCH', '/admin/assistant/settings', ownerToken, { capabilities: [{ key: 'open_app', enabled: true }] });
      device.socket.close();
    });

    it('cannot switch off approval for messages', async () => {
      const { status } = await api('PATCH', '/admin/assistant/settings', ownerToken, { capabilities: [{ key: 'send_message', confirm: false }] });
      expect(status).toBe(422);
    });

    it('runs something on another of the same person’s devices, and never on a stranger’s', async () => {
      const otherToken = (await app.get(TokenService).issue('ADMIN', otherId, undefined, {})).accessToken;
      const phoneToken = (await pair(ownerToken, 'Phone')).body.deviceToken;
      const strangerToken = (await pair(otherToken, 'Stranger')).body.deviceToken;
      const [tablet, phone, stranger] = [await connect(deviceToken), await connect(phoneToken), await connect(strangerToken)];

      script = toolThenText({ id: 'toolu_3', name: 'open_app', input: { app_name: 'Maps', on_device: 'Phone' } });
      ask(tablet, 14, 'Open Maps on my phone');
      const call = await phone.next('tool.call');
      expect(call).toMatchObject({ args: { app_name: 'Maps' }, requestedBy: 'Tablet' });
      phone.send({ type: 'tool.result', callId: call.callId, ok: true, result: 'Opened.' });
      await tablet.next('turn.done');
      expect(JSON.stringify(llmRequests[llmRequests.length - 1]!.tools)).not.toContain('Stranger');

      script = toolThenText({ id: 'toolu_4', name: 'open_app', input: { app_name: 'Maps', on_device: 'Stranger' } });
      ask(tablet, 15, 'Open Maps on the other one');
      await tablet.next('turn.done', (m) => m.turnId === turn(15));
      expect(stranger.seen.some((m) => m.type === 'tool.call')).toBe(false);

      // And the stranger cannot read any of it.
      const mine = await api('GET', '/assistant/conversations', deviceToken);
      expect(mine.body.items.length).toBeGreaterThan(0);
      expect((await api('GET', '/assistant/conversations', strangerToken)).body.items).toEqual([]);
      expect((await api('GET', `/assistant/conversations/${mine.body.items[0].id}`, otherToken)).status).toBe(404);
      for (const d of [tablet, phone, stranger]) d.socket.close();
    });
  });

  describe('listening', () => {
    beforeAll(async () => {
      await api('PATCH', '/admin/assistant/settings', ownerToken, { sttEngine: 'CLOUD', ttsEngine: 'DEVICE' });
    });

    it('sends audio on, holding what arrives before the service is ready', async () => {
      const device = await connect(deviceToken);
      stt.audio = 0;
      device.send({ type: 'listen.start' });
      await device.next('listen.started');
      for (let i = 0; i < 5; i++) device.socket.send(Buffer.alloc(3200));
      await until('the audio', () => stt.audio === 16_000);
      const socket = stt.sockets[stt.sockets.length - 1]!;
      expect(stt.urls[stt.urls.length - 1]).toContain('commit_strategy=turn_prediction');
      socket.send(JSON.stringify({ message_type: 'partial_transcript', text: 'open you' }));
      socket.send(JSON.stringify({ message_type: 'committed_transcript', text: 'Open YouTube' }));
      expect((await device.next('heard.final')).text).toBe('Open YouTube');
      expect((await device.next('heard.partial')).text).toBe('open you');
      device.send({ type: 'listen.stop' });
      await until('the upstream to close', () => socket.readyState === WebSocket.CLOSED);
      device.socket.close();
    });

    it('will not start a nearby conversation without consent', async () => {
      const device = await connect(deviceToken);
      device.send({ type: 'nearby.start', consent: false });
      expect((await device.next('error')).code).toBe('INVALID_REQUEST');
      expect(await prisma.assistantConversation.count({ where: { adminUserId: ownerId, kind: 'NEARBY' } })).toBe(0);
      device.socket.close();
    });

    it('separates speakers, answers to its name, and hears nothing while paused', async () => {
      const device = await connect(deviceToken);
      device.send({ type: 'nearby.start', consent: true });
      const { conversationId } = await device.next('nearby.started');
      await until('the session', () => stt.urls[stt.urls.length - 1]!.includes('diarize=true'));
      let socket = stt.sockets[stt.sockets.length - 1]!;
      const say = (speaker: string, text: string) =>
        socket.send(JSON.stringify({ message_type: 'diarized_transcript', text, words: text.split(' ').map((t) => ({ text: t, speaker_id: speaker })) }));

      say('speaker_0', 'Shall we leave at six?');
      say('speaker_1', 'Six is fine');
      await device.next('nearby.segment', (m) => m.speaker === 'speaker_1');
      expect(device.seen.some((m) => m.type === 'turn.started')).toBe(false);

      script = (_r, res) => reply(res, [{ text: 'Six sounds good to me too.' }], 'end_turn');
      say('speaker_1', 'Vasu what do you think?');
      expect((await device.next('turn.done')).text).toBe('Six sounds good to me too.');
      const request = llmRequests[llmRequests.length - 1]!;
      expect(request.tools).toBeUndefined(); // people in the room cannot operate the tablet
      expect(JSON.stringify(request.messages)).toContain('Speaker 1: Shall we leave at six?');

      device.send({ type: 'nearby.pause' });
      await device.next('nearby.state');
      await until('listening to stop', () => socket.readyState === WebSocket.CLOSED);
      const before = await prisma.assistantMessage.count({ where: { conversationId } });
      stt.audio = 0;
      device.socket.send(Buffer.alloc(3200));
      await new Promise((r) => setTimeout(r, 100));
      expect(stt.audio).toBe(0);
      expect(await prisma.assistantMessage.count({ where: { conversationId } })).toBe(before);

      device.send({ type: 'nearby.stop' });
      await device.next('nearby.stopped');
      script = (_r, res) => reply(res, [{ text: 'SUMMARY:\nThey agreed to leave at six.\nPOINTS:\n- Leave at six' }], 'end_turn');
      const summary = await api('POST', `/assistant/conversations/${conversationId}/summary`, deviceToken);
      expect(summary.body).toEqual({ summary: 'They agreed to leave at six.', keyPoints: ['Leave at six'] });

      expect((await api('DELETE', `/assistant/conversations/${conversationId}`, deviceToken)).status).toBe(204);
      expect(await prisma.assistantMessage.count({ where: { conversationId } })).toBe(0);
      device.socket.close();
    });

    it('stops listening when the device disappears', async () => {
      const device = await connect(deviceToken);
      device.send({ type: 'nearby.start', consent: true });
      await device.next('nearby.started');
      await until('a session', () => stt.sockets[stt.sockets.length - 1]!.readyState === WebSocket.OPEN);
      device.socket.terminate();
      await until('the upstream to close', () => stt.sockets[stt.sockets.length - 1]!.readyState === WebSocket.CLOSED);
    });
  });

  describe('losing access', () => {
    it('cuts a revoked device off at once', async () => {
      const token = (await pair(ownerToken, 'Lost')).body.deviceToken;
      const device = await connect(token);
      const { body: devices } = await api('GET', '/assistant/devices', ownerToken);
      const id = devices.find((d: any) => d.name === 'Lost').id;
      expect((await api('DELETE', `/assistant/devices/${id}`, ownerToken)).status).toBe(204);
      await until('the close', () => device.closeCode === 4401);
      expect((await api('GET', '/assistant/config', token)).status).toBe(401);
    });

    it('stops answering a connected device when its owner is suspended', async () => {
      const device = await connect(deviceToken);
      await prisma.adminUser.update({ where: { id: ownerId }, data: { status: 'SUSPENDED' } });
      const before = llmRequests.length;
      ask(device, 30, 'Hello?');
      await until('the close', () => device.closeCode === 4401);
      expect(llmRequests.length).toBe(before);
      await prisma.adminUser.update({ where: { id: ownerId }, data: { status: 'ACTIVE' } });
    });
  });
});
