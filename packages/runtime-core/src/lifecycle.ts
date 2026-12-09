import type { RuntimeDescriptor } from "./contracts.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type RuntimeState = "accepted" | "running" | "waiting_input" | "paused"
  | "completed" | "failed" | "cancelled" | "unknown";
export type RuntimeEventKind = "state" | "text_delta" | "tool_request" | "tool_result"
  | "input_required" | "artifact" | "usage" | "checkpoint" | "error";

export interface RunSpec {
  taskId: string;
  runId: string;
  idempotencyKey: string;
  botVersionRef: string;
  input: Json;
  inputSchemaRef: string;
  outputSchemaRef: string;
  executionGrantRef: string;
  budgetRef: string;
  taskCheckpointRef?: string;
}

export interface RunHandle {
  runId: string;
  runtimeRunRef?: string;
  runtimeSessionRef?: string;
}

export interface RuntimeError {
  code: string;
  retryable: boolean;
  message: string;
}

export interface RuntimeSnapshot {
  handle: RunHandle;
  state: RuntimeState;
  output?: Json;
  artifactRefs: string[];
  nativeCheckpointRef?: string;
  stopConfirmed: boolean;
  cancellationRequested?: boolean;
  error?: RuntimeError;
}

export interface RuntimeEvent {
  eventId: string;
  runId: string;
  cursor: string;
  kind: RuntimeEventKind;
  payload: Json;
}

export type ToolResolution =
  | { kind: "result"; operationId: string; result: Json; isError: boolean }
  | { kind: "permission"; operationId: string; allowed: boolean; executionGrantRef?: string }
  | { kind: "denied"; reason: string };

export interface AgentRuntimeAdapter {
  describe(): Promise<RuntimeDescriptor>;
  start(spec: RunSpec): Promise<RunHandle>;
  inspect(handle: RunHandle): Promise<RuntimeSnapshot>;
  events(handle: RunHandle, afterCursor?: string): AsyncIterable<RuntimeEvent>;
  cancel(handle: RunHandle, requestId: string): Promise<RuntimeSnapshot>;
  sendInput?(handle: RunHandle, inputId: string, input: Json): Promise<void>;
  resolveToolRequest?(handle: RunHandle, requestId: string, resolution: ToolResolution): Promise<void>;
  pause?(handle: RunHandle, requestId: string): Promise<RuntimeSnapshot>;
  checkpoint?(handle: RunHandle): Promise<string>;
  resume?(handle: RunHandle, nativeCheckpointRef: string,
    executionGrantRef: string, requestId: string): Promise<RunHandle>;
}

export class RuntimeContractError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "RuntimeContractError";
    this.code = code;
  }
}

function fail(code: string, message: string): never {
  throw new RuntimeContractError(code, message);
}

function nonempty(value: unknown, name: string): asserts value is string {
  if (typeof value !== "string" || !value.trim()) fail("INVALID_ARGUMENT", `${name} must be a nonempty string.`);
}

/** Validate inert JSON data, then clone without retaining caller-owned objects. */
function cloneJson<T>(value: T): T {
  const active = new Set<object>();
  function visit(item: unknown): void {
    if (item === null || typeof item === "string" || typeof item === "boolean") return;
    if (typeof item === "number" && Number.isFinite(item)) return;
    if (typeof item !== "object" || item === null) fail("INVALID_JSON", "Expected finite, serializable JSON data.");
    if (active.has(item)) fail("INVALID_JSON", "Cyclic data is not JSON.");
    const prototype = Object.getPrototypeOf(item);
    if (!Array.isArray(item) && prototype !== Object.prototype && prototype !== null) {
      fail("INVALID_JSON", "JSON objects must be plain data.");
    }
    active.add(item);
    for (const key of Reflect.ownKeys(item)) {
      if (Array.isArray(item) && key === "length") continue;
      const property = Object.getOwnPropertyDescriptor(item, key);
      if (typeof key !== "string" || !property || !("value" in property) || !property.enumerable) {
        fail("INVALID_JSON", "JSON must not contain accessors, symbols or hidden properties.");
      }
      if (Array.isArray(item) && !/^(0|[1-9]\d*)$/.test(key)) fail("INVALID_JSON", "Arrays must only contain indexed data.");
      visit(property.value);
    }
    if (Array.isArray(item) && Object.keys(item).length !== item.length) fail("INVALID_JSON", "Sparse arrays are not accepted.");
    active.delete(item);
  }
  visit(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

function canonical(value: Json): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key]!)}`).join(",")}}`;
}

export function requireAdditionalInput(descriptor: RuntimeDescriptor, snapshot: RuntimeSnapshot): void {
  if (!descriptor.capabilities.additionalInput) {
    fail("CAPABILITY_UNSUPPORTED", "This runtime does not support additional input.");
  }
  if (snapshot.cancellationRequested || !["running", "waiting_input"].includes(snapshot.state)) {
    fail("INVALID_STATE", "Additional input requires an active, non-cancelling run.");
  }
}

const TERMINAL = new Set<RuntimeState>(["completed", "failed", "cancelled"]);
const EVENT_KINDS: readonly RuntimeEventKind[] = ["state", "text_delta", "tool_request", "tool_result",
  "input_required", "artifact", "usage", "checkpoint", "error"];
const TRANSITIONS: Record<RuntimeState, readonly RuntimeState[]> = {
  accepted: ["running", "failed", "cancelled", "unknown"],
  running: ["running", "waiting_input", "paused", "completed", "failed", "cancelled", "unknown"],
  waiting_input: ["waiting_input", "running", "paused", "completed", "failed", "cancelled", "unknown"],
  paused: ["paused", "running", "failed", "cancelled", "unknown"],
  unknown: ["unknown", "running", "waiting_input", "paused", "completed", "failed", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
};

interface LocalRun {
  specIdentity: string;
  snapshot: RuntimeSnapshot;
  log: RuntimeEvent[];
  cancelRequests: Set<string>;
  waiters: Set<() => void>;
  closed: boolean;
}

export interface TransitionDetails {
  stopConfirmed?: boolean;
  output?: Json;
  artifactRefs?: string[];
  nativeCheckpointRef?: string;
  error?: RuntimeError;
}

/**
 * M0 process-local bookkeeping only. Neither dispatch intents nor cursors survive
 * restart. This class is deliberately not a durable scheduler or executor.
 * Production adapters need a persistent registry before external dispatch.
 */
export class LocalRunJournal {
  private readonly runs = new Map<string, LocalRun>();
  private readonly keys = new Map<string, string>();

  register(spec: RunSpec): { created: boolean; handle: RunHandle } {
    const safe = cloneJson(spec);
    for (const key of ["taskId", "runId", "idempotencyKey", "botVersionRef", "inputSchemaRef",
      "outputSchemaRef", "executionGrantRef", "budgetRef"] as const) nonempty(safe[key], key);
    if (!("input" in safe)) fail("INVALID_ARGUMENT", "Run input is required.");
    if (safe.taskCheckpointRef !== undefined) nonempty(safe.taskCheckpointRef, "taskCheckpointRef");
    const identity = canonical(safe as unknown as Json);
    const existing = this.runs.get(safe.runId);
    if (existing) {
      if (existing.specIdentity !== identity) fail("RUN_CONFLICT", "The run ID already belongs to a different specification.");
      return { created: false, handle: cloneJson(existing.snapshot.handle) };
    }
    const keyOwner = this.keys.get(safe.idempotencyKey);
    if (keyOwner !== undefined) fail("IDEMPOTENCY_CONFLICT", "The idempotency key already belongs to another run.");
    const handle: RunHandle = { runId: safe.runId };
    const run: LocalRun = {
      specIdentity: identity,
      snapshot: { handle, state: "accepted", artifactRefs: [], stopConfirmed: false, cancellationRequested: false },
      log: [], cancelRequests: new Set(), waiters: new Set(), closed: false,
    };
    this.runs.set(safe.runId, run);
    this.keys.set(safe.idempotencyKey, safe.runId);
    this.append(run, "state", { state: "accepted", stopConfirmed: false, cancellationRequested: false });
    return { created: true, handle: cloneJson(handle) };
  }

  private find(handle: RunHandle): LocalRun {
    nonempty(handle.runId, "runId");
    const run = this.runs.get(handle.runId);
    if (!run) fail("RUN_NOT_FOUND", "The run is not registered in this process.");
    for (const field of ["runtimeRunRef", "runtimeSessionRef"] as const) {
      if (handle[field] !== undefined && handle[field] !== run.snapshot.handle[field]) {
        fail("HANDLE_CONFLICT", "The external reference does not match the registered run.");
      }
    }
    return run;
  }

  updateHandle(handle: RunHandle, references: Omit<RunHandle, "runId">): RunHandle {
    const run = this.find(handle);
    const safe = cloneJson(references);
    if (Object.keys(safe).some(key => key !== "runtimeRunRef" && key !== "runtimeSessionRef")) {
      fail("INVALID_ARGUMENT", "Only external runtime references can be updated.");
    }
    for (const field of ["runtimeRunRef", "runtimeSessionRef"] as const) {
      if (safe[field] !== undefined) {
        nonempty(safe[field], field);
        const previous = run.snapshot.handle[field];
        if (previous !== undefined && previous !== safe[field]) fail("HANDLE_CONFLICT", "A registered external reference is immutable.");
      }
    }
    run.snapshot.handle = { ...run.snapshot.handle, ...safe };
    return cloneJson(run.snapshot.handle);
  }

  snapshot(handle: RunHandle): RuntimeSnapshot {
    return cloneJson(this.find(handle).snapshot);
  }

  private append(run: LocalRun, kind: RuntimeEventKind, payload: Json): RuntimeEvent {
    const cursor = String(run.log.length + 1);
    const event: RuntimeEvent = { eventId: `${run.snapshot.handle.runId}:${cursor}`,
      runId: run.snapshot.handle.runId, cursor, kind, payload: cloneJson(payload) };
    run.log.push(event);
    for (const wake of run.waiters) wake();
    run.waiters.clear();
    return cloneJson(event);
  }

  emit(handle: RunHandle, kind: RuntimeEventKind, payload: Json): RuntimeEvent {
    const run = this.find(handle);
    if (run.closed) fail("STREAM_CLOSED", "The local event stream is already closed.");
    if (!EVENT_KINDS.includes(kind)) fail("INVALID_ARGUMENT", "Unknown runtime event kind.");
    if (kind === "state") fail("INVALID_ARGUMENT", "Use transition to publish state changes.");
    return this.append(run, kind, payload);
  }

  transition(handle: RunHandle, state: RuntimeState, details: TransitionDetails = {}): RuntimeSnapshot {
    const run = this.find(handle);
    if (run.closed || !TRANSITIONS[run.snapshot.state].includes(state)) fail("INVALID_STATE", "The requested state transition is not allowed.");
    const safe = cloneJson(details);
    const allowed = ["stopConfirmed", "output", "artifactRefs", "nativeCheckpointRef", "error"];
    if (Object.keys(safe).some(key => !allowed.includes(key))) fail("INVALID_ARGUMENT", "Unknown transition detail.");
    if (safe.artifactRefs !== undefined) {
      if (!Array.isArray(safe.artifactRefs)) fail("INVALID_ARGUMENT", "artifactRefs must be an array.");
      for (const reference of safe.artifactRefs) nonempty(reference, "artifact reference");
    }
    if (safe.nativeCheckpointRef !== undefined) nonempty(safe.nativeCheckpointRef, "nativeCheckpointRef");
    if (safe.error !== undefined) {
      nonempty(safe.error.code, "error code");
      nonempty(safe.error.message, "error message");
      if (typeof safe.error.retryable !== "boolean") fail("INVALID_ARGUMENT", "Error retryability must be explicit.");
    }
    const stopConfirmed = safe.stopConfirmed ?? false;
    if (typeof stopConfirmed !== "boolean") fail("INVALID_ARGUMENT", "stopConfirmed must be boolean.");
    if (state === "cancelled" && !stopConfirmed) fail("STOP_UNCONFIRMED", "Cancellation requires evidence that execution stopped.");
    if (stopConfirmed && !TERMINAL.has(state)) fail("INVALID_STATE", "Only a terminal observation can confirm stop.");
    const next: RuntimeSnapshot = { ...run.snapshot, ...safe, state, stopConfirmed };
    const payload = cloneJson(next) as unknown as Json;
    run.snapshot = next;
    this.append(run, "state", payload);
    if (TERMINAL.has(state)) this.closeEvents(handle);
    return cloneJson(next);
  }

  requestCancellation(handle: RunHandle, requestId: string): RuntimeSnapshot {
    nonempty(requestId, "requestId");
    const run = this.find(handle);
    if (TERMINAL.has(run.snapshot.state) || run.cancelRequests.has(requestId)) return this.snapshot(handle);
    if (run.closed) fail("STREAM_CLOSED", "Reconcile the closed observation stream before requesting cancellation.");
    run.cancelRequests.add(requestId);
    run.snapshot.cancellationRequested = true;
    this.append(run, "state", { state: run.snapshot.state, cancellationRequested: true,
      stopConfirmed: run.snapshot.stopConfirmed, requestId });
    return this.snapshot(handle);
  }

  closeEvents(handle: RunHandle): void {
    const run = this.find(handle);
    run.closed = true;
    for (const wake of run.waiters) wake();
    run.waiters.clear();
  }

  async *events(handle: RunHandle, afterCursor?: string): AsyncIterable<RuntimeEvent> {
    const run = this.find(handle);
    let position = 0;
    if (afterCursor !== undefined) {
      if (!/^(0|[1-9]\d*)$/.test(afterCursor)) fail("INVALID_CURSOR", "A local cursor must be a nonnegative integer.");
      position = Number(afterCursor);
      if (!Number.isSafeInteger(position) || position > run.log.length) fail("INVALID_CURSOR", "The cursor is beyond this local log.");
    }
    while (true) {
      while (position < run.log.length) yield cloneJson(run.log[position++]!);
      if (run.closed) return;
      await new Promise<void>(resolve => run.waiters.add(resolve));
    }
  }
}
