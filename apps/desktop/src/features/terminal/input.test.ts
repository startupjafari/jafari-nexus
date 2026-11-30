import { describe, expect, it } from 'vitest';

import { InputQueue, MAX_CHUNK_CHARS, takeChunk } from './input';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe('InputQueue', () => {
  it('keeps order and has at most one write in flight', async () => {
    const sent: string[] = [];
    let inflight = 0;
    let maxInflight = 0;
    const gates: ReturnType<typeof deferred>[] = [];
    const q = new InputQueue(async (data) => {
      inflight++;
      maxInflight = Math.max(maxInflight, inflight);
      const g = deferred();
      gates.push(g);
      await g.promise;
      sent.push(data);
      inflight--;
    });
    q.push('l');
    q.push('s');
    q.push(' -la');
    q.push('\r');
    // First write ("l") is in flight; the rest coalesce into the next one.
    while (!q.idle) {
      await Promise.resolve();
      gates.shift()?.resolve();
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(sent).toEqual(['l', 's -la\r']);
    expect(maxInflight).toBe(1);
  });

  it('sends binary input separately', async () => {
    const sent: [string, boolean][] = [];
    const q = new InputQueue(async (d, b) => {
      sent.push([d, b]);
    });
    q.push('\x1b[M !!', true);
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([['\x1b[M !!', true]]);
  });

  it('reports errors and drops pending input', async () => {
    const errors: unknown[] = [];
    const q = new InputQueue(
      async () => {
        throw { code: 'not_found' };
      },
      (e) => errors.push(e),
    );
    q.push('x');
    await new Promise((r) => setTimeout(r, 0));
    expect(errors).toHaveLength(1);
    expect(q.idle).toBe(true);
  });
});

describe('takeChunk', () => {
  it('splits big pastes below the core limit without breaking surrogate pairs', () => {
    expect(takeChunk('abc')).toBe('abc');
    const big = 'a'.repeat(MAX_CHUNK_CHARS - 1) + '🚀' + 'b';
    const chunk = takeChunk(big);
    expect(chunk.length).toBe(MAX_CHUNK_CHARS - 1);
    expect(big.slice(chunk.length).startsWith('🚀')).toBe(true);
  });
});
