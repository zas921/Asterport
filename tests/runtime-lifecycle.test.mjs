import assert from 'node:assert/strict';
import test from 'node:test';
import { LocalRunJournal, requireAdditionalInput } from '../packages/runtime-core/src/lifecycle.ts';

function spec(overrides = {}) {
  return {
    taskId: 'task-1', runId: 'run-1', idempotencyKey: 'dispatch-1',
    botVersionRef: 'bot:1', input: { prompt: 'fixture only' },
    inputSchemaRef: 'schema:input:1', outputSchemaRef: 'schema:output:1',
    executionGrantRef: 'grant:fixture', budgetRef: 'budget:fixture', ...overrides,
  };
}

function started() {
  const journal = new LocalRunJournal();
  const { handle } = journal.register(spec());
  journal.transition(handle, 'running');
  return { journal, handle };
}

test('duplicate dispatch identifies the original run without starting another', () => {
  const journal = new LocalRunJournal();
  const first = journal.register(spec());
  const second = journal.register(spec({ input: { prompt: 'fixture only' } }));
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.deepEqual(second.handle, first.handle);
  assert.throws(() => journal.register(spec({ input: { prompt: 'different' } })), { code: 'RUN_CONFLICT' });
  assert.throws(() => journal.register(spec({ runId: 'run-2' })), { code: 'IDEMPOTENCY_CONFLICT' });
});

test('object property order does not change dispatch identity', () => {
  const journal = new LocalRunJournal();
  journal.register(spec({ input: { a: 1, b: 2 } }));
  assert.equal(journal.register(spec({ input: { b: 2, a: 1 } })).created, false);
});

test('each run remains observable before an external reference is known', () => {
  const { journal, handle } = started();
  journal.transition(handle, 'unknown');
  assert.equal(journal.snapshot({ runId: 'run-1' }).state, 'unknown');
  assert.equal(journal.snapshot(handle).stopConfirmed, false);
  const updated = journal.updateHandle(handle, { runtimeSessionRef: 'session-1' });
  assert.equal(updated.runtimeSessionRef, 'session-1');
  assert.equal(journal.register(spec()).handle.runtimeSessionRef, 'session-1');
  assert.throws(() => journal.updateHandle(handle, { runtimeSessionRef: 'session-2' }), { code: 'HANDLE_CONFLICT' });
  assert.throws(() => journal.snapshot({ ...handle, runtimeSessionRef: 'other' }), { code: 'HANDLE_CONFLICT' });
  assert.throws(() => journal.updateHandle(handle, { runId: 'rewrite' }), { code: 'INVALID_ARGUMENT' });
});

test('cancellation intent neither completes the run nor confirms stop', async () => {
  const { journal, handle } = started();
  const pending = journal.requestCancellation(handle, 'cancel-1');
  assert.equal(pending.cancellationRequested, true);
  assert.equal(pending.state, 'running');
  assert.equal(pending.stopConfirmed, false);
  journal.requestCancellation(handle, 'cancel-1');
  assert.throws(() => journal.transition(handle, 'cancelled'), { code: 'STOP_UNCONFIRMED' });
  journal.transition(handle, 'cancelled', { stopConfirmed: true });
  const events = await Array.fromAsync(journal.events(handle));
  assert.equal(events.filter(event => event.payload.requestId === 'cancel-1').length, 1);
  assert.equal(journal.snapshot(handle).stopConfirmed, true);
});

test('normal completion may win a cancellation race without being rewritten', () => {
  const { journal, handle } = started();
  journal.requestCancellation(handle, 'cancel-1');
  const result = journal.transition(handle, 'completed', { output: { count: 2 }, stopConfirmed: true });
  assert.equal(result.state, 'completed');
  assert.equal(result.cancellationRequested, true);
  assert.equal(journal.requestCancellation(handle, 'cancel-2').state, 'completed');
  assert.throws(() => journal.transition(handle, 'cancelled', { stopConfirmed: true }), { code: 'INVALID_STATE' });
});

test('runtime completion is a candidate output and does not invent stop evidence', () => {
  const { journal, handle } = started();
  const final = journal.transition(handle, 'completed', { output: { answer: 42 }, artifactRefs: ['artifact:1'] });
  assert.equal(final.stopConfirmed, false);
  assert.deepEqual(final.output, { answer: 42 });
  assert.deepEqual(final.artifactRefs, ['artifact:1']);
  assert.equal('taskAccepted' in final, false);
});

test('events retain order, wake a reader, and end on terminal observation', async () => {
  const { journal, handle } = started();
  const reader = journal.events(handle, '2')[Symbol.asyncIterator]();
  const next = reader.next();
  journal.emit(handle, 'text_delta', { text: 'hello' });
  const observed = await next;
  assert.equal(observed.value.kind, 'text_delta');
  assert.equal(observed.value.cursor, '3');
  journal.transition(handle, 'completed', { stopConfirmed: true });
  assert.equal((await reader.next()).value.payload.state, 'completed');
  assert.equal((await reader.next()).done, true);
  assert.throws(() => journal.emit(handle, 'text_delta', { text: 'late' }), { code: 'STREAM_CLOSED' });
});

test('closed unknown observations end streaming without inventing completion', async () => {
  const { journal, handle } = started();
  journal.transition(handle, 'unknown', { error: { code: 'CONNECTION_LOST', message: 'Observation ended.', retryable: false } });
  journal.closeEvents(handle);
  const observed = await Array.fromAsync(journal.events(handle));
  assert.equal(observed.at(-1).payload.state, 'unknown');
  assert.equal(journal.snapshot(handle).stopConfirmed, false);
});

test('invalid and future cursors fail instead of silently losing events', async () => {
  const { journal, handle } = started();
  for (const cursor of ['-1', '2.5', '999', 'nan', '01']) {
    await assert.rejects(journal.events(handle, cursor)[Symbol.asyncIterator]().next(), { code: 'INVALID_CURSOR' });
  }
  journal.transition(handle, 'failed', { error: { code: 'FIXTURE', message: 'Fixture finished.', retryable: false } });
});

test('snapshots and events do not expose mutable journal state', async () => {
  const { journal, handle } = started();
  const output = { nested: { result: 1 } };
  const snapshot = journal.transition(handle, 'completed', { output, artifactRefs: ['artifact:1'] });
  output.nested.result = 9;
  snapshot.output.nested.result = 5;
  snapshot.handle.runId = 'wrong';
  const events = await Array.fromAsync(journal.events(handle));
  events.at(-1).payload.output.nested.result = 7;
  assert.equal(journal.snapshot(handle).output.nested.result, 1);
  assert.equal(journal.snapshot(handle).handle.runId, 'run-1');
});

test('JSON inputs reject getters and cycles without evaluating user code', () => {
  const journal = new LocalRunJournal();
  let called = false;
  const input = {};
  Object.defineProperty(input, 'prompt', { enumerable: true, get() { called = true; return 'bad'; } });
  assert.throws(() => journal.register(spec({ input })), { code: 'INVALID_JSON' });
  assert.equal(called, false);
  const cycle = {};
  cycle.self = cycle;
  assert.throws(() => journal.register(spec({ input: cycle })), { code: 'INVALID_JSON' });
  for (const value of [NaN, Infinity, undefined, [1, , 3]]) {
    assert.throws(() => journal.register(spec({ input: value })), { code: 'INVALID_JSON' });
  }
});

test('transition detail cannot overwrite identity or bypass cancellation proof', () => {
  const { journal, handle } = started();
  assert.throws(() => journal.transition(handle, 'running', { stopConfirmed: true }), { code: 'INVALID_STATE' });
  assert.throws(() => journal.transition(handle, 'running', { handle: { runId: 'rewrite' } }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => journal.transition(handle, 'running', { artifactRefs: [null] }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => journal.emit(handle, 'state', { state: 'completed' }), { code: 'INVALID_ARGUMENT' });
  assert.equal(journal.snapshot(handle).state, 'running');
});

test('additional input is rejected when unsupported, stopped, or cancelling', () => {
  const { journal, handle } = started();
  const supported = { capabilities: { additionalInput: true } };
  const unsupported = { capabilities: { additionalInput: false } };
  assert.throws(() => requireAdditionalInput(unsupported, journal.snapshot(handle)), { code: 'CAPABILITY_UNSUPPORTED' });
  assert.doesNotThrow(() => requireAdditionalInput(supported, journal.snapshot(handle)));
  journal.transition(handle, 'waiting_input');
  assert.doesNotThrow(() => requireAdditionalInput(supported, journal.snapshot(handle)));
  journal.requestCancellation(handle, 'cancel-input');
  assert.throws(() => requireAdditionalInput(supported, journal.snapshot(handle)), { code: 'INVALID_STATE' });
});

test('a fresh journal cannot claim to recover a run from an earlier process', () => {
  const { handle } = started();
  const restarted = new LocalRunJournal();
  assert.throws(() => restarted.snapshot(handle), { code: 'RUN_NOT_FOUND' });
});
