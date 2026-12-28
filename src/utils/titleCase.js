// Title Case for everything typed in as a title: to-dos, time blocks,
// recurring items, folder names and the first line of a note.
//
// Only ever adds capitals, never strips them, so "NYC", "iPhone" and
// "McDonald's" come through as typed. The one exception is a small word in
// the middle ("The" → "the"), which is what makes it Title Case rather than
// capitalising every word. Running it twice gives the same result as once —
// the saved-data conversion relies on that.

// Bump when the rules below change, so saved data is converted again.
export const TITLE_CASE_VERSION = 1;

const SMALL_WORDS = new Set([
  'a', 'an', 'the',
  'and', 'but', 'or', 'nor',
  'as', 'at', 'by', 'for', 'in', 'of', 'on', 'to', 'vs', 'via', 'per',
]);

// Links, email addresses, file names and paths are left exactly as typed.
// So are passwords and codes: letters and digits run together ("k7x2-mq9p").
const LEAVE_ALONE = /[@/\\]|\.[a-z]|\p{L}\p{N}|\p{N}\p{L}/iu;

// After one of these the next word starts a new phrase, so it is capitalised
// even when it is a small word: "Trip: the Plan" → "Trip: The Plan".
const ENDS_PHRASE = /[:.!?]$|^[-–—]$/;

const capitalise = (word) =>
  // A word that already has a capital anywhere ("iPhone", "eBay") was typed
  // that way on purpose.
  /\p{Lu}/u.test(word)
    ? word
    // Each part of a hyphenated word: "follow-up" → "Follow-Up".
    : word.replace(/(^|-)(\p{Ll})/gu, (_, dash, ch) => dash + ch.toUpperCase());

export function toTitleCase(text) {
  if (!text) return text;
  const parts = text.split(/(\s+)/);
  const wordIdx = parts.map((p, i) => (p && !/^\s+$/.test(p) ? i : -1)).filter(i => i >= 0);
  const first = wordIdx[0];
  const last = wordIdx[wordIdx.length - 1];
  let prevEndsPhrase = false;

  for (const i of wordIdx) {
    const token = parts[i];
    // Leading/trailing punctuation such as quotes and brackets stays put.
    const [, lead, core, trail] = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u.exec(token);
    const startsPhrase = i === first || prevEndsPhrase;
    prevEndsPhrase = ENDS_PHRASE.test(token);
    if (!core || LEAVE_ALONE.test(core)) continue;

    const lower = core.toLowerCase();
    // A capital "A" on its own is usually a name ("Vitamin A", "Plan A").
    const isSmall = core !== 'A' && SMALL_WORDS.has(lower) && !startsPhrase && i !== last;
    let next;
    if (isSmall) {
      // "The" or "the" in the middle → "the"; an all-caps "OR" is left alone.
      next = core === lower || core === lower[0].toUpperCase() + lower.slice(1) ? lower : core;
    } else {
      next = capitalise(core);
    }
    parts[i] = lead + next + trail;
  }
  return parts.join('');
}

// A note has no separate title; its first line plays that part. Only that line
// is converted, and only when it is title-length — a single long dictated line
// is a paragraph, not a title. 100 is the cutoff noteToTask uses for a title.
const NOTE_TITLE_MAX = 100;

export function titleCaseNote(body) {
  if (!body) return body;
  const nl = body.indexOf('\n');
  const firstLine = nl === -1 ? body : body.slice(0, nl);
  if (firstLine.trim().length > NOTE_TITLE_MAX) return body;
  return toTitleCase(firstLine) + (nl === -1 ? '' : body.slice(nl));
}
