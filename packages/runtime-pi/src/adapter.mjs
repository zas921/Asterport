import { Agent } from '@earendil-works/pi-agent-core';
import { createModels, createProvider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { LocalRunJournal, RuntimeContractError, requireAdditionalInput } from '../../runtime-core/src/lifecycle.ts';

const error = (code, message) => new RuntimeContractError(code, message);
const terminal = state => ['completed', 'failed', 'cancelled', 'unknown'].includes(state);
function promptOf(input) {
  const value = typeof input === 'string' ? input : input?.prompt;
  if (typeof value !== 'string' || !value.trim()) throw error('INVALID_INPUT', 'A nonempty text prompt is required.');
  return value;
}

/** M0 thin adapter: Pi owns its model loop; all state here is process-local. */
export class PiRuntimeAdapter {
  #journal = new LocalRunJournal();
  #runs = new Map();
  #models;
  #model;
  #config;

  constructor({ baseUrl, apiKey, modelId = 'asterport-fixture', tools = [],
    authorizeTool = async () => false, maxTurns = 8, maxDurationMs = 10000,
    fixture = false, systemPrompt = 'Complete the task using only the provided tools.' }) {
    const url = new URL(baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw error('INVALID_CONFIG', 'Use an explicit HTTP(S) endpoint without embedded credentials or query parameters.');
    }
    if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      throw error('INVALID_CONFIG', 'Non-loopback endpoints require HTTPS.');
    }
    if (fixture && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      throw error('INVALID_CONFIG', 'Fixture mode is restricted to loopback.');
    }
    if (!Number.isSafeInteger(maxTurns) || maxTurns < 1 || maxTurns > 100 ||
      !Number.isSafeInteger(maxDurationMs) || maxDurationMs < 1 || maxDurationMs > 300000) {
      throw error('INVALID_CONFIG', 'Explicit bounded turn and duration limits are required.');
    }
    if (typeof modelId !== 'string' || !modelId.trim() || typeof authorizeTool !== 'function' || !Array.isArray(tools)) {
      throw error('INVALID_CONFIG', 'Model, tool list and authorization callback are required.');
    }
    const names = new Set();
    for (const tool of tools) {
      if (!tool?.name || typeof tool.execute !== 'function' || names.has(tool.name)) {
        throw error('INVALID_CONFIG', 'Tools require unique names and an execute function.');
      }
      names.add(tool.name);
    }
    this.#config = { tools: tools.map(tool => ({ ...tool, parameters: structuredClone(tool.parameters) })),
      authorizeTool, maxTurns, maxDurationMs, fixture, systemPrompt };
    // Prices are not supplied in this prototype. Never export Pi's zero placeholders as real cost.
    this.#model = { id: modelId, name: modelId, api: 'openai-completions', provider: 'asterport-explicit',
      baseUrl: url.href.replace(/\/$/, ''), reasoning: false, input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 };
    this.#models = createModels();
    this.#models.setProvider(createProvider({ id: this.#model.provider, models: [this.#model],
      auth: { apiKey: { name: 'Explicit Asterport connection', resolve: async () => ({ auth:
        apiKey ? { apiKey } : fixture ? { apiKey: 'asterport-local-fixture' } : {} }) } },
      api: openAICompletionsApi() }));
  }

  async describe() {
    return { runtimeId: 'asterport-pi', runtimeVersion: '1.8.0', adapterVersion: '0.0.0-m0', contractVersion: 1,
      deploymentApproved: false, conformanceReportRef: this.#config.fixture ? 'local:synthetic-pi-only' : 'pending:real-model',
      capabilities: { inputKinds: ['text'], structuredOutput: false, eventReplay: false, additionalInput: true,
        nativePause: false, nativeCheckpoint: false, nativeResume: false, toolInterception: 'all',
        cancellation: 'cooperative', modelGateway: 'unsupported', usage: 'reported' } };
  }

  async start(spec) {
    const { created, handle } = this.#journal.register(spec);
    if (!created) return handle;
    let prompt;
    try { prompt = promptOf(spec.input); } catch (cause) {
      this.#runs.set(handle.runId, { work: Promise.resolve() });
      this.#journal.transition(handle, 'failed', { stopConfirmed: true,
        error: { code: 'INVALID_INPUT', retryable: false, message: 'Expected a text prompt.' } });
      throw cause;
    }
    const context = { spec: structuredClone(spec), handle, agent: undefined, work: undefined, turns: 0,
      inputs: new Map(), executed: new Set(), output: '', limit: undefined, toolFailed: false };
    this.#runs.set(handle.runId, context);
    this.#journal.transition(handle, 'running');
    context.work = this.#execute(context, prompt);
    return handle;
  }

  async #execute(run, prompt) {
    const { handle } = run;
    let timeout;
    try {
      const tools = this.#config.tools.map(tool => ({ ...tool,
        execute: async (toolCallId, args, signal, onUpdate) => {
          if (signal?.aborted || this.#journal.snapshot(handle).cancellationRequested) throw error('CANCELLED', 'Run is cancelling.');
          // A repeated call ID is never permission to repeat an effect, even in this local prototype.
          if (run.executed.has(toolCallId)) throw error('DUPLICATE_OPERATION', 'Repeated tool call ID requires reconciliation.');
          run.executed.add(toolCallId);
          return tool.execute(toolCallId, args, signal, onUpdate);
        } }));
      const agent = new Agent({ initialState: { model: this.#model, tools, systemPrompt: this.#config.systemPrompt },
        streamFn: this.#models.streamSimple.bind(this.#models), toolExecution: 'sequential',
        identity: { attribution: null },
        beforeToolCall: async ({ toolCall, args }, signal) => {
          const snapshot = this.#journal.snapshot(handle);
          if (signal?.aborted || snapshot.cancellationRequested) return { block: true, reason: 'Cancelled.', terminate: true };
          const allowed = await this.#config.authorizeTool({ taskId: run.spec.taskId, runId: handle.runId,
            operationId: `${handle.runId}:${toolCall.id}`, toolName: toolCall.name, arguments: structuredClone(args) }, signal);
          if (allowed !== true || signal?.aborted || this.#journal.snapshot(handle).cancellationRequested) {
            run.toolFailed = true;
            return { block: true, reason: 'Tool permission denied.', terminate: true };
          }
          return undefined;
        },
        finishTurn: ({ message }) => {
          run.turns++;
          const needsMore = message.content.some(part => part.type === 'toolCall') || agent.hasQueuedMessages();
          if (run.turns >= this.#config.maxTurns && needsMore && !['error', 'aborted'].includes(message.stopReason)) {
            run.limit = 'TURN_LIMIT';
            return { action: 'end' };
          }
        } });
      run.agent = agent;
      agent.subscribe(event => {
        if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
          this.#journal.emit(handle, 'text_delta', { text: event.assistantMessageEvent.delta });
        } else if (event.type === 'tool_execution_start') {
          // Pi emits this before policy approval and execution. It is only a request.
          this.#journal.emit(handle, 'tool_request', { requestId: event.toolCallId, toolName: event.toolName,
            operationId: `${handle.runId}:${event.toolCallId}`, mode: 'runtime_permission',
            arguments: event.args, status: 'requested' });
        } else if (event.type === 'tool_execution_end') {
          run.toolFailed ||= event.isError;
          this.#journal.emit(handle, 'tool_result', { requestId: event.toolCallId, toolName: event.toolName,
            isError: event.isError, executed: run.executed.has(event.toolCallId) });
        } else if (event.type === 'message_end' && event.message.role === 'assistant') {
          run.output = event.message.content.filter(part => part.type === 'text').map(part => part.text).join('');
          if (event.message.usage) this.#journal.emit(handle, 'usage', {
            inputTokens: event.message.usage.input, outputTokens: event.message.usage.output,
            source: this.#config.fixture ? 'synthetic' : 'provider', cost: null });
        }
      });
      timeout = setTimeout(() => { run.limit = 'DURATION_LIMIT'; agent.abort(); }, this.#config.maxDurationMs);
      await agent.prompt(prompt);
      await agent.waitForIdle();
      const last = agent.state.messages.filter(message => message.role === 'assistant').at(-1);
      const cancelled = this.#journal.snapshot(handle).cancellationRequested;
      const stopConfirmed = this.#config.fixture; // Live tool effects require separate reconciliation.
      const finishedNormally = last?.stopReason === 'stop' && !run.limit && !run.toolFailed;
      if (finishedNormally) {
        this.#journal.transition(handle, 'completed', { stopConfirmed, output: { text: run.output }, artifactRefs: [] });
      } else if (cancelled) {
        this.#journal.transition(handle, stopConfirmed ? 'cancelled' : 'unknown', { stopConfirmed });
      } else if (run.limit || run.toolFailed || !last || ['error', 'aborted', 'length'].includes(last.stopReason)) {
        this.#journal.transition(handle, 'failed', { stopConfirmed,
          error: { code: run.limit ?? (run.toolFailed ? 'TOOL_FAILED' : 'MODEL_FAILED'), retryable: false,
            message: 'The prototype did not produce a successfully completed runtime turn.' } });
      } else {
        this.#journal.transition(handle, 'failed', { stopConfirmed,
          error: { code: 'INCOMPLETE_TURN', retryable: false, message: 'No normal final text turn was observed.' } });
      }
    } catch {
      // Do not export provider exceptions: they can contain endpoints, prompts or credentials.
      const cancelled = this.#journal.snapshot(handle).cancellationRequested;
      this.#journal.transition(handle, cancelled ? 'unknown' : 'failed', { stopConfirmed: false,
        error: { code: 'RUNTIME_FAILED', retryable: false, message: 'The runtime failed; external effects are not confirmed stopped.' } });
    } finally {
      clearTimeout(timeout);
      this.#journal.closeEvents(handle);
    }
  }

  async inspect(handle) { return this.#journal.snapshot(handle); }
  events(handle, afterCursor) { return this.#journal.events(handle, afterCursor); }

  async cancel(handle, requestId) {
    const snapshot = this.#journal.requestCancellation(handle, requestId);
    if (!terminal(snapshot.state)) this.#runs.get(handle.runId).agent?.abort();
    return snapshot;
  }

  async sendInput(handle, inputId, input) {
    requireAdditionalInput(await this.describe(), this.#journal.snapshot(handle));
    if (typeof inputId !== 'string' || !inputId.trim()) throw error('INVALID_INPUT', 'Input ID is required.');
    const prompt = promptOf(input);
    const run = this.#runs.get(handle.runId);
    if (run.inputs.has(inputId)) {
      if (run.inputs.get(inputId) !== prompt) throw error('INPUT_CONFLICT', 'Input ID already has different content.');
      return;
    }
    run.inputs.set(inputId, prompt);
    run.agent.steer({ role: 'user', content: [{ type: 'text', text: prompt }], timestamp: Date.now() });
  }

  async settle(handle) { this.#journal.snapshot(handle); await this.#runs.get(handle.runId).work; return this.inspect(handle); }
}
