// Stored conversations seated in a room: their own session, history choices and answers from the original window.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stage } from './fixtures/room-stage.mjs';

const turn = (text, reasoning) => ({
  type: 'assistant/message',
  data: { message: { content: [...(reasoning ? [{ type: 'reasoning', text: reasoning }] : []), { type: 'text', text }] } },
});
const stored = [
  { type: 'user/message', data: { content: [{ type: 'text', text: 'hello old' }] } },
  turn('reply old', 'think old'),
  { type: 'tool/call', data: { name: 'bash', arguments: '{"command":"ls"}', callId: 'c1' } },
  { type: 'tool/result', data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'file.txt' }] } } },
];

test('an existing conversation is a seat of its own: it resumes, compresses its history and is not replaced', async t => {
  const saved = new Map([['a/old', { key: 'a/old', agent: 'a', label: 'A', title: '旧会话', cwd: '/work', updatedAt: 1 }]]);
  const history = new Map([['a/old', { events: stored, complete: true }]]);
  const s = await stage(t, ['a', 'b'], async ({ key, text }) => {
    if (/opened a room/.test(text)) { assert.equal(key, 'a/old'); return 'joined'; }
    return 'PASS';
  }, undefined, 'host', { saved, history });
  const id = await s.rooms.open({
    agents: ['b'], seats: [{ session: 'a/old', name: '老A', history: { mode: 'digest', kinds: ['messages', 'tools', 'reasoning'] } }],
    first: ['a/old'], cwd: '/work', text: 'join us',
  });
  await s.settle();
  assert(s.sessions.has('a/old'), 'the stored session was resumed');
  assert(!s.sessions.has('a/1'), 'no new session was started for it');
  assert.match(s.sessions.get('a/old').heard[0], /opened a room/, 'the room talks in the original conversation');
  const log = s.room(id), carry = log.all().find(record => record.carry);
  assert.ok(carry, 'a history note is in the room');
  assert.equal(carry.carry.mode, 'digest');
  assert.deepEqual(carry.carry.counts, { messages: 2, tools: 1, reasoning: 1 });
  assert.match(carry.say, /User: hello old/);
  assert.match(carry.say, /Assistant: reply old/);
  assert.match(carry.say, /Thinking: think old/);
  assert.match(carry.say, /Tool bash/);
  assert.equal(log.seats().get(carry.carry.seat).name, '老A');
  assert.equal(log.all().find(record => record.seatMirror?.seat === carry.carry.seat)?.seatMirror.on, true);
  const page = await s.rooms.carry({ room: id, id: carry.carry.id, limit: 50_000 });
  assert.match(page.data, /Assistant: reply old/);
  assert.equal(page.next, null);
});

test('full history keeps all of it in the room folder; history off writes no note; archived and already-seated sessions are refused', async t => {
  const saved = new Map([
    ['a/old', { key: 'a/old', agent: 'a', label: 'A', title: 'one', cwd: '/work' }],
    ['a/off', { key: 'a/off', agent: 'a', label: 'A', title: 'two', cwd: '/work' }],
    ['a/arch', { key: 'a/arch', agent: 'a', label: 'A', title: 'old', cwd: '/work', archived: true }],
  ]);
  const history = new Map([
    ['a/old', { events: stored, complete: true }],
    ['a/off', { events: stored, complete: true }],
    ['a/arch', { events: stored, complete: true }],
  ]);
  const s = await stage(t, ['a', 'b'], async ({ text }) => (/opened a room/.test(text) ? 'hello' : 'PASS'), undefined, 'host', { saved, history });
  const id = await s.rooms.open({
    agents: ['b'], seats: [{ session: 'a/old', history: { mode: 'full', kinds: ['messages'] } }],
    first: ['b'], cwd: '/work', text: 'start',
  });
  await s.settle();
  const log = s.room(id), full = log.all().find(record => record.carry);
  assert.equal(full.carry.mode, 'full');
  assert.deepEqual(full.carry.counts, { messages: 2, tools: 0, reasoning: 0 });
  assert.match(full.say, /attached in full/);
  const page = await s.rooms.carry({ room: id, id: full.carry.id, offset: 0, limit: 50_000 });
  assert.match(page.data, /"kind":"messages","role":"user","text":"hello old"/);
  assert.doesNotMatch(page.data, /think old/, 'unselected reasoning stays out of the whole history');
  const off = await s.rooms.addSeat({ room: id, session: 'a/off', history: { mode: 'off' } });
  await s.settle();
  assert(!s.room(id).all().some(record => record.carry?.seat === off.seat));
  await assert.rejects(s.rooms.addSeat({ room: id, session: 'a/old' }), /already a seat in this room/);
  await assert.rejects(s.rooms.open({ agents: ['b'], seats: [{ session: 'a/old' }], text: 'another' }), /already in room/);
  await assert.rejects(s.rooms.addSeat({ room: id, session: 'a/arch' }), /archived/);
  const now = await s.rooms.sessionOptions();
  assert.equal(now.sessions.find(row => row.key === 'a/old').seatedIn[0].room, id);
  assert.equal(now.sessions.find(row => row.key === 'a/off').seatedIn[0].room, id);
});

test('what is said in the original window comes back to the room, once, only while its switch is on', async t => {
  const saved = new Map([
    ['a/one', { key: 'a/one', agent: 'a', label: 'A', title: 'one', cwd: '/work' }],
    ['a/two', { key: 'a/two', agent: 'a', label: 'A', title: 'two', cwd: '/work' }],
  ]);
  const history = new Map([['a/one', { events: [], complete: true }], ['a/two', { events: [], complete: true }]]);
  const s = await stage(t, ['a', 'b'], async ({ text }) => {
    if (/opened a room/.test(text)) return 'hello';
    if (/direct/.test(text)) return 'from the original window';
    return 'PASS';
  }, undefined, 'host', { saved, history });
  const one = await s.rooms.open({ agents: [], seats: [{ session: 'a/one' }], cwd: '/work', text: 'room one' });
  await s.settle();
  const two = await s.rooms.open({ agents: [], seats: [{ session: 'a/two', mirror: false }], cwd: '/work', text: 'room two' });
  await s.settle();
  const before = s.sessions.get('b/1')?.turns ?? 0;
  await s.talk('a/one', 'direct question one');
  await s.settle();
  const mirrored = s.room(one).all().find(record => record.mirror);
  assert.ok(mirrored, 'the direct answer comes back');
  assert.equal(mirrored.by, 'a');
  assert.match(mirrored.say, /from the original window/);
  await s.talk('a/two', 'direct question two');
  await s.settle();
  assert(!s.room(two).all().some(record => record.mirror), 'switched off, nothing is mirrored');
  assert.equal(s.sessions.get('b/1')?.turns ?? 0, before, 'mirroring wakes nobody');
});
