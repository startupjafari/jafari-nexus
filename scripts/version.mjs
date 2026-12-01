#!/usr/bin/env node
// One version for the whole product (Phase 10, ADR-0016): the Cargo
// workspace, tauri.conf.json and every package.json must agree.
//
//   node scripts/version.mjs check          exit 1 if anything disagrees
//   node scripts/version.mjs set 1.2.3      write it everywhere (SemVer)
//   node scripts/version.mjs show           print the current version
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;

const CARGO = 'Cargo.toml';
const JSON_FILES = [
  'apps/desktop/src-tauri/tauri.conf.json',
  'apps/desktop/package.json',
  'packages/shared-types/package.json',
  'packages/design-system/package.json',
];

const read = (f) => readFileSync(join(root, f), 'utf8');

function cargoVersion(text) {
  const section = text.split('[workspace.package]')[1] ?? '';
  return section.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
}

function versions() {
  const out = { [CARGO]: cargoVersion(read(CARGO)) };
  for (const f of JSON_FILES) out[f] = JSON.parse(read(f)).version;
  return out;
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'show') {
  console.log(versions()[CARGO]);
} else if (cmd === 'check') {
  const v = versions();
  const want = v[CARGO];
  const bad = Object.entries(v).filter(([, x]) => x !== want || !SEMVER.test(x ?? ''));
  if (bad.length) {
    for (const [f, x] of bad) console.error(`version mismatch: ${f} = ${x} (Cargo.toml = ${want})`);
    process.exit(1);
  }
  console.log(`version ${want}: consistent in ${Object.keys(v).length} files`);
} else if (cmd === 'set' && arg) {
  if (!SEMVER.test(arg)) {
    console.error(`not a SemVer version: ${arg}`);
    process.exit(2);
  }
  const cargo = read(CARGO);
  const [head, rest] = cargo.split('[workspace.package]');
  writeFileSync(
    join(root, CARGO),
    `${head}[workspace.package]${rest.replace(/^version\s*=\s*"[^"]+"/m, `version = "${arg}"`)}`,
  );
  for (const f of JSON_FILES) {
    // Edit the text, not a re-serialisation: keep formatting and key order.
    const text = read(f);
    writeFileSync(join(root, f), text.replace(/("version"\s*:\s*)"[^"]+"/, `$1"${arg}"`));
  }
  console.log(`version set to ${arg}; run \`cargo update -w\` to refresh Cargo.lock`);
} else {
  console.error('usage: version.mjs check | show | set <x.y.z>');
  process.exit(2);
}
