import { describe, expect, it } from 'vitest';

import { installFakeCore } from '../../test/fakeCore';
import { measureLatency, percentile, summarize } from './measure';

describe('latency statistics', () => {
  it('computes nearest-rank percentiles', () => {
    const sorted = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(sorted, 50)).toBe(50);
    expect(percentile(sorted, 95)).toBe(95);
    expect(percentile([], 95)).toBe(0);
  });

  it('summarises samples', () => {
    expect(summarize([3, 1, 2])).toEqual({ samples: 3, avgMs: 2, p50Ms: 2, p95Ms: 3, maxMs: 3 });
  });

  it('measures real round trips through invoke', async () => {
    const core = installFakeCore();
    let t = 0;
    const stats = await measureLatency(5, () => (t += 0.5));
    expect(stats.samples).toBe(5);
    expect(core.calls.filter((c) => c.cmd === 'ipc_ping')).toHaveLength(5);
  });
});
