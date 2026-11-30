const UNSAFE = new RegExp(
  '[' +
    [
      '\\u0000-\\u001f',
      '\\u007f-\\u009f',
      '\\u200b-\\u200f',
      '\\u202a-\\u202e',
      '\\u2066-\\u2069',
    ].join('') +
    ']',
  'g',
);

/** Window titles come from the remote side (OSC 0/2): never trust them. */
export function sanitizeTitle(raw: string, max = 80): string {
  // C0/C1 controls, zero-width and bidi overrides (spoofed titles).
  const clean = raw.replace(UNSAFE, '').trim();
  return [...clean].slice(0, max).join('');
}

/** Text that would run commands when pasted: any line break (even a trailing one). */
export function isMultiline(text: string): boolean {
  return /[\r\n]/.test(text);
}

export function previewPaste(text: string, maxLines = 8): { lines: string[]; more: number } {
  const all = text.replace(/\r\n?/g, '\n').split('\n');
  return { lines: all.slice(0, maxLines), more: Math.max(0, all.length - maxLines) };
}
