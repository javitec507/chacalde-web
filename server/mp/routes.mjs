// Mystery Pack: the console on its own secret path (/<MP_PATH>/...) and the public /canje page behind the campaign switch.
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync, unlinkSync, readdirSync, statfsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { MysteryPack } from './store.mjs';
import { createNotify } from './notify.mjs';
import { keyFrom } from '../vault.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const STATIC = {
  'console.js': ['console.js', 'text/javascript; charset=utf-8'],
  'console.css': ['console.css', 'text/css; charset=utf-8'],
  'pdf.js': ['pdf.js', 'text/javascript; charset=utf-8'],
  'pdf-lib.min.js': ['vendor/pdf-lib.min.js', 'text/javascript; charset=utf-8'],
  'fontkit.umd.min.js': ['vendor/fontkit.umd.min.js', 'text/javascript; charset=utf-8'],
  'qrcode.js': ['vendor/qrcode.js', 'text/javascript; charset=utf-8'],
  'archivo-display.ttf': ['fonts/archivo-display.ttf', 'font/ttf'],
  'atkinson-700.ttf': ['fonts/atkinson-700.ttf', 'font/ttf'],
  'atkinson-400.ttf': ['fonts/atkinson-400.ttf', 'font/ttf'],
  'doto-900.ttf': ['fonts/doto-900.ttf', 'font/ttf'],
  'montserrat-800.ttf': ['fonts/montserrat-800.ttf', 'font/ttf'],
  'montserrat-800i.ttf': ['fonts/montserrat-800i.ttf', 'font/ttf'],
  // the claim page: React build (vite.canje.config.js) + the landing's card art
  'canje.js': ['build/canje.js', 'text/javascript; charset=utf-8'],
  'canje.css': ['build/canje.css', 'text/css; charset=utf-8'],
  'hero-front.jpg': ['canje-assets/hero-front.jpg', 'image/jpeg'],
  'hero-back.jpg': ['canje-assets/hero-back.jpg', 'image/jpeg'],
  'sfx.mp3': ['canje-assets/sfx.mp3', 'audio/mpeg']
};
const PUBLIC_ASSETS = new Set(['canje.js', 'canje.css', 'hero-front.jpg', 'hero-back.jpg', 'sfx.mp3', 'archivo-display.ttf', 'atkinson-700.ttf', 'atkinson-400.ttf', 'doto-900.ttf', 'montserrat-800.ttf', 'montserrat-800i.ttf']);
const IMAGE_TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };
const FILE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };

export const CANJE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
export const CONSOLE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

function readRaw(req, limit) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        req.destroy();
        resolve(null);
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => resolve(null));
  });
}

export function createMp({ dataDir, base, send, sameSite, headers, publicHeaders, clientIp, vault = null, adminOrigin = '' }) {
  const mp = new MysteryPack(join(dataDir, 'mp'));
  const claimsDir = join(mp.dir, 'claims');
  mkdirSync(claimsDir, { recursive: true });
  const notify = createNotify(mp.dir, { vault });
  // Links that leave the server (emails, Telegram) always point to the real site, whatever Host a request claims.
  const PROD = process.env.NODE_ENV === 'production';
  const origin = (req) => (PROD && adminOrigin ? adminOrigin : `${String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' ? 'https' : 'http'}://${req.headers.host}`);
  const secure = (req) => (PROD ? true : String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https');

  // ---------- the person's account: email + one-time code, then a signed cookie (180 days) ----------
  const uk = keyFrom('MP_USER_KEY', mp.dir, 'user.key');
  const USER_KEY = uk.key;
  if (uk.file) unlinkSync(uk.file); // the key now lives in Coolify (people sign in to "Mis canjes" again)
  mp.keySource.MP_USER_KEY = uk.from;
  mp.keySource.DATA_KEY = vault ? vault.from : 'file';
  const userSig = (email, exp) => createHmac('sha256', USER_KEY).update(`u:${email}:${exp}`).digest('base64url');
  const cleanEmail = (e) => String(e || '').trim().toLowerCase().slice(0, 120);
  const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  function userOf(req) {
    const m = /(?:^|;\s*)chx_u=([A-Za-z0-9_-]+)\.(\d+)\.([A-Za-z0-9_-]+)/.exec(req.headers.cookie || '');
    if (!m) return null;
    const email = Buffer.from(m[1], 'base64url').toString('utf8');
    const exp = Number(m[2]);
    if (!emailOk(email) || exp < Date.now() / 1000) return null;
    const a = Buffer.from(m[3]);
    const b = Buffer.from(userSig(email, exp));
    return a.length === b.length && timingSafeEqual(a, b) ? email : null;
  }
  function userCookie(req, email) {
    const exp = Math.floor(Date.now() / 1000) + 180 * 86400;
    return `chx_u=${Buffer.from(email).toString('base64url')}.${exp}.${userSig(email, exp)}; Path=/; Max-Age=${180 * 86400}; HttpOnly; SameSite=Lax${secure(req) ? '; Secure' : ''}`;
  }
  const otps = new Map(); // email → { hash, exp, tries, sent }
  const mailDown = new Map(); // email → when its sign-in code could not be sent (claim may go on unverified)
  const verifies = new Map(); // email → { n, since }: wrong-code attempts per address, from any IP
  const otpHash = (email, code) => createHmac('sha256', USER_KEY).update(`otp:${email}:${code}`).digest();
  setInterval(() => {
    const t = Date.now();
    for (const [k, o] of otps) if (o.exp < t) otps.delete(k);
    for (const [k, d] of mailDown) if (t - d > 3600_000) mailDown.delete(k);
    for (const [k, v] of verifies) if (t - v.since > 3600_000) verifies.delete(k);
  }, 600_000).unref();
  const pickup = () => mp.data.settings.pickup;
  // Personal data of old claims goes away by itself (90 days after delivery, or after the edition ends).
  // Photos nobody claimed with (the person never finished) go after 24 hours.
  const purge = () => {
    for (const f of mp.purge(90)) {
      try {
        unlinkSync(join(claimsDir, f));
      } catch {
        /* already gone */
      }
    }
    try {
      const used = new Set(Object.values(mp.data.claims).flatMap((c) => [c.photos && c.photos.front, c.photos && c.photos.back]).filter(Boolean));
      const cut = Date.now() - 24 * 3600_000;
      let n = 0;
      for (const f of readdirSync(claimsDir)) {
        if (!/^[a-f0-9]{24}\.jpg$/.test(f) || used.has(f)) continue;
        const p = join(claimsDir, f);
        if (statSync(p).mtimeMs > cut) continue;
        unlinkSync(p);
        n += 1;
      }
      if (n) {
        mp.log('sistema', `Fotos sin canje borradas: ${n} (subidas hace más de 24 h sin terminar el canje)`);
        mp.save();
      }
    } catch (e) {
      console.error(`mp fotos: ${e.message}`);
    }
  };
  purge();
  setInterval(purge, 6 * 3600_000).unref();
  // Free space on the data disk (photos stop before the disk fills up).
  const diskFree = () => {
    try {
      const s = statfsSync(claimsDir);
      return s.bavail * s.bsize;
    } catch {
      return Infinity;
    }
  };
  // Rate limits for the public page, per client IP.
  const hits = new Map();
  const tooMany = (req, kind, max, windowMs) => {
    const k = `${kind}:${clientIp(req)}`;
    const t = Date.now();
    let h = hits.get(k);
    if (!h || t - h.since > windowMs) hits.set(k, (h = { n: 0, since: t }));
    h.n += 1;
    return h.n > max;
  };
  setInterval(() => {
    const cut = Date.now() - 3600_000;
    for (const [k, h] of hits) if (h.since < cut) hits.delete(k);
  }, 600_000).unref();
  const cache = new Map();
  const asset = (name) => {
    if (!cache.has(name)) {
      const [file, type] = STATIC[name];
      const p = join(HERE, file);
      const buf = existsSync(p) ? readFileSync(p) : null;
      cache.set(name, buf ? { buf, type, v: createHash('sha1').update(buf).digest('hex').slice(0, 10) } : null);
    }
    return cache.get(name);
  };
  const json = (res, status, body) =>
    send(res, status, JSON.stringify(body), { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  // Our own messages (validation, rules) go to the console as they are; unexpected failures stay in the log.
  const fail = (res, e, status = 400) => {
    const system = e instanceof TypeError || e instanceof RangeError || e instanceof ReferenceError || (e && typeof e.code === 'string' && /^E[A-Z]/.test(e.code));
    if (system) {
      console.error('mp console:', e);
      return json(res, 500, { error: 'No se pudo completar la operación. Intenta otra vez.' });
    }
    return json(res, status, { error: e.message || String(e) });
  };

  function consoleHtml(me) {
    const cfg = { base, user: me.user, owner: me.owner };
    return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><meta name="referrer" content="same-origin"><title>Consola · Chacalde Mystery Pack</title><link rel="icon" type="image/png" href="/favicon.png"><link rel="stylesheet" href="${base}/static/console.css"></head>
<body><div id="app" data-cfg="${JSON.stringify(cfg).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}"><p class="boot">Cargando…</p></div>
<script src="${base}/static/qrcode.js"></script><script src="${base}/static/pdf-lib.min.js"></script><script src="${base}/static/fontkit.umd.min.js"></script><script src="${base}/static/pdf.js"></script><script src="${base}/static/console.js"></script></body></html>`;
  }

  function canjeHtml(cfg) {
    // ?v=<content hash>: a new deploy never mixes old CSS with new JS in someone's cache
    const v = (name) => (asset(name) ? `?v=${asset(name).v}` : '');
    const data = JSON.stringify({ ...cfg, sfx: `${cfg.assets}/sfx.mp3${v('sfx.mp3')}` }).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    const desc = cfg.lobby ? 'Chacalde: canjea tu tarjeta del Mystery Pack o saca tu Certificado de No Incapacidad de los Disque Consultorios.' : 'Canjea tu Redemption Card del Chacalde Mystery Pack: escanea o escribe tu código y reclama tu premio.';
    const title = cfg.lobby ? 'Chacalde · Mystery Pack y Disque Consultorios' : cfg.home ? 'Chacalde · Mystery Pack: canjea tu Redemption Card' : 'Canje · Mystery Pack Chacalde';
    // link previews (WhatsApp, redes) of the claim page when it is the home page or the certificate is hidden
    const og = !cfg.preview && !cfg.lobby && cfg.cert === false ? `<meta property="og:type" content="website"><meta property="og:url" content="https://chacalde.com${cfg.home ? '/' : '/canje'}"><meta property="og:title" content="${title}"><meta property="og:description" content="${desc}"><meta property="og:image" content="https://chacalde.com/og-canje.jpg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:locale" content="es_PA"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="https://chacalde.com/og-canje.jpg">` : '';
    return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="${cfg.preview ? 'noindex, nofollow' : 'index, follow'}"><meta name="description" content="${desc}"><meta name="referrer" content="same-origin"><meta name="theme-color" content="#0a0a0a"><title>${title}</title>${og}<link rel="icon" type="image/png" href="/favicon.png"><link rel="stylesheet" href="${cfg.assets}/canje.css${v('canje.css')}"></head>
<body><div id="app" data-cfg="${data}"></div><script src="${cfg.assets}/canje.js${v('canje.js')}"></script></body></html>`;
  }

  // Public claim API (also used, as a dry run, by the panel's preview).
  async function canjeApi(req, res, action, { preview }) {
    const h = { ...publicHeaders, 'Cache-Control': 'no-store' };
    const out = (status, b) => send(res, status, JSON.stringify(b), { ...h, 'Content-Type': 'application/json; charset=utf-8' });
    if (req.method !== 'POST') return send(res, 405, 'Method Not Allowed', { ...h, Allow: 'POST' });
    if (!sameSite(req)) return send(res, 403, 'Forbidden', h);
    const st = mp.data.settings;
    if (!preview && st.campaign.state === 'closed' && !['otp', 'verify', 'me', 'logout'].includes(action)) return out(410, { error: 'La campaña ya terminó.' });
    // The test code: always available, never used up, nothing saved. Public only if the owner allows it.
    const testOk = (code) => mp.isTest(code) && (preview || mp.data.test.public);
    if (action === 'check') {
      if (!preview && tooMany(req, 'check', 20, 10 * 60_000)) return out(429, { error: 'Demasiados intentos. Espera unos minutos y vuelve a probar.' });
      let b;
      try {
        b = await body(req, 4096);
      } catch (e) {
        return out(400, { error: e.message });
      }
      const extra = { photoCheck: st.photoCheck, pickup: pickup(), mail: notify.mailOn() || preview, user: userOf(req) };
      if (testOk(b.code)) return out(200, { card: mp.testCard(), ...extra, test: true });
      const card = mp.findByCode(b.code);
      if (!card || card.status === 'void') return out(404, { error: 'Ese código no existe. Revisa que esté bien escrito.' });
      if (card.status !== 'available') return out(409, { error: 'Este código ya fue canjeado.', card: mp.publicCard(card) });
      return out(200, { card: mp.publicCard(card), ...extra });
    }
    if (action === 'otp') {
      if (!preview && tooMany(req, 'otp', 8, 60 * 60_000)) return out(429, { error: 'Pediste muchos códigos. Espera un rato.' });
      let b;
      try {
        b = await body(req, 2048);
      } catch (e) {
        return out(400, { error: e.message });
      }
      const email = cleanEmail(b.email);
      if (!emailOk(email)) return out(400, { error: 'Revisa tu correo.' });
      const prev = otps.get(email);
      if (prev && Date.now() - prev.sent < 40_000) return out(429, { error: 'Ya te enviamos un código. Espera unos segundos para pedir otro.' });
      if (prev && prev.count >= 5 && Date.now() - prev.first < 3600_000) return out(429, { error: 'Pediste muchos códigos para ese correo. Espera un rato.' });
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      otps.set(email, { hash: otpHash(email, code), exp: Date.now() + 10 * 60_000, tries: 0, sent: Date.now(), first: prev && Date.now() - prev.first < 3600_000 ? prev.first : Date.now(), count: (prev && Date.now() - prev.first < 3600_000 ? prev.count : 0) + 1 });
      try {
        const r = await notify.otpMail(email, code);
        // Only the console preview, while Mailjet is not set up: the code comes back so the flow can be tried.
        return out(200, { sent: true, ...(r && r.dev && preview ? { devCode: code } : {}) });
      } catch (e) {
        otps.delete(email);
        console.error(`mp otp: ${e.message}`);
        // Emergency exit, claims only: if the email service is down, the claim goes on unverified (the card's
        // code is the real proof) and the team confirms by WhatsApp. "Mis canjes" never opens without the code.
        if (b.purpose === 'claim') {
          mailDown.set(email, Date.now());
          return out(200, { sent: false, fallback: true });
        }
        return out(502, { error: 'No pudimos enviar el correo. Revisa que esté bien escrito o prueba en un rato.' });
      }
    }
    if (action === 'verify') {
      if (!preview && tooMany(req, 'verify', 20, 60 * 60_000)) return out(429, { error: 'Demasiados intentos. Espera un rato.' });
      let b;
      try {
        b = await body(req, 2048);
      } catch (e) {
        return out(400, { error: e.message });
      }
      const email = cleanEmail(b.email);
      let vv = verifies.get(email);
      if (!vv || Date.now() - vv.since > 3600_000) verifies.set(email, (vv = { n: 0, since: Date.now() }));
      if (!preview && ++vv.n > 20) return out(429, { error: 'Demasiados intentos para ese correo. Espera un rato.' });
      const o = otps.get(email);
      if (!o || o.exp < Date.now()) return out(400, { error: 'El código venció. Pide uno nuevo.' });
      o.tries += 1;
      if (o.tries > 5) {
        otps.delete(email);
        return out(400, { error: 'Demasiados intentos con ese código. Pide uno nuevo.' });
      }
      const ok = /^\d{6}$/.test(String(b.code || '')) && timingSafeEqual(o.hash, otpHash(email, String(b.code)));
      if (!ok) return out(400, { error: 'Ese código no es. Revisa el correo.' });
      otps.delete(email);
      return send(res, 200, JSON.stringify({ ok: true, user: email }), { ...h, 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': userCookie(req, email) });
    }
    if (action === 'me') {
      const email = userOf(req);
      if (!email) return out(401, { error: 'Entra con tu correo.' });
      return out(200, { user: email, claims: mp.claimsOf(email), pickup: pickup() });
    }
    if (action === 'logout') {
      return send(res, 200, JSON.stringify({ ok: true }), { ...h, 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': `chx_u=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure(req) ? '; Secure' : ''}` });
    }
    if (action === 'photo') {
      if (!preview && tooMany(req, 'photo', 12, 60 * 60_000)) return out(429, { error: 'Demasiadas fotos. Espera un rato.' });
      const test = testOk(req.headers['x-code']);
      const card = test ? null : mp.findByCode(req.headers['x-code']);
      if (!test && (!card || card.status !== 'available')) return out(400, { error: 'Primero revisa un código válido.' });
      if (String(req.headers['content-type'] || '').split(';')[0] !== 'image/jpeg') return out(400, { error: 'La foto debe ser JPG.' });
      if (!preview && diskFree() < 500 * 1024 * 1024) return out(507, { error: 'No pudimos guardar la foto ahora. Prueba más tarde.' });
      if (Number(req.headers['content-length'] || 0) > 1.5 * 1024 * 1024) return out(413, { error: 'La foto pesa demasiado. Prueba con otra.' });
      const buf = await readRaw(req, 1.5 * 1024 * 1024);
      if (!buf || buf.length < 1000 || buf[0] !== 0xff || buf[1] !== 0xd8) return out(400, { error: 'No pudimos leer esa foto. Prueba con otra.' });
      if (preview || test) return out(200, { photo: 'preview.jpg' });
      const name = `${randomBytes(12).toString('hex')}.jpg`;
      writeFileSync(join(claimsDir, name), buf, { mode: 0o600 });
      return out(200, { photo: name });
    }
    if (action === 'claim') {
      if (!preview && tooMany(req, 'claim', 6, 60 * 60_000)) return out(429, { error: 'Demasiados intentos. Espera un rato.' });
      let b;
      try {
        b = await body(req, 8192);
      } catch (e) {
        return out(400, { error: e.message });
      }
      const user = userOf(req);
      b.email = cleanEmail(b.email);
      b.emailVerified = Boolean(user && user === b.email);
      const down = mailDown.get(b.email);
      const unverifiedOk = down && Date.now() - down < 30 * 60_000;
      if ((notify.mailOn() || preview) && !b.emailVerified && !unverifiedOk) return out(400, { error: 'Verifica tu correo con el código que te enviamos.', verify: true });
      if (testOk(b.code)) {
        try {
          const r = mp.testClaim(b, { front: b.photos?.front ? 'test' : null, back: null });
          const tc = mp.testCard();
          notify.claimToTelegram({ claim: { ...b, no: 'PRUEBA', at: new Date().toISOString() }, card: tc, variant: { name: tc.variant, total: 1 }, origin: origin(req), consoleBase: base, photo: null, test: true });
          return out(200, { ...r, card: tc, pickup: pickup() });
        } catch (e) {
          return out(400, { error: e.message });
        }
      }
      const card = mp.findByCode(b.code);
      if (!card || card.status === 'void') return out(404, { error: 'Ese código no existe.' });
      const ok = (f) => typeof f === 'string' && /^[a-f0-9]{24}\.jpg$/.test(f) && existsSync(join(claimsDir, f));
      const photos = preview ? { front: b.photos?.front ? 'preview' : null, back: b.photos?.back ? 'preview' : null } : { front: ok(b.photos?.front) ? b.photos.front : null, back: ok(b.photos?.back) ? b.photos.back : null };
      try {
        const r = mp.claim(card, b, photos, { dry: preview });
        if (!preview) {
          const c = mp.data.claims[r.id];
          const v = mp.data.variants[card.variantId] || {};
          let photo = null;
          try {
            if (c.photos.front) photo = readFileSync(join(claimsDir, c.photos.front));
          } catch {
            photo = null;
          }
          notify.claimToTelegram({ claim: c, card, variant: v, origin: origin(req), consoleBase: base, photo, demo: Boolean(card.demo) });
          notify.statusMail({ claim: c, card, variant: v, pickup: pickup(), origin: origin(req) });
        }
        return out(200, { ...r, card: mp.publicCard(card), pickup: pickup() });
      } catch (e) {
        return out(e.code === 'taken' ? 409 : 400, { error: e.message });
      }
    }
    return send(res, 404, 'Not Found', h);
  }

  // Images only load inside the page: opening one in its own tab or from another site gets nothing.
  // (Browsers that send Sec-Fetch headers; a deterrent against easy copying, not a lock.)
  const pageOnly = (req) => {
    const dest = req.headers['sec-fetch-dest'];
    const site = req.headers['sec-fetch-site'];
    return dest === 'document' || dest === 'iframe' || (site && site !== 'same-origin');
  };
  function canjeAsset(req, res, name, h) {
    if (/\.(png|jpe?g|webp)$/i.test(name) && pageOnly(req)) return send(res, 404, 'Not Found', h);
    if (name.startsWith('art/')) {
      const file = name.slice(4);
      if (!/^[a-f0-9]{24}\.(png|jpg|webp)$/.test(file) || !mp.artAllowed(file) || !existsSync(join(mp.files, file))) return send(res, 404, 'Not Found', h);
      return send(res, 200, readFileSync(join(mp.files, file)), { ...h, 'Content-Type': FILE_TYPES[extname(file)], 'Cache-Control': 'public, max-age=86400' });
    }
    const a = PUBLIC_ASSETS.has(name) && asset(name);
    if (!a) return send(res, 404, 'Not Found', h);
    return send(res, 200, a.buf, { ...h, 'Content-Type': a.type, 'Cache-Control': /\.(png|jpe?g|webp)$/i.test(name) ? 'private, max-age=300' : 'public, max-age=300', Vary: 'Sec-Fetch-Dest, Sec-Fetch-Site' });
  }

  async function body(req, limit = 2_000_000) {
    const buf = await readRaw(req, limit);
    if (!buf) throw new Error('Demasiado grande.');
    try {
      return JSON.parse(buf.toString('utf8') || '{}');
    } catch {
      throw new Error('Datos no válidos.');
    }
  }

  return {
    mp,
    /** Public /canje and /api/canje/*: only while the campaign is on (or closed, to say so). Otherwise false = not found. */
    /** chacalde.com shows the certificate (and the lobby); false = home is the claim page, certificate hidden. */
    certificateOn: () => mp.data.settings.certificate !== false,
    async publicHandle(req, res, path, { lobby = false, home = false } = {}) {
      const st = mp.data.settings.campaign.state;
      if (st === 'off') return false;
      const open = mp.campaignOpen();
      const h = publicHeaders;
      if (path === '/canje' || path === '/canje/') {
        const cert = mp.data.settings.certificate !== false;
        return send(res, 200, canjeHtml({ api: '/api/canje', assets: '/canje/s', preview: false, closed: !open, ...(lobby ? { lobby: true } : {}), ...(home ? { home: true } : {}), ...(cert ? {} : { cert: false }) }), { ...h, 'Content-Security-Policy': CANJE_CSP, 'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()', 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      }
      if (path.startsWith('/canje/s/')) return canjeAsset(req, res, path.slice('/canje/s/'.length), h);
      if (path.startsWith('/api/canje/')) {
        // After the deadline people can still sign in and follow their claims; only new claims stop.
        const account = ['otp', 'verify', 'me', 'logout'].includes(path.slice('/api/canje/'.length));
        if (!open && !account) return send(res, 410, JSON.stringify({ error: 'La campaña ya terminó.' }), { ...h, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return canjeApi(req, res, path.slice('/api/canje/'.length), { preview: false });
      }
      return false;
    },
    async handle(req, res, sub, me) {
      // sub (relative to the console's secret path): "/", "/static/x", "/file/x", "/api/x", "/canje" (preview)…
      if (sub === '/') {
        return send(res, 200, consoleHtml(me), { ...headers, 'Content-Security-Policy': CONSOLE_CSP, 'Content-Type': 'text/html; charset=utf-8' });
      }
      if (sub.startsWith('/static/')) {
        const name = sub.slice('/static/'.length);
        const a = STATIC[name] && asset(name);
        if (!a) return send(res, 404, 'Not Found', headers);
        return send(res, 200, a.buf, { ...headers, 'Content-Type': a.type, 'Cache-Control': 'private, max-age=300' });
      }
      // Roles: the owner does everything; the team only handles claims (no codes, settings, designs or previews).
      const teamOk = sub === '/' || sub.startsWith('/static/') || sub.startsWith('/claim-photo/') || sub.startsWith('/file/') || sub === '/api/state' || sub === '/api/claim';
      if (!me.owner && !teamOk) return sub.startsWith('/api/') ? json(res, 403, { error: 'Tu usuario solo puede gestionar canjes.' }) : send(res, 404, 'Not Found', headers);
      if (sub === '/canje') {
        return send(res, 200, canjeHtml({ api: `${base}/canje-api`, assets: `${base}/canje-s`, preview: true, closed: false }), { ...headers, 'Content-Security-Policy': CANJE_CSP, 'Content-Type': 'text/html; charset=utf-8' });
      }
      if (sub.startsWith('/canje-s/')) return canjeAsset(req, res, sub.slice('/canje-s/'.length), headers);
      if (sub.startsWith('/canje-api/')) return canjeApi(req, res, sub.slice('/canje-api/'.length), { preview: true });
      if (sub.startsWith('/claim-photo/')) {
        const name = sub.slice('/claim-photo/'.length);
        if (!/^[a-f0-9]{24}\.jpg$/.test(name) || !existsSync(join(claimsDir, name))) return send(res, 404, 'Not Found', headers);
        return send(res, 200, readFileSync(join(claimsDir, name)), { ...headers, 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store' });
      }
      if (sub.startsWith('/file/')) {
        const name = sub.slice('/file/'.length);
        if (!/^[a-f0-9]{24}\.(png|jpg|webp)$/.test(name)) return send(res, 404, 'Not Found', headers);
        const p = join(mp.files, name);
        if (!existsSync(p)) return send(res, 404, 'Not Found', headers);
        return send(res, 200, readFileSync(p), { ...headers, 'Content-Type': FILE_TYPES[extname(name)], 'Cache-Control': 'private, max-age=31536000, immutable' });
      }
      if (!sub.startsWith('/api/')) return send(res, 404, 'Not Found', headers);
      const action = sub.slice('/api/'.length);
      const view = () => (me.owner ? { ...mp.view(), notify: { telegram: notify.telegramView(), mail: notify.mailView() }, security: { ...mp.keySource } } : { ...mp.teamView(), notify: null });
      if (req.method === 'GET' && action === 'state') return json(res, 200, { ...view(), me });
      if (req.method !== 'POST') return send(res, 405, 'Method Not Allowed', { ...headers, Allow: 'GET, POST' });
      if (!sameSite(req)) return send(res, 403, 'Forbidden', headers);
      const by = me.user;
      try {
        switch (action) {
          case 'file': {
            const ext = IMAGE_TYPES[String(req.headers['content-type'] || '').split(';')[0].trim()];
            if (!ext) throw new Error('Sube PNG, JPG o WEBP.');
            const buf = await readRaw(req, 80 * 1024 * 1024);
            if (!buf || !buf.length) throw new Error('La imagen pesa más de 80 MB o llegó vacía.');
            const name = `${createHash('sha256').update(buf).digest('hex').slice(0, 24)}${ext}`;
            const p = join(mp.files, name);
            if (!existsSync(p)) writeFileSync(p, buf);
            return json(res, 200, { file: name, bytes: statSync(p).size });
          }
          case 'campaign': {
            if (!me.owner) throw new Error('Solo el dueño puede encender o apagar la campaña.');
            const b = await body(req);
            mp.setCampaign(b.state, by);
            break;
          }
          case 'settings':
            mp.setSettings(await body(req), by);
            break;
          case 'test': {
            if (!me.owner) throw new Error('Solo el dueño puede cambiar el código de prueba.');
            const b = await body(req);
            mp.setTest({ public: typeof b.public === 'boolean' ? b.public : undefined, rotate: b.rotate === true }, by);
            break;
          }
          case 'design': {
            const d = mp.saveDesign(await body(req), by);
            return json(res, 200, { ...view(), saved: d.id });
          }
          case 'design-delete':
            mp.deleteDesign((await body(req)).id, by);
            break;
          case 'variant': {
            const v = mp.saveVariant(await body(req), by);
            return json(res, 200, { ...view(), saved: v.id });
          }
          case 'variant-delete':
            mp.deleteVariant((await body(req)).id, by);
            break;
          case 'cards':
            mp.updateCards((await body(req, 5_000_000)).cards, by);
            break;
          case 'claim': {
            const b = await body(req);
            const c = mp.setClaim(b.id, b.action, by, b.note);
            const card = mp.data.cards[c.cardId] || {};
            notify.statusMail({ claim: c, card, variant: mp.data.variants[card.variantId] || {}, pickup: pickup(), origin: origin(req) });
            break;
          }
          case 'prize': {
            const b = await body(req);
            mp.setPrize(b.variantId, b.name, b.file || null, by);
            break;
          }
          case 'telegram-token': {
            if (!me.owner) throw new Error('Solo el dueño configura los avisos.');
            await notify.setTelegramToken((await body(req)).token);
            mp.log(by, 'Telegram: bot configurado');
            break;
          }
          case 'telegram-link': {
            if (!me.owner) throw new Error('Solo el dueño configura los avisos.');
            const who = await notify.linkTelegram();
            mp.log(by, `Telegram conectado (${who})`);
            break;
          }
          case 'telegram-test':
            if (!me.owner) throw new Error('Solo el dueño configura los avisos.');
            await notify.telegramTest();
            break;
          case 'telegram-clear':
            if (!me.owner) throw new Error('Solo el dueño configura los avisos.');
            notify.clearTelegram();
            mp.log(by, 'Telegram desconectado');
            break;
          case 'mailjet': {
            if (!me.owner) throw new Error('Solo el dueño configura los avisos.');
            await notify.setMailjet(await body(req));
            mp.log(by, 'Correo (Mailjet) configurado');
            break;
          }
          case 'mailjet-clear':
            if (!me.owner) throw new Error('Solo el dueño configura los avisos.');
            notify.clearMailjet();
            mp.log(by, 'Correo (Mailjet) desconectado');
            break;
          case 'codes': {
            const b = await body(req);
            return json(res, 200, { codes: mp.exportCodes(b.variantId, by, ['print', 'images'].includes(b.purpose) ? b.purpose : 'preview') });
          }
          case 'codes-all': {
            const b = await body(req);
            return json(res, 200, { codes: mp.exportAllCodes(by, b.purpose === 'images' ? 'images' : 'list') });
          }
          case 'demo-create': {
            if (!me.owner) throw new Error('Solo el dueño crea cartas demo.');
            const b = await body(req);
            mp.createDemo(b, by);
            break;
          }
          case 'demo-set': {
            if (!me.owner) throw new Error('Solo el dueño cambia las cartas demo.');
            const b = await body(req);
            mp.setDemo(b.id, b.action, by);
            break;
          }
          case 'demo-codes':
            if (!me.owner) throw new Error('Solo el dueño descarga las cartas demo.');
            return json(res, 200, { codes: mp.demoCodes(by) });
          case 'codes-regen': {
            if (!me.owner) throw new Error('Solo el dueño puede regenerar los códigos.');
            const b = await body(req);
            const n = mp.regenerateCodes(by, { force: b.force === true && b.confirm === 'REGENERAR' });
            return json(res, 200, { ...view(), regenerated: n });
          }
          default:
            return send(res, 404, 'Not Found', headers);
        }
        return json(res, 200, view());
      } catch (e) {
        return fail(res, e);
      }
    }
  };
}
