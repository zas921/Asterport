// A protocol-only subprocess fixture. It is not an LLM or a real ACP agent.
import { createInterface } from 'node:readline';
const mode = process.argv[2] ?? 'normal';
const sessionId = 'fixture-session';
let promptId;
let permissionId = 500;
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const reply = (id, result) => send({ id, result });
const text = value => send({ method: 'session/update', params: { sessionId: mode === 'wrong-session' ? 'other-session' : sessionId,
  update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } } } });
const finish = stopReason => reply(promptId, { stopReason });

createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') {
    reply(message.id, { protocolVersion: mode === 'wrong-version' ? 999 : 1,
      agentInfo: { name: 'asterport-protocol-fixture', version: '1.0.0' }, agentCapabilities: {}, authMethods: [] });
  } else if (message.method === 'session/new') {
    reply(message.id, { sessionId });
  } else if (message.method === 'session/prompt') {
    promptId = message.id;
    text('fixture started');
    if (mode === 'cancel' || mode === 'cancel-race' || mode === 'timeout' || mode === 'wrong-session') return;
    if (mode === 'disconnect') process.exit(3);
    if (mode === 'permission' || mode === 'permission-no-reject') {
      send({ id: permissionId, method: 'session/request_permission', params: { sessionId,
        toolCall: { toolCallId: 'fixture-tool', title: 'Synthetic denied tool', status: 'pending', kind: 'other' },
        options: mode === 'permission' ? [
          { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
          { optionId: 'no', name: 'Deny', kind: 'reject_once' },
        ] : [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }] } });
    } else finish(mode === 'refusal' ? 'refusal' : 'end_turn');
  } else if (message.method === 'session/cancel') {
    if (mode === 'cancel') setTimeout(() => finish('cancelled'), 80);
    if (mode === 'cancel-race') finish('end_turn');
  } else if (message.id === permissionId && message.result) {
    text(message.result.outcome.outcome === 'selected' && message.result.outcome.optionId === 'no' ||
      message.result.outcome.outcome === 'cancelled' ? ' permission denied' : ' PERMISSION BUG');
    finish('end_turn');
  }
}).on('close', () => process.exit(0));
