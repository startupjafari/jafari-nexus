/**
 * Host metrics from the output of the fixed probe commands
 * (`crates/jafari-core/src/hostprobe.rs`). Every section is optional: a host
 * without `/proc`, `df` or `ps` gives `null` for that number — the UI shows «—»,
 * nothing is logged.
 */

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
  /** Bytes received / sent by every interface but `lo`. */
  net: { rx: number; tx: number } | null;
}

/** One point of the 15-minute history: what the chips show. */
export interface Sample {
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

const num = (s: string | undefined): number | null => {
  if (s === undefined) return null;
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
  // user nice system idle iowait irq softirq steal (guest is inside user).
  const v = f.slice(1, 9).map((x) => num(x) ?? 0);
  if (v.length < 4) return null;
  const total = v.reduce((a, b) => a + b, 0);
  const idle = (v[3] ?? 0) + (v[4] ?? 0);
  return total > 0 ? { idle, total } : null;
}

function parseMem(lines: string[] | undefined): RawSample['mem'] {
  let total: number | null = null;
  let available: number | null = null;
  for (const line of lines ?? []) {
    const m = /^(MemTotal|MemAvailable):\s+(\d+)/.exec(line);
    if (!m) continue;
    const kb = Number(m[2]) * 1024;
    if (m[1] === 'MemTotal') total = kb;
    else available = kb;
  }
  return total && available !== null ? { total, available } : null;
}

function parseDisk(lines: string[] | undefined): RawSample['disk'] {
  // `df -P`: Filesystem 1024-blocks Used Available Capacity Mounted — counted
  // from the end: a file system name may hold spaces.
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

function parseNet(lines: string[] | undefined): RawSample['net'] {
  let rx = 0;
  let tx = 0;
  let seen = false;
  for (const line of lines ?? []) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const name = line.slice(0, colon).trim();
    if (name === 'lo' || name.includes('|')) continue;
    const f = line
      .slice(colon + 1)
      .trim()
      .split(/\s+/);
    const r = num(f[0]);
    const t = num(f[8]);
    if (r === null || t === null) continue;
    rx += r;
    tx += t;
    seen = true;
  }
  return seen ? { rx, tx } : null;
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

/** The chip values of `cur`; CPU and network rates need the previous probe. */
export function toSample(cur: RawSample, prev: RawSample | null): Sample {
  let cpu: number | null = null;
  if (cur.cpu && prev?.cpu) {
    const total = cur.cpu.total - prev.cpu.total;
    const idle = cur.cpu.idle - prev.cpu.idle;
    if (total > 0) cpu = clampPct(((total - idle) / total) * 100);
  }
  let rx: number | null = null;
  let tx: number | null = null;
  const dt = prev ? (cur.at - prev.at) / 1000 : 0;
  // Counters that went backwards: an interface reset — skip one point.
  if (cur.net && prev?.net && dt > 0 && cur.net.rx >= prev.net.rx && cur.net.tx >= prev.net.tx) {
    rx = (cur.net.rx - prev.net.rx) / dt;
    tx = (cur.net.tx - prev.net.tx) / dt;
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

/** Pending updates from update-notifier's text («12 updates can be applied…»). */
function parseUpdates(lines: string[] | undefined): HostInfo['updates'] {
  if (!lines?.length) return null;
  let total: number | null = null;
  let security = 0;
  for (const line of lines) {
    const n = num(/(\d+)/.exec(line)?.[1]);
    if (n === null) continue;
    if (/security/i.test(line)) security = n;
    else if (total === null && /(update|package)/i.test(line)) total = n;
  }
  return total === null ? null : { total, security };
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
