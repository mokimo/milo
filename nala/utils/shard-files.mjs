#!/usr/bin/env node
// Duration-balanced Nala shards. Playwright's --shard splits by test count, which puts the
// heavy block tests in the first shard and the quick MAS/MEP ones in the last (iter43:
// webkit 1/3 ran 184s, 2/3 84s). This lists the tests Playwright would run for the given
// arguments, weighs each file with nala/utils/nala-timings.json and assigns files to shards
// longest first. Each project (milo-live, mas, mep) is balanced on its own: they run under
// separate worker caps (6, 2, 2), so equal test-seconds per shard still left one shard
// waiting on its MAS/MEP files (iter47: firefox 145s vs 88s).
// Prints the anchored file filters for shard i of n, one per line.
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

// file -> { counts: { browser -> test count }, groups: { project group -> test count } }
const files = new Map();
const walk = (suite) => {
  (suite.specs || []).forEach((spec) => {
    const file = relative(root, join(listed.config.rootDir, spec.file));
    const entry = files.get(file) || { counts: {}, groups: {} };
    spec.tests.forEach(({ projectName }) => {
      const browser = projectName.split('-').pop();
      const group = projectName.slice(0, projectName.lastIndexOf('-'));
      entry.counts[browser] = (entry.counts[browser] || 0) + 1;
      entry.groups[group] = (entry.groups[group] || 0) + 1;
    });
    files.set(file, entry);
  });
  (suite.suites || []).forEach(walk);
};
(listed.suites || []).forEach(walk);

const weight = (file, counts) => Object.entries(counts).reduce((sum, [browser, n]) => {
  const known = timings[browser]?.[file];
  return sum + (known ?? n * DEFAULT_TEST_SECONDS);
}, 0);

const groupOf = ({ groups }) => Object.entries(groups).sort((a, b) => b[1] - a[1])[0][0];
const byGroup = new Map();
[...files].forEach(([file, entry]) => {
  const group = groupOf(entry);
  byGroup.set(group, [...(byGroup.get(group) || []), [file, weight(file, entry.counts)]]);
});

const shards = Array.from({ length: total }, () => ({ load: 0, files: [], groups: {} }));
[...byGroup].sort((a, b) => a[0].localeCompare(b[0])).forEach(([group, list]) => {
  list.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).forEach(([file, w]) => {
    const groupLoad = (s) => s.groups[group] || 0;
    const target = shards.reduce((min, s) => (groupLoad(s) < groupLoad(min)
      || (groupLoad(s) === groupLoad(min) && s.load < min.load) ? s : min));
    target.groups[group] = groupLoad(target) + w;
    target.load += w;
    target.files.push(file);
  });
});

const mine = shards[index - 1];
process.stderr.write(`shard-files: ${index}/${total} ${mine.files.length} files, ~${Math.round(mine.load)}s of tests (${shards.map((s) => Math.round(s.load)).join('/')}; ${Object.entries(mine.groups).map(([g, l]) => `${g} ${Math.round(l)}s`).join(', ')})\n`);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
mine.files.forEach((file) => process.stdout.write(`${escape(file)}$\n`));
