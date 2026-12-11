'use strict';
// Lobby chat, quick taunts, and the countdown bell (Room with plain-object connections).
const test = require('node:test');
const assert = require('node:assert');
const { buildGame } = require('../server');
const { Room } = require('../room');
const T = require('../text');

const game = buildGame();
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await wait(20); }
  throw new Error('timed out waiting for condition');
}
const conn = (name, out = []) => ({ name, rows: 31, cols: 100, colorMode: 'truecolor', out, write: s => out.push(s), close() {} });
const key = (room, m, s) => room.input(m, Buffer.from(s));

test('a typed chat line reaches every lobby, cleaned and length-limited; q and digits are letters while typing', async () => {
  const room = new Room({ build: game, autoStartMs: 0 });
  try {
    const [a, b] = ['ann', 'bob'].map(n => room.join(conn(n)));
    key(room, a, 't');
    assert.strictEqual(a.typing, '');
    key(room, a, 'quick 1\x07\x1b[Ad');          // bell and arrow key dropped, q does not leave
    key(room, a, 'X\x7f');                        // Backspace
    assert.strictEqual(a.typing, 'quick 1d');
    await until(() => /Say: quick 1d_/.test(a.lobbyText));
    key(room, a, '\r');
    assert.strictEqual(a.typing, null);
    assert.ok(room.members.includes(a), 'still in the room');
    await until(() => /ann: quick 1d/.test(b.lobbyText) && /ann: quick 1d/.test(a.lobbyText));
    assert.strictEqual(room.phase, 'lobby', 'Enter that sends a line does not ready up');
    assert.ok(!a.ready);
    key(room, b, 't');
    key(room, b, 'y'.repeat(100) + '\r');
    assert.strictEqual(room.chat.at(-1).text, 'y'.repeat(60));
    key(room, b, 't');                            // Esc at the end of a chunk cancels
    key(room, b, 'abc');
    key(room, b, '\x1b');
    assert.strictEqual(b.typing, null);
    assert.strictEqual(room.chat.length, 2);
    // A line sent some other way (say) is cleaned too: nothing but printable ASCII reaches a terminal.
    room.say(b, '\x1b[2Jhi\x9b there\r\n');
    assert.strictEqual(room.chat.at(-1).text, '[2Jhithere');
  } finally { room.close(); }
});

test('quick taunts on 1-4, rate-limited per member; the lobby keeps the recent lines only', async () => {
  const room = new Room({ build: game, autoStartMs: 0 });
  try {
    const [a, b] = ['ann', 'bob'].map(n => room.join(conn(n)));
    key(room, a, '1');
    assert.deepStrictEqual(room.chat.at(-1), { name: 'ann', text: T.taunts[0] });
    key(room, a, '2');
    key(room, a, '3');
    key(room, a, '4');                            // fourth line inside the window: dropped
    assert.strictEqual(room.chat.length, 3);
    key(room, b, '4');                            // the limit is per member
    assert.deepStrictEqual(room.chat.at(-1), { name: 'bob', text: T.taunts[3] });
    for (const t of b.sent) b.sent[b.sent.indexOf(t)] = t - 60000;   // bob's window has passed
    key(room, b, '1'); key(room, b, '2'); key(room, b, '3');
    assert.strictEqual(room.chat.length, 5, 'only the recent lines are kept');
    assert.deepStrictEqual(room.chat.map(c => c.text), [T.taunts[2], T.taunts[3], T.taunts[0], T.taunts[1], T.taunts[2]]);
    await until(() => b.lobbyText && b.lobbyText.includes(`bob: ${T.taunts[2]}`));
    assert.ok(!b.lobbyText.includes(`ann: ${T.taunts[1]}`), 'the oldest lines have scrolled off');
  } finally { room.close(); }
});

test('a full lobby at 100x31 still shows chat and the key line', async () => {
  let n = 1;
  const room = new Room({ build: game, seed: () => n++, autoStartMs: 0, countdownMs: 0, endScreenMs: 0 });
  try {
    const ms = Array.from({ length: 8 }, (_, i) => room.join(conn(`p${i}`)));
    for (const m of ms) key(room, m, '\r');
    await until(() => room.phase === 'race');
    for (const m of ms) key(room, m, '\x03');
    await until(() => room.phase === 'lobby' && room.lastResults);
    for (const m of ms.slice(0, 5)) key(room, m, '1');
    const lines = room.lobbyLines(ms[0]);
    assert.ok(lines.length <= 30, `${lines.length} lines`);
    assert.strictEqual(lines.at(-1), T.lobbyKeysRematch);
    assert.strictEqual(lines.filter(l => l.includes(`: ${T.taunts[0]}`)).length, 5, lines.join('\n'));
    assert.ok(lines.some(l => /^ {2}1\. /.test(l)), 'the winner still shows');
  } finally { room.close(); }
});

test('the countdown rings the bell on each count and at go', async () => {
  const room = new Room({ build: game, autoStartMs: 0, countdownMs: 2000 });
  const bells = c => c.out.join('').split('\x07').length - 1;
  try {
    const [a, b] = ['ann', 'bob'].map(n => room.join(conn(n)));
    key(room, a, '\r');
    assert.strictEqual(bells(a.conn), 0, 'no bell before everyone is ready');
    key(room, b, '\r');
    assert.strictEqual(room.phase, 'countdown');
    assert.strictEqual(bells(a.conn), 1, 'first count');
    await until(() => room.phase === 'race');
    assert.strictEqual(bells(a.conn), 3, '2, 1, go');
    assert.strictEqual(bells(b.conn), 3);
  } finally { room.close(); }
});
