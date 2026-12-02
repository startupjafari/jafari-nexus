import { describe, expect, it } from 'vitest';

import {
  countsTowardsTraffic,
  MAX_RATE_GAP_MS,
  parseInfo,
  parseMetrics,
  parseTop,
  toSample,
} from './parse';

const NET_HEADER = [
  'Inter-|   Receive                                                |  Transmit',
  ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
];

function netLine(name: string, rx: number, tx: number) {
  return `${name.padStart(6)}: ${rx} 10 0 0 0 0 0 0 ${tx} 10 0 0 0 0 0 0`;
}

/** The output of `METRICS_COMMAND` (crates/jafari-core/src/hostprobe.rs). */
function metricsOutput(o: {
  cpu?: number[];
  uptime?: number;
  net?: [string, number, number][];
  mem?: string[];
}) {
  const cpu = o.cpu ?? [100, 0, 50, 800, 50, 0, 0, 0];
  return [
    '@load',
    '0.52 0.40 0.31 2/345 6789',
    '@uptime',
    `${o.uptime ?? 3600.5} 7000.1`,
    '@cpu',
    `cpu  ${cpu.join(' ')} 0 0`,
    '@mem',
    ...(o.mem ?? [
      'MemTotal:        8000000 kB',
      'MemFree:          500000 kB',
      'MemAvailable:    6000000 kB',
    ]),
    '@disk',
    '/dev/sda1         102400  51200     46080      53% /',
    '@net',
    ...NET_HEADER,
    ...(
      o.net ?? [
        ['lo', 999, 999],
        ['eth0', 5000, 3000],
      ]
    ).map(([n, rx, tx]) => netLine(n, rx, tx)),
    '',
  ].join('\n');
}

describe('parseMetrics', () => {
  it('reads every section with its units', () => {
    const raw = parseMetrics(metricsOutput({}), 1000);
    expect(raw.at).toBe(1000);
    expect(raw.load).toEqual([0.52, 0.4, 0.31]);
    expect(raw.uptime).toBe(3600.5);
    // user nice system idle iowait irq softirq steal; idle includes iowait.
    expect(raw.cpu).toEqual({ idle: 850, total: 1000 });
    // MemAvailable, not MemFree: the page cache is reclaimable.
    expect(raw.mem).toEqual({ total: 8000000 * 1024, available: 6000000 * 1024 });
    // df -Pk: 1024-byte blocks.
    expect(raw.disk).toEqual({
      size: 102400 * 1024,
      used: 51200 * 1024,
      avail: 46080 * 1024,
      pct: 53,
      mount: '/',
    });
    // Loopback is not traffic.
    expect(raw.net).toEqual({ rx: 5000, tx: 3000, ifaces: { eth0: { rx: 5000, tx: 3000 } } });
  });

  it('gives null, never 0, for a missing or empty section', () => {
    const raw = parseMetrics('@load\n@uptime\n@cpu\ncpu  \n@mem\n@disk\n@net\n', 1);
    expect(raw).toEqual({
      at: 1,
      load: null,
      uptime: null,
      cpu: null,
      mem: null,
      disk: null,
      net: null,
    });
    // No /proc at all (FreeBSD): no markers' content, no error.
    const bare = parseMetrics('', 1);
    expect([bare.load, bare.uptime, bare.cpu, bare.mem, bare.disk, bare.net]).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    // A section that went missing does not shift the others.
    const partial = parseMetrics('@load\n1 2 3 1/2 3\n@net\n' + NET_HEADER.join('\n'), 1);
    expect(partial.load).toEqual([1, 2, 3]);
    expect(partial.net).toBeNull();
    // df printed only its header (no data line): unknown, not 0.
    const header = parseMetrics(
      '@disk\nFilesystem 1024-blocks Used Available Capacity Mounted on',
      1,
    );
    expect(header.disk).toBeNull();
  });

  it('rejects a CPU line with non-numeric required fields', () => {
    const raw = parseMetrics('@cpu\ncpu  1 2 x 4 5 6 7 8\n', 1);
    expect(raw.cpu).toBeNull();
  });

  it('estimates available memory on kernels without MemAvailable', () => {
    const raw = parseMetrics(
      metricsOutput({
        mem: [
          'MemTotal:        4000000 kB',
          'MemFree:          500000 kB',
          'Buffers:          100000 kB',
          'Cached:          1400000 kB',
        ],
      }),
      1,
    );
    expect(raw.mem).toEqual({ total: 4000000 * 1024, available: 2000000 * 1024 });
    const noTotal = parseMetrics(metricsOutput({ mem: ['MemAvailable: 1 kB'] }), 1);
    expect(noTotal.mem).toBeNull();
  });

  it('counts real interfaces only (no loopback, containers or bridges)', () => {
    const raw = parseMetrics(
      metricsOutput({
        net: [
          ['lo', 1, 1],
          ['eth0', 100, 10],
          ['wlan0', 50, 5],
          ['docker0', 7, 7],
          ['veth1a2b3c', 7, 7],
          ['br-0123abcd', 7, 7],
          ['virbr0', 7, 7],
        ],
      }),
      1,
    );
    expect(raw.net?.rx).toBe(150);
    expect(raw.net?.tx).toBe(15);
    expect(Object.keys(raw.net!.ifaces).sort()).toEqual(['eth0', 'wlan0']);
    expect(countsTowardsTraffic('eth0')).toBe(true);
    expect(countsTowardsTraffic('ens3')).toBe(true);
    expect(countsTowardsTraffic('wg0')).toBe(true);
    expect(countsTowardsTraffic('lo')).toBe(false);
  });
});

describe('toSample', () => {
  const first = parseMetrics(
    metricsOutput({ cpu: [100, 0, 50, 800, 50, 0, 0, 0], net: [['eth0', 1000, 500]] }),
    10_000,
  );

  it('has no CPU or network rate on the first probe', () => {
    const s = toSample(first, null);
    expect(s.at).toBe(10_000);
    expect(s.cpu).toBeNull();
    expect(s.rx).toBeNull();
    expect(s.tx).toBeNull();
    // Gauges need no predecessor.
    expect(s.mem).toBeCloseTo(25);
    expect(s.memUsed).toBe(2000000 * 1024);
    expect(s.disk).toBe(53);
    expect(s.load1).toBe(0.52);
    expect(s.uptime).toBe(3600.5);
  });

  it('computes CPU and network from the difference of two probes', () => {
    // +100 busy, +300 idle over 4 s; eth0 +4000 / +2000 bytes.
    const second = parseMetrics(
      metricsOutput({
        cpu: [150, 0, 100, 1100, 50, 0, 0, 0],
        uptime: 3604.5,
        net: [['eth0', 5000, 2500]],
      }),
      14_000,
    );
    const s = toSample(second, first);
    expect(s.cpu).toBeCloseTo(25);
    expect(s.rx).toBe(1000);
    expect(s.tx).toBe(500);
  });

  it('does not average over a pause', () => {
    const late = parseMetrics(
      metricsOutput({ cpu: [150, 0, 100, 1100, 50, 0, 0, 0], net: [['eth0', 5000, 2500]] }),
      10_000 + MAX_RATE_GAP_MS + 1,
    );
    const s = toSample(late, first);
    expect(s.cpu).toBeNull();
    expect(s.rx).toBeNull();
  });

  it('skips the point after a reboot (uptime went back)', () => {
    const rebooted = parseMetrics(
      metricsOutput({ cpu: [900, 0, 900, 9000, 0, 0, 0, 0], uptime: 2, net: [['eth0', 9e6, 9e6]] }),
      14_000,
    );
    const s = toSample(rebooted, first);
    expect(s.cpu).toBeNull();
    expect(s.rx).toBeNull();
  });

  it('treats a counter that went backwards as unknown, not as a spike', () => {
    const reset = parseMetrics(metricsOutput({ net: [['eth0', 10, 10]], uptime: 3604 }), 14_000);
    const s = toSample(reset, first);
    expect(s.rx).toBeNull();
    expect(s.tx).toBeNull();
  });

  it('ignores an interface that appeared since the previous probe', () => {
    const more = parseMetrics(
      metricsOutput({
        net: [
          ['eth0', 2000, 1000],
          ['eth1', 9e9, 9e9],
        ],
        uptime: 3604,
      }),
      14_000,
    );
    const s = toSample(more, first);
    expect(s.rx).toBe(250);
    expect(s.tx).toBe(125);
  });

  it('skips a point where idle time stepped back (iowait jitter)', () => {
    const jitter = parseMetrics(
      metricsOutput({ cpu: [200, 0, 50, 800, 40, 0, 0, 0], uptime: 3604 }),
      14_000,
    );
    expect(toSample(jitter, first).cpu).toBeNull();
  });
});

describe('parseInfo', () => {
  it('reads the OS, kernel, CPUs, shell and host name', () => {
    const info = parseInfo(
      [
        '@os',
        'NAME="Ubuntu"',
        'PRETTY_NAME="Ubuntu 24.04.1 LTS"',
        '@kernel',
        'Linux 6.8.0-45-generic',
        '@cpus',
        '4',
        '@shell',
        '/usr/bin/zsh',
        '@updates',
        '@host',
        'web-1',
      ].join('\n'),
    );
    expect(info).toEqual({
      os: 'Ubuntu 24.04.1 LTS',
      kernel: 'Linux 6.8.0-45-generic',
      cpus: 4,
      shell: 'zsh',
      updates: null,
      hostname: 'web-1',
    });
  });

  it('gives null for what the host did not print', () => {
    expect(parseInfo('@os\n@kernel\n@cpus\n@shell\n\n@updates\n@host\n')).toEqual({
      os: null,
      kernel: null,
      cpus: null,
      shell: null,
      updates: null,
      hostname: null,
    });
    expect(parseInfo('@cpus\n0\n').cpus).toBeNull();
  });

  it('counts installable updates, not Ubuntu Pro (ESM) ones', () => {
    const modern = parseInfo(
      [
        '@updates',
        '12 updates can be applied immediately.',
        '5 of these updates are standard security updates.',
        'To see these additional updates run: apt list --upgradable',
        '7 additional security updates can be applied with ESM Apps.',
        'Learn more about enabling ESM Apps service at https://ubuntu.com/esm',
      ].join('\n'),
    );
    expect(modern.updates).toEqual({ total: 12, security: 5 });
    const legacy = parseInfo(
      '@updates\n3 packages can be updated.\n1 update is a security update.\n',
    );
    expect(legacy.updates).toEqual({ total: 3, security: 1 });
    const none = parseInfo('@updates\n0 updates can be applied immediately.\n');
    expect(none.updates).toEqual({ total: 0, security: 0 });
  });
});

describe('parseTop', () => {
  it('reads up to five processes and drops the header', () => {
    const out = [
      'USER         PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND',
      'root           1 12.5  0.3 168000 12000 ?        Ss   Nov30   1:02 /sbin/init splash',
      'www-data     812  3.0  1.2 300000 50000 ?        S    Nov30   0:10 nginx: worker process',
    ].join('\n');
    expect(parseTop(out)).toEqual([
      { user: 'root', pid: 1, cpu: 12.5, mem: 0.3, command: '/sbin/init splash' },
      { user: 'www-data', pid: 812, cpu: 3, mem: 1.2, command: 'nginx: worker process' },
    ]);
    // busybox `ps` (no --sort): nothing usable, an empty list.
    expect(parseTop('PID   USER     TIME  COMMAND\n    1 root      0:01 init')).toEqual([]);
  });
});
