// Two-step sign-in (TOTP, RFC 6238) for the metrics panel and the Mystery Pack console.
// Any authenticator app works (Google Authenticator, Microsoft Authenticator, 1Password…).
// Secrets are sealed with the data key (see vault.mjs); recovery codes are kept only as hashes.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { open, seal } from './vault.mjs';

const STEP = 30;
const DIGITS = 6;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RC_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export function base32(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** The 6-digit code for one 30-second window. */
export function totp(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', secret).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** DIGITS).padStart(DIGITS, '0');
}

const same = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};
const hashRc = (code) => createHash('sha256').update(`rc:${String(code).toLowerCase().replace(/[^a-z0-9]/g, '')}`).digest('base64url');

// QR codes are drawn on the server (the panel pages run no scripts): the same generator the console uses.
let qrcode = null;
function qrGen() {
  if (!qrcode) {
    const src = readFileSync(fileURLToPath(new URL('./mp/vendor/qrcode.js', import.meta.url)), 'utf8');
    const mod = { exports: {} };
    new Function('module', 'exports', 'define', src)(mod, mod.exports, undefined);
    qrcode = mod.exports;
  }
  return qrcode;
}

/** Inline SVG of a QR code (black on white, with its quiet zone). */
export function qrSvg(text, px = 220) {
  const q = qrGen()(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  const quiet = 4;
  const size = n + 2 * quiet;
  let d = '';
  for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (q.isDark(r, c)) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="Código QR para la app de autenticación"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

export class TwoFA {
  constructor(dataDir, key, oldKey = null) {
    this.file = join(dataDir, 'twofa.json');
    this.key = key;
    this.data = { v: 1, users: {} };
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8'));
      if (raw && raw.v === 1 && raw.users) this.data = raw;
    } catch (e) {
      if (e.code !== 'ENOENT') console.error(`twofa: ${e.message}`);
    }
    if (oldKey) this.rekey(oldKey);
  }

  /** The data key moved to Coolify: re-seal every secret with it (works again if it was already done). */
  rekey(oldKey) {
    const re = (v) => {
      for (const k of [oldKey, this.key]) {
        try {
          return seal(this.key, open(k, v));
        } catch {
          /* other key */
        }
      }
      throw new Error('twofa: ninguna llave abre los secretos guardados');
    };
    for (const u of Object.values(this.data.users)) {
      if (u.secret) u.secret = re(u.secret);
      if (u.pending) u.pending = re(u.pending);
    }
    if (Object.keys(this.data.users).length) this.save();
  }

  save() {
    const tmp = `${this.file}.tmp`;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  enabled(user) {
    const u = this.data.users[user];
    return Boolean(u && u.on);
  }

  status(user) {
    const u = this.data.users[user];
    return u && u.on ? { on: true, since: u.since, left: (u.rc || []).length } : { on: false };
  }

  /** A new secret waiting for its first code (replaces any earlier unfinished one). */
  begin(user, issuer = 'Chacalde') {
    const secret = randomBytes(20);
    const prev = this.data.users[user];
    if (prev && prev.on) throw new Error('Ya tiene la verificación en dos pasos.');
    this.data.users[user] = { on: false, pending: seal(this.key, secret.toString('base64')), at: new Date().toISOString() };
    this.save();
    const b32 = base32(secret);
    const label = encodeURIComponent(`${issuer}:${user}`);
    const uri = `otpauth://totp/${label}?secret=${b32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP}`;
    return { uri, text: b32.replace(/(.{4})/g, '$1 ').trim() };
  }

  #check(secret, code, last) {
    const c = String(code || '').replace(/\D/g, '');
    if (c.length !== DIGITS) return null;
    const now = Math.floor(Date.now() / 1000 / STEP);
    for (const w of [0, -1, 1]) {
      const counter = now + w;
      if (last != null && counter <= last) continue; // each code works once
      if (same(totp(secret, counter), c)) return counter;
    }
    return null;
  }

  /** First code from the app: switches it on and returns 10 recovery codes (shown once). */
  confirm(user, code) {
    const u = this.data.users[user];
    if (!u || u.on || !u.pending) throw new Error('Empieza de nuevo: vuelve a entrar con tu contraseña.');
    const secret = Buffer.from(open(this.key, u.pending), 'base64');
    const counter = this.#check(secret, code, null);
    if (counter == null) return null;
    const codes = Array.from({ length: 10 }, () => {
      let s = '';
      for (let i = 0; i < 10; i += 1) s += RC_ALPHABET[randomInt(RC_ALPHABET.length)];
      return `${s.slice(0, 5)}-${s.slice(5)}`;
    });
    this.data.users[user] = { on: true, secret: seal(this.key, secret.toString('base64')), last: counter, rc: codes.map(hashRc), since: new Date().toISOString() };
    this.save();
    return codes;
  }

  /** A code from the app, or one of the recovery codes (used up). 'app' | 'recovery' | null */
  verify(user, code) {
    const u = this.data.users[user];
    if (!u || !u.on) return null;
    const secret = Buffer.from(open(this.key, u.secret), 'base64');
    const counter = this.#check(secret, code, u.last);
    if (counter != null) {
      u.last = counter;
      this.save();
      return 'app';
    }
    const h = hashRc(code);
    const i = (u.rc || []).findIndex((x) => same(x, h));
    if (i >= 0 && String(code).replace(/[^a-z0-9]/gi, '').length === 10) {
      u.rc.splice(i, 1);
      this.save();
      return 'recovery';
    }
    return null;
  }

  reset(user) {
    if (!this.data.users[user]) return false;
    delete this.data.users[user];
    this.save();
    return true;
  }
}
