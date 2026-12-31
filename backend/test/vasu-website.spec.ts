import { describe, expect, it } from 'vitest';
import { browserTask } from '../../frontend/lib/vasu/browser-tools';
import { isBargeIn, isEcho, isStop, spokenAnswer } from '../../frontend/lib/vasu/words';

/**
 * The microphone stays open while the assistant speaks. These decide whether
 * the words it hears are the person's, and whether they approve something.
 */
describe('hearing on the Vasu website', () => {
  const said = 'I can tell Ravi you will be late. Shall I send it?';

  it('never approves with the assistant’s own words', () => {
    expect(spokenAnswer('send it', said)).toBeNull();
    expect(spokenAnswer('Yes.', 'Say yes to send it.')).toBeNull();
  });

  it('takes a plain yes or no, in either language', () => {
    for (const yes of ['Yes.', 'haan ji', 'हाँ', 'Theek hai!']) expect(spokenAnswer(yes, said), yes).toBe(true);
    for (const no of ['No', "Don't", 'nahi', 'नहीं।', 'रहने दो']) expect(spokenAnswer(no, said), no).toBe(false);
  });

  it('does not find a yes inside a longer sentence', () => {
    for (const words of ['yes but change the time', 'okay who is Ravi', 'haan ruko ek minute']) expect(spokenAnswer(words, said), words).toBeNull();
  });

  it('is interrupted by the person and not by its echo', () => {
    expect(isEcho('tell ravi you will be', said)).toBe(true);
    expect(isBargeIn('tell ravi you will be', said)).toBe(false);
    expect(isBargeIn('actually make it tomorrow', said)).toBe(true);
    expect(isBargeIn('hmm', said)).toBe(false);
    expect(isBargeIn('ruko', said)).toBe(true);
    expect(isStop('रुको')).toBe(true);
  });
});

describe('what the Vasu website opens', () => {
  it('opens web addresses and searches for everything else', () => {
    expect(browserTask('web_search', { query: 'https://example.com/a' })?.url).toBe('https://example.com/a');
    for (const query of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'https://']) {
      expect(new URL(browserTask('web_search', { query })!.url).host, query).toBe('www.google.com');
    }
  });

  it('keeps a request inside its own search', () => {
    const url = new URL(browserTask('play_media', { query: 'a&b#c/../d', app_name: 'YouTube' })!.url);
    expect([url.host, url.pathname, url.searchParams.get('search_query')]).toEqual(['www.youtube.com', '/results', 'a&b#c/../d']);
  });

  it('leaves the rest to an Android device', () => {
    for (const name of ['send_message', 'call_contact', 'open_app', 'read_notifications']) expect(browserTask(name, {}), name).toBeNull();
  });
});
