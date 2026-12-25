'use strict';
// The browser client: one HTTP server for the files in web/ and a WebSocket (/ws) that puts each browser
// into the same Room as the SSH players. A browser gets the terminal text an SSH player gets, plus the map as
// tiles (layer.js) while it shows sprites. Browser players are guests: nothing they send is an identity.
//
// Messages are JSON text frames.
//   browser -> server  { name, password, tiles }  first, once    { k: 'keys' }    { tiles: true | false }
//   server -> browser  { o: 'terminal output' }   { m: { b, d } | null } map tiles   { bye: 'why' }, then it closes

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const T = require('./text');

const DIR = path.join(__dirname, 'web');
const FILES = { '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'], '/client.js': ['client.js', 'text/javascript'], '/screen.js': ['screen.js', 'text/javascript'], '/sprites.js': ['sprites.js', 'text/javascript'] };
const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache',
};
const MAX_MESSAGE = 4096;             // bytes in one message from a browser
const MAX_BUFFERED = 1 << 20;         // output queued for a browser that stopped reading: drop it
const HELLO_MS = 30000;               // connected -> in the lobby, or the connection is dropped
const PING_MS = 15000;                // a browser that misses two pings is gone
const ROWS = 31, COLS = 100;

const digest = s => crypto.createHash('sha256').update(String(s)).digest();
const sameHost = req => { try { return new URL(req.headers.origin).host === req.headers.host; } catch (_) { return false; } };

function startWeb(room, opts) {
  const files = new Map(Object.entries(FILES).map(([url, [name, type]]) => [url, { type: `${type}; charset=utf-8`, body: fs.readFileSync(path.join(DIR, name)) }]));
  const limit = Math.max(16, (opts.maxPlayers || 8) * 4);
  const server = http.createServer((req, res) => {
    const file = files.get(req.url.split('?')[0]);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { ...HEADERS, Allow: 'GET, HEAD' }); res.end(); return; }
    if (!file) { res.writeHead(404, HEADERS); res.end(); return; }
    res.writeHead(200, { ...HEADERS, 'Content-Type': file.type, 'Content-Length': file.body.length });
    res.end(req.method === 'HEAD' ? undefined : file.body);
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 10000;
  server.keepAliveTimeout = 5000;
  server.maxConnections = limit * 4;   // a page load takes a few connections beside its WebSocket
  room.web = true;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE, perMessageDeflate: false, clientTracking: true });
  const refuse = (sock, status) => { sock.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => sock.destroy()); };   // never wait for the other side to close
  server.on('upgrade', (req, sock, head) => {
    sock.on('error', () => sock.destroy());
    if (req.url !== '/ws') return refuse(sock, '404 Not Found');
    if (!sameHost(req)) return refuse(sock, '403 Forbidden');       // another site's page must not open a seat here
    if (wss.clients.size >= limit) return refuse(sock, '503 Service Unavailable');
    wss.handleUpgrade(req, sock, head, ws => accept(room, ws, opts));
  });
  const pinger = setInterval(() => {
    for (const ws of wss.clients) { if (ws.missed >= 2) ws.terminate(); else { ws.missed++; ws.ping(); } }
  }, PING_MS);
  pinger.unref();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host, () => {
      server.removeListener('error', reject);
      server.on('error', e => console.error(`[versus] web server error: ${e.message}`));
      resolve({ server, wss, port: server.address().port, close: () => { clearInterval(pinger); for (const ws of wss.clients) ws.terminate(); server.close(); server.closeAllConnections(); } });
    });
  });
}

function accept(room, ws, opts) {
  let member = null;
  const deadline = setTimeout(() => ws.terminate(), HELLO_MS);
  ws.missed = 0;
  const send = msg => {
    if (ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > MAX_BUFFERED) { ws.terminate(); return; }   // stopped reading
    ws.send(JSON.stringify(msg));
  };
  const bye = why => { send({ bye: why }); ws.close(1000); setTimeout(() => ws.terminate(), 2000).unref(); };
  const hello = msg => {
    if (opts.password && !crypto.timingSafeEqual(digest(msg.password || ''), digest(opts.password))) return bye(msg.password ? T.badPassword : T.needPassword);
    if (room.isFull()) return bye(T.webFull);
    clearTimeout(deadline);
    const conn = {
      name: typeof msg.name === 'string' ? msg.name : '', fp: null, rows: ROWS, cols: COLS, colorMode: 'truecolor',
      spritesOn: msg.tiles === true,
      write: str => { if (str) send({ o: str }); },
      sprites: m => send({ m }),
      close: () => bye(T.bye.trim()),
    };
    member = room.join(conn);
    console.log(`[versus] ${member.name} joined from a browser (${room.members.length} online)`);
  };
  ws.on('pong', () => { ws.missed = 0; });
  ws.on('message', (data, binary) => {
    let msg = null;
    if (!binary) try { msg = JSON.parse(data.toString()); } catch (_) { /* not ours */ }
    if (msg === null || typeof msg !== 'object') { ws.terminate(); return; }
    if (!member) { if (ws.readyState === ws.OPEN) hello(msg); return; }
    if (typeof msg.tiles === 'boolean' && msg.tiles !== member.conn.spritesOn) { member.conn.spritesOn = msg.tiles; room.spritesChanged(member); }
    if (typeof msg.k === 'string' && msg.k) room.input(member, Buffer.from(msg.k));
  });
  ws.on('close', () => { clearTimeout(deadline); if (member) room.leave(member); });
  ws.on('error', () => ws.terminate());
}

module.exports = { startWeb };
