import type { BenchReport } from '@jafari-terminal/shared-types';

import { api } from '../../ipc/api';

export interface LatencyStats {
  samples: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)]!;
}

export function summarize(samples: number[]): LatencyStats {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    samples: sorted.length,
    avgMs: sorted.length ? sum / sorted.length : 0,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: sorted.at(-1) ?? 0,
  };
}

/** Sequential command round trips (UI → core → UI). */
export async function measureLatency(count: number, now = () => performance.now()) {
  const samples: number[] = [];
  for (let i = 0; i < count; i++) {
    const t = now();
    const echoed = await api.ipcPing(i);
    if (echoed !== i) throw new Error(`ping ${i} echoed ${echoed}`);
    samples.push(now() - t);
  }
  return summarize(samples);
}

/**
 * Streams `totalBytes` through a Channel. Each frame is "processed" (bytes
 * counted) and acknowledged, exactly like terminal output will be.
 */
export async function measureThroughput(
  totalBytes: number,
  frameBytes: number,
): Promise<BenchReport & { receivedBytes: number }> {
  const streamId = `bench-${crypto.randomUUID()}`;
  let received = 0;
  const report = await api.ipcBenchmark({ totalBytes, frameBytes }, streamId, (frame) => {
    received += frame.byteLength;
    void api.streamAck(streamId, frame.byteLength);
  });
  return { ...report, receivedBytes: received };
}
