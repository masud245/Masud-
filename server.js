/*
 * StudyNest server — কোনো npm প্যাকেজ লাগে না (Node 18+).
 * চালানো:  node server.js   →  http://localhost:3000
 *
 * ডেটা সেভ হয় db.json ফাইলে (নিজে থেকেই তৈরি হবে)।
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const DB_FILE = path.join(ROOT, 'db.json');

/* ------------------------------------------------------------------
 * Firebase কনফিগ (Google Sign-in ও ক্লাউড ব্যাকআপের জন্য)
 * Firebase Console → Project settings → Your apps → Web app থেকে পাওয়া
 * কনফিগ এখানে বসান। ফাঁকা (null) থাকলে অ্যাপ লোকাল মোডে চলবে।
 * Authentication → Sign-in method → Google চালু থাকতে হবে।
 * ------------------------------------------------------------------ */
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyBgDjVOrR6i67h4K1iEP3SMLYxZXFWBWF4",
  authDomain: "studyzone-a067d.firebaseapp.com",
  projectId: "studyzone-a067d",
  storageBucket: "studyzone-a067d.firebasestorage.app",
  messagingSenderId: "62094262813",
  appId: "1:62094262813:web:f01a6597b895a19f103cf4",
  measurementId: "G-9ESGH43D46"
};
/* উদাহরণ:
const FIREBASE_CONFIG = {
  apiKey: "AIza....",
  authDomain: "your-app.firebaseapp.com",
  projectId: "your-app",
  appId: "1:123:web:abc"
};
*/

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#ffd93d"/><path d="M14 40c0-14 8-22 18-22s18 8 18 22c0 8-8 14-18 14S14 48 14 40z" fill="#9b6b43"/><path d="M20 42c0-8 5-13 12-13s12 5 12 13c0 6-5 10-12 10s-12-4-12-10z" fill="#f6e2bd"/><path d="M16 22l6 6-9 2zM48 22l-6 6 9 2z" fill="#9b6b43"/><circle cx="25" cy="31" r="7" fill="#fff"/><circle cx="39" cy="31" r="7" fill="#fff"/><circle cx="26" cy="32" r="3.4" fill="#1f2937"/><circle cx="38" cy="32" r="3.4" fill="#1f2937"/><path d="M29.5 37h5l-2.5 4z" fill="#f59e0b"/></svg>`;

/* ---------------- ডেটাবেস (JSON ফাইল) ---------------- */
let db = { users: {} };
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); if (!db.users) db.users = {}; } catch (e) { /* নতুন db */ }
let saveTimer = null;
function saveDb() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DB_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(db), err => { if (!err) fs.rename(tmp, DB_FILE, () => {}); });
  }, 400);
}
process.on('SIGINT', () => { try { fs.writeFileSync(DB_FILE, JSON.stringify(db)); } catch (e) {} process.exit(0); });
process.on('SIGTERM', () => { try { fs.writeFileSync(DB_FILE, JSON.stringify(db)); } catch (e) {} process.exit(0); });

/* ---------------- সাহায্যকারী ---------------- */
const rid = (n = 12) => crypto.randomBytes(n).toString('hex');
function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) {
    let c = ''; for (let i = 0; i < 6; i++) c += A[crypto.randomInt(A.length)];
    if (!Object.values(db.users).some(u => u.code === c)) return c;
  }
}
const cleanStr = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
function cleanAvatar(a) {
  a = a || {};
  const i = (v, lo, hi, d) => { v = parseInt(v, 10); return v >= lo && v <= hi ? v : d; };
  return { skin: i(a.skin, 0, 4, 0), glasses: i(a.glasses, 1, 7, 1), hair: i(a.hair, 1, 37, 1) };
}
const pubUser = u => ({ id: u.id, code: u.code, nick: u.nick, avatar: u.avatar, email: u.email || '' });
const isStudying = u => !!(u.presence && u.presence.studying && Date.now() - u.presence.ts < 90000);

/* সিম্পল রেট লিমিট (IP প্রতি মিনিটে ১২০ রিকোয়েস্ট) */
const hits = new Map();
setInterval(() => hits.clear(), 60000).unref();
function limited(ip) { const n = (hits.get(ip) || 0) + 1; hits.set(ip, n); return n > 120; }

function readBody(req, limit = 300 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}
function send(res, code, obj, headers = {}) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, headers));
  res.end(body);
}
function authUser(req, body) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : (body && body.token) || '';
  if (!token) return null;
  return Object.values(db.users).find(u => u.token === token) || null;
}

/* Firebase idToken যাচাই (Google সার্ভারে, কোনো প্যাকেজ ছাড়া) */
async function verifyFirebase(idToken) {
  if (!FIREBASE_CONFIG || !FIREBASE_CONFIG.apiKey) throw new Error('firebase not configured');
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(FIREBASE_CONFIG.apiKey), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken })
  });
  const j = await r.json();
  if (!r.ok || !j.users || !j.users[0]) throw new Error('invalid token');
  return { uid: j.users[0].localId, email: j.users[0].email || '', name: j.users[0].displayName || '' };
}

/* ---------------- API ---------------- */
async function api(req, res, url) {
  const route = req.method + ' ' + url.pathname;

  if (route === 'GET /api/config') return send(res, 200, { firebase: FIREBASE_CONFIG });

  if (route === 'GET /api/studying') {
    const list = Object.values(db.users).filter(isStudying);
    return send(res, 200, {
      count: list.length,
      members: list.slice(0, 12).map(u => ({ nick: u.nick, avatar: u.avatar, color: u.presence.color || '#6cc4f5' }))
    });
  }

  let body = {};
  if (req.method === 'POST' || req.method === 'PUT') body = await readBody(req);

  if (route === 'POST /api/register') {
    const nick = cleanStr(body.nick, 15) || 'Student';
    const avatar = cleanAvatar(body.avatar);
    if (body.idToken) {
      const info = await verifyFirebase(body.idToken);
      let u = Object.values(db.users).find(x => x.uid === info.uid);
      if (u) return send(res, 200, { token: u.token, user: pubUser(u), state: u.state || null, existing: true });
      u = { id: rid(6), token: rid(24), uid: info.uid, email: info.email, code: newCode(), nick, avatar, friends: [], created: Date.now() };
      db.users[u.id] = u; saveDb();
      return send(res, 200, { token: u.token, user: pubUser(u), state: null, existing: false });
    }
    const u = { id: rid(6), token: rid(24), email: '', code: newCode(), nick, avatar, friends: [], created: Date.now() };
    db.users[u.id] = u; saveDb();
    return send(res, 200, { token: u.token, user: pubUser(u), state: null, existing: false });
  }

  if (route === 'POST /api/google-lookup') { /* নতুন অ্যাকাউন্ট খোলার আগে দেখা: এই Google অ্যাকাউন্ট আগে থেকে আছে কিনা */
    const info = await verifyFirebase(body.idToken);
    const u = Object.values(db.users).find(x => x.uid === info.uid);
    return send(res, 200, { exists: !!u, email: info.email, name: info.name });
  }

  const me = authUser(req, body);
  if (!me) return send(res, 401, { error: 'unauthorized' });

  if (route === 'GET /api/me') return send(res, 200, { user: pubUser(me) });

  if (route === 'POST /api/profile') {
    if (body.nick != null) me.nick = cleanStr(body.nick, 15) || me.nick;
    if (body.avatar) me.avatar = cleanAvatar(body.avatar);
    saveDb(); return send(res, 200, { user: pubUser(me) });
  }

  if (route === 'POST /api/presence') {
    me.presence = {
      studying: !!body.studying,
      subject: cleanStr(body.subject, 30),
      color: /^#[0-9a-fA-F]{6}$/.test(body.color || '') ? body.color : '#6cc4f5',
      ts: Date.now()
    };
    if (body.day) me.today = { day: cleanStr(body.day, 10), min: Math.max(0, Math.min(1440, Math.round(+body.todayMin || 0))) };
    saveDb(); return send(res, 200, { ok: true });
  }

  if (route === 'GET /api/friends') {
    const day = cleanStr(url.searchParams.get('day'), 10);
    const out = me.friends.map(id => db.users[id]).filter(Boolean).map(f => ({
      id: f.id, nick: f.nick, avatar: f.avatar,
      studying: isStudying(f),
      subject: isStudying(f) ? f.presence.subject : '',
      color: f.presence ? f.presence.color : '#6cc4f5',
      todayMin: f.today && f.today.day === day ? f.today.min : 0
    }));
    return send(res, 200, { friends: out });
  }

  if (route === 'POST /api/friends/add') {
    const code = cleanStr(body.code, 6).toUpperCase();
    const f = Object.values(db.users).find(u => u.code === code);
    if (!f) return send(res, 404, { error: 'not_found' });
    if (f.id === me.id) return send(res, 400, { error: 'self' });
    if (!me.friends.includes(f.id)) me.friends.push(f.id);
    if (!f.friends.includes(me.id)) f.friends.push(me.id); /* দুই পক্ষেই বন্ধু */
    saveDb(); return send(res, 200, { ok: true, nick: f.nick });
  }

  if (route === 'POST /api/friends/remove') {
    me.friends = me.friends.filter(id => id !== body.id);
    const f = db.users[body.id]; if (f) f.friends = f.friends.filter(id => id !== me.id);
    saveDb(); return send(res, 200, { ok: true });
  }

  if (route === 'PUT /api/state') { /* ক্লাউড ব্যাকআপ — শুধু Google সাইন-ইন করা ইউজার */
    if (!me.uid) return send(res, 403, { error: 'google_only' });
    me.state = body.state || null; me.stateAt = Date.now(); saveDb();
    return send(res, 200, { ok: true, at: me.stateAt });
  }
  if (route === 'GET /api/state') {
    if (!me.uid) return send(res, 403, { error: 'google_only' });
    return send(res, 200, { state: me.state || null, at: me.stateAt || 0 });
  }

  if (route === 'POST /api/delete-account') {
    Object.values(db.users).forEach(u => { u.friends = (u.friends || []).filter(id => id !== me.id); });
    delete db.users[me.id]; saveDb(); return send(res, 200, { ok: true });
  }

  return send(res, 404, { error: 'not_found' });
}

/* ---------------- স্ট্যাটিক ফাইল ---------------- */
const SEC = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin'
};
function serveIndex(req, res) {
  fs.readFile(path.join(ROOT, 'index.html'), (err, data) => {
    if (err) { res.writeHead(500); return res.end('index.html পাওয়া যায়নি'); }
    res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }, SEC));
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const ip = req.socket.remoteAddress || '';
    if (url.pathname.startsWith('/api/')) {
      if (limited(ip)) return send(res, 429, { error: 'slow_down' });
      return await api(req, res, url);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    if (url.pathname === '/' || url.pathname === '/index.html') return serveIndex(req, res);
    if (url.pathname === '/favicon.svg' || url.pathname === '/favicon.ico') {
      res.writeHead(200, Object.assign({ 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' }, SEC));
      return res.end(FAVICON_SVG);
    }
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    /* অন্য সব পাথ → মূল পেজ (SPA) */
    return serveIndex(req, res);
  } catch (e) {
    const msg = e && e.message;
    if (!res.headersSent) send(res, msg === 'too large' ? 413 : 400, { error: msg || 'error' });
  }
});

server.listen(PORT, () => console.log('StudyNest চালু হয়েছে → http://localhost:' + PORT));
