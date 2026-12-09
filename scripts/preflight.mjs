#!/usr/bin/env node
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const [major, minor] = process.versions.node.split('.').map(Number);
const checks = [{ name: 'node-24.13+', passed: major === 24 && minor >= 13 },
  { name: 'pnpm-lockfile', passed: existsSync(join(root, 'pnpm-lock.yaml')) }];
for (const [workspace, name, version] of [
  ['packages/runtime-pi', '@earendil-works/pi-agent-core', '1.8.0'],
  ['packages/runtime-pi', '@earendil-works/pi-ai', '1.8.0'],
  ['packages/runtime-acp', '@agentclientprotocol/sdk', '2.13.2'],
  ['.', 'typescript', '5.9.3'],
]) {
  let actual;
  try {
    const manifest = JSON.parse(readFileSync(join(root, workspace, 'node_modules', name, 'package.json'), 'utf8'));
    actual = manifest.version;
  } catch { actual = null; }
  checks.push({ name, expected: version, actual, passed: actual === version });
}
const git = spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
const passed = checks.every(check => check.passed);
console.log(JSON.stringify({ schemaVersion: 1, kind: 'local-preflight', node: process.versions.node,
  platform: process.platform, checks, passed, gitAvailable: git.status === 0,
  liveConfigPresent: Object.fromEntries(['ASTERPORT_MAGPIE_BASE_URL', 'ASTERPORT_MAGPIE_API_KEY', 'ASTERPORT_MAGPIE_MODEL']
    .map(name => [name, Boolean(process.env[name])])),
  note: 'Presence checks only; no credentials or external model connections are read or tested.' }, null, 2));
if (!passed) process.exitCode = 1;
