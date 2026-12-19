import assert from 'node:assert/strict';
import { test } from 'node:test';
import { carrySay, collectHistory, countHistory, digestHistoryText, fullHistoryText, historyChoice } from '../agent-host/lib/agents/room-history.js';

test('history extraction reads both event spellings, joins tool results and keeps reasoning apart', () => {
  const events = [
    { type: 'user/message', data: { content: [{ type: 'text', text: 'first question' }] } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'why' }, { type: 'text', text: 'answer one' }] } } },
    { type: 'tool.call', name: 'bash', argsJson: '{"command":"ls"}', callId: 't1' },
    { type: 'tool.result', callId: 't1', blocks: [{ type: 'text', text: 'one.txt' }] },
    { type: 'user.message', text: 'second question' },
    { type: 'assistant.message', blocks: [{ type: 'reasoning', text: 'again' }, { type: 'text', text: 'answer two' }] },
  ];
  const items = collectHistory(events);
  assert.deepEqual(items.map(item => item.kind), ['messages', 'reasoning', 'messages', 'tools', 'messages', 'reasoning', 'messages']);
  assert.equal(items.find(item => item.kind === 'tools').output, 'one.txt');
  assert.deepEqual(countHistory(items, ['messages']), { messages: 4, tools: 0, reasoning: 0 });
});

test('compressed history covers every chosen item instead of keeping only recent ones, and full keeps everything', () => {
  const events = [];
  for (let i = 0; i < 120; i++) {
    events.push({ type: 'user.message', text: `question ${i}` });
    events.push({ type: 'assistant.message', blocks: [{ type: 'reasoning', text: `thinking ${i} ` + 'x'.repeat(300) }, { type: 'text', text: `answer ${i} ` + 'y'.repeat(300) }] });
  }
  const items = collectHistory(events), counts = countHistory(items, ['messages', 'tools', 'reasoning']);
  assert.deepEqual(counts, { messages: 240, tools: 0, reasoning: 120 });
  const digest = digestHistoryText(items, ['messages', 'tools', 'reasoning']);
  for (const needle of ['question 0', 'answer 0', 'question 119', 'answer 119', 'thinking 119']) assert(digest.text.includes(needle), `digest is missing ${needle}`);
  assert.equal(digest.counts.messages, 240);
  const whole = fullHistoryText(items, ['messages', 'tools', 'reasoning']);
  assert(whole.includes('question 0') && whole.includes('answer 119'));
  assert(whole.split('\n').filter(Boolean).length === 360);
  const say = carrySay('digest', digest.text, counts, digest.inline);
  assert(say.length <= 3600 || say.includes('attached imported history'), 'a room message stays within the channel size');
  assert.deepEqual(historyChoice({ mode: 'full', kinds: ['messages', 'nope'] }), { mode: 'full', kinds: ['messages'] });
  assert.deepEqual(historyChoice(false), { mode: 'off', kinds: ['messages', 'tools', 'reasoning'] });
});
