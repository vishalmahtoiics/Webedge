import { describe, expect, it } from 'vitest';
import { CAPABILITIES, CAPABILITY_BY_KEY, resolveCapability, toolSchema } from './capabilities';
import { isAddressed, parseSummary } from './nearby.service';
import { SentenceChunker, speakable } from './sentence-chunker';
import { bySpeaker } from './speech/transcriber';
import { VoiceOut, heardText } from './speech/voice-out';

const feed = (parts: string[]) => {
  const chunker = new SentenceChunker();
  return [...parts.flatMap((p) => chunker.push(p)), ...chunker.flush()];
};

describe('cutting a reply into sentences', () => {
  it('releases a sentence as soon as the next one starts', () => {
    const chunker = new SentenceChunker();
    expect(chunker.push('Opening YouTube now')).toEqual([]);
    expect(chunker.push('. Any')).toEqual(['Opening YouTube now.']);
  });

  it('loses nothing, however the stream is split', () => {
    const reply = 'Sure! Dr. Rao called at 5.30 today. She said Rs. 500 is fine. बात हो गई। अब क्या करें? Okay';
    for (const size of [1, 3, 7, 200]) {
      const parts = reply.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? [];
      expect(feed(parts).join(' '), `size ${size}`).toBe(reply);
    }
  });

  it('does not stop at an abbreviation, and does stop at a danda', () => {
    expect(feed(['I spoke to Dr. Rao about it. ', 'All good.'])).toEqual(['I spoke to Dr. Rao about it.', 'All good.']);
    expect(feed(['मैंने यूट्यूब खोल दिया है। और कुछ बताओ।'])).toHaveLength(2);
  });

  it('speaks text that never ends a sentence', () => {
    const pieces = feed(['word '.repeat(200)]);
    expect(pieces.length).toBeGreaterThan(2);
    expect(pieces.every((p) => p.length <= 261)).toBe(true);
  });

  it('strips what a voice would read as symbols', () => {
    expect(speakable('**Done** 🎉 see [the page](https://x.test/a) or https://y.test')).toBe('Done see the page or the link');
  });
});

describe('what the assistant may do', () => {
  it('never lets a call, a message or a tap skip approval', () => {
    for (const key of ['call_contact', 'send_message', 'tap_on_screen']) {
      expect(resolveCapability(CAPABILITY_BY_KEY.get(key)!, { [key]: { confirm: false } }).confirm, key).toBe(true);
    }
  });

  it('asks before reading private things unless told otherwise', () => {
    const c = CAPABILITY_BY_KEY.get('read_notifications')!;
    expect(resolveCapability(c, {}).confirm).toBe(true);
    expect(resolveCapability(c, { read_notifications: { confirm: false } }).confirm).toBe(false);
  });

  it('gives every capability a schema the model services accept', () => {
    for (const c of CAPABILITIES) {
      const schema = toolSchema(c, ['Phone']);
      expect(schema.type, c.key).toBe('object');
      expect(schema, c.key).not.toHaveProperty('$schema');
      expect('on_device' in (schema.properties as object), c.key).toBe(c.runsOn === 'device');
    }
  });
});

describe('nearby conversations', () => {
  const names = ['Vasu', 'वासु'];
  it('notices its name in either script, and not inside another word', () => {
    expect(isAddressed('Hey vasu, what do you think?', names)).toBe(true);
    expect(isAddressed('वासु, क्या समय हुआ?', names)).toBe(true);
    expect(isAddressed('We met Vasudev yesterday', names)).toBe(false);
    expect(isAddressed('वासुदेव कल मिले', names)).toBe(false);
    expect(isAddressed('anything', [''])).toBe(false);
  });

  it('groups words by speaker, with or without spacing entries', () => {
    const w = (text: string, speaker_id: string | null, type = 'word') => ({ text, speaker_id, type });
    const expected = [{ speaker: 'speaker_0', text: 'Hi there' }, { speaker: 'speaker_1', text: 'Hello' }];
    expect(bySpeaker({ words: [w('Hi', 'speaker_0'), w('there', 'speaker_0'), w('Hello', 'speaker_1')] })).toEqual(expected);
    expect(
      bySpeaker({ words: [w('Hi', 'speaker_0'), w(' ', null, 'spacing'), w('there', 'speaker_0'), w(' ', null, 'spacing'), w('Hello', 'speaker_1')] }),
    ).toEqual(expected);
    expect(bySpeaker({ text: 'No words given' })).toEqual([{ speaker: null, text: 'No words given' }]);
  });

  it('reads a summary back out of the reply', () => {
    expect(parseSummary('SUMMARY:\nThey planned a trip.\nPOINTS:\n- Leave Friday\n2. Budget 5,000\n')).toEqual({
      summary: 'They planned a trip.',
      keyPoints: ['Leave Friday', 'Budget 5,000'],
    });
    expect(parseSummary('Just a sentence.')).toEqual({ summary: 'Just a sentence.', keyPoints: [] });
  });
});

describe('speaking', () => {
  const sink = () => {
    const log: string[] = [];
    return {
      log,
      speak: (i: number, t: string) => void log.push(`device ${i} ${t}`),
      audioBegin: (i: number) => void log.push(`begin ${i}`),
      audio: (i: number) => void log.push(`audio ${i}`),
      audioEnd: (i: number) => void log.push(`end ${i}`),
    };
  };
  async function* audio() {
    yield new Uint8Array(2);
  }

  it('keeps sentences in order when a later one is ready first', async () => {
    const out = sink();
    const voice = new VoiceOut(
      out,
      async (text) => {
        await new Promise((r) => setTimeout(r, text === 'one' ? 30 : 1));
        return audio();
      },
      new AbortController().signal,
      () => undefined,
    );
    ['one', 'two', 'three'].forEach((t) => voice.push(t));
    await voice.finished();
    expect(out.log).toEqual(['begin 0', 'audio 0', 'end 0', 'begin 1', 'audio 1', 'end 1', 'begin 2', 'audio 2', 'end 2']);
  });

  it('finishes in the device voice when the cloud voice fails, and says so once', async () => {
    const out = sink();
    let failures = 0;
    const voice = new VoiceOut(
      out,
      async (text) => {
        if (text !== 'one') throw new Error('no credit');
        return audio();
      },
      new AbortController().signal,
      () => failures++,
    );
    ['one', 'two', 'three'].forEach((t) => voice.push(t));
    await voice.finished();
    expect(out.log).toEqual(['begin 0', 'audio 0', 'end 0', 'device 1 two', 'device 2 three']);
    expect(failures).toBe(1);
  });

  it('knows what had been heard', () => {
    expect(heardText(['a.', 'b.', 'c.'], 1)).toBe('a. b.');
    expect(heardText(['a.'], -1)).toBe('');
  });
});
