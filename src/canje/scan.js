// Mystery Pack · reads the 12-symbol code printed on a Redemption Card from a photo or a camera frame.
// No OCR library: the code is always printed in one font (Montserrat ExtraBold Italic) with 31 symbols,
// so the picture is cut into characters and each one is matched against that font's own glyphs.
// Steps: grey → local threshold (copes with uneven light) → undo the italic slant → connected pieces →
// the row of 12 same-size characters split 4-4-4 by two hyphens → nearest glyph for each.
export const ALPH = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const SLANT = 0.21; // tan of the font's italic angle
const NW = 16;
const NH = 22;
const PW = 2; // weight of the outline against the fill (tested on photos of printed cards)
const MIN = 0.15; // below this the row is not trusted

let TPL = null;

/** Glyph templates, drawn once from the card's font (must be loaded: MPMontI). */
export function templates(family = 'MPMontI') {
  if (TPL) return TPL;
  const S = 170;
  const cv = document.createElement('canvas');
  cv.width = S;
  cv.height = S;
  const g = cv.getContext('2d', { willReadFrequently: true });
  const out = {};
  for (const ch of ALPH) {
    out[ch] = [];
    // the glyph as printed, and fattened like a blurry photo makes it
    for (const stroke of [0, 5, 10]) {
      g.clearRect(0, 0, S, S);
      g.fillStyle = '#000';
      g.strokeStyle = '#000';
      g.lineJoin = 'round';
      g.font = `110px ${family}`;
      g.textBaseline = 'alphabetic';
      g.fillText(ch, 25, 130);
      if (stroke) {
        g.lineWidth = stroke;
        g.strokeText(ch, 25, 130);
      }
      const d = g.getImageData(0, 0, S, S).data;
      const bw = new Uint8Array(S * S);
      for (let i = 0; i < S * S; i += 1) bw[i] = d[i * 4 + 3] > 127 ? 1 : 0;
      const sh = shear(bw, S, S);
      const box = bbox(sh.bw, sh.w, sh.h);
      if (!box) continue;
      const cw = box.x1 - box.x0 + 1;
      const chh = box.y1 - box.y0 + 1;
      const m = new Uint8Array(cw * chh);
      for (let y = 0; y < chh; y += 1) for (let x = 0; x < cw; x += 1) m[y * cw + x] = sh.bw[(y + box.y0) * sh.w + x + box.x0];
      out[ch].push({ m: sample(m, cw, { x0: 0, y0: 0, x1: cw - 1, y1: chh - 1 }), p: profile(m, cw, chh), ar: cw / chh });
    }
  }
  TPL = out;
  return TPL;
}

function bbox(bw, w, h) {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (!bw[y * w + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/** Upright the italic: each row moves right by its distance from the top × slant. */
function shear(bw, w, h) {
  const pad = Math.ceil(h * SLANT) + 1;
  const W = w + pad;
  const out = new bw.constructor(W * h);
  for (let y = 0; y < h; y += 1) {
    const d = Math.round(y * SLANT);
    out.set(bw.subarray(y * w, y * w + w), y * W + d);
  }
  return { bw: out, w: W, h };
}

/** The piece inside box (only pixels of label `id` when lab is given), scaled to NW×NH, zero-mean, unit length. */
function sample(src, w, box) {
  const bw = box.x1 - box.x0 + 1;
  const bh = box.y1 - box.y0 + 1;
  const v = new Float32Array(NW * NH);
  for (let y = box.y0; y <= box.y1; y += 1) {
    const ty = Math.min(NH - 1, Math.floor(((y - box.y0) * NH) / bh));
    for (let x = box.x0; x <= box.x1; x += 1) {
      const val = src[y * w + x];
      if (!val) continue;
      const tx = Math.min(NW - 1, Math.floor(((x - box.x0) * NW) / bw));
      v[ty * NW + tx] += val;
    }
  }
  let mean = 0;
  for (let i = 0; i < v.length; i += 1) mean += v[i];
  mean /= v.length;
  let n = 0;
  for (let i = 0; i < v.length; i += 1) {
    v[i] -= mean;
    n += v[i] * v[i];
  }
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i += 1) v[i] /= n;
  return v;
}

/** Outer outline of a glyph: how far the ink starts from each side, row by row and column by column. */
const PR = 12;
const PC = 10;
function profile(m, w, h) {
  const p = new Float32Array(2 * PR + 2 * PC);
  for (let i = 0; i < PR; i += 1) {
    const y = Math.min(h - 1, Math.floor(((i + 0.5) * h) / PR));
    let a = -1;
    let b = -1;
    for (let x = 0; x < w; x += 1)
      if (m[y * w + x]) {
        if (a < 0) a = x;
        b = x;
      }
    p[i] = a < 0 ? 1 : a / w;
    p[PR + i] = b < 0 ? 1 : (w - 1 - b) / w;
  }
  for (let j = 0; j < PC; j += 1) {
    const x = Math.min(w - 1, Math.floor(((j + 0.5) * w) / PC));
    let a = -1;
    let b = -1;
    for (let y = 0; y < h; y += 1)
      if (m[y * w + x]) {
        if (a < 0) a = y;
        b = y;
      }
    p[2 * PR + j] = a < 0 ? 1 : a / h;
    p[2 * PR + PC + j] = b < 0 ? 1 : (h - 1 - b) / h;
  }
  return p;
}

/** How much an edge bows in the middle compared with its two ends (bands averaged, so a ragged photo
 * edge does not matter). B/8, 5/S and Z/2 differ in exactly that. */
function edgeBend(m, w, h, which, a, b) {
  let side = which;
  const at = (f) => {
    let t = 0;
    let n = 0;
    for (let d = -0.05; d <= 0.0501; d += 0.025) {
      const q = Math.min(0.999, Math.max(0, f + d));
      if (side === 'left') {
        const y = Math.floor(q * h);
        let x = 0;
        while (x < w && !m[y * w + x]) x += 1;
        if (x < w) (t += x / w), (n += 1);
      } else {
        const x = Math.floor(q * w);
        let y = 0;
        while (y < h && !m[y * w + x]) y += 1;
        if (y < h) (t += y / h), (n += 1);
      }
    }
    return n ? t / n : 1;
  };
  // corner: rounded corners on the left (8) against square ones (B): ends minus the middle
  if (side === 'corner') {
    side = 'left';
    return (at(a) + at(b)) / 2 - at(0.5);
  }
  return at((a + b) / 2) - (at(a) + at(b)) / 2;
}
// straight member, curved member, which edge, from–to (fraction of the glyph), and the cut between them
// (measured on photos of printed cards: blur rounds B's corners a little, never as much as 8's).
const PAIRS = [
  ['B', '8', 'corner', 0.04, 0.96, 0.125],
  ['5', 'S', 'left', 0.1, 0.42, -0.03],
  ['Z', '2', 'top', 0.1, 0.5, -0.012]
];

/** Dark-on-light threshold against the local average (window ≈ r px), so shadows and glare matter less. */
function binarize(gray, w, h, r, k = 0.86) {
  const W = w + 1;
  const sum = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y += 1) {
    let row = 0;
    for (let x = 0; x < w; x += 1) {
      row += gray[y * w + x];
      sum[(y + 1) * W + x + 1] = sum[y * W + x + 1] + row;
    }
  }
  const bw = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const ya = Math.max(0, y - r);
    const yb = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x += 1) {
      const xa = Math.max(0, x - r);
      const xb = Math.min(w, x + r + 1);
      const s = sum[yb * W + xb] - sum[ya * W + xb] - sum[yb * W + xa] + sum[ya * W + xa];
      const mean = s / ((yb - ya) * (xb - xa));
      bw[y * w + x] = gray[y * w + x] < mean * k ? 1 : 0;
    }
  }
  return bw;
}

function components(bw, w, h) {
  const lab = new Int32Array(w * h);
  const comps = [];
  const stack = new Int32Array(w * h);
  let id = 0;
  for (let i = 0; i < w * h; i += 1) {
    if (!bw[i] || lab[i]) continue;
    id += 1;
    let sp = 0;
    stack[sp++] = i;
    lab[i] = id;
    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;
    let n = 0;
    while (sp) {
      const p = stack[--sp];
      const x = p % w;
      const y = (p - x) / w;
      n += 1;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0 && bw[p - 1] && !lab[p - 1]) (lab[p - 1] = id), (stack[sp++] = p - 1);
      if (x < w - 1 && bw[p + 1] && !lab[p + 1]) (lab[p + 1] = id), (stack[sp++] = p + 1);
      if (y > 0 && bw[p - w] && !lab[p - w]) (lab[p - w] = id), (stack[sp++] = p - w);
      if (y < h - 1 && bw[p + w] && !lab[p + w]) (lab[p + w] = id), (stack[sp++] = p + w);
    }
    comps.push({ id, x0, y0, x1, y1, n, w: x1 - x0 + 1, h: y1 - y0 + 1 });
  }
  return { lab, comps };
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[s.length >> 1] : 0;
};

/** Split a piece made of two touching characters at the thinnest column near its middle. */
function split(c, lab, w) {
  let best = -1;
  let bestN = Infinity;
  for (let x = c.x0 + Math.round(c.w * 0.3); x <= c.x0 + Math.round(c.w * 0.7); x += 1) {
    let n = 0;
    for (let y = c.y0; y <= c.y1; y += 1) if (lab[y * w + x] === c.id) n += 1;
    if (n < bestN) (bestN = n), (best = x);
  }
  return [
    { ...c, x1: best - 1, w: best - c.x0 },
    { ...c, x0: best, w: c.x1 - best + 1 }
  ];
}

/**
 * Reads the code in a picture (ImageData of the area where the code should be).
 * Returns { code: 'XXXX-XXXX-XXXX', score, margin } or null.
 */
export function readCode(img) {
  const tpl = templates();
  if (!tpl || ALPH.split('').some((ch) => !tpl[ch] || !tpl[ch].length)) return null;
  const { width: w0, height: h0, data } = img;
  const gray = new Uint8Array(w0 * h0);
  for (let i = 0; i < w0 * h0; i += 1) gray[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000;
  const dark = new Uint8Array(w0 * h0);
  for (let i = 0; i < w0 * h0; i += 1) dark[i] = 255 - gray[i];
  const sd = shear(dark, w0, h0).bw;
  for (const k of [0.86, 0.8, 0.92]) {
    const r = Math.max(6, Math.round(Math.min(w0, h0) / 8));
    const sh = shear(binarize(gray, w0, h0, r, k), w0, h0);
    const res = readRows(sh.bw, sh.w, sh.h, tpl, sd);
    if (res) return res;
  }
  return null;
}

function readRows(bw, W, H, tpl, dark) {
  const { lab, comps } = components(bw, W, H);
  const cand = comps.filter((c) => c.n >= 12 && c.h >= 8 && c.h <= H * 0.6 && c.w <= W * 0.2 && c.x0 > 0 && c.y0 > 0 && c.x1 < W - 1 && c.y1 < H - 1 && c.n / (c.w * c.h) > 0.12);
  // Every piece proposes a row: walk left and right to neighbours of similar height whose top line
  // continues the last one (so a tilted card still works). Q's tail makes it a bit taller.
  const byX = [...cand].sort((a, b) => a.x0 - b.x0);
  const rows = [];
  const fits = (c, last, s) => c.h >= 0.75 * s.h && c.h <= 1.5 * s.h && Math.abs(c.y0 - last.y0) <= 0.28 * last.h;
  for (const s of cand) {
    if (s.h < 10) continue;
    const row = [s];
    let last = s;
    for (const c of byX) {
      if (c.x0 <= s.x0) continue;
      if (c.x0 - last.x1 > 1.7 * s.h) break;
      if (c.x0 > last.x1 - 2 && fits(c, last, s)) row.push((last = c));
    }
    last = s;
    for (let i = byX.length - 1; i >= 0; i -= 1) {
      const c = byX[i];
      if (c.x1 >= s.x1) continue;
      if (last.x0 - c.x1 > 1.7 * s.h) break;
      if (c.x1 < last.x0 + 2 && fits(c, last, s)) row.unshift((last = c));
    }
    if (row.length < 9 || row.length > 16) continue;
    const key = row.map((c) => c.id).join(',');
    if (rows.some((r) => r.key === key)) continue;
    const cap = median(row.map((c) => c.h));
    rows.push({ key, chars: row.filter((c) => c.h <= 1.5 * cap && c.h >= 0.75 * cap), cap });
  }
  const results = [];
  for (const row of rows) {
    const { cap } = row;
    let chars = row.chars.map((c) => ({ ...c }));
    // the two hyphens: flat pieces in a gap between characters, around mid-height of their neighbours
    const dashes = comps.filter((d) => {
      if (!(d.h <= 0.42 * cap && d.h >= 0.06 * cap && d.w >= 0.22 * cap && d.w <= 1.1 * cap && d.w > d.h)) return false;
      const i = chars.findIndex((c) => c.x0 > d.x1 - 2);
      if (i <= 0) return false;
      const a = chars[i - 1];
      const b = chars[i];
      if (a.x1 > d.x0 + 2) return false;
      const top = (a.y0 + b.y0) / 2;
      const cy = (d.y0 + d.y1) / 2;
      return cy >= top + 0.25 * cap && cy <= top + 0.8 * cap;
    });
    if (dashes.length !== 2) continue;
    dashes.sort((a, b) => a.x0 - b.x0);
    // touching characters → split the widest until there are 12
    const mw = median(chars.map((c) => c.w));
    for (let guard = 0; chars.length < 12 && guard < 6; guard += 1) {
      let wi = -1;
      chars.forEach((c, i) => {
        if (c.w > 1.55 * mw && (wi < 0 || c.w > chars[wi].w)) wi = i;
      });
      if (wi < 0) break;
      chars.splice(wi, 1, ...split(chars[wi], lab, W));
    }
    if (chars.length !== 12) continue;
    const groups = [chars.filter((c) => c.x1 < dashes[0].x0 + 2).length, chars.filter((c) => c.x0 > dashes[0].x1 - 2 && c.x1 < dashes[1].x0 + 2).length, chars.filter((c) => c.x0 > dashes[1].x1 - 2).length];
    if (groups.join() !== '4,4,4') continue;
    let out = '';
    let score = 1;
    let margin = 1;
    for (const c of chars) {
      const m = new Uint8Array((c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1));
      const cw = c.x1 - c.x0 + 1;
      for (let y = c.y0; y <= c.y1; y += 1) for (let x = c.x0; x <= c.x1; x += 1) m[(y - c.y0) * cw + (x - c.x0)] = lab[y * W + x] === c.id ? 1 : 0;
      const v = sample(m, cw, { x0: 0, y0: 0, x1: cw - 1, y1: c.y1 - c.y0 });
      const ar = c.w / c.h;
      const pf = profile(m, cw, c.y1 - c.y0 + 1);
      let b1 = ['', -9];
      let b2 = -9;
      let b1Second = '';
      for (const ch of ALPH) {
        let best = -9;
        for (const t of tpl[ch]) {
          let corr = 0;
          for (let i = 0; i < v.length; i += 1) corr += v[i] * t.m[i];
          let pd = 0;
          for (let i = 0; i < pf.length; i += 1) pd += Math.abs(pf[i] - t.p[i]);
          const sc = corr - PW * (pd / pf.length) - 0.35 * Math.abs(Math.log(ar / t.ar));
          if (sc > best) best = sc;
        }
        if (best > b1[1]) (b2 = b1[1]), (b1Second = b1[0]), (b1 = [ch, best]);
        else if (best > b2) (b2 = best), (b1Second = ch);
      }
      // the look-alike pairs: decide on how straight the telling edge is
      for (const [st, cu, side, a, b, cut] of PAIRS) {
        const pair = [b1[0], b1Second];
        if (!(pair.includes(st) && pair.includes(cu)) || b1[1] - b2 > 0.2) continue;
        const bend = edgeBend(m, cw, c.y1 - c.y0 + 1, side, a, b);
        const pick = side === 'corner' ? (bend < cut ? st : cu) : bend > cut ? st : cu;
        if (pick !== b1[0]) b2 = b1[1];
        b1 = [pick, b1[1]];
      }
      out += b1[0];
      score = Math.min(score, b1[1]);
      margin = Math.min(margin, b1[1] - b2);
    }
    results.push({ code: out.replace(/(.{4})(?=.)/g, '$1-'), score, margin, cap });
  }
  if (!results.length) return null;
  results.sort((a, b) => b.cap - a.cap || b.score - a.score);
  return results[0].score > MIN ? results[0] : null;
}

/** ImageData of a region of a drawable (video, image, canvas), scaled so it is `maxW` wide at most. */
export function grab(src, sx, sy, sw, sh, maxW = 900) {
  const k = Math.min(1, maxW / sw);
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(sw * k));
  cv.height = Math.max(1, Math.round(sh * k));
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.drawImage(src, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
  return g.getImageData(0, 0, cv.width, cv.height);
}
