import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { AcpRuntimeAdapter, processEnvironment } from '../packages/runtime-acp/src/index.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const fixture = join(root, 'packages/runtime-acp/fixtures/agent.mjs');
const spec = (suffix = 'one') => ({ taskId: `task-${suffix}`, runId: `run-${suffix}`, idempotencyKey: `key-${suffix}`,
  botVersionRef: 'fixture:bot', input: { prompt: 'synthetic protocol test' }, inputSchemaRef: 'schema:text',
  outputSchemaRef: 'schema:text', executionGrantRef: 'fixture:deny-all', budgetRef: 'fixture:budget' });
const adapter = (mode = 'normal', overrides = {}) => new AcpRuntimeAdapter({ command: process.execPath,
  args: [fixture, mode], cwd: root, timeoutMs: 2000, sideEffectFreeFixture: true, ...overrides });

async function collect(runtime, handle) {
  const events = [];
  for await (const event of runtime.events(handle)) events.push(event);
  return events;
}

test('ACP performs initialization, session creation and streamed prompt over a separate process', async () => {
  const runtime = adapter();
  const handle = await runtime.start(spec());
  const events = await collect(runtime, handle);
  const snapshot = await runtime.settle(handle);
  assert.equal(snapshot.state, 'completed');
  assert.equal(snapshot.output.text, 'fixture started');
  assert.equal(snapshot.handle.runtimeSessionRef, 'fixture-session');
  assert.equal(snapshot.stopConfirmed, true);
  assert.equal(runtime.diagnostics(handle).protocolVersion, 1);
  assert.ok(events.some(event => event.kind === 'text_delta'));
  assert.equal(events.at(-1).payload.state, 'completed');
});

test('ACP has conservative unverified deployment capabilities', async () => {
  const descriptor = await adapter().describe();
  assert.equal(descriptor.deploymentApproved, false);
  assert.equal(descriptor.capabilities.modelGateway, 'unsupported');
  assert.equal(descriptor.capabilities.toolInterception, 'partial');
  assert.equal(descriptor.capabilities.eventReplay, false);
  assert.equal(descriptor.capabilities.nativeResume, false);
});

for (const mode of ['permission', 'permission-no-reject']) {
  test(`ACP deny-only permission bridge: ${mode}`, async () => {
    const runtime = adapter(mode);
    const handle = await runtime.start(spec());
    const events = await collect(runtime, handle);
    const snapshot = await runtime.settle(handle);
    assert.equal(snapshot.output.text, 'fixture started permission denied');
    const request = events.find(event => event.kind === 'tool_request');
    const result = events.find(event => event.kind === 'tool_result');
    assert.equal(request.payload.mode, 'runtime_permission');
    assert.equal(result.payload.requestId, request.payload.requestId);
    assert.equal(result.payload.allowed, false);
  });
}

test('ACP cancellation remains pending until the fixture acknowledges and exits', async () => {
  const runtime = adapter('cancel');
  const handle = await runtime.start(spec());
  let immediate;
  for await (const event of runtime.events(handle)) {
    if (event.kind === 'text_delta') immediate = await runtime.cancel(handle, 'cancel-once');
  }
  assert.equal(immediate.cancellationRequested, true);
  assert.equal(immediate.stopConfirmed, false);
  assert.equal(immediate.state, 'running');
  const final = await runtime.settle(handle);
  assert.equal(final.state, 'cancelled');
  assert.equal(final.stopConfirmed, true);
  assert.equal(runtime.diagnostics(handle).cancelSent, true);
});

test('unisolated external cancellation cannot establish full stop even when main process exits', async () => {
  const runtime = adapter('cancel', { sideEffectFreeFixture: false });
  const handle = await runtime.start(spec());
  for await (const event of runtime.events(handle)) {
    if (event.kind === 'text_delta') await runtime.cancel(handle, 'cancel-once');
  }
  const final = await runtime.settle(handle);
  assert.equal(final.state, 'unknown');
  assert.equal(final.stopConfirmed, false);
  assert.equal(runtime.diagnostics(handle).processExited, true);
});

test('ACP completion evidence wins a cancellation race without erasing cancellation intent', async () => {
  const runtime = adapter('cancel-race');
  const handle = await runtime.start(spec());
  for await (const event of runtime.events(handle)) {
    if (event.kind === 'text_delta') await runtime.cancel(handle, 'late-cancel');
  }
  const final = await runtime.settle(handle);
  assert.equal(final.state, 'completed');
  assert.equal(final.cancellationRequested, true);
  assert.equal(final.output.stopReason, 'end_turn');
  assert.equal(final.output.text, 'fixture started');
});

for (const [mode, code] of [['wrong-version', 'PROTOCOL_UNSUPPORTED'], ['wrong-session', 'SESSION_MISMATCH'],
  ['disconnect', 'ACP_TRANSPORT_ERROR'], ['timeout', 'ACP_TIMEOUT']]) {
  test(`ACP ${mode} becomes unknown without automatic replay`, async () => {
    const runtime = adapter(mode, { timeoutMs: mode === 'timeout' ? 300 : 2000, sideEffectFreeFixture: false });
    const handle = await runtime.start(spec());
    await collect(runtime, handle);
    const final = await runtime.settle(handle);
    assert.equal(final.state, 'unknown');
    assert.equal(final.error.code, code);
    assert.equal(final.error.retryable, false);
    assert.equal(final.stopConfirmed, false);
    assert.deepEqual(await runtime.start(spec()), final.handle);
  });
}

test('ACP duplicate start reuses one local execution and conflicting spec is rejected', async () => {
  const runtime = adapter();
  const original = spec();
  const handle = await runtime.start(original);
  assert.deepEqual(await runtime.start(original), handle);
  await assert.rejects(runtime.start({ ...original, input: 'different' }), { code: 'RUN_CONFLICT' });
  await runtime.settle(handle);
});

for (const mode of ['wrong-version', 'timeout']) {
  test(`side-effect-free fixture ${mode} closes the event stream with failed and confirmed stop`, async () => {
    const runtime = adapter(mode, { timeoutMs: mode === 'timeout' ? 300 : 2000 });
    const handle = await runtime.start(spec());
    const events = await collect(runtime, handle);
    const final = await runtime.settle(handle);
    assert.equal(final.state, 'failed');
    assert.equal(final.stopConfirmed, true);
    assert.equal(events.at(-1).payload.state, 'failed');
  });
}

test('ACP cancellation before startup does not launch a process', async () => {
  const runtime = adapter();
  const promise = runtime.start(spec());
  await runtime.cancel({ runId: 'run-one' }, 'early-cancel');
  const handle = await promise;
  const final = await runtime.settle(handle);
  assert.equal(final.state, 'cancelled');
  assert.equal(final.stopConfirmed, true);
  assert.equal(runtime.diagnostics(handle).sessionEstablished, false);
});

test('ACP invalid input fails before process startup', async () => {
  const runtime = adapter();
  const handle = await runtime.start({ ...spec(), input: { image: 'unsupported' } });
  const final = await runtime.inspect(handle);
  assert.equal(final.state, 'failed');
  assert.equal(final.error.code, 'INVALID_INPUT');
  assert.equal(final.stopConfirmed, true);
});

test('ACP refusal is not reported as a completed answer', async () => {
  const runtime = adapter('refusal');
  const handle = await runtime.start(spec());
  const final = await runtime.settle(handle);
  assert.equal(final.state, 'failed');
  assert.equal(final.output.stopReason, 'refusal');
});

test('ACP failed executable launch is a confirmed local failure with no raw diagnostic leak', async () => {
  const runtime = adapter('normal', { command: join(root, '.local', 'nonexistent-secret-location', 'absent.exe') });
  const handle = await runtime.start(spec());
  const final = await runtime.settle(handle);
  assert.equal(final.state, 'failed');
  assert.equal(final.stopConfirmed, true);
  assert.equal(final.error.code, 'ACP_TRANSPORT_ERROR');
  assert.equal(JSON.stringify(final).includes('nonexistent-secret-location'), false);
});

test('external turn completion is a candidate result without a full-stop guarantee', async () => {
  const runtime = adapter('normal', { sideEffectFreeFixture: false });
  const handle = await runtime.start(spec());
  const final = await runtime.settle(handle);
  assert.equal(final.state, 'completed');
  assert.equal(final.stopConfirmed, false);
  assert.equal(final.output.text, 'fixture started');
});

test('environment has no implicit user home, token or model credential inheritance', () => {
  const env = processEnvironment();
  assert.ok(Object.keys(env).every(key => ['SystemRoot', 'WINDIR', 'PATH', 'Path', 'PATHEXT', 'TEMP', 'TMP'].includes(key)));
  assert.equal(processEnvironment({ FIXTURE_MODE: 'yes' }).FIXTURE_MODE, 'yes');
  assert.throws(() => processEnvironment({ 'bad=value': 'x' }), { code: 'INVALID_CONFIG' });
});

test('ACP refuses implicit shell launch and relative executable', () => {
  assert.throws(() => adapter('normal', { command: 'node' }), { code: 'INVALID_CONFIG' });
  assert.throws(() => adapter('normal', { command: join(root, 'run.cmd') }), { code: 'INVALID_CONFIG' });
});
