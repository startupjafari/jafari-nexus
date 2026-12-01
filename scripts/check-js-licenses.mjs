#!/usr/bin/env node
// Fails if a production JS dependency has a licence outside the ADR-0011 allowlist.
import { execFileSync } from 'node:child_process';

const ALLOWED = new Set([
  'MIT', 'MIT-0', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', 'CC0-1.0',
  'Unlicense', 'Zlib', 'BlueOak-1.0.0',
]);

/**
 * Narrow exceptions: a licence allowed only for named packages. SIL OFL 1.1 is
 * the standard licence of fonts; it permits bundling the font with software
 * (ADR-0011, Inter for the StudentHub design system).
 */
const ONLY_FOR = {
  'OFL-1.1': /^@fontsource(-variable)?\//,
};

/** "MIT OR Apache-2.0" passes if any alternative is allowed; "A AND B" needs all. */
export function allowed(expr) {
  const clean = expr.replace(/[()]/g, ' ').trim();
  if (/\bOR\b/.test(clean)) return clean.split(/\bOR\b/).some((p) => allowed(p));
  if (/\bAND\b/.test(clean)) return clean.split(/\bAND\b/).every((p) => allowed(p));
  return ALLOWED.has(clean.trim());
}

const raw = execFileSync('pnpm', ['-r', 'licenses', 'list', '--prod', '--json'], {
  encoding: 'utf8',
  shell: process.platform === 'win32',
});
const byLicense = JSON.parse(raw);
const bad = [];
let count = 0;
for (const [license, pkgs] of Object.entries(byLicense)) {
  for (const p of pkgs) {
    count++;
    if (!allowed(license) && !ONLY_FOR[license]?.test(p.name)) bad.push(`${p.name}@${(p.versions ?? [p.version]).join(',')}: ${license}`);
  }
}
if (bad.length) {
  console.error(`Disallowed licences (ADR-0011):\n  ${bad.join('\n  ')}`);
  process.exit(1);
}
console.log(`JS licences ok: ${count} production packages, all in the allowlist.`);
