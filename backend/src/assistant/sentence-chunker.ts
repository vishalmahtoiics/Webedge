/**
 * Cuts a stream of text into pieces worth speaking.
 *
 * Speech starts when the first sentence is complete rather than when the reply
 * is, which is most of the difference between an answer and a wait. Cutting too
 * eagerly costs more than it saves: a voice given "Dr." on its own reads it as
 * a finished sentence. So a piece ends at sentence punctuation followed by a
 * space, once it is long enough to sound like speech.
 */
const MIN_CHARS = 12;
/** A reply with no punctuation still has to be spoken before it is finished. */
const MAX_CHARS = 260;
// Includes the danda, so Hindi is cut into sentences as well.
const BOUNDARY = /[.!?…।]+["'”’)]*\s+|\n+/g;
const ABBREVIATION = /(?:^|\s)(?:Mr|Mrs|Ms|Dr|St|No|vs|etc|e\.g|i\.e|Rs)\.\s+$/i;

export class SentenceChunker {
  private buffer = '';

  push(delta: string): string[] {
    this.buffer += delta;
    const out: string[] = [];
    let start = 0;

    BOUNDARY.lastIndex = 0;
    for (let match = BOUNDARY.exec(this.buffer); match; match = BOUNDARY.exec(this.buffer)) {
      const end = match.index + match[0].length;
      const piece = this.buffer.slice(start, end);
      if (piece.trim().length < MIN_CHARS || ABBREVIATION.test(piece)) continue;
      out.push(piece.trim());
      start = end;
    }

    this.buffer = this.buffer.slice(start);
    while (this.buffer.length > MAX_CHARS) {
      const comma = this.buffer.lastIndexOf(', ', MAX_CHARS);
      const space = this.buffer.lastIndexOf(' ', MAX_CHARS);
      const cut = comma > MIN_CHARS ? comma + 1 : space > MIN_CHARS ? space : MAX_CHARS;
      out.push(this.buffer.slice(0, cut).trim());
      this.buffer = this.buffer.slice(cut);
    }
    return out;
  }

  flush(): string[] {
    const rest = this.buffer.trim();
    this.buffer = '';
    return rest ? [rest] : [];
  }
}

/** Markup a voice would read aloud. The text shown on screen keeps it. */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'the link')
    .replace(/[*_`#>|~]+/g, '')
    .replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}
