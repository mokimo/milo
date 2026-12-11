#!/usr/bin/env node
/**
 * Duration-balanced shards. Playwright's --shard splits by test count, so one shard can get
 * all the slow files. This assigns whole test files to shards by their recorded duration
 * (longest first, each to the lightest shard) and prints the files for one shard.
 *
 * Usage: node nala/utils/balance-shards.mjs <project> <index>/<total>
 * Durations: nala/utils/test-durations.json, { project: { file: seconds } },
 * with files relative to nala/.
 * Files missing from it (new, or excluded by the project's testMatch) weigh 1s, so an excluded
 * file costs nothing and a new one runs until the durations are refreshed.
 */
/* eslint-disable no-console */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const nalaDir = fileURLToPath(new URL('..', import.meta.url));
const [project, shard] = process.argv.slice(2);
const [index, total] = (shard || '').split('/').map(Number);
if (!project || !index || !total || index > total) {
  console.error('usage: balance-shards.mjs <project> <index>/<total>');
  process.exit(1);
}

const listTests = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return listTests(path);
  return name.endsWith('.test.js') ? [relative(nalaDir, path)] : [];
});

const all = JSON.parse(readFileSync(join(nalaDir, 'utils/test-durations.json'), 'utf8'));
const known = all[project] || {};

const files = listTests(nalaDir)
  .map((file) => [file, known[file] ?? 1])
  .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

const shards = Array.from({ length: total }, () => ({ load: 0, files: [] }));
for (const [file, seconds] of files) {
  const lightest = shards.reduce((min, s) => (s.load < min.load ? s : min));
  lightest.load += seconds;
  lightest.files.push(`nala/${file}`);
}

console.error(`[balance-shards] ${project} ${shard}: ~${Math.round(shards[index - 1].load)}s of recorded test time`);
console.log(shards[index - 1].files.join(' '));
