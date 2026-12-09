import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { isAbsolute } from 'node:path';
import * as acp from '@agentclientprotocol/sdk';
import { LocalRunJournal, RuntimeContractError } from '../../runtime-core/src/lifecycle.ts';

/** @typedef {import('../../runtime-core/src/lifecycle.ts').RunSpec} RunSpec */
/** @typedef {import('../../runtime-core/src/lifecycle.ts').RunHandle} RunHandle */

const terminalStates = new Set(['completed', 'failed', 'cancelled']);
const error = (code, message) => new RuntimeContractError(code, message);
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/** Only OS process plumbing is inherited; credentials are never copied implicitly. */
export function processEnvironment(extra = {}) {
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'Path', 'PATHEXT', 'TEMP', 'TMP']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  for (const [key, value] of Object.entries(extra)) {
    if (typeof value !== 'string' || key.includes('=') || key.includes('\0') || value.includes('\0')) {
      throw error('INVALID_CONFIG', 'Environment entries must be valid strings.');
    }
    env[key] = value;
  }
  return env;
}

/**
 * ACP v1 stdio proof-of-concept. Not a sandbox, durable dispatcher, or approval UI.
 * Each run owns one process and one prompt. The trusted caller must perform
 * deployment admission before real dispatch. Permission requests are always denied.
 * @implements {import('../../runtime-core/src/lifecycle.ts').AgentRuntimeAdapter}
 */
export class AcpRuntimeAdapter {
  #config;
  #journal = new LocalRunJournal();
  #active = new Map();

  constructor(config) {
    if (!config || typeof config.command !== 'string' || !isAbsolute(config.command) ||
        typeof config.cwd !== 'string' || !isAbsolute(config.cwd) ||
        !Array.isArray(config.args) || config.args.some(arg => typeof arg !== 'string' || arg.includes('\0'))) {
      throw error('INVALID_CONFIG', 'An absolute executable, absolute cwd and argument array are required.');
    }
    if (/\.(cmd|bat)$/i.test(config.command)) throw error('INVALID_CONFIG', 'Shell scripts are not accepted; select the executable directly.');
    const timeoutMs = config.timeoutMs ?? 15_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 300_000) {
      throw error('INVALID_CONFIG', 'timeoutMs must be between 100 and 300000.');
    }
    this.#config = { ...config, args: [...config.args], env: processEnvironment(config.env), timeoutMs };
  }

  async describe() {
    return {
      runtimeId: 'acp-stdio', runtimeVersion: 'deployment-unverified', adapterVersion: '0.0.0-m0',
      contractVersion: 1, deploymentApproved: false,
      conformanceReportRef: 'm0:acp-protocol-fixture-only',
      capabilities: {
        inputKinds: ['text'], structuredOutput: false, eventReplay: false,
        additionalInput: false, nativePause: false, nativeCheckpoint: false, nativeResume: false,
        toolInterception: 'partial', cancellation: 'request_only', modelGateway: 'unsupported', usage: 'unknown',
      },
    };
  }

  /** @param {RunSpec} spec */
  async start(spec) {
    // The journal validates inert JSON before any caller data is used or dispatched.
    const registration = this.#journal.register(spec);
    if (!registration.created) return registration.handle;
    const handle = registration.handle;
    const input = spec.input;
    const prompt = typeof input === 'string' ? input : input?.prompt;
    if (typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt) > 128 * 1024) {
      this.#journal.transition(handle, 'failed', { stopConfirmed: true, error: {
        code: 'INVALID_INPUT', message: 'ACP M0 accepts nonempty text or {prompt: text}, up to 128 KiB.', retryable: false,
      } });
      return handle;
    }
    const entry = { handle, connection: null, child: null, sessionId: null, cancelSent: false,
      cancelRequested: false, promptStarted: false, timedOut: false, text: '', eventCount: 0,
      stderrBytes: 0, peerVersion: null, processExited: false, done: null };
    this.#active.set(handle.runId, entry);
    entry.done = Promise.resolve().then(() => this.#execute(entry, prompt));
    return handle;
  }

  async inspect(handle) { return this.#journal.snapshot(handle); }
  events(handle, afterCursor) { return this.#journal.events(handle, afterCursor); }

  async cancel(handle, requestId) {
    const snapshot = this.#journal.requestCancellation(handle, requestId);
    const entry = this.#active.get(handle.runId);
    if (!entry || terminalStates.has(snapshot.state)) return snapshot;
    entry.cancelRequested = true;
    // Do not await the peer or claim a successful write means execution stopped.
    this.#sendCancel(entry);
    return this.#journal.snapshot(handle);
  }

  #sendCancel(entry) {
    if (!entry.connection || !entry.sessionId || !entry.promptStarted || entry.cancelSent) return;
    entry.cancelSent = true;
    void entry.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: entry.sessionId })
      .catch(() => { /* The pending prompt/deadline determines the final unknown state. */ });
  }

  #emit(entry, kind, payload) {
    entry.eventCount += 1;
    if (entry.eventCount > 2048) {
      entry.connection?.close(error('OUTPUT_LIMIT', 'ACP event limit exceeded.'));
      throw error('OUTPUT_LIMIT', 'ACP event limit exceeded.');
    }
    this.#journal.emit(entry.handle, kind, payload);
  }

  async #execute(entry, prompt) {
    let result = null;
    let failure = null;
    const timer = setTimeout(() => {
      entry.timedOut = true;
      entry.connection?.close(error('ACP_TIMEOUT', 'ACP run deadline exceeded.'));
      entry.child?.kill();
    }, this.#config.timeoutMs);
    try {
      if (entry.cancelRequested) return;
      const child = spawn(this.#config.command, this.#config.args, {
        cwd: this.#config.cwd, env: this.#config.env, shell: false, windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      entry.child = child;
      child.once('exit', () => { entry.processExited = true; });
      child.stderr.on('data', chunk => { entry.stderrBytes += chunk.length; });
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      this.#journal.transition(entry.handle, 'running');
      const app = acp.client({ name: 'asterport-m0' })
        .onNotification(acp.methods.client.session.update, ctx => {
          if (ctx.params.sessionId !== entry.sessionId) {
            entry.connection?.close(error('SESSION_MISMATCH', 'ACP update belongs to another session.'));
            return;
          }
          const update = ctx.params.update;
          if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
            entry.text += update.content.text;
            if (Buffer.byteLength(entry.text) > 1024 * 1024) {
              entry.connection?.close(error('OUTPUT_LIMIT', 'ACP text limit exceeded.'));
              return;
            }
            this.#emit(entry, 'text_delta', { text: update.content.text });
          } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
            // Observed execution is not a tool request and cannot grant permission.
            this.#emit(entry, 'tool_result', { source: 'acp_observation', toolCallId: update.toolCallId,
              status: update.status ?? 'unknown' });
          }
        })
        .onRequest(acp.methods.client.session.requestPermission, ctx => {
          const requestId = `acp:${String(ctx.requestId)}`;
          if (ctx.params.sessionId !== entry.sessionId || entry.cancelRequested) return { outcome: { outcome: 'cancelled' } };
          const reject = ctx.params.options.find(option => option.kind === 'reject_once');
          this.#emit(entry, 'tool_request', { requestId, mode: 'runtime_permission',
            tool: 'acp.tool', arguments: {}, toolCallId: ctx.params.toolCall.toolCallId });
          this.#emit(entry, 'tool_result', { requestId, mode: 'runtime_permission',
            allowed: false, reason: 'ACP M0 permission policy denies every request.' });
          return reject ? { outcome: { outcome: 'selected', optionId: reject.optionId } }
            : { outcome: { outcome: 'cancelled' } };
        });
      entry.connection = app.connect(acp.ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout), {
        maxMessageBytes: 1024 * 1024,
      }));
      const initialized = await entry.connection.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientInfo: { name: 'asterport', version: '0.0.0-m0' },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      });
      if (initialized.protocolVersion !== acp.PROTOCOL_VERSION) {
        throw error('PROTOCOL_UNSUPPORTED', 'The peer did not select the supported ACP v1 protocol.');
      }
      entry.peerVersion = initialized.protocolVersion;
      if (entry.cancelRequested) return;
      const session = await entry.connection.agent.request(acp.methods.agent.session.new, {
        cwd: this.#config.cwd, mcpServers: [],
      });
      if (typeof session.sessionId !== 'string' || !session.sessionId.trim()) {
        throw error('INVALID_SESSION', 'ACP peer returned an invalid session reference.');
      }
      entry.sessionId = session.sessionId;
      entry.handle = this.#journal.updateHandle(entry.handle, { runtimeSessionRef: session.sessionId });
      if (entry.cancelRequested) return;
      entry.promptStarted = true;
      result = await entry.connection.agent.request(acp.methods.agent.session.prompt, {
        sessionId: session.sessionId, prompt: [{ type: 'text', text: prompt }],
      });
      if (!['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled'].includes(result.stopReason)) {
        throw error('INVALID_STOP_REASON', 'ACP peer returned an unsupported stop reason.');
      }
    } catch (caught) {
      failure = { code: entry.timedOut ? 'ACP_TIMEOUT' : caught instanceof RuntimeContractError ? caught.code : 'ACP_TRANSPORT_ERROR',
        message: entry.timedOut ? 'ACP deadline expired; execution outcome requires reconciliation.'
          : 'ACP execution failed; raw peer diagnostics were not copied to the report.', retryable: false };
    } finally {
      clearTimeout(timer);
      entry.connection?.close();
      if (entry.child && !entry.processExited) {
        entry.child.kill();
        await Promise.race([
          new Promise(resolve => entry.child.once('exit', resolve)), delay(1000),
        ]);
      }
      const noProcessStarted = !entry.child?.pid;
      // This flag is only for our known, side-effect-free fixture, never real agents.
      const stopConfirmed = noProcessStarted || (this.#config.sideEffectFreeFixture === true && entry.processExited);
      if (failure) {
        this.#journal.transition(entry.handle, stopConfirmed ? 'failed' : 'unknown', { stopConfirmed, error: failure });
        if (!stopConfirmed) this.#journal.closeEvents(entry.handle);
      } else if (result?.stopReason === 'cancelled' || (entry.cancelRequested && !entry.promptStarted)) {
        this.#journal.transition(entry.handle, stopConfirmed ? 'cancelled' : 'unknown', { stopConfirmed,
          output: { stopReason: result?.stopReason ?? 'not_started', text: entry.text } });
        if (!stopConfirmed) this.#journal.closeEvents(entry.handle);
      } else if (result?.stopReason === 'end_turn') {
        this.#journal.transition(entry.handle, 'completed', { stopConfirmed,
          output: { text: entry.text, stopReason: result.stopReason } });
      } else {
        this.#journal.transition(entry.handle, 'failed', { stopConfirmed,
          output: { text: entry.text, stopReason: result?.stopReason ?? 'unknown' },
          error: { code: 'ACP_INCOMPLETE', message: 'The ACP turn did not finish normally.', retryable: false } });
      }
    }
  }

  /** Test/probe lifecycle aid, not part of the platform runtime contract. */
  async settle(handle) {
    this.#journal.snapshot(handle);
    await this.#active.get(handle.runId)?.done;
    return this.#journal.snapshot(handle);
  }

  /** Contains no command, path, env values, prompt, output text, or raw stderr. */
  diagnostics(handle) {
    this.#journal.snapshot(handle);
    const entry = this.#active.get(handle.runId);
    return { protocolVersion: entry?.peerVersion ?? null, sessionEstablished: !!entry?.sessionId,
      processExited: entry?.processExited ?? false, stderrBytes: entry?.stderrBytes ?? 0,
      cancelSent: entry?.cancelSent ?? false, timedOut: entry?.timedOut ?? false };
  }
}
