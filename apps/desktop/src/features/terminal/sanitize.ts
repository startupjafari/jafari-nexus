const UNSAFE = new RegExp(
  '[' +
    [
      // C0 and C1 controls (and DEL).
      '\\u0000-\\u001f',
      '\\u007f-\\u009f',
      // Invisible characters: zero-width space, word joiner and invisible
      // operators, BOM. ZWNJ/ZWJ (U+200C/D) stay: Persian and Indic words and
      // emoji sequences (👩‍💻) need them.
      '\\u200b',
      '\\u2060-\\u2064',
      '\\ufeff',
      // Direction marks, embeddings, overrides and isolates (spoofing).
      '\\u061c',
      '\\u200e\\u200f',
      '\\u202a-\\u202e',
      '\\u2066-\\u2069',
      // Line and paragraph separators.
      '\\u2028\\u2029',
    ].join('') +
    ']',
  'g',
);

/** User-perceived characters, so a cut never splits an emoji or an accent. */
function graphemes(s: string): string[] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    return Array.from(seg.segment(s), (x) => x.segment);
  }
  return [...s];
}

/** Window titles come from the remote side (OSC 0/2): never trust them. */
export function sanitizeTitle(raw: string, max = 80): string {
  const clean = raw.replace(UNSAFE, '').trim();
  return graphemes(clean).slice(0, max).join('');
}

/** Text that would run commands when pasted: any line break (even a trailing one). */
export function isMultiline(text: string): boolean {
  return /[\r\n]/.test(text);
}

// eslint-disable-next-line no-control-regex -- matching control characters is the point
const PASTE_BRACKETS = /\x1b\[20[01]~/g;
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const PASTE_CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

/**
 * Text from the clipboard as the terminal may receive it. As xterm (the X11
 * one) does by default, only the formatting controls stay — tab and line
 * ends. The rest would act as keys: ESC starts sequences, and `ESC [201~`
 * would end bracketed paste early so the following lines run at once; ^O
 * (bash: run the line), ^C or ^U act without any visible line break, past
 * the multi-line paste question.
 */
export function sanitizePaste(text: string): string {
  return text.replace(PASTE_BRACKETS, '').replace(PASTE_CONTROLS, '');
}

/** The first lines of what will be pasted (after `sanitizePaste`), for the paste question. */
export function previewPaste(text: string, maxLines = 8): { lines: string[]; more: number } {
  const all = sanitizePaste(text).replace(/\r\n?/g, '\n').split('\n');
  return { lines: all.slice(0, maxLines), more: Math.max(0, all.length - maxLines) };
}
