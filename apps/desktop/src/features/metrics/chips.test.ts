import { describe, expect, it } from 'vitest';

import { chartSpec, CHIP_IDS, chipView, fitChips, normalizeChips } from './chips';
import { DASH, level, pct } from './format';
import type { HostInfo, Sample } from './parse';

const NBSP = ' ';

function sample(over: Partial<Sample> = {}): Sample {
  return {
    at: 1_000,
    cpu: 69.6,
    mem: 50.2,
    memUsed: 2 * 1024 ** 3,
    memTotal: 4 * 1024 ** 3,
    disk: 93,
    diskUsed: 37 * 1024 ** 3,
    diskSize: 40 * 1024 ** 3,
    load1: 3.7,
    load5: 2,
    load15: 1.5,
    rx: 1536,
    tx: null,
    uptime: 100 * 86400,
    ...over,
  };
}

const info = (over: Partial<HostInfo> = {}): HostInfo => ({
  os: 'Ubuntu 24.04.1 LTS',
  kernel: 'Linux 6.8.0',
  cpus: 4,
  shell: 'bash',
  updates: null,
  hostname: 'web',
  ...over,
});

describe('chipView: the one formatter of every metric', () => {
  it('percent chips: value, tone and tooltip agree', () => {
    const s = sample();
    for (const [id, raw] of [
      ['cpu', s.cpu],
      ['ram', s.mem],
      ['disk', s.disk],
    ] as const) {
      const v = chipView(id, s, info());
      expect(v.value).toBe(pct(raw));
      expect(v.tone).toBe(level(raw));
      // The tooltip starts with the same rounded number the chip shows.
      expect(v.tip.startsWith(v.value)).toBe(true);
    }
    expect(chipView('cpu', s, info()).tip).toBe(`70% · 4${NBSP}CPU`);
    expect(chipView('ram', s, info()).detail).toBe('2.0 ГБ из 4.0 ГБ');
    expect(chipView('disk', s, info(), '/').tip).toBe('93% · 37 ГБ из 40 ГБ на /');
  });

  it('no data: a dash and no colour, for every chip', () => {
    for (const id of CHIP_IDS) {
      const v = chipView(id, null, null);
      expect(v.tone).toBe('none');
      expect(v.tip).toBe(DASH);
      expect(v.detail).toBeNull();
      expect(v.value).toContain(DASH);
    }
  });

  it('Load is coloured against the CPU count, and only when it is known', () => {
    expect(chipView('load', sample(), info({ cpus: 4 })).tone).toBe('crit');
    expect(chipView('load', sample(), info({ cpus: 16 })).tone).toBe('ok');
    expect(chipView('load', sample(), info({ cpus: null })).tone).toBe('plain');
    expect(chipView('load', sample(), null).tip).toBe('3.70 / 2.00 / 1.50');
    expect(chipView('load', sample(), info()).tip).toBe(`3.70 / 2.00 / 1.50 · 4${NBSP}CPU`);
  });

  it('network and uptime', () => {
    const net = chipView('net', sample(), null);
    expect(net.value).toBe(`↓${NBSP}1.5 КБ/с ↑${NBSP}${DASH}`);
    expect(net.tone).toBe('plain');
    const up = chipView('uptime', sample(), null);
    expect(up.value).toBe('100 д 0 ч');
    expect(up.tone).toBe('warn');
    expect(chipView('uptime', sample({ uptime: 3600 }), null).tone).toBe('plain');
  });
});

describe('charts', () => {
  it('percent charts draw the 70/90 lines; Load scales them by the CPUs', () => {
    expect(chartSpec('cpu', [sample()], null)?.thresholds).toEqual([70, 90]);
    expect(chartSpec('load', [sample()], info({ cpus: 4 }))?.thresholds).toEqual([2.8, 3.6]);
    expect(chartSpec('load', [sample()], info({ cpus: null }))?.thresholds).toEqual([]);
    expect(chartSpec('uptime', [sample()], null)).toBeNull();
  });
});

describe('chip set', () => {
  it('keeps CPU and RAM, known ids, display order', () => {
    expect(normalizeChips(['uptime', 'bogus', 'disk'])).toEqual(['cpu', 'ram', 'disk', 'uptime']);
    expect(normalizeChips('cpu')).toBeNull();
  });

  it('fits chips from the start, never fewer than the pinned two', () => {
    expect(fitChips([50, 50, 50, 50], 4, 1000, 4)).toBe(4);
    expect(fitChips([50, 50, 50, 50], 4, 110, 4)).toBe(2);
    expect(fitChips([50, 50, 50, 50], 4, 10, 4)).toBe(2);
    // A hidden chip needs the slack to come back.
    expect(fitChips([50, 50, 50], 4, 158, 2)).toBe(2);
    expect(fitChips([50, 50, 50], 4, 158, 3)).toBe(3);
  });
});
