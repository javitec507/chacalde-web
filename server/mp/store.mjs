// Mystery Pack: redemption cards. Edition, campaign switch, designs, variants, numbered cards and codes.
// One JSON file in /data/mp (written atomically) plus the uploaded art in /data/mp/files.
// Codes: shown in full only to the panel for print exports; looked up by HMAC, stored encrypted.
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt } from 'node:crypto';
import { keyFrom } from '../vault.mjs';

export const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // 31 symbols: no 0/O, 1/I/L
// 12 symbols, every one random (no prefix, no check digit), printed as XXXX-XXXX-XXXX.
// 31^12 ≈ 7.9 × 10^17 possible codes.
export const CORE = 12;

export const FIELD_KEYS = ['name', 'variant', 'number', 'code', 'qr', 'edition', 'expires', 'text'];
export const FONTS = ['archivo', 'atkinson', 'atkinson-regular', 'doto', 'montserrat', 'montserrat-italic'];
export const STATES = ['off', 'on', 'closed'];
const CARD_STATUS = ['available', 'claimed', 'approved', 'prepared', 'delivered', 'void'];

const now = () => new Date().toISOString();
const id = (p) => `${p}_${randomBytes(6).toString('base64url')}`;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const str = (v, max = 120) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);

/** The 12 symbols of anything typed or scanned ("k7q4 9xwd-m3pa" → "K7Q49XWDM3PA"), or null. */
export const formatCode = (core) => `${core.slice(0, 4)}-${core.slice(4, 8)}-${core.slice(8)}`;

export function coreOf(input) {
  const s = String(input || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  const core = s.slice(-CORE);
  if (core.length !== CORE || [...core].some((c) => !ALPHABET.includes(c))) return null;
  return core;
}

export class MysteryPack {
  constructor(dir) {
    this.dir = dir;
    this.file = join(dir, 'db.json');
    this.files = join(dir, 'files');
    mkdirSync(this.files, { recursive: true });
    // Code keys: MP_CODE_KEY / MP_CODE_PEPPER in Coolify (outside the /data volume), else files in /data/mp.
    // When the env keys arrive, every code is re-encrypted with them once and the files are deleted.
    const ck = keyFrom('MP_CODE_KEY', dir, 'code.key');
    const cp = keyFrom('MP_CODE_PEPPER', dir, 'code.pepper');
    this.key = ck.key;
    this.pepper = cp.key;
    this.keySource = { MP_CODE_KEY: ck.from, MP_CODE_PEPPER: cp.from };
    this.data = {
      v: 1,
      settings: {
        edition: { code: 'MP26', name: 'Mystery Pack 2026', expires: '2028-12-31' },
        card: { trimW: 63.5, trimH: 88.9, bleed: 3, safe: 3, marks: true },
        campaign: { state: 'off', changedAt: null, changedBy: null },
        defaultDesign: null,
        photoCheck: true,
        delivery: ['Retiro en persona'],
        // Pickup only. What people see before and after claiming (and in the emails).
        pickup: { place: '', hours: '', from: '', note: '' },
        // A4 tiro y retiro on a printer with no front/back registration (single-sheet feed):
        // millimetres the whole back page (retiro) moves, as seen from the back. + = right / down.
        duplex: { x: 0, y: 0 },
        // chacalde.com: true = home is the lobby (canje + certificado); false = home is the claim page and the certificate is hidden.
        certificate: true
      },
      designs: {},
      variants: {},
      cards: {},
      claims: {},
      seq: 0,
      exports: [],
      audit: []
    };
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8'));
      if (raw && raw.v === 1) this.data = { ...this.data, ...raw, settings: { ...this.data.settings, ...raw.settings } };
      this.data.claims ||= {};
      this.data.seq ||= 0;
      this.data.settings.delivery = ['Retiro en persona'];
      this.data.settings.pickup = { place: '', hours: '', from: '', note: '', ...(this.data.settings.pickup || {}) };
      this.data.settings.duplex = { x: 0, y: 0, ...(this.data.settings.duplex || {}) };
    } catch (e) {
      if (e.code !== 'ENOENT') console.error(`mp: no se pudo leer ${this.file}: ${e.message}`);
    }
    if (ck.old || cp.old) this.rekey(ck, cp);
    else this.checkKeys();
    // The test code: never used up, never saves anything. Works in the console preview; on the public page only if the owner allows it.
    if (!this.data.test || !this.data.test.enc || this.decrypt(this.data.test.enc).length !== CORE) {
      const core = this.newCore();
      this.data.test = { enc: this.encrypt(core), hash: this.hash(core), public: false, changedAt: now(), changedBy: 'sistema' };
      try {
        this.save();
      } catch {
        /* read-only data dir: the code changes on restart */
      }
    }
  }

  /** Every stored code (cards, demos, test), re-encrypted and re-hashed with the keys now in use. */
  rekey(ck, cp) {
    const oldKey = ck.old || ck.key;
    const dec = (enc) => {
      for (const k of [oldKey, this.key]) {
        try {
          return this.decrypt(enc, k);
        } catch {
          /* try the other key */
        }
      }
      throw new Error('Ni la llave anterior ni MP_CODE_KEY abren los códigos guardados. No se cambió nada.');
    };
    const items = [...Object.values(this.data.cards), ...(this.data.test && this.data.test.enc ? [this.data.test] : [])];
    const plain = items.map((c) => dec(c.codeEnc || c.enc)); // all or nothing
    items.forEach((c, i) => {
      const enc = this.encrypt(plain[i]);
      const h = this.hash(plain[i]);
      if (c === this.data.test) Object.assign(c, { enc, hash: h });
      else Object.assign(c, { codeEnc: enc, codeHash: h });
    });
    this.log('sistema', `Llaves de los códigos movidas a Coolify (${items.length} códigos re-cifrados)`);
    this.save();
    for (const f of [ck.file, cp.file]) if (f) unlinkSync(f);
    console.warn(`mp: ${items.length} códigos re-cifrados con MP_CODE_KEY/MP_CODE_PEPPER; archivos de llaves borrados de /data.`);
  }

  /** The keys in use must open the stored codes; if not, stop instead of serving wrong answers. */
  checkKeys() {
    const c = Object.values(this.data.cards)[0] || (this.data.test && this.data.test.enc ? { codeEnc: this.data.test.enc } : null);
    if (!c) return;
    try {
      this.decrypt(c.codeEnc);
    } catch {
      throw new Error('MP_CODE_KEY no abre los códigos guardados (¿llave equivocada en Coolify?). La consola y el canje quedan apagados hasta corregirla.');
    }
  }

  secret(name) {
    const f = join(this.dir, name);
    try {
      const b = readFileSync(f);
      if (b.length >= 32) return b.subarray(0, 32);
    } catch {
      /* new */
    }
    const b = randomBytes(32);
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(f, b, { mode: 0o600 });
    return b;
  }

  save() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  log(by, what) {
    this.data.audit.unshift({ at: now(), by, what });
    this.data.audit.length = Math.min(this.data.audit.length, 400);
  }

  // ---------- codes ----------
  hash(core) {
    return createHmac('sha256', this.pepper).update(core).digest('base64url');
  }

  encrypt(text) {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
  }

  decrypt(b64, key = this.key) {
    const b = Buffer.from(b64, 'base64');
    const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  }

  newCore() {
    const taken = new Set(Object.values(this.data.cards).map((c) => c.codeHash));
    if (this.data.test) taken.add(this.data.test.hash);
    for (;;) {
      let core = '';
      for (let i = 0; i < CORE; i += 1) core += ALPHABET[randomInt(ALPHABET.length)];
      if (!taken.has(this.hash(core))) return core;
    }
  }

  fullCode(card) {
    return formatCode(this.decrypt(card.codeEnc));
  }

  // ---------- test code ----------
  testCode() {
    return formatCode(this.decrypt(this.data.test.enc));
  }

  isTest(input) {
    const core = coreOf(input);
    return Boolean(core) && this.hash(core) === this.data.test.hash;
  }

  /** What the claim page shows for the test code: a demo prize with the default design's art (if there is one). */
  testCard() {
    const s = this.data.settings;
    const d = this.data.designs[s.defaultDesign] || Object.values(this.data.designs)[0];
    const front = d && d.sides.front;
    return {
      name: 'Premio de prueba',
      n: 1,
      total: 1,
      variant: 'Prueba',
      abbr: 'PR',
      color: '#ff3b3b',
      effect: 'holo',
      edition: s.edition.name,
      expires: s.edition.expires,
      art: front && (front.preview || front.file) ? { file: front.preview || front.file, fit: front.fit || null, fields: front.fields.filter((f) => f.key !== 'qr' && f.key !== 'code') } : null,
      prize: this.testPrize(),
      card: s.card,
      test: true
    };
  }

  testPrize() {
    for (const v of Object.values(this.data.variants)) for (const f of Object.values(v.prizes || {})) if (f) return f;
    return null;
  }

  setTest({ public: pub, rotate }, by) {
    const t = this.data.test;
    if (typeof pub === 'boolean' && pub !== t.public) {
      t.public = pub;
      this.log(by, pub ? 'Código de prueba: también en la página pública' : 'Código de prueba: solo en la vista previa');
    }
    if (rotate) {
      const core = this.newCore();
      t.enc = this.encrypt(core);
      t.hash = this.hash(core);
      this.log(by, 'Código de prueba cambiado (el anterior ya no sirve)');
    }
    t.changedAt = now();
    t.changedBy = by;
    this.save();
  }

  findByCode(input) {
    const core = coreOf(input);
    if (!core) return null;
    const h = this.hash(core);
    const card = Object.values(this.data.cards).find((c) => c.codeHash === h) || null;
    // a demo card that was switched off is simply not a code any more
    if (card && card.demo && !card.active) return null;
    return card;
  }

  // ---------- campaign ----------
  campaignOpen(at = new Date()) {
    const s = this.data.settings;
    if (s.campaign.state !== 'on') return false;
    return !s.edition.expires || at <= new Date(`${s.edition.expires}T23:59:59-05:00`);
  }

  setCampaign(state, by) {
    if (!STATES.includes(state)) throw new Error('Estado no válido.');
    const c = this.data.settings.campaign;
    if (c.state === state) return;
    c.state = state;
    c.changedAt = now();
    c.changedBy = by;
    this.log(by, `Campaña: ${state === 'on' ? 'ACTIVADA' : state === 'off' ? 'apagada' : 'cerrada'}`);
    this.save();
  }

  setSettings(input, by) {
    const s = this.data.settings;
    if ('certificate' in input) {
      const on = Boolean(input.certificate);
      if (on !== (s.certificate !== false)) {
        s.certificate = on;
        this.log(by, on ? 'Sitio: certificado visible (chacalde.com con selector)' : 'Sitio: certificado oculto (chacalde.com va directo al canje)');
        this.save();
      }
      if (Object.keys(input).length === 1) return;
    }
    if (input.edition) {
      const code = str(input.edition.code, 8).toUpperCase().replace(/[^0-9A-Z]/g, '');
      if (code.length < 2) throw new Error('El código de edición necesita al menos 2 letras o números.');
      s.edition = { code, name: str(input.edition.name, 60) || s.edition.name, expires: /^\d{4}-\d{2}-\d{2}$/.test(input.edition.expires) ? input.edition.expires : s.edition.expires };
    }
    if (input.card) {
      s.card = {
        trimW: clamp(num(input.card.trimW, 63.5), 20, 300),
        trimH: clamp(num(input.card.trimH, 88.9), 20, 300),
        bleed: clamp(num(input.card.bleed, 3), 0, 10),
        safe: clamp(num(input.card.safe, 3), 0, 20),
        marks: Boolean(input.card.marks)
      };
    }
    if ('defaultDesign' in input) s.defaultDesign = input.defaultDesign && this.data.designs[input.defaultDesign] ? input.defaultDesign : null;
    if ('photoCheck' in input) s.photoCheck = Boolean(input.photoCheck);
    if (input.pickup && typeof input.pickup === 'object') {
      const p = input.pickup;
      s.pickup = {
        place: str(p.place, 160),
        hours: str(p.hours, 120),
        from: /^\d{4}-\d{2}-\d{2}$/.test(p.from || '') ? p.from : '',
        note: str(p.note, 240)
      };
    }
    if (input.duplex && typeof input.duplex === 'object') {
      const mm = (v) => Math.round(clamp(num(String(v ?? '').replace(',', '.'), 0), -15, 15) * 10) / 10;
      const was = s.duplex || { x: 0, y: 0 };
      s.duplex = { x: mm(input.duplex.x), y: mm(input.duplex.y) };
      if (s.duplex.x !== was.x || s.duplex.y !== was.y) {
        this.log(by, `Ajuste del reverso: X ${s.duplex.x} mm, Y ${s.duplex.y} mm`);
        this.save();
        return;
      }
      if (Object.keys(input).length === 1) return; // same value again: nothing to log
    }
    this.log(by, 'Ajustes de la edición');
    this.save();
  }

  // ---------- designs ----------
  cleanField(f) {
    const key = FIELD_KEYS.includes(f.key) ? f.key : 'text';
    return {
      id: str(f.id, 20) || id('f'),
      key,
      x: clamp(num(f.x), -20, 320),
      y: clamp(num(f.y), -20, 320),
      w: clamp(num(f.w, 30), 2, 320),
      h: clamp(num(f.h, 8), 2, 320),
      font: FONTS.includes(f.font) ? f.font : 'atkinson',
      size: clamp(num(f.size, 9), 3, 120),
      color: /^#[0-9a-f]{6}$/i.test(f.color) ? f.color.toLowerCase() : '#111111',
      align: ['left', 'center', 'right'].includes(f.align) ? f.align : 'center',
      upper: Boolean(f.upper),
      tracking: clamp(num(f.tracking), -0.1, 0.6),
      text: str(f.text, 160)
    };
  }

  /** Art placement: scale 1 = fills carta + sangrado; x/y in mm; bg = color where the art does not reach. */
  cleanFit(f) {
    if (!f || typeof f !== 'object') return null;
    const scale = Math.round(clamp(num(f.scale) || 1, 0.3, 2) * 10000) / 10000;
    const x = Math.round(clamp(num(f.x), -40, 40) * 100) / 100;
    const y = Math.round(clamp(num(f.y), -40, 40) * 100) / 100;
    const bg = /^#[0-9a-f]{6}$/i.test(String(f.bg || '')) ? String(f.bg).toLowerCase() : '#ffffff';
    if (scale === 1 && !x && !y && bg === '#ffffff') return null;
    return { scale, x, y, bg };
  }

  saveDesign(input, by) {
    const d = input.id && this.data.designs[input.id] ? this.data.designs[input.id] : { id: id('d'), created: now() };
    d.name = str(input.name, 60) || 'Diseño sin nombre';
    d.sides = {};
    for (const side of ['front', 'back']) {
      const s = (input.sides && input.sides[side]) || {};
      const file = s.file && existsSync(join(this.files, s.file)) ? s.file : null;
      d.sides[side] = {
        file,
        preview: s.preview && existsSync(join(this.files, s.preview)) ? s.preview : null,
        px: file ? { w: clamp(num(s.px?.w), 0, 30000), h: clamp(num(s.px?.h), 0, 30000) } : null,
        fit: file ? this.cleanFit(s.fit) : null,
        fields: Array.isArray(s.fields) ? s.fields.slice(0, 30).map((f) => this.cleanField(f)) : []
      };
    }
    d.updated = now();
    this.data.designs[d.id] = d;
    if (!this.data.settings.defaultDesign) this.data.settings.defaultDesign = d.id;
    this.log(by, `Diseño guardado: ${d.name}`);
    this.save();
    return d;
  }

  deleteDesign(designId, by) {
    const d = this.data.designs[designId];
    if (!d) return;
    const used = Object.values(this.data.variants).some((v) => v.designId === designId) || Object.values(this.data.cards).some((c) => c.designId === designId);
    if (used) throw new Error('Ese diseño está en uso por una variante o carta. Cámbialo primero.');
    delete this.data.designs[designId];
    if (this.data.settings.defaultDesign === designId) this.data.settings.defaultDesign = Object.keys(this.data.designs)[0] || null;
    this.log(by, `Diseño borrado: ${d.name}`);
    this.save();
  }

  // ---------- variants and cards ----------
  saveVariant(input, by) {
    const isNew = !(input.id && this.data.variants[input.id]);
    const v = isNew ? { id: id('v'), created: now() } : this.data.variants[input.id];
    const abbr = str(input.abbr, 3).toUpperCase().replace(/[^0-9A-Z]/g, '');
    if (abbr.length < 1) throw new Error('La abreviatura necesita 1 a 3 letras o números (ej. BR).');
    const clash = Object.values(this.data.variants).find((o) => o.id !== v.id && o.abbr === abbr);
    if (clash) throw new Error(`La abreviatura ${abbr} ya la usa "${clash.name}".`);
    const total = clamp(Math.round(num(input.total, 1)), 1, 5000);
    // Cards of this variant: each one numbered 1..tiraje on its own (Chacalde 01/10…10/10, Tina 01/10…).
    // With no list, it is one series 1..tiraje and each card gets its name by hand.
    const seen = new Set();
    const names = (Array.isArray(input.names) ? input.names : [])
      .map((x) => str(x, 60))
      .filter((x) => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()))
      .slice(0, 200);
    if (names.length * total > 5000) throw new Error('Máximo 5000 cartas por variante.');
    const series = names.length ? names : [''];
    const keep = new Set(series.flatMap((nm) => Array.from({ length: total }, (_, i) => `${nm}|${i + 1}`)));
    const cards = this.cardsOf(v.id);
    const drop = isNew ? [] : cards.filter((c) => !keep.has(`${c.series || ''}|${c.n}`));
    if (drop.length) {
      if (drop.some((c) => c.status !== 'available')) throw new Error('No se puede quitar esas cartas: alguna ya se canjeó.');
      if (this.data.exports.some((e) => e.variantId === v.id) && !input.confirmShrink) throw new Error('Esa variante ya se exportó a imprenta. Confirma para quitar cartas (sus códigos se anulan).');
      for (const c of drop) delete this.data.cards[c.id];
    }
    v.name = str(input.name, 50) || 'Variante';
    v.abbr = abbr;
    v.color = /^#[0-9a-f]{6}$/i.test(input.color) ? input.color.toLowerCase() : '#c0c0c0';
    v.effect = ['none', 'holo', 'reverse', 'refractor', 'super', 'oneofone'].includes(input.effect) ? input.effect : 'holo';
    v.total = total;
    v.names = names;
    v.protector = str(input.protector, 60);
    v.finish = str(input.finish, 80);
    v.designId = input.designId && this.data.designs[input.designId] ? input.designId : null;
    v.updated = now();
    this.data.variants[v.id] = v;
    const have = new Set(this.cardsOf(v.id).map((c) => `${c.series || ''}|${c.n}`));
    for (const nm of series) {
      for (let n = 1; n <= total; n += 1) {
        if (have.has(`${nm}|${n}`)) continue;
        const core = this.newCore();
        const cid = id('c');
        this.data.cards[cid] = { id: cid, variantId: v.id, series: nm, n, name: nm, codeHash: this.hash(core), codeEnc: this.encrypt(core), last4: core.slice(-4), designId: null, location: '', status: 'available', updated: now() };
      }
    }
    const count = this.cardsOf(v.id).length;
    this.log(by, `${isNew ? 'Variante creada' : 'Variante editada'}: ${v.name} (${v.abbr}) · ${names.length ? `${names.length} cartas × ${total}` : `tiraje ${total}`} = ${count}`);
    this.save();
    return v;
  }

  deleteVariant(variantId, by) {
    const v = this.data.variants[variantId];
    if (!v) return;
    if (this.cardsOf(variantId).some((c) => c.status !== 'available')) throw new Error('Esa variante tiene cartas canjeadas: no se puede borrar.');
    for (const c of this.cardsOf(variantId)) delete this.data.cards[c.id];
    for (const c of this.demoList()) if (c.variantId === variantId) delete this.data.cards[c.id];
    delete this.data.variants[variantId];
    this.log(by, `Variante borrada: ${v.name}`);
    this.save();
  }

  cardsOf(variantId) {
    const v = this.data.variants[variantId];
    const order = new Map(((v && v.names) || []).map((nm, i) => [nm, i]));
    const at = (c) => (order.has(c.series) ? order.get(c.series) : 999);
    return Object.values(this.data.cards)
      .filter((c) => c.variantId === variantId && !c.demo)
      .sort((a, b) => at(a) - at(b) || a.n - b.n);
  }

  // ---------- demo cards (marketing) ----------
  // Real redemption cards with their own codes, kept apart from the edition: not in the variant lists,
  // exports, counts or code lists. Each code works for one normal claim (marked demo); once it has been
  // shown on camera the owner switches it off and it stops existing for the claim page.
  demoList() {
    const order = Object.values(this.data.variants)
      .sort((a, b) => (a.created < b.created ? -1 : 1))
      .map((v) => v.id);
    return Object.values(this.data.cards)
      .filter((c) => c.demo)
      .sort((a, b) => order.indexOf(a.variantId) - order.indexOf(b.variantId) || (a.created < b.created ? -1 : 1));
  }

  createDemo(input, by) {
    const v = this.data.variants[input.variantId];
    if (!v) throw new Error('Escoge la variante.');
    const name = str(input.name, 60);
    if (!name) throw new Error('Escoge la carta (personaje).');
    if (this.demoList().length >= 30) throw new Error('Máximo 30 cartas demo.');
    const n = clamp(Math.round(num(input.n, 0)), 0, v.total);
    const core = this.newCore();
    const cid = id('d');
    this.data.cards[cid] = { id: cid, demo: true, active: true, variantId: v.id, series: name, n, name, codeHash: this.hash(core), codeEnc: this.encrypt(core), last4: core.slice(-4), designId: null, location: '', status: 'available', created: now(), updated: now() };
    this.log(by, `Carta demo creada: ${name} · ${v.name} (N° ${n})`);
    this.save();
    return cid;
  }

  /** off: the code stops working · on: works again · reset: unused again (a new take) · delete */
  setDemo(cardId, action, by) {
    const c = this.data.cards[cardId];
    if (!c || !c.demo) throw new Error('Carta demo no encontrada.');
    const v = this.data.variants[c.variantId] || {};
    const what = { off: 'desactivada', on: 'activada', reset: 'reiniciada (sin usar)', delete: 'borrada' }[action];
    if (!what) throw new Error('Acción no válida.');
    if (action === 'off') c.active = false;
    if (action === 'on') c.active = true;
    if (action === 'reset') {
      c.status = 'available';
      c.claimId = null;
      c.active = true;
    }
    if (action === 'delete') delete this.data.cards[cardId];
    else c.updated = now();
    this.log(by, `Carta demo ${what}: ${c.name} · ${v.name || ''}`);
    this.save();
  }

  /** Demo codes for their print files (not an edition export). Logged. */
  demoCodes(by) {
    const rows = this.demoList().map((c) => ({ id: c.id, code: this.fullCode(c) }));
    this.log(by, `Descargó las cartas demo (${rows.length})`);
    this.save();
    return rows;
  }

  updateCards(list, by) {
    let n = 0;
    for (const u of Array.isArray(list) ? list.slice(0, 5000) : []) {
      const c = this.data.cards[u.id];
      if (!c) continue;
      if ('name' in u) c.name = str(u.name, 80);
      if ('location' in u) c.location = str(u.location, 40);
      if ('designId' in u) c.designId = u.designId && this.data.designs[u.designId] ? u.designId : null;
      if ('status' in u && CARD_STATUS.includes(u.status)) c.status = u.status;
      c.updated = now();
      n += 1;
    }
    if (n) {
      this.log(by, `Cartas editadas: ${n}`);
      this.save();
    }
    return n;
  }

  /**
   * New random codes for every card (and the demo cards and the test code). Normally only while nothing has
   * left the server; force = the owner confirms no file with codes was printed or handed out (old files die).
   */
  regenerateCodes(by, { force = false } = {}) {
    if (this.data.exports.length && !force) throw new Error('Ya se exportaron códigos: confirma que no se imprimió ni entregó nada para regenerarlos.');
    const cards = Object.values(this.data.cards).filter((c) => !c.demo);
    if (cards.some((c) => c.status !== 'available')) throw new Error('Hay cartas canjeadas: no se pueden regenerar los códigos.');
    const all = Object.values(this.data.cards);
    for (const c of all) delete c.codeHash;
    for (const c of all) {
      const core = this.newCore();
      c.codeHash = this.hash(core);
      c.codeEnc = this.encrypt(core);
      c.last4 = core.slice(-4);
      c.updated = now();
    }
    const tcore = this.newCore();
    this.data.test = { ...this.data.test, enc: this.encrypt(tcore), hash: this.hash(tcore), changedAt: now(), changedBy: by };
    if (force && this.data.exports.length) this.data.exports.unshift({ at: now(), by, variantId: null, variant: 'CÓDIGOS REGENERADOS: los archivos anteriores ya no sirven', count: 0 });
    this.log(by, `Códigos regenerados (${cards.length} cartas, ${all.length - cards.length} demo y el de prueba)${force ? ' · los archivos descargados antes quedan anulados' : ''}`);
    this.save();
    return cards.length;
  }

  /** Full codes of a variant, for the print files. Every call is logged. */
  exportCodes(variantId, by, purpose) {
    const v = this.data.variants[variantId];
    if (!v) throw new Error('Variante no encontrada.');
    const rows = this.cardsOf(variantId).map((c) => ({ id: c.id, n: c.n, name: c.name, code: this.fullCode(c) }));
    if (purpose === 'print' || purpose === 'images') {
      const what = purpose === 'images' ? `${v.name} · imágenes PNG` : v.name;
      this.data.exports.unshift({ at: now(), by, variantId, variant: what, count: rows.length });
      this.data.exports.length = Math.min(this.data.exports.length, 200);
      this.log(by, `${purpose === 'images' ? 'Descargó imágenes con código' : 'Exportó a imprenta'}: ${v.name} (${rows.length})`);
      this.save();
    }
    return rows;
  }

  /** Every code of the edition, one row per redemption card (the master list). Logged. */
  exportAllCodes(by, purpose) {
    const vs = Object.values(this.data.variants).sort((a, b) => (a.created < b.created ? -1 : 1));
    const rows = vs.flatMap((v) => this.cardsOf(v.id).map((c) => ({ id: c.id, variantId: v.id, variant: v.name, abbr: v.abbr, name: c.name, n: c.n, total: v.total, code: this.fullCode(c), status: c.status })));
    const what = purpose === 'images' ? 'Imágenes PNG de todas las cartas' : 'Lista completa de códigos';
    this.data.exports.unshift({ at: now(), by, variantId: null, variant: what, count: rows.length });
    this.data.exports.length = Math.min(this.data.exports.length, 200);
    this.log(by, `Descargó ${purpose === 'images' ? 'las imágenes con código de todas las cartas' : 'la lista completa de códigos'} (${rows.length})`);
    this.save();
    return rows;
  }

  // ---------- claims (canjes) ----------
  /** What the public page may show about a card: the prize, never the person who claimed it. */
  publicCard(card) {
    const v = this.data.variants[card.variantId] || {};
    const d = this.data.designs[card.designId] || this.data.designs[v.designId] || this.data.designs[this.data.settings.defaultDesign];
    const front = d && d.sides.front;
    return {
      name: card.name,
      n: card.n,
      total: v.total,
      variant: v.name,
      abbr: v.abbr,
      color: v.color,
      effect: v.effect,
      edition: this.data.settings.edition.name,
      expires: this.data.settings.edition.expires,
      art: front && (front.preview || front.file) ? { file: front.preview || front.file, fit: front.fit || null, fields: front.fields.filter((f) => f.key !== 'qr' && f.key !== 'code') } : null,
      prize: this.prizeFor(card),
      card: this.data.settings.card
    };
  }

  artAllowed(file) {
    if (Object.values(this.data.variants).some((v) => Object.values(v.prizes || {}).includes(file))) return true;
    return Object.values(this.data.designs).some((d) => d.sides.front.preview === file || d.sides.front.file === file);
  }

  /** The picture of the actual prize card: this variant's, else the same card from another variant. */
  prizeFor(card) {
    const v = this.data.variants[card.variantId] || {};
    const key = card.series || card.name;
    if (v.prizes && v.prizes[key]) return v.prizes[key];
    for (const o of Object.values(this.data.variants)) if (o.prizes && o.prizes[key]) return o.prizes[key];
    return null;
  }

  setPrize(variantId, name, file, by) {
    const v = this.data.variants[variantId];
    if (!v) throw new Error('Variante no encontrada.');
    if (!(v.names || []).includes(name)) throw new Error('Esa carta no está en la variante.');
    if (file && !existsSync(join(this.files, file))) throw new Error('Imagen no encontrada.');
    v.prizes = { ...(v.prizes || {}) };
    if (file) v.prizes[name] = file;
    else delete v.prizes[name];
    this.log(by, `Imagen de premio ${file ? 'cargada' : 'quitada'}: ${name} · ${v.name}`);
    this.save();
  }

  /** Claims of one email address, as the person may see them (no photos, no internal notes). */
  claimsOf(email) {
    const e = String(email || '').toLowerCase();
    if (!e) return [];
    return Object.values(this.data.claims)
      .filter((c) => c.email && c.email.toLowerCase() === e && !c.purged)
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .map((c) => {
        const card = this.data.cards[c.cardId];
        return { no: c.no, at: c.at, status: c.status, deliveredAt: c.deliveredAt || null, history: c.history.map((h) => ({ at: h.at, what: h.what.replace(/^Rechazado:.*/, 'Rechazado') })), note: c.status === 'rejected' ? (c.history[c.history.length - 1].what.split(': ')[1] || '') : '', card: card ? this.publicCard(card) : null };
      });
  }

  /** The test code goes through the same checks as a real claim, and nothing is saved. */
  testClaim(info, photos) {
    this.checkClaim(info, photos);
    return { no: 'PRUEBA', at: now(), preview: true, test: true };
  }

  checkClaim(info, photos) {
    const s = this.data.settings;
    const name = str(info.name, 80);
    const phone = str(info.phone, 30).replace(/[^0-9+()\s-]/g, '');
    const email = str(info.email, 120);
    if (name.length < 3) throw new Error('Escribe tu nombre completo.');
    if (phone.replace(/\D/g, '').length < 7) throw new Error('Escribe un número de WhatsApp válido.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Escribe tu correo: ahí te avisamos cuándo retirar tu premio.');
    if (!info.consent) throw new Error('Necesitamos tu permiso para usar estos datos solo para entregarte el premio.');
    if (s.photoCheck && !photos.front) throw new Error('Sube la foto del frente de tu tarjeta.');
  }

  /** Registers a claim. dry = preview (nothing is saved). */
  claim(card, info, photos, { dry = false } = {}) {
    if (card.status !== 'available') throw Object.assign(new Error('Este código ya fue canjeado.'), { code: 'taken' });
    const s = this.data.settings;
    const name = str(info.name, 80);
    const phone = str(info.phone, 30).replace(/[^0-9+()\s-]/g, '');
    const email = str(info.email, 120);
    if (name.length < 3) throw new Error('Escribe tu nombre completo.');
    if (phone.replace(/\D/g, '').length < 7) throw new Error('Escribe un número de WhatsApp válido.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Escribe tu correo: ahí te avisamos cuándo retirar tu premio.');
    const delivery = 'Retiro en persona';
    if (!info.consent) throw new Error('Necesitamos tu permiso para usar estos datos solo para entregarte el premio.');
    if (s.photoCheck && !photos.front) throw new Error('Sube la foto del frente de tu tarjeta.');
    const no = `C-${String(this.data.seq + 1).padStart(4, '0')}`;
    if (dry) return { no, at: now(), preview: true, id: 'preview' };
    this.data.seq += 1;
    const id = randomBytes(8).toString('hex');
    this.data.claims[id] = {
      id,
      no,
      cardId: card.id,
      at: now(),
      name,
      phone,
      email: email.toLowerCase(),
      emailVerified: Boolean(info.emailVerified),
      delivery,
      address: '',
      notes: str(info.notes, 300),
      photos: { front: photos.front || null, back: photos.back || null },
      status: 'pending',
      ...(card.demo ? { demo: true } : {}),
      history: [{ at: now(), by: 'público', what: 'Canje registrado' }]
    };
    card.status = 'claimed';
    card.claimId = id;
    card.updated = now();
    this.log('público', `Canje ${no}${card.demo ? ' (DEMO)' : ''}: ${card.name || 'carta'} (${(this.data.variants[card.variantId] || {}).abbr} ${card.n})`);
    this.save();
    return { no, at: this.data.claims[id].at, id };
  }

  setClaim(claimId, action, by, note = '') {
    const c = this.data.claims[claimId];
    if (!c) throw new Error('Canje no encontrado.');
    const card = this.data.cards[c.cardId];
    const flow = { approve: ['pending', 'approved'], prepare: ['approved', 'prepared'], deliver: ['prepared', 'delivered'], reject: [null, 'rejected'] };
    const step = flow[action];
    if (!step) throw new Error('Acción no válida.');
    if (step[0] && c.status !== step[0]) throw new Error('Ese paso no corresponde al estado actual del canje.');
    if (action === 'reject' && c.status === 'delivered') throw new Error('Ya fue entregado.');
    c.status = step[1];
    c.history.push({ at: now(), by, what: { approve: 'Aprobado', prepare: 'Listo para retirar', deliver: 'Entregado', reject: `Rechazado${note ? `: ${str(note, 120)}` : ''}` }[action] });
    if (card && card.claimId === c.id) {
      if (action === 'reject') {
        card.status = 'available';
        card.claimId = null;
      } else card.status = step[1] === 'approved' ? 'approved' : step[1];
      card.updated = now();
    }
    if (step[1] === 'delivered') c.deliveredAt = now();
    this.log(by, `Canje ${c.no}: ${c.history[c.history.length - 1].what}`);
    this.save();
    return c;
  }

  /** Personal data and photos leave 90 days after delivery (or rejection). Returns photo files to delete. */
  purge(days = 90) {
    const cut = Date.now() - days * 86_400_000;
    const files = [];
    let n = 0;
    // claims never delivered: their data goes once the edition is over (expiry date) plus the same days
    const edEnd = /^\d{4}-\d{2}-\d{2}$/.test(this.data.settings.edition.expires || '') ? `${this.data.settings.edition.expires}T23:59:59` : null;
    for (const c of Object.values(this.data.claims)) {
      const end = c.deliveredAt || (c.status === 'rejected' ? c.history[c.history.length - 1].at : null) || edEnd;
      if (!end || c.purged || new Date(end).getTime() > cut) continue;
      if (c.photos.front) files.push(c.photos.front);
      if (c.photos.back) files.push(c.photos.back);
      Object.assign(c, { name: '(borrado)', phone: '', email: '', address: '', notes: '', photos: { front: null, back: null }, purged: now() });
      n += 1;
    }
    if (n) {
      this.log('sistema', `Datos personales borrados de ${n} canje(s) (más de ${days} días)`);
      this.save();
    }
    return files;
  }

  /** What a team member (not the owner) sees: claims and what they need to show them. No codes of any kind. */
  teamView() {
    const v = this.view();
    const cards = v.cards.map(({ last4, location, ...c }) => ({ ...c, location }));
    const demos = v.demos.map(({ code, last4, ...c }) => c);
    const { settings } = v;
    return {
      settings: { edition: settings.edition, card: settings.card, campaign: settings.campaign, defaultDesign: settings.defaultDesign, photoCheck: settings.photoCheck, delivery: settings.delivery, pickup: settings.pickup, duplex: { x: 0, y: 0 } },
      designs: v.designs,
      variants: Object.fromEntries(Object.entries(v.variants).map(([k, x]) => [k, { id: x.id, name: x.name, abbr: x.abbr, color: x.color, effect: x.effect, total: x.total, names: x.names, protector: x.protector, finish: x.finish, designId: x.designId, prizes: x.prizes }])),
      cards,
      demos,
      claims: v.claims,
      test: { code: '', public: false },
      exports: [],
      audit: [],
      open: v.open,
      team: true
    };
  }

  /** Everything the console needs, without codes. */
  view() {
    const { settings, designs, variants, exports, audit } = this.data;
    const test = { code: this.testCode(), public: this.data.test.public };
    const cards = Object.values(this.data.cards)
      .filter((c) => !c.demo)
      .sort((a, b) => (a.variantId === b.variantId ? a.n - b.n : a.variantId < b.variantId ? -1 : 1))
      .map(({ codeHash, codeEnc, ...c }) => c);
    // demo codes are made to be shown on camera: the console lists them
    const demos = this.demoList().map(({ codeHash, codeEnc, ...c }) => ({ ...c, code: this.fullCode({ codeEnc }) }));
    const claims = Object.values(this.data.claims || {}).sort((a, b) => (a.at < b.at ? 1 : -1));
    return { settings, designs, variants, cards, demos, claims, test, exports: exports.slice(0, 30), audit: audit.slice(0, 60), open: this.campaignOpen() };
  }
}
