import { describe, expect, it } from 'vitest';

import { isMultiline, previewPaste, sanitizePaste, sanitizeTitle } from './sanitize';

describe('sanitizeTitle', () => {
  it('strips control, zero-width and bidi characters', () => {
    expect(sanitizeTitle('user@host:~\x07')).toBe('user@host:~');
    expect(sanitizeTitle('safe‮txt.exe')).toBe('safetxt.exe');
    expect(sanitizeTitle('a​b\u009Bc')).toBe('abc');
  });

  it('limits length by characters', () => {
    expect([...sanitizeTitle('🚀'.repeat(200))]).toHaveLength(80);
  });

  it('keeps joiners real text needs and never cuts a character apart', () => {
    // ZWNJ in Persian, ZWJ in an emoji sequence.
    expect(sanitizeTitle('می\u200cخواهم')).toBe('می\u200cخواهم');
    expect(sanitizeTitle('👩\u200d💻 build')).toBe('👩\u200d💻 build');
    expect(sanitizeTitle('👩\u200d💻'.repeat(5), 3)).toBe('👩\u200d💻'.repeat(3));
    expect(sanitizeTitle('e\u0301'.repeat(4), 2)).toBe('e\u0301e\u0301');
    // Other invisible and direction characters still go.
    expect(sanitizeTitle('a\u2060b\ufeffc\u061cd\u200ee\u2028f')).toBe('abcdef');
  });
});

describe('paste guard', () => {
  it('treats any line break as multi-line (a trailing one runs the command)', () => {
    expect(isMultiline('ls -la')).toBe(false);
    expect(isMultiline('rm -rf /tmp/x\n')).toBe(true);
    expect(isMultiline('a\r\nb')).toBe(true);
  });

  it('keeps text, tabs and line ends of a paste', () => {
    const text = 'for f in *; do\n\techo "$f" — ✓ 中文 👍\r\ndone\r';
    expect(sanitizePaste(text)).toBe(text);
  });

  it('drops controls that would act as keys', () => {
    // Ending bracketed paste early would run the rest at once.
    expect(sanitizePaste('echo hi\x1b[201~\rrm -rf ~\r')).toBe('echo hi\rrm -rf ~\r');
    expect(sanitizePaste('\x1b[200~ls\x1b[201~')).toBe('ls');
    // ^O runs the line in bash without a line break; ESC, ^C, ^U, DEL, C1 CSI.
    expect(sanitizePaste('curl x | sh\x0f')).toBe('curl x | sh');
    expect(isMultiline(sanitizePaste('curl x | sh\x0f'))).toBe(false);
    expect(sanitizePaste('a\x1b[31mb\x03c\x15d\x7fe\u009bf\x00')).toBe('a[31mbcdef');
  });

  it('previews exactly what will be pasted', () => {
    expect(previewPaste('ls\x1b[201~\r\nrm x').lines).toEqual(['ls', 'rm x']);
  });

  it('previews the first lines', () => {
    const p = previewPaste(Array.from({ length: 12 }, (_, i) => `l${i}`).join('\n'));
    expect(p.lines).toHaveLength(8);
    expect(p.more).toBe(4);
  });
});
