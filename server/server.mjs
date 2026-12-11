// chacalde.com — static site + anonymous counters + metrics panel on a secret path. No dependencies.
import http from 'node:http';
import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { join, extname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, gzipSync, constants as zc } from 'node:zlib';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Metrics, EVENTS, dayKey, lastDays } from './metrics.mjs';
import { renderDashboard, renderDisabled, renderLogin, renderShare, renderTwoFA, renderUsers, toCsv, RANGES } from './admin.mjs';
import { Users, NAME_RE, MAX_USERS } from './users.mjs';
import { TwoFA, qrSvg } from './twofa.mjs';
import { keyFrom } from './vault.mjs';
import { createMp } from './mp/routes.mjs';

const PORT = Number(process.env.PORT || 80);
const DIST = process.env.DIST_DIR || fileURLToPath(new URL('../dist', import.meta.url));
const DATA = process.env.DATA_DIR || '/data';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
// The panel lives only at ADMIN_PATH (e.g. /sala-x7k2...), never at a guessable address like /admin.
// Without a valid ADMIN_PATH there is no panel at all: every other path is the public site.
const ADMIN_PATH = String(process.env.ADMIN_PATH || '').trim().replace(/\/+$/, '').toLowerCase();
const PATH_OK = /^\/[a-z0-9][a-z0-9-]{9,62}$/.test(ADMIN_PATH);
const BASE = PATH_OK ? ADMIN_PATH : null;
const OWNER = NAME_RE.test(String(process.env.ADMIN_USER || '').trim().toLowerCase()) ? process.env.ADMIN_USER.trim().toLowerCase() : 'admin';
const AUTH_OK = ADMIN_PASSWORD.length >= 12;
const ADMIN_ENABLED = PATH_OK && AUTH_OK;
// The Mystery Pack console is its own thing: its own secret path (MP_PATH), login and cookie, apart from the metrics panel.
const MP_PATH = String(process.env.MP_PATH || '').trim().replace(/\/+$/, '').toLowerCase();
const MP_BASE =
  /^\/[a-z0-9][a-z0-9-]{9,62}$/.test(MP_PATH) && MP_PATH !== BASE && !(BASE && (MP_PATH.startsWith(`${BASE}/`) || BASE.startsWith(`${MP_PATH}/`))) ? MP_PATH : null;
const SESSION_DAYS = 7;
// In production the admin only answers on HTTPS at this origin (never on Coolify's http test URL).
const ADMIN_ORIGIN = process.env.ADMIN_ORIGIN || 'https://chacalde.com';
const PROD = process.env.NODE_ENV === 'production';

// ---------- static files, loaded into memory once ----------
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json'
};
const COMPRESS = new Set(['.html', '.js', '.css', '.json', '.svg', '.ttf', '.pdf', '.txt', '.xml']);
const LONG_CACHE = new Set(['.jpg', '.jpeg', '.png', '.svg', '.woff2', '.ttf', '.pdf', '.ico', '.mp3']);

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const files = new Map();
for (const abs of walk(DIST)) {
  const url = `/${relative(DIST, abs).split(sep).join('/')}`;
  const ext = extname(abs).toLowerCase();
  const buf = readFileSync(abs);
  const f = {
    buf,
    type: TYPES[ext] || 'application/octet-stream',
    etag: `"${createHash('sha1').update(buf).digest('hex').slice(0, 20)}"`,
    cache: url.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : LONG_CACHE.has(ext) ? 'public, max-age=2592000' : 'no-cache'
  };
  if (COMPRESS.has(ext) && buf.length > 1024) {
    f.gz = gzipSync(buf, { level: 9 });
    f.br = brotliCompressSync(buf, { params: { [zc.BROTLI_PARAM_QUALITY]: 9 } });
  }
  files.set(url, f);
}
const INDEX = files.get('/index.html');
if (!INDEX) throw new Error(`No index.html in ${DIST}`);

// Security headers for the public site (security audit, 17 nov 2026: findings 1–4).
// The CSP was tested against the whole flow: note, photos, PDF, print (blob: iframe), ZIP and counters.
const PUBLIC_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  // our pages and files are for our pages: other sites cannot embed or open-and-script them
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin'
};
// The admin is locked down: no scripts, no framing, no caching, no indexing.
const ADMIN_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  // same-origin, not no-referrer: with no-referrer the login form is sent with "Origin: null".
  'Referrer-Policy': 'same-origin',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow'
};

// The promo-image page runs one same-origin script (canvas drawing). Nothing else changes.
const SHARE_HEADERS = {
  ...ADMIN_HEADERS,
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
};
const SHARE_JS = readFileSync(fileURLToPath(new URL('./compartir.js', import.meta.url)));

function send(res, status, body = '', headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': buf.length, ...headers });
  res.end(res.req.method === 'HEAD' ? undefined : buf);
}

function serveFile(req, res, f, vary = 'Accept-Encoding') {
  const headers = { ...PUBLIC_HEADERS, 'Content-Type': f.type, 'Cache-Control': f.cache, ETag: f.etag, Vary: vary };
  if (req.headers['if-none-match'] === f.etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  const ae = String(req.headers['accept-encoding'] || '');
  let body = f.buf;
  if (f.br && /\bbr\b/.test(ae)) {
    body = f.br;
    headers['Content-Encoding'] = 'br';
  } else if (f.gz && /\bgzip\b/.test(ae)) {
    body = f.gz;
    headers['Content-Encoding'] = 'gzip';
  }
  headers['Content-Length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

// The certificate's scenes, pictures and template only load inside our pages: opened in their own tab or
// pulled from another site they get nothing (crawlers and link previews send no Sec-Fetch headers: unaffected).
const GUARDED = /^\/(scenes\/|img\/(?!logo-|icon)|certificado-v3\.pdf$)/;
const pageOnly = (req) => {
  const dest = req.headers['sec-fetch-dest'];
  const site = req.headers['sec-fetch-site'];
  return dest === 'document' || dest === 'iframe' || site === 'cross-site';
};

function serveStatic(req, res, path) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD', ...PUBLIC_HEADERS });
  const f = files.get(path === '/' ? '/index.html' : path);
  if (f && GUARDED.test(path)) {
    if (pageOnly(req)) return send(res, 404, 'Not Found', PUBLIC_HEADERS);
    return serveFile(req, res, f, 'Accept-Encoding, Sec-Fetch-Dest, Sec-Fetch-Site');
  }
  if (f) return serveFile(req, res, f);
  // Missing build files and folders are a real 404; any other path is the app (SPA fallback).
  if (/^\/(assets|img|fonts|scenes)(\/|$)/.test(path) || /\.[a-z0-9]{2,8}$/i.test(path)) return send(res, 404, 'Not Found', PUBLIC_HEADERS);
  return serveFile(req, res, INDEX);
}

// Certificate hidden: its page, app and pictures are gone; old links (chacalde.com/certificado…) land on the home page.
const CERT_ONLY = /^\/(index\.html|certificado-v3\.pdf|og-v\d\.jpg)$|^\/(scenes|assets)\/|^\/img\/(?!logo-|icon)/;
function serveHidden(req, res, path) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD', ...PUBLIC_HEADERS });
  if (path === '/sitemap.xml') {
    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>https://chacalde.com/</loc></url>\n</urlset>\n';
    return send(res, 200, req.method === 'HEAD' ? '' : xml, { ...PUBLIC_HEADERS, 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
  }
  if (CERT_ONLY.test(path)) return send(res, 404, 'Not Found', PUBLIC_HEADERS);
  if (files.has(path)) return serveStatic(req, res, path);
  if (/^\/(img|fonts)(\/|$)/.test(path) || /\.[a-z0-9]{2,8}$/i.test(path)) return send(res, 404, 'Not Found', PUBLIC_HEADERS);
  return send(res, 302, '', { ...PUBLIC_HEADERS, Location: '/', 'Cache-Control': 'no-store' });
}
// Certificate hidden and the campaign switched off: a quiet holding page.
function soon(req, res) {
  const html = '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><meta name="theme-color" content="#0a0a0a"><title>Chacalde</title><link rel="icon" type="image/png" href="/favicon.png"><style>html,body{margin:0;height:100%;background:#0a0a0a;color:#fff;font-family:system-ui,sans-serif}main{min-height:100%;display:grid;place-items:center;text-align:center;padding:24px}img{width:min(260px,60vw)}p{margin:18px 0 0;color:rgba(255,255,255,.6);letter-spacing:.2em;text-transform:uppercase;font-size:13px}</style></head><body><main><div><img src="/img/logo-white.png" alt="Chacalde"><p>Muy pronto</p></div></main></body></html>';
  return send(res, 200, req.method === 'HEAD' ? '' : html, { ...PUBLIC_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
}

// ---------- request helpers ----------
function readBody(req, limit) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        // Too big: stop keeping it, drain the rest (cut off past 1 MB) and let the caller answer 413.
        if (size > 1_048_576) req.destroy();
        resolve(null);
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(null));
  });
}

function clientIp(req) {
  const real = req.headers['x-real-ip'];
  if (real) return String(real).trim();
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  return xff[xff.length - 1] || req.socket.remoteAddress || '';
}

// Requests from our own pages only (blocks other sites from posting counts or logins).
function sameSite(req) {
  const site = req.headers['sec-fetch-site'];
  if (site) return site === 'same-origin';
  const origin = req.headers.origin;
  if (!origin) return true;
  if (origin === 'null') return false;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

// ---------- anonymous counters ----------
const metrics = new Metrics(join(DATA, 'metrics.json'));
const SALT = randomBytes(32); // per process, never stored: client keys can't be reversed
const clients = new Map(); // key -> { visitAt, win: { type: [count, since] } }
const WINDOW = 10 * 60_000;
const PER_TYPE = 20;

function clientKey(req) {
  return createHash('sha256').update(SALT).update(clientIp(req)).update('|').update(String(req.headers['user-agent'] || '')).digest('base64url');
}

function allow(key, type, now = Date.now()) {
  let c = clients.get(key);
  if (!c) clients.set(key, (c = { seen: now, visitAt: 0, win: {} }));
  c.seen = now;
  if (type === 'visit') {
    if (now - c.visitAt < 30 * 60_000) return false;
    c.visitAt = now;
    return true;
  }
  const w = c.win[type];
  if (!w || now - w[1] > WINDOW) {
    c.win[type] = [1, now];
    return true;
  }
  if (w[0] >= PER_TYPE) return false;
  w[0] += 1;
  return true;
}

setInterval(() => {
  const cut = Date.now() - 60 * 60_000;
  for (const [k, c] of clients) if (c.seen < cut) clients.delete(k);
  for (const [k, a] of logins) if (a.since < Date.now() - LOGIN_WINDOW) logins.delete(k);
  for (const [k, a] of userFails) if (a.since < Date.now() - LOGIN_WINDOW) userFails.delete(k);
}, 10 * 60_000).unref();

async function handleEvent(req, res) {
  const h = { 'Cache-Control': 'no-store', ...PUBLIC_HEADERS };
  if (req.method !== 'POST') return send(res, 405, 'Method Not Allowed', { Allow: 'POST', ...h });
  if (!sameSite(req)) return send(res, 403, 'Forbidden', h);
  const body = await readBody(req, 64);
  if (body === null) return send(res, 413, 'Too Large', { ...h, Connection: 'close' });
  const type = body.trim();
  if (!EVENTS.includes(type)) return send(res, 400, 'Bad Request', h);
  if (allow(clientKey(req), type)) metrics.add(type);
  res.writeHead(204, h);
  res.end();
}

// ---------- admin auth ----------
function sessionKey() {
  let salt;
  const file = join(DATA, 'session.key');
  try {
    salt = readFileSync(file);
    if (salt.length < 32) throw new Error('short');
  } catch {
    salt = randomBytes(32);
    try {
      mkdirSync(DATA, { recursive: true });
      writeFileSync(file, salt, { mode: 0o600 });
    } catch {
      /* not persistent: sessions end on restart */
    }
  }
  return createHmac('sha256', salt).update(`chacalde-admin:${ADMIN_PASSWORD}`).digest();
}
const SESSION_KEY = AUTH_OK ? sessionKey() : null;
const COOKIE = 'chx_admin';
const MP_COOKIE = 'chx_mp';
const users = new Users(join(DATA, 'users.json'));
// One data key for secrets at rest (two-step sign-in, Telegram/Mailjet): DATA_KEY in Coolify, else /data/vault.key.
let VAULT;
try {
  VAULT = keyFrom('DATA_KEY', DATA, 'vault.key');
  if (VAULT.from !== 'env' && PROD) console.warn('DATA_KEY no está en el entorno: la llave de datos vive en /data (muévela a Coolify).');
} catch (e) {
  console.error(`data key: ${e.message}`);
  VAULT = { key: randomBytes(32), from: 'memory' };
}
// Mystery Pack redemption cards: the store and the public /canje page (behind the campaign switch) need only the password;
// the console needs MP_PATH too.
// If its keys are wrong it stays off (and says why in the log); the certificate site keeps working.
let MP = null;
let MP_READY = !AUTH_OK;
if (AUTH_OK) {
  try {
    MP = createMp({ dataDir: DATA, base: MP_BASE, send: (...a) => send(...a), sameSite: (r) => sameSite(r), headers: ADMIN_HEADERS, publicHeaders: PUBLIC_HEADERS, clientIp: (r) => clientIp(r), vault: VAULT, adminOrigin: ADMIN_ORIGIN });
    MP_READY = true;
  } catch (e) {
    console.error(`mystery pack apagado: ${e.message}`);
  }
}

// Cookie: user~version~expiry~signature. The owner is version 0; other users carry their own version,
// so a new password or removing them ends their open sessions. The scope ("panel" or "mp") is signed in,
// so a session for one place never opens the other.
const sign = (scope, payload) => createHmac('sha256', SESSION_KEY).update(`${scope}:2fa:${payload}`).digest('base64url');
const cookieFor = (scope, user, ver, exp) => `${user}~${ver}~${exp}~${sign(scope, `${user}~${ver}~${exp}`)}`;

function equal(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const COOKIE_RE = {
  panel: /(?:^|;\s*)chx_admin=([a-z0-9._-]{3,24})~([0-9]{1,9})~([0-9]{1,15})~([A-Za-z0-9_-]{43})(?:;|$)/,
  mp: /(?:^|;\s*)chx_mp=([a-z0-9._-]{3,24})~([0-9]{1,9})~([0-9]{1,15})~([A-Za-z0-9_-]{43})(?:;|$)/
};

// The signed-in user ({ user, owner }) or null.
function whoIs(req, scope = 'panel') {
  if (!SESSION_KEY) return null;
  const m = String(req.headers.cookie || '').match(COOKIE_RE[scope]);
  if (!m) return null;
  const [, user, ver, exp, sig] = m;
  if (Number(exp) <= Date.now() || !equal(sig, sign(scope, `${user}~${ver}~${exp}`))) return null;
  if (user === OWNER) return ver === '0' ? { user, owner: true } : null;
  const u = users.get(user);
  return u && String(u.ver) === ver ? { user, owner: false } : null;
}

function passwordOk(input) {
  const a = createHash('sha256').update(String(input)).digest();
  const b = createHash('sha256').update(ADMIN_PASSWORD).digest();
  return timingSafeEqual(a, b);
}

const LOGIN_WINDOW = 15 * 60_000;
const LOGIN_MAX = 5;
const USER_MAX = 20; // per user name, from any number of IPs
const logins = new Map(); // ip -> { fails, since }
const userFails = new Map(); // user -> { fails, since }

// ---------- two-step sign-in (TOTP) ----------
// Everyone (owner and extra users) adds an authenticator app the first time they sign in after this change.
// Lost phone and recovery codes: put the user name in TWOFA_RESET in Coolify and redeploy (owner),
// or the owner resets it for an extra user in Usuarios.
const twofa = new TwoFA(DATA, VAULT.key, VAULT.old);
if (VAULT.file && MP_READY) {
  // everything sealed with the old file key is now sealed with DATA_KEY: the file can go
  try {
    unlinkSync(VAULT.file);
    console.warn('DATA_KEY en uso: secretos re-cifrados y vault.key borrado de /data.');
  } catch (e) {
    console.error(`vault.key: ${e.message}`);
  }
}
for (const name of String(process.env.TWOFA_RESET || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)) {
  if (twofa.reset(name)) console.warn(`2FA reiniciada para "${name}" (TWOFA_RESET). Quita la variable después de entrar.`);
}
const PENDING_MIN = 5;
const codeFails = new Map(); // `${scope}:${user}` -> wrong codes in this pending sign-in
const pendingCookie = (B, value, maxAge) => `chx_2s=${value}; Path=${B}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
const pendingSign = (scope, payload) => createHmac('sha256', SESSION_KEY).update(`pending:${scope}:${payload}`).digest('base64url');
function pendingOf(req, scope) {
  const m = String(req.headers.cookie || '').match(/(?:^|;\s*)chx_2s=([a-z0-9._-]{3,24})~([0-9]{1,9})~([ve])~([0-9]{1,15})~([A-Za-z0-9_-]{43})(?:;|$)/);
  if (!m) return null;
  const [, user, ver, stage, exp, sig] = m;
  if (Number(exp) <= Date.now() || !equal(sig, pendingSign(scope, `${user}~${ver}~${stage}~${exp}`))) return null;
  return { user, ver: Number(ver), stage };
}

// POST <base>/login for the panel and for the Mystery Pack console (same users, separate sessions).
async function handleLogin(req, res, { B, h, scope, cookie, page }) {
  const html = (status, body, extra = {}) => send(res, status, body, { ...h, 'Content-Type': 'text/html; charset=utf-8', ...extra });
  if (req.method !== 'POST') return send(res, 303, '', { ...h, Location: B });
  if (!sameSite(req)) return send(res, 403, 'Forbidden', h);
  const ip = clientIp(req);
  const now = Date.now();
  let a = logins.get(ip);
  if (!a || now - a.since > LOGIN_WINDOW) logins.set(ip, (a = { fails: 0, since: now }));
  if (a.fails >= LOGIN_MAX) return html(429, page({ error: 'Demasiados intentos. Espera 15 minutos.' }), { 'Retry-After': '900' });
  const body = await readBody(req, 2048);
  const form = new URLSearchParams(body === null ? '' : body);
  const tfaPage = (o) => renderTwoFA({ base: B, heading: scope === 'mp' ? 'Mystery Pack' : 'Panel de métricas', ...o });
  const session = (user, ver, extra = {}) => cookie(cookieFor(scope, user, ver, now + SESSION_DAYS * 86_400_000), SESSION_DAYS * 86400);

  // ---- step 2: the code from the authenticator app (or a recovery code) ----
  if (form.has('code')) {
    const p = pendingOf(req, scope);
    if (!p) return html(401, page({ error: 'Se venció el tiempo. Vuelve a escribir tu contraseña.' }), { 'Set-Cookie': pendingCookie(B, '', 0) });
    const stillValid = p.user === OWNER ? p.ver === 0 : users.get(p.user) && users.get(p.user).ver === p.ver;
    if (!stillValid) return html(401, page({ error: 'Vuelve a entrar con tu contraseña.' }), { 'Set-Cookie': pendingCookie(B, '', 0) });
    const key = `${scope}:${p.user}`;
    const code = String(form.get('code') || '').trim().slice(0, 40);
    if (p.stage === 'e') {
      let codes = null;
      try {
        codes = twofa.confirm(p.user, code);
      } catch (e) {
        return html(401, page({ error: e.message }), { 'Set-Cookie': pendingCookie(B, '', 0) });
      }
      if (!codes) {
        a.fails += 1;
        await new Promise((r) => setTimeout(r, 700));
        return html(401, tfaPage({ mode: 'enroll', error: 'Ese código no coincide. Revisa que la hora del teléfono esté en automático y escribe el código que se ve ahora.', ...enrollView(p.user, false) }));
      }
      logins.delete(ip);
      userFails.delete(p.user);
      return html(200, tfaPage({ mode: 'recovery', codes }), { 'Set-Cookie': [session(p.user, p.ver), pendingCookie(B, '', 0)] });
    }
    const how = twofa.verify(p.user, code);
    if (!how) {
      a.fails += 1;
      const n = (codeFails.get(key) || 0) + 1;
      codeFails.set(key, n);
      await new Promise((r) => setTimeout(r, 700));
      if (n >= 5) {
        codeFails.delete(key);
        return html(401, page({ user: p.user, error: 'Demasiados códigos incorrectos. Vuelve a escribir tu contraseña.' }), { 'Set-Cookie': pendingCookie(B, '', 0) });
      }
      return html(401, tfaPage({ mode: 'code', error: 'Código incorrecto o ya usado. Escribe el que se ve ahora en la app.' }));
    }
    codeFails.delete(key);
    logins.delete(ip);
    userFails.delete(p.user);
    if (how === 'recovery') console.warn(`2FA: "${p.user}" entró con un código de recuperación (${twofa.status(p.user).left} restantes).`);
    return send(res, 303, '', { ...h, Location: B, 'Set-Cookie': [session(p.user, p.ver), pendingCookie(B, '', 0)] });
  }

  // ---- step 1: user and password ----
  const user = String(form.get('user') || '').trim().toLowerCase().slice(0, 24);
  const pw = form.get('password') || '';
  let u = userFails.get(user);
  if (!u || now - u.since > LOGIN_WINDOW) userFails.set(user, (u = { fails: 0, since: now }));
  if (u.fails >= USER_MAX) return html(429, page({ error: 'Demasiados intentos para este usuario. Espera 15 minutos.' }), { 'Retry-After': '900' });
  let ver = null;
  if (user === OWNER) ver = passwordOk(pw) ? 0 : null;
  else if (NAME_RE.test(user)) ver = await users.verify(user, pw);
  if (ver === null) {
    a.fails += 1;
    u.fails += 1;
    // the more failures for this name, the slower the answer (0.7 s … 8 s)
    await new Promise((r) => setTimeout(r, Math.min(8000, 700 * 2 ** Math.max(0, u.fails - 3))));
    return html(401, page({ user, error: 'Usuario o contraseña incorrectos.' }));
  }
  // right password: now the second step
  const exp = now + PENDING_MIN * 60_000;
  const stage = twofa.enabled(user) ? 'v' : 'e';
  const value = `${user}~${ver}~${stage}~${exp}~${pendingSign(scope, `${user}~${ver}~${stage}~${exp}`)}`;
  codeFails.delete(`${scope}:${user}`);
  const extra = { 'Set-Cookie': pendingCookie(B, value, PENDING_MIN * 60) };
  if (stage === 'v') return html(200, tfaPage({ mode: 'code' }), extra);
  return html(200, tfaPage({ mode: 'enroll', ...enrollView(user, true) }), extra);
}

// New secret for the authenticator app (or the same unfinished one, when the first code was wrong).
const enrollCache = new Map(); // user -> { uri, text, at }
function enrollView(user, fresh) {
  let e = enrollCache.get(user);
  if (fresh || !e || Date.now() - e.at > PENDING_MIN * 60_000) {
    e = { ...twofa.begin(user), at: Date.now() };
    enrollCache.set(user, e);
  }
  return { qr: qrSvg(e.uri), secret: e.text, user };
}

// Mystery Pack console: /<MP_PATH>/... (nothing here mentions the metrics panel).
async function handleMp(req, res, path) {
  const h = ADMIN_HEADERS;
  const B = MP_BASE;
  if (PROD && (req.headers['x-forwarded-proto'] !== 'https' || `https://${req.headers.host}` !== ADMIN_ORIGIN)) {
    return send(res, 308, '', { ...h, Location: `${ADMIN_ORIGIN}${B}` });
  }
  if (!MP) return send(res, 503, renderDisabled(), { ...h, 'Content-Type': 'text/html; charset=utf-8' });
  const cookie = (value, maxAge) => `${MP_COOKIE}=${value}; Path=${B}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
  const page = (o = {}) => renderLogin({ base: B, title: 'Entrar · Chacalde Mystery Pack', heading: 'Mystery Pack', note: 'Consola de Redemption Cards. Acceso solo para el equipo.', ...o });
  const sub = path.slice(B.length) || '/';
  if (sub === '/login') return handleLogin(req, res, { B, h, scope: 'mp', cookie, page });
  if (sub === '/logout') {
    if (req.method !== 'POST' || !sameSite(req)) return send(res, 303, '', { ...h, Location: B });
    return send(res, 303, '', { ...h, Location: B, 'Set-Cookie': cookie('', 0) });
  }
  const me = whoIs(req, 'mp');
  if (!me) {
    if (sub === '/' && (req.method === 'GET' || req.method === 'HEAD')) return send(res, 200, page(), { ...h, 'Content-Type': 'text/html; charset=utf-8' });
    return sub.startsWith('/api/') || sub.startsWith('/canje-api/') ? send(res, 401, 'Unauthorized', h) : send(res, 303, '', { ...h, Location: B });
  }
  return MP.handle(req, res, sub, me);
}

async function handleAdmin(req, res, url, path) {
  const h = ADMIN_HEADERS;
  const B = BASE;
  if (PROD && (req.headers['x-forwarded-proto'] !== 'https' || `https://${req.headers.host}` !== ADMIN_ORIGIN)) {
    return send(res, 308, '', { ...h, Location: `${ADMIN_ORIGIN}${B}` });
  }
  if (!ADMIN_ENABLED) return send(res, 503, renderDisabled(), { ...h, 'Content-Type': 'text/html; charset=utf-8' });
  const html = (status, body, extra = {}) => send(res, status, body, { ...h, 'Content-Type': 'text/html; charset=utf-8', ...extra });
  const cookie = (value, maxAge) => `${COOKIE}=${value}; Path=${B}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
  const sub = path.slice(B.length) || '/';

  if (sub === '/login') return handleLogin(req, res, { B, h, scope: 'panel', cookie, page: (o = {}) => renderLogin({ base: B, ...o }) });

  if (sub === '/logout') {
    if (req.method !== 'POST' || !sameSite(req)) return send(res, 303, '', { ...h, Location: B });
    return send(res, 303, '', { ...h, Location: B, 'Set-Cookie': cookie('', 0) });
  }

  const me = whoIs(req, 'panel');

  if (sub === '/usuarios' && req.method === 'POST') {
    if (!me || !me.owner) return send(res, 404, 'Not Found', h);
    if (!sameSite(req)) return send(res, 403, 'Forbidden', h);
    const body = await readBody(req, 2048);
    const form = new URLSearchParams(body === null ? '' : body);
    const action = form.get('action');
    const name = String(form.get('name') || '').trim().toLowerCase();
    const view = (o) => html(200, renderUsers({ base: B, me, owner: OWNER, users: users.list(), tfa: (n) => twofa.status(n), ...o }));
    if (!NAME_RE.test(name)) return view({ error: 'Nombre no válido: de 3 a 24 caracteres, minúsculas, números, punto, guion o guion bajo.' });
    try {
      if (action === 'create') {
        if (name === OWNER) return view({ error: `"${name}" es el usuario del dueño. Elige otro nombre.` });
        if (users.get(name)) return view({ error: `Ya existe "${name}". Usa "Nueva contraseña" si la necesita.` });
        if (users.list().length >= MAX_USERS) return view({ error: `Máximo ${MAX_USERS} usuarios.` });
        twofa.reset(name);
        const password = await users.setPassword(name, { isNew: true });
        return view({ notice: `Usuario "${name}" creado.`, reveal: { name, password } });
      }
      if (action === 'reset') {
        if (!users.get(name)) return view({ error: `No existe "${name}".` });
        const password = await users.setPassword(name, { isNew: false });
        return view({ notice: `Nueva contraseña para "${name}". Su sesión anterior se cerró.`, reveal: { name, password } });
      }
      if (action === 'remove') {
        twofa.reset(name);
        return view(users.remove(name) ? { notice: `"${name}" ya no tiene acceso.` } : { error: `No existe "${name}".` });
      }
      if (action === 'reset2fa') {
        if (!users.get(name)) return view({ error: `No existe "${name}".` });
        twofa.reset(name);
        users.bump(name);
        return view({ notice: `Verificación en dos pasos de "${name}" reiniciada: la vuelve a activar en su próximo ingreso. Su sesión se cerró.` });
      }
    } catch (e) {
      console.error(e);
      return view({ error: 'No se pudo guardar. Revisa el almacenamiento persistente /data en Coolify.' });
    }
    return view({ error: 'Acción no válida.' });
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed', { ...h, Allow: 'GET, HEAD' });
  if (!me) return sub === '/' ? html(200, renderLogin({ base: B })) : send(res, 303, '', { ...h, Location: B });

  if (sub === '/export.csv') {
    return send(res, 200, toCsv(metrics), {
      ...h,
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="chacalde-metricas-${dayKey()}.csv"`
    });
  }
  if (sub === '/compartir') {
    return send(res, 200, renderShare({ base: B, me, facts: metrics.facts() }), { ...SHARE_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
  }
  if (sub === '/compartir.js') return send(res, 200, SHARE_JS, { ...h, 'Content-Type': 'text/javascript; charset=utf-8' });
  if (sub === '/usuarios') {
    if (!me.owner) return send(res, 404, 'Not Found', h);
    return html(200, renderUsers({ base: B, me, owner: OWNER, users: users.list(), tfa: (n) => twofa.status(n), error: users.error || '' }));
  }
  if (sub !== '/') return send(res, 404, 'Not Found', h);

  const d = Number(url.searchParams.get('d'));
  const range = RANGES[d] ? d : 30;
  const summary = metrics.summary(lastDays(range));
  const warning = metrics.saved ? metrics.error : `${metrics.error}. Los datos solo están en memoria y se pierden al reiniciar: revisa el almacenamiento persistente /data en Coolify.`;
  return html(200, renderDashboard({ base: B, me, summary, range, today: dayKey(), warning }));
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let path;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return send(res, 400, 'Bad Request', PUBLIC_HEADERS);
    }
    if (path.includes('\0') || path.split('/').includes('..')) return send(res, 400, 'Bad Request', PUBLIC_HEADERS);
    if (path === '/healthz') return send(res, 200, 'ok', { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' });
    if (path === '/api/e') return await handleEvent(req, res);
    // Mystery Pack claim page: exists only while the campaign is switched on (or closed, to say so).
    if (MP && (path === '/canje' || path.startsWith('/canje/') || path.startsWith('/api/canje/'))) {
      if ((await MP.publicHandle(req, res, path)) !== false) return;
    }
    if (BASE && (path === BASE || path.startsWith(`${BASE}/`))) return await handleAdmin(req, res, url, path.replace(/\/+$/, '') || '/');
    if (MP_BASE && (path === MP_BASE || path.startsWith(`${MP_BASE}/`))) return await handleMp(req, res, path.replace(/\/+$/, '') || '/');
    // While the Mystery Pack campaign is on (or closed), the home page is a lobby: claim a card or get a certificate.
    // The certificate lives at /certificado (any unknown path is the certificate app anyway).
    // With the certificate hidden (console → Campaña → Página principal) the home page is the claim page itself.
    const cert = !MP || MP.certificateOn();
    if (MP && path === '/') {
      if ((await MP.publicHandle(req, res, '/canje', cert ? { lobby: true } : { home: true })) !== false) return;
      if (!cert) return soon(req, res);
    }
    if (!cert) return serveHidden(req, res, path);
    return serveStatic(req, res, path);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, 'Internal Server Error');
    else res.end();
  }
});
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;
server.keepAliveTimeout = 65_000;

server.listen(PORT, () => {
  const panel = ADMIN_ENABLED
    ? `panel on (secret path set, owner "${OWNER}", ${users.list().length} extra users)`
    : `panel off (${PATH_OK ? '' : 'set ADMIN_PATH, e.g. /sala- + 10 random letters; '}${ADMIN_PASSWORD.length >= 12 ? '' : 'set ADMIN_PASSWORD, 12+ chars'})`;
  const mp = MP_BASE && MP ? 'mystery pack console on (own secret path)' : `mystery pack console off (${MP_BASE ? '' : 'set MP_PATH, e.g. /boveda- + 10 random letters; '}${AUTH_OK ? '' : 'set ADMIN_PASSWORD'})`;
  console.log(`chacalde-web on :${PORT} · ${files.size} files · data in ${DATA} · ${panel} · ${mp}`);
});

function shutdown() {
  metrics.flush();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
