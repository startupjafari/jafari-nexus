/**
 * Host metrics from the output of the fixed probe commands
 * (`crates/jafari-core/src/hostprobe.rs`). Every section is optional: a host
 * without `/proc`, `df` or `ps` gives `null` for that number — the UI shows «—»,
 * nothing is logged.
 */

/** Cumulative byte counters of one network interface. */
export interface NetCounters {
  rx: number;
  tx: number;
}

/**
 * Two probes further apart than this are not compared: after a pause (window
 * hidden, another tab active, the session reconnected) the next CPU and
 * network values would be an average over minutes or hours, shown as «now».
 * The first probe after such a gap has no rate (null, «—»), like the first one.
 */
export const MAX_RATE_GAP_MS = 30_000;

/** Cumulative counters of one metrics probe; rates come from two of them. */
export interface RawSample {
  /** ms since epoch, when the output arrived. */
  at: number;
  load: [number, number, number] | null;
  /** Seconds since boot. */
  uptime: number | null;
  /** `/proc/stat` jiffies: busy + idle = total. */
  cpu: { idle: number; total: number } | null;
  /** Bytes. */
  mem: { total: number; available: number } | null;
  /** Root file system, bytes; `pct` is df's own Capacity. */
  disk: { size: number; used: number; avail: number; pct: number; mount: string } | null;
  /**
   * Bytes received / sent, summed over `ifaces`: every interface but loopback
   * and container/VM plumbing (`veth*`, `docker0`, `br-*`, `virbr*`…), whose
   * traffic is counted again on the real interface.
   */
  net: { rx: number; tx: number; ifaces: Record<string, NetCounters> } | null;
}

/** One point of the 15-minute history: what the chips show. */
export interface Sample {
  /** When the probe's output arrived (ms since epoch): the age of every value below. */
  at: number;
  /** Percent of CPU time busy since the previous probe. */
  cpu: number | null;
  /** Percent of memory in use (total − available). */
  mem: number | null;
  memUsed: number | null;
  memTotal: number | null;
  disk: number | null;
  diskUsed: number | null;
  diskSize: number | null;
  load1: number | null;
  load5: number | null;
  load15: number | null;
  /** Bytes per second since the previous probe. */
  rx: number | null;
  tx: number | null;
  uptime: number | null;
}

/** What `info` tells once per connection. */
export interface HostInfo {
  /** `PRETTY_NAME` of /etc/os-release, e.g. «Ubuntu 24.04.1 LTS». */
  os: string | null;
  kernel: string | null;
  /** CPUs online (`nproc`): Load 1m is judged against it. */
  cpus: number | null;
  /** Login shell, base name («bash»). */
  shell: string | null;
  /** Pending package updates (Debian/Ubuntu update-notifier), when known. */
  updates: { total: number; security: number } | null;
  hostname: string | null;
}

/** One line of `ps aux --sort=-%cpu`. */
export interface ProcessRow {
  user: string;
  pid: number;
  cpu: number;
  mem: number;
  command: string;
}

/** `@marker` sections of a probe's output, in order. */
export function sections(output: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const line of output.split(/\r?\n/)) {
    const m = /^@([a-z]+)\s*$/.exec(line);
    if (m) {
      current = [];
      out.set(m[1]!, current);
    } else if (current && line.trim() !== '') {
      current.push(line);
    }
  }
  return out;
}

/** A number, or null: an empty or blank field is missing data, never 0. */
const num = (s: string | undefined): number | null => {
  if (s === undefined || s.trim() === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

function parseLoad(lines: string[] | undefined): RawSample['load'] {
  const f = lines?.[0]?.trim().split(/\s+/) ?? [];
  const [a, b, c] = [num(f[0]), num(f[1]), num(f[2])];
  return a !== null && b !== null && c !== null ? [a, b, c] : null;
}

function parseCpu(lines: string[] | undefined): RawSample['cpu'] {
  const f = lines?.[0]?.trim().split(/\s+/) ?? [];
  if (f[0] !== 'cpu') return null;
  // user nice system idle [iowait irq softirq steal] — older kernels print
  // fewer columns; guest and guest_nice are already inside user and nice.
  const v = f.slice(1, 9).map((x) => num(x));
  if (v.length < 4 || v.slice(0, 4).some((x) => x === null)) return null;
  const n = v.map((x) => x ?? 0);
  const total = n.reduce((a, b) => a + b, 0);
  const idle = n[3]! + (n[4] ?? 0);
  return total > 0 ? { idle, total } : null;
}

function parseMem(lines: string[] | undefined): RawSample['mem'] {
  const kb: Record<string, number> = {};
  for (const line of lines ?? []) {
    const m = /^(MemTotal|MemFree|MemAvailable|Buffers|Cached):\s+(\d+)/.exec(line);
    if (m) kb[m[1]!] = Number(m[2]) * 1024;
  }
  const total = kb.MemTotal;
  if (!total) return null;
  // MemAvailable (Linux ≥ 3.14) is what programs can still get without
  // swapping. MemFree alone ignores the page cache and shows every healthy
  // host as full; older kernels get the classic free + buffers + cache.
  const available =
    kb.MemAvailable ??
    (kb.MemFree !== undefined ? kb.MemFree + (kb.Buffers ?? 0) + (kb.Cached ?? 0) : undefined);
  return available === undefined ? null : { total, available: Math.min(available, total) };
}

function parseDisk(lines: string[] | undefined): RawSample['disk'] {
  // `df -Pk`: Filesystem 1024-blocks Used Available Capacity Mounted (`-k`
  // pins the unit: plain `-P` prints 512-byte blocks under POSIXLY_CORRECT).
  // Counted from the end: a file system name may hold spaces.
  const f = lines?.[lines.length - 1]?.trim().split(/\s+/) ?? [];
  if (f.length < 6) return null;
  const mount = f[f.length - 1]!;
  const pct = num(f[f.length - 2]?.replace('%', ''));
  const avail = num(f[f.length - 3]);
  const used = num(f[f.length - 4]);
  const size = num(f[f.length - 5]);
  if (pct === null || avail === null || used === null || size === null) return null;
  return { size: size * 1024, used: used * 1024, avail: avail * 1024, pct, mount };
}

/**
 * Interfaces whose traffic also crosses a real one: container veth pairs and
 * bridges, libvirt/LXC/Kubernetes plumbing. Summing them would count a
 * container's download twice (veth, then eth0).
 */
const VIRTUAL_IFACE =
  /^(veth|docker\d|br-|virbr|vnet|cni|flannel|cali|vxlan|kube-|lxcbr|lxc|podman|tunl0$)/;

/** Whether `/proc/net/dev` interface `name` counts towards the host's traffic. */
export function countsTowardsTraffic(name: string): boolean {
  return name !== 'lo' && !VIRTUAL_IFACE.test(name);
}

function parseNet(lines: string[] | undefined): RawSample['net'] {
  let rx = 0;
  let tx = 0;
  const ifaces: Record<string, NetCounters> = {};
  let seen = false;
  for (const line of lines ?? []) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const name = line.slice(0, colon).trim();
    if (!name || name.includes('|') || !countsTowardsTraffic(name)) continue;
    const f = line
      .slice(colon + 1)
      .trim()
      .split(/\s+/);
    const r = num(f[0]);
    const t = num(f[8]);
    if (r === null || t === null) continue;
    ifaces[name] = { rx: r, tx: t };
    rx += r;
    tx += t;
    seen = true;
  }
  return seen ? { rx, tx, ifaces } : null;
}

/** The counters in one `metrics` probe's output. */
export function parseMetrics(output: string, at: number): RawSample {
  const s = sections(output);
  const up = num(s.get('uptime')?.[0]?.trim().split(/\s+/)[0]);
  return {
    at,
    load: parseLoad(s.get('load')),
    uptime: up,
    cpu: parseCpu(s.get('cpu')),
    mem: parseMem(s.get('mem')),
    disk: parseDisk(s.get('disk')),
    net: parseNet(s.get('net')),
  };
}

const clampPct = (n: number) => Math.min(100, Math.max(0, n));

/**
 * Whether rates may be computed from `prev` to `cur`: the previous probe is
 * recent (`MAX_RATE_GAP_MS`) and the host has not rebooted in between (every
 * counter restarted at zero).
 */
export function comparable(cur: RawSample, prev: RawSample | null): prev is RawSample {
  if (!prev) return false;
  const dt = cur.at - prev.at;
  if (!(dt > 0) || dt > MAX_RATE_GAP_MS) return false;
  return !(cur.uptime !== null && prev.uptime !== null && cur.uptime < prev.uptime);
}

/**
 * Bytes per second over interfaces present in both probes. A counter that went
 * backwards — the interface was re-created, or a 32-bit counter wrapped (the
 * two look the same) — makes this point unknown rather than a fake spike; an
 * interface that just appeared has no baseline and waits for the next probe.
 */
function netRates(cur: RawSample, prev: RawSample, dt: number): NetCounters | null {
  if (!cur.net || !prev.net) return null;
  let rx = 0;
  let tx = 0;
  let shared = 0;
  for (const [name, c] of Object.entries(cur.net.ifaces)) {
    const p = prev.net.ifaces[name];
    if (!p) continue;
    if (c.rx < p.rx || c.tx < p.tx) return null;
    rx += c.rx - p.rx;
    tx += c.tx - p.tx;
    shared += 1;
  }
  return shared > 0 ? { rx: rx / dt, tx: tx / dt } : null;
}

/** The chip values of `cur`; CPU and network rates need the previous probe. */
export function toSample(cur: RawSample, prev: RawSample | null): Sample {
  let cpu: number | null = null;
  let rx: number | null = null;
  let tx: number | null = null;
  if (comparable(cur, prev)) {
    if (cur.cpu && prev.cpu) {
      const total = cur.cpu.total - prev.cpu.total;
      const idle = cur.cpu.idle - prev.cpu.idle;
      // Some kernels let iowait step back a little: no point beats a fake 100 %.
      if (total > 0 && idle >= 0 && idle <= total) cpu = clampPct(((total - idle) / total) * 100);
    }
    const rates = netRates(cur, prev, (cur.at - prev.at) / 1000);
    rx = rates?.rx ?? null;
    tx = rates?.tx ?? null;
  }
  const memUsed = cur.mem ? cur.mem.total - cur.mem.available : null;
  return {
    at: cur.at,
    cpu,
    mem: cur.mem && memUsed !== null ? clampPct((memUsed / cur.mem.total) * 100) : null,
    memUsed,
    memTotal: cur.mem?.total ?? null,
    disk: cur.disk ? clampPct(cur.disk.pct) : null,
    diskUsed: cur.disk?.used ?? null,
    diskSize: cur.disk?.size ?? null,
    load1: cur.load?.[0] ?? null,
    load5: cur.load?.[1] ?? null,
    load15: cur.load?.[2] ?? null,
    rx,
    tx,
    uptime: cur.uptime,
  };
}

/**
 * Pending updates from update-notifier's text: «12 updates can be applied
 * immediately. 5 of these updates are standard security updates.» (older:
 * «12 packages can be updated. 5 updates are security updates.»). Lines about
 * Ubuntu Pro / ESM («7 additional security updates can be applied with ESM
 * Apps») are not installable without a subscription and are not counted.
 */
function parseUpdates(lines: string[] | undefined): HostInfo['updates'] {
  if (!lines?.length) return null;
  let total: number | null = null;
  let security: number | null = null;
  for (const line of lines) {
    if (/\b(esm|additional)\b/i.test(line)) continue;
    const n = num(/(\d+)/.exec(line)?.[1]);
    if (n === null) continue;
    if (/security/i.test(line)) security ??= n;
    else if (total === null && /(update|package)/i.test(line)) total = n;
  }
  return total === null ? null : { total, security: Math.min(security ?? 0, total) };
}

/** What one `info` probe tells. */
export function parseInfo(output: string): HostInfo {
  const s = sections(output);
  let os: string | null = null;
  for (const line of s.get('os') ?? []) {
    const m = /^(PRETTY_NAME|NAME)=(.*)$/.exec(line.trim());
    if (!m) continue;
    const value = m[2]!.replace(/^["']|["']$/g, '');
    if (m[1] === 'PRETTY_NAME' || os === null) os = value || os;
  }
  const shell = s.get('shell')?.[0]?.trim() || null;
  const cpus = num(s.get('cpus')?.[0]?.trim());
  return {
    os,
    kernel: s.get('kernel')?.[0]?.trim() || null,
    cpus: cpus && cpus > 0 ? cpus : null,
    shell: shell ? (shell.split('/').pop() ?? shell) : null,
    updates: parseUpdates(s.get('updates')),
    hostname: s.get('host')?.[0]?.trim() || null,
  };
}

/** The busiest processes (`ps aux --sort=-%cpu | head -6`), header dropped. */
export function parseTop(output: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of output.split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 11 || f[0] === 'USER') continue;
    const pid = num(f[1]);
    const cpu = num(f[2]);
    const mem = num(f[3]);
    if (pid === null || cpu === null || mem === null) continue;
    rows.push({ user: f[0]!, pid, cpu, mem, command: f.slice(10).join(' ') });
  }
  return rows.slice(0, 5);
}
