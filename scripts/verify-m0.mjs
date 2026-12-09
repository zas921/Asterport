#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const tests = readdirSync(join(root, 'tests')).filter(file => file.endsWith('.test.mjs')).sort().map(file => `tests/${file}`);
const commands = [
  ['preflight', ['scripts/preflight.mjs']],
  ['typecheck', ['node_modules/typescript/bin/tsc', '--project', 'tsconfig.json']],
  ['tests', ['--test', '--test-reporter=tap', ...tests]],
  ['pi-http-fixture', ['scripts/probe-pi.mjs', '--fixture']],
  ['acp-subprocess-fixture', ['scripts/probe-acp.mjs', '--fixture']],
];
const results = [];
mkdirSync(join(root, '.local/verification'), { recursive: true });
for (const [name, args] of commands) {
  const started = Date.now();
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', windowsHide: true,
    timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
  const passed = result.status === 0 && !result.error;
  const stdout = result.stdout ?? '';
  const entry = { name, passed, exitCode: result.status, durationMs: Date.now() - started };
  if (name === 'tests') {
    for (const field of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
      entry[field] = Number(stdout.match(new RegExp(`^# ${field} (\\d+)$`, 'm'))?.[1] ?? 0);
    }
    if (entry.tests === 0 || entry.skipped > 0 || entry.cancelled > 0) entry.passed = false;
  } else if (name !== 'typecheck' && passed) {
    try { entry.report = JSON.parse(stdout); } catch { entry.passed = false; }
  }
  // Synthetic tests only; full diagnostics remain in ignored local files.
  writeFileSync(join(root, '.local/verification', `${name}.log`), stdout + (result.stderr ?? ''));
  results.push(entry);
  console.log(`${name}: ${entry.passed ? 'PASS' : 'FAIL'}`);
}
const report = { schemaVersion: 1, recordedAt: new Date().toISOString(), node: process.versions.node,
  platform: process.platform, lockfileSha256: createHash('sha256').update(readFileSync(join(root, 'pnpm-lock.yaml'))).digest('hex'),
  passed: results.every(result => result.passed), results,
  m0Complete: false, evidence: 'local-synthetic-only',
  pending: ['real Magpie models', 'real external Agent', 'durable workflows and restart', 'resource fencing and side-effect reconciliation'] };
mkdirSync(join(root, 'docs/m0/reports'), { recursive: true });
writeFileSync(join(root, 'docs/m0/reports/local-verification.json'), JSON.stringify(report, null, 2) + '\n');
if (!report.passed) process.exitCode = 1;
