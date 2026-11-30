import { describe, expect, it } from 'vitest';

import { isMultiline, previewPaste, sanitizeTitle } from './sanitize';

describe('sanitizeTitle', () => {
  it('strips control, zero-width and bidi characters', () => {
    expect(sanitizeTitle('user@host:~\x07')).toBe('user@host:~');
    expect(sanitizeTitle('safe‮txt.exe')).toBe('safetxt.exe');
    expect(sanitizeTitle('a​b\u009Bc')).toBe('abc');
  });

  it('limits length by characters', () => {
    expect([...sanitizeTitle('🚀'.repeat(200))]).toHaveLength(80);
  });
});

describe('paste guard', () => {
  it('treats any line break as multi-line (a trailing one runs the command)', () => {
    expect(isMultiline('ls -la')).toBe(false);
    expect(isMultiline('rm -rf /tmp/x\n')).toBe(true);
    expect(isMultiline('a\r\nb')).toBe(true);
  });

  it('previews the first lines', () => {
    const p = previewPaste(Array.from({ length: 12 }, (_, i) => `l${i}`).join('\n'));
    expect(p.lines).toHaveLength(8);
    expect(p.more).toBe(4);
  });
});
