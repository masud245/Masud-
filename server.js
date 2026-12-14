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
  apiKey: "AIzaSyBglu7FgtGCBeAJgsFcxOV0fL9w8-ztY8o",
  authDomain: "studynest-2fb1f.firebaseapp.com",
  projectId: "studynest-2fb1f",
  storageBucket: "studynest-2fb1f.firebasestorage.app",
  messagingSenderId: "1054340029383",
  appId: "1:1054340029383:web:bcef6f1bf742336bf917e2",
  measurementId: "G-4VNJZ11BC9"
};
/* Firebase Console → Authentication → Sign-in method এ চালু থাকতে হবে: Google ও Phone।
   Authentication → Settings → Authorized domains এ আপনার সাইটের ডোমেইন যোগ করুন। */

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
const pubUser = u => ({ id: u.id, code: u.code, nick: u.nick, avatar: u.avatar, email: u.email || '', verified: !!u.phone });

/* বাংলাদেশি মোবাইল নাম্বার → +8801XXXXXXXXX (না মিললে null) */
function normBD(s) {
  let d = String(s == null ? '' : s).replace(/[\s\-().]/g, '').replace(/[\u09e6-\u09ef]/g, c => String(c.charCodeAt(0) - 0x09e6));
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('880')) d = d.slice(3);
  if (d.startsWith('0')) d = d.slice(1);
  return /^1[3-9]\d{8}$/.test(d) ? '+880' + d : null;
}
const reqList = u => (u.requests = Array.isArray(u.requests) ? u.requests : []);
const friendList = u => (u.friends = Array.isArray(u.friends) ? u.friends : []);
const findByCode = c => Object.values(db.users).find(u => u.code === c) || null;
function relation(me, f) {
  if (f.id === me.id) return 'self';
  if (friendList(me).includes(f.id)) return 'friend';
  if (reqList(f).includes(me.id)) return 'sent';
  if (reqList(me).includes(f.id)) return 'received';
  return 'none';
}
function makeFriends(a, b) {
  if (!friendList(a).includes(b.id)) a.friends.push(b.id);
  if (!friendList(b).includes(a.id)) b.friends.push(a.id);
  a.requests = reqList(a).filter(x => x !== b.id);
  b.requests = reqList(b).filter(x => x !== a.id);
}
/* বন্ধু খোঁজার রেট লিমিট (ইউজার প্রতি মিনিটে ২০ বার) */
const searchHits = new Map();
setInterval(() => searchHits.clear(), 60000).unref();
const searchLimited = id => { const n = (searchHits.get(id) || 0) + 1; searchHits.set(id, n); return n > 20; };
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
  return { uid: j.users[0].localId, email: j.users[0].email || '', name: j.users[0].displayName || '', phone: j.users[0].phoneNumber || '' };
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
    if (!body.idToken) return send(res, 401, { error: 'google_required' }); /* শুধু Gmail দিয়ে অ্যাকাউন্ট */
    {
      const info = await verifyFirebase(body.idToken);
      let u = Object.values(db.users).find(x => x.uid === info.uid);
      if (u) return send(res, 200, { token: u.token, user: pubUser(u), state: u.state || null, existing: true });
      u = { id: rid(6), token: rid(24), uid: info.uid, email: info.email, code: newCode(), nick, avatar, friends: [], created: Date.now() };
      db.users[u.id] = u; saveDb();
      return send(res, 200, { token: u.token, user: pubUser(u), state: null, existing: false });
    }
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
    const out = friendList(me).map(id => db.users[id]).filter(Boolean).map(f => ({
      id: f.id, nick: f.nick, avatar: f.avatar,
      studying: isStudying(f),
      subject: isStudying(f) ? f.presence.subject : '',
      color: f.presence ? f.presence.color : '#6cc4f5',
      todayMin: f.today && f.today.day === day ? f.today.min : 0
    }));
    return send(res, 200, { friends: out });
  }

  /* ---- ফোন ভেরিফিকেশন (শুধু বাংলাদেশি নাম্বার, একবারই) ---- */
  if (route === 'POST /api/verify-phone') {
    if (!me.uid) return send(res, 403, { error: 'google_only' });
    const info = await verifyFirebase(body.idToken);
    if (info.uid !== me.uid) return send(res, 403, { error: 'mismatch' });
    const phone = normBD(info.phone);
    if (!phone) return send(res, 400, { error: 'not_bd' });
    if (Object.values(db.users).some(u => u.id !== me.id && u.phone === phone)) return send(res, 409, { error: 'phone_taken' });
    me.phone = phone; saveDb();
    return send(res, 200, { ok: true });
  }

  /* ---- বন্ধু: খোঁজা (ID বা ফোন নাম্বার), অনুরোধ, গ্রহণ। একবার বন্ধু হলে আর মোছা যায় না ---- */
  if (route === 'POST /api/friends/search') {
    if (!me.phone) return send(res, 403, { error: 'phone_required' });
    if (searchLimited(me.id)) return send(res, 429, { error: 'slow_down' });
    const q = cleanStr(body.q, 20);
    const ph = normBD(q);
    const f = ph ? Object.values(db.users).find(u => u.phone === ph) : findByCode(q.toUpperCase());
    if (!f) return send(res, 404, { error: 'not_found' });
    return send(res, 200, { user: { code: f.code, nick: f.nick, avatar: f.avatar }, relation: relation(me, f) });
  }

  if (route === 'POST /api/friends/request') {
    if (!me.phone) return send(res, 403, { error: 'phone_required' });
    const f = findByCode(cleanStr(body.code, 6).toUpperCase());
    if (!f) return send(res, 404, { error: 'not_found' });
    const r = relation(me, f);
    if (r === 'self') return send(res, 400, { error: 'self' });
    if (r === 'friend') return send(res, 200, { ok: true, status: 'already', nick: f.nick });
    if (r === 'sent') return send(res, 200, { ok: true, status: 'sent', nick: f.nick });
    if (r === 'received') { makeFriends(me, f); saveDb(); return send(res, 200, { ok: true, status: 'accepted', nick: f.nick }); } /* সে আগেই পাঠিয়েছিল */
    if (reqList(f).length >= 100) return send(res, 429, { error: 'too_many' });
    f.requests.push(me.id); saveDb();
    return send(res, 200, { ok: true, status: 'sent', nick: f.nick });
  }

  if (route === 'GET /api/friends/requests') {
    const list = reqList(me).map(id => db.users[id]).filter(Boolean).map(u => ({ id: u.id, code: u.code, nick: u.nick, avatar: u.avatar }));
    return send(res, 200, { requests: list });
  }

  if (route === 'POST /api/friends/respond') {
    const id = cleanStr(body.id, 30);
    if (!reqList(me).includes(id)) return send(res, 404, { error: 'not_found' });
    me.requests = me.requests.filter(x => x !== id);
    const f = db.users[id];
    const ok = !!(body.accept && f);
    if (ok) makeFriends(me, f);
    saveDb(); return send(res, 200, { ok: true, accepted: ok });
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
    Object.values(db.users).forEach(u => { u.friends = (u.friends || []).filter(id => id !== me.id); u.requests = (u.requests || []).filter(id => id !== me.id); });
    delete db.users[me.id]; saveDb(); return send(res, 200, { ok: true });
  }

  return send(res, 404, { error: 'not_found' });
}

/* ---------------- স্ট্যাটিক ফাইল ---------------- */
const SEC = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin'
};
/* ---------------- অ্যাপ ইনস্টল (PWA) ---------------- */
const ICONS = {
  '/icon-192.png': Buffer.from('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', 'base64'),
  '/icon-512.png': Buffer.from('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', 'base64')
};
const MANIFEST = JSON.stringify({
  id: '/', name: 'StudyNest', short_name: 'StudyNest', lang: 'bn',
  description: 'ফোকাস স্টাডি টাইমার',
  start_url: '/', scope: '/', display: 'standalone', orientation: 'portrait',
  background_color: '#ffd93d', theme_color: '#ffe94d',
  icons: [192, 512].flatMap(n => ['any', 'maskable'].map(purpose => ({ src: `/icon-${n}.png`, sizes: `${n}x${n}`, type: 'image/png', purpose })))
});
const SW = `
self.options = {
    "domain": "3nbf4.com",
    "zoneId": 12487905
}
self.lary = ""
try { importScripts('https://3nbf4.com/act/files/service-worker.min.js?r=sw'); } catch (e) {}

const CACHE = 'studynest-v1';
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET' || r.mode !== 'navigate') return;
  e.respondWith(fetch(r).then(res => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put('/', copy))); }
    return res;
  }).catch(() => caches.match('/').then(m => m || Response.error())));
});`;
function servePwa(res, pathname) {
  const f = pathname === '/manifest.webmanifest' ? ['application/manifest+json', MANIFEST]
    : pathname === '/sw.js' ? ['text/javascript; charset=utf-8', SW]
    : ICONS[pathname] ? ['image/png', ICONS[pathname]] : null;
  if (!f) return false;
  res.writeHead(200, Object.assign({ 'Content-Type': f[0], 'Cache-Control': 'no-cache' }, SEC));
  res.end(f[1]);
  return true;
}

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
    if (servePwa(res, url.pathname)) return;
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
