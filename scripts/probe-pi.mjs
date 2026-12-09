#!/usr/bin/env node
import { PiRuntimeAdapter } from '../packages/runtime-pi/src/adapter.mjs';

async function main() {
  const args = process.argv.slice(2);
  const mode = args.length === 1 ? args[0] : '';
  if (!['--fixture', '--check-live-config', '--live'].includes(mode)) throw new Error('mode required');
  const config = { baseUrl: process.env.ASTERPORT_MAGPIE_BASE_URL,
    apiKey: process.env.ASTERPORT_MAGPIE_API_KEY, modelId: process.env.ASTERPORT_MAGPIE_MODEL };
  if (mode === '--check-live-config') {
    const missing = Object.entries(config).filter(([, value]) => !value).map(([key]) => key);
    console.log(JSON.stringify({ mode: 'live-config-check', configured: missing.length === 0, missing,
      connectionAttempted: false, note: 'No values are printed; configuration presence is not compatibility evidence.' }, null, 2));
    if (missing.length) process.exitCode = 2;
    return;
  }
  const fixtureMode = mode === '--fixture';
  if (!fixtureMode && Object.values(config).some(value => !value)) throw new Error('configuration missing');
  let fixture;
  let toolExecutions = 0;
  let expectedCalculation = false;
  try {
    if (fixtureMode) {
      const { startOpenAIModelFixture } = await import('../tests/helpers/openai-fixture.mjs');
      fixture = await startOpenAIModelFixture({ mode: 'tool' });
    }
    const runtime = new PiRuntimeAdapter({ ...(fixtureMode ? { baseUrl: fixture.baseUrl } : config),
      fixture: fixtureMode, maxTurns: 4, maxDurationMs: 15000, authorizeTool: async request => request.toolName === 'sum',
      tools: [{ name: 'sum', label: 'Sum', description: 'Add two numbers.',
        parameters: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'], additionalProperties: false },
        execute: async (_id, { a, b }) => {
          toolExecutions++;
          expectedCalculation = a === 2 && b === 3 && a + b === 5;
          return { content: [{ type: 'text', text: String(a + b) }], details: {} };
        } }] });
    const handle = await runtime.start({ taskId: 'pi-probe', runId: 'pi-probe-run', idempotencyKey: 'pi-probe-once',
      botVersionRef: 'probe:sum-only', input: 'Use the sum tool with a=2 and b=3, then reply with only the number 5.',
      inputSchemaRef: 'schema:text', outputSchemaRef: 'schema:text', executionGrantRef: 'probe:pure-sum', budgetRef: 'probe:bounded' });
    const eventCounts = {};
    for await (const event of runtime.events(handle)) eventCounts[event.kind] = (eventCounts[event.kind] ?? 0) + 1;
    const final = await runtime.settle(handle);
    const passed = final.state === 'completed' && toolExecutions === 1 && expectedCalculation && final.output?.text?.trim() === '5';
    console.log(JSON.stringify({ schemaVersion: 1, kind: fixtureMode ? 'sdk-http-fixture' : 'live-pi-probe',
      sdkVersion: '1.8.0', state: final.state, stopConfirmed: final.stopConfirmed, passed,
      errorCode: final.error?.code ?? null, toolExecutions, eventCounts,
      ...(fixtureMode ? { httpRequests: fixture.requests.length } : {}),
      evidenceLimit: fixtureMode ? 'Real Pi SDK with synthetic HTTP model; not Magpie or real model acceptance.'
        : 'One pure-tool smoke task; not the two-model 50-turn M0 gate or gateway security certification.' }, null, 2));
    if (!passed) process.exitCode = 1;
  } finally { await fixture?.close(); }
}

main().catch(() => {
  console.error(JSON.stringify({ state: 'failed', errorCode: 'PI_PROBE_FAILED',
    usage: 'node scripts/probe-pi.mjs --fixture | --check-live-config | --live' }));
  process.exitCode = 1;
});
