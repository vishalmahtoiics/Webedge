/**
 * Deciding what heard words mean, when the assistant may be hearing itself.
 *
 * The microphone stays open while it speaks, so that it can be interrupted.
 * Browsers cancel the echo of their own audio, but not reliably on a loud
 * speaker, and not at all for some system voices.
 */
const normalize = (text: string) => text.toLowerCase().replace(/['’]/g, '').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

const isHindi = (word: string) => /\p{Script=Devanagari}/u.test(word);
const CONSONANTS: Record<string, string> = {
  क: 'k', ख: 'k', ग: 'g', घ: 'g', ङ: 'n', च: 'c', छ: 'c', ज: 'j', झ: 'j', ञ: 'n', ट: 't', ठ: 't', ड: 'd', ढ: 'd', ण: 'n',
  त: 't', थ: 't', द: 'd', ध: 'd', न: 'n', प: 'p', फ: 'f', ब: 'b', भ: 'b', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v',
  श: 's', ष: 's', स: 's', ह: 'h', 'ं': 'n', 'ँ': 'n',
};

/**
 * A word's consonants, alike for "kaise" and "कैसे". Vasu's replies are written
 * in Devanagari, while a recognizer may write the same words in Latin letters.
 */
function sound(word: string): string {
  const latin = isHindi(word)
    ? [...word.normalize('NFD')].map((c) => CONSONANTS[c] ?? '').join('')
    : word.replace(/ph/g, 'f').replace(/w/g, 'v').replace(/z/g, 'j').replace(/q/g, 'k').replace(/x/g, 'ks').replace(/(?<=[a-z])h/g, (_, at: number) => (/[aeiou]/.test(word[at - 1]!) && /[aeiou]/.test(word[at + 1] ?? '') ? 'h' : '')).replace(/[aeiou]/g, '');
  return latin.replace(/(.)\1+/g, '$1') || 'a';
}

/** Most of what was heard is in what is being said. */
export function isEcho(heard: string, spoken: string): boolean {
  const words = normalize(heard);
  if (words.length === 0) return true;
  const said = new Set(normalize(spoken));
  const sounds = new Set([...said].map((w) => `${isHindi(w)} ${sound(w)}`));
  return words.filter((w) => said.has(w) || sounds.has(`${!isHindi(w)} ${sound(w)}`)).length / words.length >= 0.7;
}

/** How recognizers write "Vasu", in either script. */
const VASU = new Set(['vasu', 'vaasu', 'vasoo', 'vassu', 'vasuji', 'wasu', 'waasu', 'basu', 'baasu', 'वासु', 'वासू', 'वसु', 'वसू', 'बासु', 'बसु', 'वासुजी']);

/** What was said after the assistant's name, or null when it was not named. */
export function afterName(heard: string, name: string): string | null {
  const own = normalize(name).join(' ');
  const words = heard.trim().split(/\s+/);
  const at = words.findIndex((word) => {
    const said = normalize(word).join(' ');
    return said !== '' && (said === own || (VASU.has(own) && VASU.has(said)));
  });
  return at < 0 ? null : words.slice(at + 1).join(' ');
}

const STOP = new Set(['stop', 'wait', 'quiet', 'ruko', 'ruk jao', 'bas', 'chup', 'रुको', 'रुक जाओ', 'बस', 'चुप']);
const YES = new Set([
  'yes', 'yeah', 'yep', 'yes please', 'sure', 'ok', 'okay', 'approve', 'go ahead', 'send it', 'do it',
  'haan', 'haan ji', 'ha', 'ji haan', 'theek hai', 'thik hai', 'bhej do', 'kar do',
  'हाँ', 'हां', 'जी हाँ', 'जी हां', 'ठीक है', 'भेज दो', 'कर दो',
]);
const NO = new Set([
  'no', 'nope', 'no thanks', 'dont', 'dont send it', 'dont do it', 'cancel', 'stop',
  'nahi', 'nahin', 'mat karo', 'mat bhejo', 'rehne do', 'नहीं', 'मत करो', 'मत भेजो', 'रहने दो',
]);

export const isStop = (heard: string) => STOP.has(normalize(heard).join(' '));

/** Enough to cut the assistant off: a stop word, or two words that are not its own. */
export function isBargeIn(heard: string, spoken: string): boolean {
  if (isEcho(heard, spoken)) return false;
  return isStop(heard) || normalize(heard).length >= 2;
}

/**
 * An answer to "may I?", or null when the words are something else.
 *
 * Only a whole utterance counts, and a yes that the assistant itself just said
 * does not: "Shall I send it?" must never approve itself. A no needs no such
 * care, since a wrong one costs a repeat and a wrong yes sends a message.
 */
export function spokenAnswer(heard: string, spoken: string): boolean | null {
  const phrase = normalize(heard).join(' ');
  if (NO.has(phrase)) return false;
  return YES.has(phrase) && !isEcho(heard, spoken) ? true : null;
}
