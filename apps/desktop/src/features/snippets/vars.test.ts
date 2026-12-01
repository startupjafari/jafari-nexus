import { describe, expect, it } from 'vitest';

import { asPaste } from './run';
import { fillVars, matchesSnippet, parseVars } from './vars';

describe('snippet variables', () => {
  it('parses names and defaults once each', () => {
    expect(parseVars('journalctl -u {{unit}} -n {{lines:100}} {{ unit }}')).toEqual([
      { name: 'unit', default: '' },
      { name: 'lines', default: '100' },
    ]);
    expect(parseVars('echo {{путь:/var/log}}')).toEqual([{ name: 'путь', default: '/var/log' }]);
    expect(parseVars('echo ${HOME} {{}} {{bad name}}')).toEqual([]);
  });

  it('fills values, falling back to defaults', () => {
    expect(fillVars('tail -n {{lines:50}} {{file}}', { file: '/x.log' })).toBe('tail -n 50 /x.log');
    expect(fillVars('a {{x}} b {{x}}', { x: '1' })).toBe('a 1 b 1');
  });

  it('searches every field and #tags', () => {
    const s = { name: 'Диск', description: '', command: 'df -h', category: 'ops', tags: ['disk'] };
    expect(matchesSnippet(s, 'диск')).toBe(true);
    expect(matchesSnippet(s, '#disk df')).toBe(true);
    expect(matchesSnippet(s, 'nginx')).toBe(false);
  });
});

describe('asPaste', () => {
  it('turns newlines into CR and brackets when asked', () => {
    expect(asPaste('a\nb', false)).toBe('a\rb');
    expect(asPaste('a\nb', true)).toBe('\x1b[200~a\rb\x1b[201~');
    expect(asPaste('x\x1b[201~; rm -rf /', true)).toBe('\x1b[200~x; rm -rf /\x1b[201~');
  });
});
