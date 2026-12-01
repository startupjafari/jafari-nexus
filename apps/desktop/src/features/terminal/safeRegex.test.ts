import { describe, expect, it } from 'vitest';

import { regexProblem } from './safeRegex';

describe('regexProblem', () => {
  it('allows ordinary patterns', () => {
    for (const p of [
      'error|warn',
      '\\d{3}-\\d{4}',
      '^\\s*at ',
      'GET /api/\\w+',
      '(foo|bar) baz',
      '[a-z]+@[a-z.]+',
    ])
      expect(regexProblem(p), p).toBeNull();
  });
  it('rejects invalid and catastrophic ones', () => {
    for (const p of [
      '(a+)+$',
      '(\\w*)*x',
      '(x{2,})+',
      '(a|aa)*b',
      '(.)\\1',
      '(?=a)b',
      '[',
      'a'.repeat(201),
    ])
      expect(regexProblem(p), p).not.toBeNull();
  });
});
