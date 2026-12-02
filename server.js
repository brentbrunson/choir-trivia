// Bethesda Choir - Who's Who? trivia. Zero dependencies.
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const PORT = process.env.PORT || 3001;
const PUB = fs.existsSync(path.join(__dirname, 'public', 'play.html')) ? path.join(__dirname, 'public') : __dirname;
const HOST_KEY = process.env.HOST_KEY || '';
const hostOK = req => !HOST_KEY || req.headers['x-host-key'] === HOST_KEY;
const DATA = path.join(process.env.DATA_DIR || __dirname, 'data.json');

let setup = { roster: [], questions: [], duration: 20, submissions: [], submitters: [] };
try { setup = Object.assign(setup, JSON.parse(fs.readFileSync(DATA, 'utf8'))); } catch (e) {}
const save = () => { try { fs.writeFileSync(DATA, JSON.stringify(setup, null, 1)); } catch (e) { console.log('save failed', e.message); } };

const G = { phase: 'lobby', players: {}, qs: [], qi: -1, startAt: 0, endsAt: 0, answers: {} };
let timer = null;
const revoked = new Set(); // name+token pairs the host removed - they can't silently rejoin
const clients = new Map(); // res -> player name or ''

const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const canon = n => setup.roster.find(r => r.toLowerCase() === String(n || '').trim().toLowerCase());
const ranking = () => Object.values(G.players).sort((a, b) => b.score - a.score || a.t - b.t || a.name.localeCompare(b.name));
const curQ = () => G.qs[G.qi];
const eligible = () => { const q = curQ(); return Object.keys(G.players).filter(n => !q || n !== q.answer).length; };

function view(name) {
  const q = curQ(), r = ranking(), inQ = G.phase === 'question' || G.phase === 'reveal', shown = inQ || G.phase === 'stage';
  const v = {
    phase: G.phase, joined: r.length, qi: G.qi, total: G.qs.length, duration: setup.duration,
    endsAt: G.endsAt, now: Date.now(), answered: Object.keys(G.answers).length, eligible: eligible(),
    q: shown && q ? { fact: G.phase === 'stage' ? '' : q.fact, options: q.options } : null,
    reveal: G.phase === 'reveal' && q ? { correct: q.correct, subject: q.answer, dist: [0, 1, 2, 3].map(i => Object.values(G.answers).filter(a => a.choice === i).length) } : null,
    top: r.slice(0, 10).map(p => ({ name: p.name, score: p.score, gain: p.gain })),
  };
  if (name && G.players[name]) {
    const p = G.players[name], a = G.answers[name];
    v.me = { name, score: p.score, gain: p.gain, rank: r.findIndex(x => x.name === name) + 1,
             subject: !!(q && inQ && q.answer === name), answered: !!a, choice: a ? a.choice : -1 };
  }
  return v;
}
setInterval(() => { for (const res of clients.keys()) res.write(': ping\n\n'); }, 20000);
function push() { for (const [res, name] of clients) res.write('data: ' + JSON.stringify(view(name)) + '\n\n'); }

function stageQ(i) {   // show the 4 names; people stand; no question yet, no answering
  clearTimeout(timer);
  G.qi = i; G.phase = 'stage'; G.answers = {}; G.startAt = 0; G.endsAt = 0;
  for (const p of Object.values(G.players)) p.gain = 0;
  push();
}
function beginQ() {    // host reveals the question and the clock starts
  if (G.phase !== 'stage') return;
  G.phase = 'question'; G.startAt = Date.now(); G.endsAt = G.startAt + setup.duration * 1000;
  clearTimeout(timer); timer = setTimeout(reveal, setup.duration * 1000 + 600);
  push();
}
function reveal() {
  if (G.phase !== 'question') return;
  clearTimeout(timer);
  const q = curQ();
  for (const [name, a] of Object.entries(G.answers)) {
    const p = G.players[name]; if (!p) continue;
    if (a.choice === q.correct) {
      const remain = Math.max(0, G.endsAt - a.ms) / (setup.duration * 1000);
      p.gain = Math.round(500 + 500 * remain); p.score += p.gain; p.t += (a.ms - G.startAt) / 1000;
    }
  }
  G.phase = 'reveal'; push();
}
// Wrong-answer pool: people who joined on a phone AND sent in a fun fact.
const pool = () => Object.keys(G.players).filter(n => (setup.submitters || []).includes(n));
function buildQuestions() {
  const out = [], P = pool();
  for (const sq of setup.questions) {
    const ans = canon(sq.answer); if (!ans || !String(sq.fact || '').trim()) continue;
    let others = shuffle(P.filter(n => n !== ans)).slice(0, 3);
    // fallback only if the pool is too small: joined players, then the full roster
    if (others.length < 3) others = others.concat(shuffle(Object.keys(G.players).filter(n => n !== ans && !others.includes(n)))).slice(0, 3);
    if (others.length < 3) others = others.concat(shuffle(setup.roster.filter(n => n !== ans && !others.includes(n)))).slice(0, 3);
    const options = shuffle([ans, ...others]);
    out.push({ fact: sq.fact.trim(), answer: ans, options, correct: options.indexOf(ans) });
  }
  return out;
}
function host(b) {
  switch (b.action) {
    case 'start': {
      const qs = buildQuestions();
      if (!qs.length || setup.roster.length < 4) return 'Need at least 4 names and 1 question with a valid answer.';
      G.qs = qs; for (const p of Object.values(G.players)) { p.score = 0; p.t = 0; p.gain = 0; }
      stageQ(0); break; }
    case 'next':
      if (G.phase === 'stage') beginQ();
      else if (G.phase === 'question') reveal();
      else if (G.phase === 'reveal') { if (G.qi + 1 < G.qs.length) stageQ(G.qi + 1); else { G.phase = 'final'; push(); } }
      break;
    case 'reveal': reveal(); break;
    case 'extend': if (G.phase === 'question') { G.endsAt += 10000; clearTimeout(timer); timer = setTimeout(reveal, G.endsAt - Date.now() + 600); push(); } break;
    case 'reset': clearTimeout(timer); G.phase = 'lobby'; G.qi = -1; G.answers = {}; G.qs = [];
      for (const p of Object.values(G.players)) { p.score = 0; p.t = 0; p.gain = 0; } push(); break;
    case 'kick': { const p = G.players[b.name]; if (p) revoked.add(b.name + '\u0000' + p.token); delete G.players[b.name]; delete G.answers[b.name]; push(); break; }
    case 'clearplayers': G.players = {}; push(); break;
  }
  return '';
}

const lan = () => {
  const ips = [];
  for (const list of Object.values(os.networkInterfaces())) for (const i of list) if (i.family === 'IPv4' && !i.internal) ips.push(i.address);
  return ips.find(i => i.startsWith('192.168.')) || ips.find(i => i.startsWith('10.')) || ips[0] || 'localhost';
};
const pages = { '/': 'play.html', '/host': 'host.html', '/display': 'display.html', '/style.css': 'style.css', '/qrcode.js': 'qrcode.js' };
const pageFile = f => f;
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript' };
const json = (res, o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), url = u.pathname;
  if (url === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const name = u.searchParams.get('name') || '';
    clients.set(res, name); res.write('data: ' + JSON.stringify(view(name)) + '\n\n');
    req.on('close', () => clients.delete(res)); return;
  }
  if (url === '/api/info') { const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0], hostH = req.headers['x-forwarded-host'] || req.headers.host || (lan() + ':' + PORT); return json(res, { url: proto + '://' + hostH + '/' }); }
  if (url === '/api/auth') return json(res, { ok: hostOK(req), required: !!HOST_KEY });
  if (url === '/api/roster') return json(res, { roster: setup.roster, joined: Object.keys(G.players), pool: pool().length });
  if (url === '/api/setup' && req.method === 'GET') { if (!hostOK(req)) { res.writeHead(401); return res.end('{}'); } return json(res, setup); }
  if (req.method === 'POST' && url.startsWith('/api/')) {
    let body = ''; req.on('data', d => body += d);
    req.on('end', () => {
      let b = {}; try { b = JSON.parse(body || '{}'); } catch (e) {}
      if ((url === '/api/setup' || url === '/api/host') && !hostOK(req)) { res.writeHead(401); return res.end('{"ok":false,"error":"Wrong host key"}'); }
      if (url === '/api/setup') {
        if (Array.isArray(b.roster)) setup.roster = [...new Set(b.roster.map(s => String(s).trim()).filter(Boolean))].slice(0, 200);
        if (Array.isArray(b.questions)) setup.questions = b.questions.map(q => ({ fact: String(q.fact || '').slice(0, 300), answer: String(q.answer || '').trim() })).slice(0, 50);
        if (b.duration) setup.duration = Math.min(60, Math.max(5, parseInt(b.duration) || 20));
        if (Array.isArray(b.removeSubs)) setup.submissions = setup.submissions.filter(s => !b.removeSubs.includes(s.id));
        save(); return json(res, { ok: true, setup });
      }
      if (url === '/api/join') {
        const name = canon(b.name); if (!name || !b.token) return json(res, { ok: false, error: 'unknown' });
        if (revoked.has(name + '\u0000' + b.token)) return json(res, { ok: false, error: 'revoked' });
        const ex = G.players[name];
        if (ex && ex.token !== b.token) return json(res, { ok: false, error: 'taken' });
        if (!ex) G.players[name] = { name, token: b.token, score: 0, t: 0, gain: 0 };
        push(); return json(res, { ok: true, name });
      }
      if (url === '/api/leave') {
        const p = G.players[canon(b.name)];
        if (p && p.token === b.token) { delete G.players[p.name]; delete G.answers[p.name]; push(); }
        return json(res, { ok: true });
      }
      if (url === '/api/submit') {
        const name = canon(b.name), p = G.players[name], fact = String(b.fact || '').trim().slice(0, 240);
        if (!p || p.token !== b.token || !fact) return json(res, { ok: false });
        if (!setup.submitters.includes(name)) setup.submitters.push(name);
        setup.submissions.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name, fact }); save();
        return json(res, { ok: true });
      }
      if (url === '/api/answer') {
        const q = curQ(), p = G.players[b.name];
        if (G.phase === 'question' && q && p && p.token === b.token && b.name !== q.answer && !G.answers[b.name] &&
            Date.now() <= G.endsAt + 400 && [0, 1, 2, 3].includes(b.choice)) {
          G.answers[b.name] = { choice: b.choice, ms: Date.now() };
          if (Object.keys(G.answers).length >= eligible()) reveal(); else push();
          return json(res, { ok: true });
        }
        return json(res, { ok: false });
      }
      if (url === '/api/host') { const err = host(b); return json(res, { ok: !err, error: err }); }
      json(res, { ok: false });
    }); return;
  }
  const file = pages[url];
  if (!file) { res.writeHead(404); res.end('Not found'); return; }
  fs.readFile(path.join(PUB, file), (e, d) => {
    if (e) { res.writeHead(500); res.end('Missing ' + file); return; }
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'text/plain', 'Cache-Control': 'no-store' }); res.end(d);
  });
}).listen(PORT, '0.0.0.0', () => {
  console.log("\n  BETHESDA CHOIR - WHO'S WHO? is running\n");
  console.log('  Host controls (your Mac):  http://localhost:' + PORT + '/host');
  console.log('  Big screen / TV:           http://localhost:' + PORT + '/display');
  console.log('  CHOIR PHONE LINK:          http://' + lan() + ':' + PORT + '/   (also shown as a QR code on the big screen)');
  console.log('\n  Phones must be on the same Wi-Fi as this Mac. Leave this window open.\n');
});
