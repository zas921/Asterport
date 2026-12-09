#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { dirname, join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpRuntimeAdapter } from '../packages/runtime-acp/src/index.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);

async function main() {
  const fixtureMode = args.length === 1 && args[0] === '--fixture';
  const externalMode = args[0] === '--config' && typeof args[1] === 'string' && isAbsolute(args[1]) &&
    (args.length === 2 || args.length === 3 && args[2] === '--execute');
  if (!fixtureMode && !externalMode) throw new Error('Usage: node scripts/probe-acp.mjs --fixture | --config ABSOLUTE_JSON_PATH [--execute]');
  let config;
  let input = 'Reply with a brief text acknowledgment. Do not invoke tools.';
  if (fixtureMode) config = { command: process.execPath, args: [join(root, 'packages/runtime-acp/fixtures/agent.mjs')],
    cwd: root, timeoutMs: 5000, sideEffectFreeFixture: true };
  else {
    const source = JSON.parse(await readFile(args[1], 'utf8'));
    if (Object.keys(source).some(key => !['command', 'args', 'cwd', 'env', 'timeoutMs', 'prompt'].includes(key))) {
      throw new Error('Unsupported configuration key.');
    }
    config = { command: source.command, args: source.args, cwd: source.cwd, env: source.env,
      timeoutMs: source.timeoutMs, sideEffectFreeFixture: false };
    if (source.prompt !== undefined) {
      if (typeof source.prompt !== 'string') throw new Error('prompt must be text.');
      input = source.prompt;
    }
  }
  const runtime = new AcpRuntimeAdapter(config);
  if (externalMode && args[2] !== '--execute') {
    console.log(JSON.stringify({ mode: 'external-dry-run', configValid: true, processStarted: false,
      note: 'Review the executable and its own profile/auth behavior before adding --execute.' }, null, 2));
    return;
  }
  const handle = await runtime.start({ taskId: 'acp-probe', runId: 'acp-probe-run', idempotencyKey: 'acp-probe-once',
    botVersionRef: 'probe:deny-permissions', input, inputSchemaRef: 'schema:text', outputSchemaRef: 'schema:text',
    executionGrantRef: 'probe:explicit-local-process', budgetRef: 'probe:deadline' });
  const eventCounts = {};
  for await (const event of runtime.events(handle)) eventCounts[event.kind] = (eventCounts[event.kind] ?? 0) + 1;
  const final = await runtime.settle(handle);
  const report = { schemaVersion: 1, kind: fixtureMode ? 'protocol-fixture' : 'external-agent-probe',
    sdkVersion: '2.13.2', protocol: 'ACP v1 stdio', state: final.state, stopConfirmed: final.stopConfirmed,
    errorCode: final.error?.code ?? null, eventCounts, diagnostics: runtime.diagnostics(handle),
    evidenceLimit: fixtureMode ? 'Synthetic subprocess wire test; not real Agent or model compatibility.'
      : 'External process probe only; model route, sandbox, task acceptance and durable recovery not verified.' };
  console.log(JSON.stringify(report, null, 2));
  if (final.state !== 'completed') process.exitCode = 1;
}

main().catch(() => {
  // Config or peer errors can contain credentials, local paths and prompt material.
  console.error(JSON.stringify({ state: 'failed', errorCode: 'ACP_PROBE_FAILED',
    usage: 'node scripts/probe-acp.mjs --fixture | --config ABSOLUTE_JSON_PATH [--execute]' }));
  process.exitCode = 1;
});
