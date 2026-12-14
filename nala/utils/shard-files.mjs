#!/usr/bin/env node
// Duration-balanced Nala shards. Playwright's --shard splits by test count, which puts the
// heavy block tests in the first shard and the quick MAS/MEP ones in the last (iter43:
// webkit 1/3 ran 184s, 2/3 84s). This lists the tests Playwright would run for the given
// arguments, weighs each file with nala/utils/nala-timings.json and assigns files to shards
// longest first. Prints the anchored file filters for shard i of n, one per line.
// Usage: node nala/utils/shard-files.mjs i/n [playwright test args...]
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

const [shardSpec, ...args] = process.argv.slice(2);
const [index, total] = (shardSpec || '').split('/').map(Number);
if (!(index >= 1 && total >= index)) {
  process.stderr.write(`shard-files: bad shard "${shardSpec}"\n`);
  process.exit(2);
}

const root = process.cwd();
const timingsPath = join(root, 'nala/utils/nala-timings.json');
const timings = existsSync(timingsPath) ? JSON.parse(readFileSync(timingsPath, 'utf8')) : {};
const DEFAULT_TEST_SECONDS = 6;

const listed = JSON.parse(execFileSync(
  'npx',
  ['playwright', 'test', '--config=./playwright.config.js', '--list', '--reporter=json', ...args],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] },
));

// file -> { browser -> test count }
const files = new Map();
const walk = (suite) => {
  (suite.specs || []).forEach((spec) => {
    const file = relative(root, join(listed.config.rootDir, spec.file));
    const counts = files.get(file) || {};
    spec.tests.forEach(({ projectName }) => {
      const browser = projectName.split('-').pop();
      counts[browser] = (counts[browser] || 0) + 1;
    });
    files.set(file, counts);
  });
  (suite.suites || []).forEach(walk);
};
(listed.suites || []).forEach(walk);

const weight = (file, counts) => Object.entries(counts).reduce((sum, [browser, n]) => {
  const known = timings[browser]?.[file];
  return sum + (known ?? n * DEFAULT_TEST_SECONDS);
}, 0);

const shards = Array.from({ length: total }, () => ({ load: 0, files: [] }));
[...files].map(([file, counts]) => [file, weight(file, counts)])
  .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  .forEach(([file, w]) => {
    const target = shards.reduce((min, s) => (s.load < min.load ? s : min));
    target.load += w;
    target.files.push(file);
  });

const mine = shards[index - 1];
process.stderr.write(`shard-files: ${index}/${total} ${mine.files.length} files, ~${Math.round(mine.load)}s of tests (${shards.map((s) => Math.round(s.load)).join('/')})\n`);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
mine.files.forEach((file) => process.stdout.write(`${escape(file)}$\n`));
