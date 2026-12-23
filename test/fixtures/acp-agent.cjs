#!/usr/bin/env node
const lines = require('node:readline').createInterface({ input: process.stdin });
const send = (msg) => console.log(JSON.stringify({ jsonrpc: '2.0', ...msg }));
let turn;
const update = (update) =>
  send({ method: 'session/update', params: { sessionId: 'session', update } });
lines.on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (method === 'initialize')
    send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  if (method === 'session/new') send({ id, result: { sessionId: 'session' } });
  if (method === 'session/prompt') {
    turn = id;
    update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'First chunk' },
    });
    update({
      sessionUpdate: 'tool_call',
      toolCallId: 'call',
      title: 'Read project',
      status: 'pending',
    });
    send({
      id: 111,
      method: 'session/request_permission',
      params: {
        sessionId: 'session',
        toolCall: { toolCallId: 'call', title: 'Read project', rawInput: { file: 'hello.txt' } },
        options: [
          { optionId: 'yes', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'forever', kind: 'allow_always', name: 'Always' },
        ],
      },
    });
  }
  if (method === 'session/cancel') {
    send({ id: turn, result: { stopReason: 'cancelled' } });
    turn = null;
  }
  if (id === 111 && result && turn) {
    update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: result.outcome.optionId === 'yes' ? 'Allowed' : 'Denied' },
    });
    send({ id: turn, result: { stopReason: 'end_turn' } });
    turn = null;
  }
});
