import assert from 'node:assert/strict';
import test from 'node:test';
import { PiRuntimeAdapter } from '../packages/runtime-pi/src/adapter.mjs';
import { startOpenAIModelFixture } from './helpers/openai-fixture.mjs';

const spec = (overrides = {}) => ({
  taskId: 'pi-task-1', runId: 'pi-run-1', idempotencyKey: 'pi-dispatch-1',
  botVersionRef: 'fixture:bot:1', input: { prompt: 'Return a short result.' },
  inputSchemaRef: 'fixture:input:1', outputSchemaRef: 'fixture:output:1',
  executionGrantRef: 'fixture:grant:1', budgetRef: 'fixture:budget:1', ...overrides,
});

function sumTool(calls) {
  return {
    name: 'sum', label: 'Sum', description: 'Add two numeric values in memory.',
    parameters: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'], additionalProperties: false },
    async execute(toolCallId, args) {
      calls.push({ toolCallId, args });
      return { content: [{ type: 'text', text: String(args.a + args.b) }], details: { value: args.a + args.b } };
    },
  };
}

async function setup(t, mode, extra = {}) {
  const fixture = await startOpenAIModelFixture({ mode });
  t.after(() => fixture.close());
  const adapter = new PiRuntimeAdapter({ baseUrl: fixture.baseUrl, apiKey: 'synthetic-fixture-key',
    modelId: 'asterport-fixture', fixture: true, maxDurationMs: 5000, ...extra });
  return { fixture, adapter };
}

test('Pi sends a real HTTP request and projects streamed output', { timeout: 10000 }, async t => {
  const { fixture, adapter } = await setup(t, 'text');
  const handle = await adapter.start(spec());
  const result = await adapter.settle(handle);
  assert.equal(result.state, 'completed');
  assert.equal(result.output.text, 'Asterport fixture response.');
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].model, 'asterport-fixture');
  assert.equal(fixture.requests[0].stream, true);
  const events = await Array.fromAsync(adapter.events(handle));
  assert.equal(events.filter(event => event.kind === 'text_delta').map(event => event.payload.text).join(''), result.output.text);
  assert.equal(events.some(event => event.kind === 'usage' && event.payload.source === 'synthetic' && event.payload.cost === null), true);
});

test('Pi executes an approved tool once and returns its result to the model', { timeout: 10000 }, async t => {
  const calls = [];
  const decisions = [];
  const { fixture, adapter } = await setup(t, 'tool', { tools: [sumTool(calls)], authorizeTool: async request => { decisions.push(request); return true; } });
  const handle = await adapter.start(spec());
  const result = await adapter.settle(handle);
  assert.equal(result.state, 'completed');
  assert.equal(result.output.text, '5');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, { a: 2, b: 3 });
  assert.equal(decisions[0].runId, handle.runId);
  assert.equal(decisions[0].taskId, 'pi-task-1');
  assert.equal(fixture.requests.length, 2);
  const returned = fixture.requests[1].messages.find(message => message.role === 'tool');
  assert.equal(returned.tool_call_id, calls[0].toolCallId);
  assert.match(JSON.stringify(returned.content), /5/);
});

test('Pi default authorization rejects a tool without executing it', { timeout: 10000 }, async t => {
  const calls = [];
  const { adapter } = await setup(t, 'tool', { tools: [sumTool(calls)] });
  const handle = await adapter.start(spec());
  const result = await adapter.settle(handle);
  assert.equal(result.state, 'failed');
  assert.equal(calls.length, 0);
  const events = await Array.fromAsync(adapter.events(handle));
  assert.equal(events.some(event => event.kind === 'tool_result' && event.payload.isError && !event.payload.executed), true);
});

test('Pi rejects malformed tool arguments before invocation', { timeout: 10000 }, async t => {
  const calls = [];
  const { adapter } = await setup(t, 'invalid-tool', { tools: [sumTool(calls)], authorizeTool: async () => true });
  const handle = await adapter.start(spec());
  assert.equal((await adapter.settle(handle)).state, 'failed');
  assert.equal(calls.length, 0);
});

test('Pi cancellation reports intent before confirming the fixture stopped', { timeout: 10000 }, async t => {
  const { fixture, adapter } = await setup(t, 'slow');
  const handle = await adapter.start(spec());
  await fixture.waitForRequest();
  const pending = await adapter.cancel(handle, 'cancel-pi');
  assert.equal(pending.cancellationRequested, true);
  assert.equal(pending.stopConfirmed, false);
  assert.equal(pending.state, 'running');
  const result = await adapter.settle(handle);
  assert.equal(result.state, 'cancelled');
  assert.equal(result.stopConfirmed, true);
});

test('Pi cancellation without fixture guarantees remains unconfirmed', { timeout: 10000 }, async t => {
  const { fixture, adapter } = await setup(t, 'slow', { fixture: false });
  const handle = await adapter.start(spec());
  await fixture.waitForRequest();
  await adapter.cancel(handle, 'cancel-pi');
  const result = await adapter.settle(handle);
  assert.equal(result.state, 'unknown');
  assert.equal(result.stopConfirmed, false);
});

test('Pi repeated start returns the same run without duplicate HTTP execution', { timeout: 10000 }, async t => {
  const { fixture, adapter } = await setup(t, 'text');
  const first = await adapter.start(spec());
  const second = await adapter.start(spec());
  assert.deepEqual(first, second);
  await adapter.settle(first);
  assert.equal(fixture.requests.length, 1);
  await assert.rejects(adapter.start(spec({ input: 'different' })), { code: 'RUN_CONFLICT' });
});

test('Pi permits a successful final answer on the configured last turn', { timeout: 10000 }, async t => {
  const { fixture, adapter } = await setup(t, 'text', { maxTurns: 1 });
  const handle = await adapter.start(spec());
  const result = await adapter.settle(handle);
  assert.equal(result.state, 'completed');
  assert.equal(fixture.requests.length, 1);
});

test('Pi rejects accessor input without executing it or sending a request', async t => {
  const { fixture, adapter } = await setup(t, 'text');
  let evaluated = false;
  const request = spec();
  Object.defineProperty(request, 'input', {
    enumerable: true,
    get() { evaluated = true; return { prompt: 'should never run' }; },
  });
  await assert.rejects(adapter.start(request), { code: 'INVALID_JSON' });
  assert.equal(evaluated, false);
  assert.equal(fixture.requests.length, 0);
});

test('Pi additional input deduplicates IDs, rejects conflicts, and stops after cancellation', { timeout: 10000 }, async t => {
  const { fixture, adapter } = await setup(t, 'slow');
  const handle = await adapter.start(spec());
  await fixture.waitForRequest();
  await adapter.sendInput(handle, 'input-1', 'Additional task context.');
  await adapter.sendInput(handle, 'input-1', { prompt: 'Additional task context.' });
  await assert.rejects(adapter.sendInput(handle, 'input-1', 'Conflicting context.'), { code: 'INPUT_CONFLICT' });
  await assert.rejects(adapter.sendInput(handle, '', 'Missing identity.'), { code: 'INVALID_INPUT' });
  await adapter.cancel(handle, 'cancel-after-input');
  await assert.rejects(adapter.sendInput(handle, 'input-2', 'Too late.'), { code: 'INVALID_STATE' });
  await adapter.settle(handle);
  assert.equal(fixture.requests.length, 1);
});

for (const mode of ['http-error', 'incomplete']) {
  test(`Pi ${mode} cannot become successful completion`, { timeout: 10000 }, async t => {
    const { adapter } = await setup(t, mode);
    const handle = await adapter.start(spec());
    const result = await adapter.settle(handle);
    assert.equal(result.state, 'failed');
    assert.equal(result.output, undefined);
    assert.equal(result.error.retryable, false);
  });
}

test('Pi bounds repeated tool loops at the configured turn limit', { timeout: 10000 }, async t => {
  const calls = [];
  const { fixture, adapter } = await setup(t, 'loop', { tools: [sumTool(calls)], authorizeTool: async () => true, maxTurns: 2 });
  const handle = await adapter.start(spec());
  const result = await adapter.settle(handle);
  assert.equal(result.state, 'failed');
  assert.equal(result.error.code, 'TURN_LIMIT');
  assert.equal(fixture.requests.length, 2);
  assert.ok(calls.length <= 2);
});

test('Pi cancellation while permission is pending prevents later tool execution', { timeout: 10000 }, async t => {
  const calls = [];
  let approve;
  let permissionReached;
  const permission = new Promise(resolve => { permissionReached = resolve; });
  const { adapter } = await setup(t, 'tool', {
    tools: [sumTool(calls)],
    authorizeTool: () => {
      permissionReached();
      return new Promise(resolve => { approve = resolve; });
    },
  });
  const handle = await adapter.start(spec());
  await permission;
  const pending = await adapter.cancel(handle, 'cancel-before-approval');
  assert.equal(pending.stopConfirmed, false);
  approve(true);
  const result = await adapter.settle(handle);
  assert.equal(result.state, 'cancelled');
  assert.equal(calls.length, 0);
});

test('Pi duration limit aborts a non-completing model stream', { timeout: 10000 }, async t => {
  const { adapter } = await setup(t, 'slow', { maxDurationMs: 100 });
  const handle = await adapter.start(spec());
  const result = await adapter.settle(handle);
  assert.equal(result.state, 'failed');
  assert.equal(result.error.code, 'DURATION_LIMIT');
});

test('Pi descriptors do not promote synthetic transport success into deployment approval', async t => {
  const { adapter } = await setup(t, 'text');
  const descriptor = await adapter.describe();
  assert.equal(descriptor.deploymentApproved, false);
  assert.equal(descriptor.capabilities.modelGateway, 'unsupported');
  assert.equal(descriptor.capabilities.eventReplay, false);
});
