// Mystery Pack — shared card rendering rules (editor preview + print PDF) and the print files.
// Positions are millimetres from the trim box's top-left corner; sizes are points.
(function () {
  const MM = 72 / 25.4; // pt per mm
  const PT_MM = 25.4 / 72; // mm per pt
  const FONT_FILES = { archivo: 'archivo-display.ttf', atkinson: 'atkinson-700.ttf', 'atkinson-regular': 'atkinson-400.ttf', doto: 'doto-900.ttf', montserrat: 'montserrat-800.ttf', 'montserrat-italic': 'montserrat-800i.ttf' };
  const CSS_FONTS = { archivo: 'MPArchivo', atkinson: 'MPAtkinson', 'atkinson-regular': 'MPAtkinsonR', doto: 'MPDoto', montserrat: 'MPMont', 'montserrat-italic': 'MPMontI' };
  const LABELS = { name: 'Nombre', variant: 'Variante', number: 'Numeración', code: 'Código', qr: 'QR', edition: 'Edición', expires: 'Vence', text: 'Texto' };
  // 2028-12-31 -> 31/12/2028 (what the card prints after "Válido hasta el")
  const dmy = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? iso.split('-').reverse().join('/') : '');
  const CAP = 0.35; // baseline offset from the box centre, in em

  const pad = (n, total) => String(n).padStart(String(total).length, '0');

  /** Text a field prints for one card. ctx: { name, variant, n, total, code, edition, url } */
  function fieldText(f, ctx) {
    const vars = { name: ctx.name || '', variant: ctx.variant || '', n: pad(ctx.n || 0, ctx.total || 0), total: String(ctx.total || 0), code: ctx.code || '', edition: ctx.edition || '', expires: dmy(ctx.expires) };
    let t;
    if (f.key === 'qr') return ctx.url || '';
    if (f.key === 'number') t = (f.text || 'N° {n}/{total}').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
    else if (f.key === 'text') t = (f.text || '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
    else t = vars[f.key] || '';
    return f.upper ? t.toLocaleUpperCase('es') : t;
  }

  /** Largest size (pt) ≤ f.size so the text fits the box width. measure(text, sizePt) → width in pt. */
  function fitSize(f, text, measure) {
    const maxW = f.w * MM;
    let size = f.size;
    const width = (s) => measure(text, s) + Math.max(0, text.length - 1) * f.tracking * s;
    while (size > 4 && width(size) > maxW) size -= 0.25;
    return { size, overflow: width(size) > maxW + 0.5 };
  }

  function qrMatrix(text) {
    const q = window.qrcode(0, 'M');
    q.addData(text);
    q.make();
    const n = q.getModuleCount();
    const m = [];
    for (let r = 0; r < n; r += 1) {
      m.push([]);
      for (let c = 0; c < n; c += 1) m[r].push(q.isDark(r, c));
    }
    return m;
  }

  const hexRgb = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
  /** Where the art sits, in mm from the top-left of the bleed box. side.fit.scale 1 = fills carta + sangrado (cover); fit.x / fit.y move it in mm; fit.bg fills what the art leaves uncovered. */
  function artBox(setup, side, iw, ih) {
    const bw = setup.trimW + 2 * setup.bleed;
    const bh = setup.trimH + 2 * setup.bleed;
    const f = side.fit || {};
    const s = Math.max(bw / iw, bh / ih) * (Number(f.scale) > 0 ? Number(f.scale) : 1);
    const w = iw * s;
    const h = ih * s;
    return { x: (bw - w) / 2 + (Number(f.x) || 0), y: (bh - h) / 2 + (Number(f.y) || 0), w, h };
  }
  const artBg = (side) => (side.fit && /^#[0-9a-f]{6}$/i.test(side.fit.bg || '') ? side.fit.bg : '#ffffff');
  const isLight = (h) => {
    const [r, g, b] = hexRgb(h);
    return 0.299 * r + 0.587 * g + 0.114 * b > 0.6;
  };

  // ---------- canvas measuring (editor) ----------
  let mctx;
  function measureCss(font) {
    if (!mctx) mctx = document.createElement('canvas').getContext('2d');
    return (text, sizePt) => {
      mctx.font = `${font === 'atkinson' ? '700 ' : ''}100px ${CSS_FONTS[font]}`;
      return (mctx.measureText(text).width / 100) * sizePt;
    };
  }

  // ---------- PDF ----------
  const fileCache = new Map();
  async function fetchBytes(url) {
    if (!fileCache.has(url)) {
      fileCache.set(
        url,
        fetch(url, { credentials: 'same-origin' }).then((r) => {
          if (!r.ok) throw new Error(`No se pudo cargar ${url}`);
          return r.arrayBuffer();
        })
      );
    }
    return fileCache.get(url);
  }

  async function newDoc(base) {
    const { PDFDocument } = window.PDFLib;
    const doc = await PDFDocument.create();
    doc.registerFontkit(window.fontkit);
    const fonts = {};
    for (const [k, file] of Object.entries(FONT_FILES)) fonts[k] = await doc.embedFont(await fetchBytes(`${base}/static/${file}`), { subset: false }); // full fonts: subsetting breaks composite glyphs (Doto)
    return { doc, fonts, images: new Map() };
  }

  async function image(ctx, base, file) {
    if (!ctx.images.has(file)) {
      const bytes = await fetchBytes(`${base}/file/${file}`);
      ctx.images.set(file, file.endsWith('.png') ? await ctx.doc.embedPng(bytes) : await ctx.doc.embedJpg(bytes));
    }
    return ctx.images.get(file);
  }

  /** Draws one side of one card on a new page. */
  async function drawSide(ctx, base, setup, side, card, shift) {
    const { rgb, pushGraphicsState, popGraphicsState, rectangle, clip, endPath, setCharacterSpacing, concatTransformationMatrix } = window.PDFLib;
    const sx = Number(shift && shift.x) || 0;
    const sy = Number(shift && shift.y) || 0;
    const slug = setup.marks ? 8 : 0;
    const bw = setup.trimW + 2 * setup.bleed;
    const bh = setup.trimH + 2 * setup.bleed;
    const pw = bw + 2 * slug;
    const ph = bh + 2 * slug;
    const page = ctx.doc.addPage([pw * MM, ph * MM]);
    const X = (mm) => mm * MM;
    const Y = (mmFromTop) => (ph - mmFromTop) * MM;
    page.setTrimBox(X(slug + setup.bleed), X(slug + setup.bleed), X(setup.trimW), X(setup.trimH));
    page.setBleedBox(X(slug), X(slug), X(bw), X(bh));
    // registration of the back (as seen from the back, + = right / down): everything on the page moves
    if (shift) page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, X(sx), -X(sy)));
    if (side.file) {
      const img = await image(ctx, base, side.file);
      const a = artBox(setup, side, img.width, img.height);
      page.pushOperators(pushGraphicsState(), rectangle(X(slug), X(slug), X(bw), X(bh)), clip(), endPath());
      page.drawRectangle({ x: X(slug), y: X(slug), width: X(bw), height: X(bh), color: rgb(...hexRgb(artBg(side))) });
      page.drawImage(img, { x: X(slug + a.x), y: Y(slug + a.y + a.h), width: X(a.w), height: X(a.h) });
      page.pushOperators(popGraphicsState());
    }
    const ox = slug + setup.bleed;
    const oy = slug + setup.bleed;
    for (const f of side.fields) {
      const [r, g, b] = hexRgb(f.color);
      if (f.key === 'qr') {
        const text = fieldText(f, card);
        if (!text) continue;
        const m = qrMatrix(text);
        const size = Math.min(f.w, f.h);
        const quiet = 2;
        const mod = size / (m.length + 2 * quiet);
        const x0 = ox + f.x + (f.w - size) / 2;
        const y0 = oy + f.y + (f.h - size) / 2;
        const bg = isLight(f.color) ? rgb(0, 0, 0) : rgb(1, 1, 1);
        page.drawRectangle({ x: X(x0), y: Y(y0 + size), width: X(size), height: X(size), color: bg });
        for (let rr = 0; rr < m.length; rr += 1) {
          for (let cc = 0; cc < m.length; cc += 1) {
            if (!m[rr][cc]) continue;
            const mx = x0 + (cc + quiet) * mod;
            const my = y0 + (rr + quiet) * mod;
            page.drawRectangle({ x: X(mx), y: Y(my + mod), width: X(mod) + 0.05, height: X(mod) + 0.05, color: rgb(r, g, b) });
          }
        }
        continue;
      }
      const text = fieldText(f, card);
      if (!text) continue;
      const font = ctx.fonts[f.font] || ctx.fonts.atkinson;
      const { size } = fitSize(f, text, (t, s) => font.widthOfTextAtSize(t, s));
      const tw = font.widthOfTextAtSize(text, size) + Math.max(0, text.length - 1) * f.tracking * size;
      let x = X(ox + f.x);
      if (f.align === 'center') x += (X(f.w) - tw) / 2;
      else if (f.align === 'right') x += X(f.w) - tw;
      const baseline = oy + f.y + f.h / 2 + CAP * size * PT_MM;
      if (f.tracking) page.pushOperators(setCharacterSpacing(f.tracking * size));
      page.drawText(text, { x, y: Y(baseline), size, font, color: rgb(r, g, b) });
      if (f.tracking) page.pushOperators(setCharacterSpacing(0));
    }
    if (setup.marks) {
      const k = rgb(0, 0, 0);
      const t = 0.25;
      const gap = setup.bleed + 1.5;
      const len = 5;
      const xs = [slug + setup.bleed, slug + setup.bleed + setup.trimW];
      const ys = [slug + setup.bleed, slug + setup.bleed + setup.trimH];
      for (const x of xs) {
        for (const y of ys) {
          const dx = x === xs[0] ? -1 : 1;
          const dy = y === ys[0] ? -1 : 1;
          page.drawLine({ start: { x: X(x + dx * gap), y: Y(y) }, end: { x: X(x + dx * (gap + len)), y: Y(y) }, thickness: t, color: k });
          page.drawLine({ start: { x: X(x), y: Y(y + dy * gap) }, end: { x: X(x), y: Y(y + dy * (gap + len)) }, thickness: t, color: k });
        }
      }
    }
    if (shift) {
      page.pushOperators(popGraphicsState());
      const f = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
      if (slug) page.drawText(`RETIRO · reverso X ${f(sx)} Y ${f(sy)} mm`, { x: X(2), y: X(2), size: 4, font: ctx.fonts.montserrat || ctx.fonts.atkinson, color: rgb(0, 0, 0) });
    }
    return page;
  }

  // ---------- PNG: one side of one card as a picture (same rules as the PDF) ----------
  const bitmaps = new Map();
  function bitmap(base, file) {
    if (!bitmaps.has(file)) bitmaps.set(file, fetchBytes(`${base}/file/${file}`).then((b) => createImageBitmap(new Blob([b]))));
    return bitmaps.get(file);
  }

  /** PNG blob of one side. dpi: pixels per inch. bleed: include the bleed around the trim. */
  async function renderSide({ base, setup, side, card, dpi = 450, bleed = false }) {
    const k = dpi / 25.4;
    const pad = bleed ? setup.bleed : 0;
    const cv = document.createElement('canvas');
    cv.width = Math.round((setup.trimW + 2 * pad) * k);
    cv.height = Math.round((setup.trimH + 2 * pad) * k);
    const g = cv.getContext('2d');
    g.fillStyle = side.file ? artBg(side) : '#ffffff';
    g.fillRect(0, 0, cv.width, cv.height);
    if (side.file) {
      const img = await bitmap(base, side.file);
      const a = artBox(setup, side, img.width, img.height);
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, (pad - setup.bleed + a.x) * k, (pad - setup.bleed + a.y) * k, a.w * k, a.h * k);
    }
    for (const f of side.fields) {
      const text = fieldText(f, card);
      if (!text) continue;
      if (f.key === 'qr') {
        const m = qrMatrix(text);
        const size = Math.min(f.w, f.h);
        const quiet = 2;
        const mod = size / (m.length + 2 * quiet);
        const x0 = pad + f.x + (f.w - size) / 2;
        const y0 = pad + f.y + (f.h - size) / 2;
        g.fillStyle = isLight(f.color) ? '#000000' : '#ffffff';
        g.fillRect(x0 * k, y0 * k, size * k, size * k);
        g.fillStyle = f.color;
        for (let r = 0; r < m.length; r += 1) {
          for (let c = 0; c < m.length; c += 1) if (m[r][c]) g.fillRect((x0 + (c + quiet) * mod) * k, (y0 + (r + quiet) * mod) * k, mod * k + 0.5, mod * k + 0.5);
        }
        continue;
      }
      const { size } = fitSize(f, text, measureCss(f.font));
      const px = size * PT_MM * k;
      g.font = `${f.font === 'atkinson' ? '700 ' : ''}${px}px ${CSS_FONTS[f.font] || CSS_FONTS.atkinson}`;
      if ('fontKerning' in g) g.fontKerning = 'none'; // the PDF does not kern either
      if ('letterSpacing' in g) g.letterSpacing = '0px';
      const tr = f.tracking * px;
      const tw = g.measureText(text).width + Math.max(0, text.length - 1) * tr;
      let x = (pad + f.x) * k;
      if (f.align === 'center') x += (f.w * k - tw) / 2;
      else if (f.align === 'right') x += f.w * k - tw;
      const y = (pad + f.y + f.h / 2) * k + CAP * px;
      g.fillStyle = f.color;
      g.textAlign = 'left';
      g.textBaseline = 'alphabetic';
      if (!tr) g.fillText(text, x, y);
      else if ('letterSpacing' in g) {
        g.letterSpacing = `${tr}px`;
        g.fillText(text, x, y);
        g.letterSpacing = '0px';
      } else {
        for (const ch of text) {
          g.fillText(ch, x, y);
          x += g.measureText(ch).width + tr;
        }
      }
    }
    return new Promise((ok, no) => cv.toBlob((b) => (b ? ok(b) : no(new Error('No se pudo crear la imagen.'))), 'image/png'));
  }

  /** One side of one card on an existing page. (ox, oy): top-left of its bleed box, mm from the page's top-left. */
  async function drawCardAt(ctx, base, setup, side, card, page, ph, ox, oy) {
    const { rgb, pushGraphicsState, popGraphicsState, rectangle, clip, endPath, setCharacterSpacing } = window.PDFLib;
    const X = (mm) => mm * MM;
    const Y = (mmFromTop) => (ph - mmFromTop) * MM;
    const bw = setup.trimW + 2 * setup.bleed;
    const bh = setup.trimH + 2 * setup.bleed;
    page.pushOperators(pushGraphicsState(), rectangle(X(ox), Y(oy + bh), X(bw), X(bh)), clip(), endPath());
    if (side.file) {
      const img = await image(ctx, base, side.file);
      const a = artBox(setup, side, img.width, img.height);
      page.drawRectangle({ x: X(ox), y: Y(oy + bh), width: X(bw), height: X(bh), color: rgb(...hexRgb(artBg(side))) });
      page.drawImage(img, { x: X(ox + a.x), y: Y(oy + a.y + a.h), width: X(a.w), height: X(a.h) });
    } else page.drawRectangle({ x: X(ox), y: Y(oy + bh), width: X(bw), height: X(bh), color: rgb(1, 1, 1) });
    const tx = ox + setup.bleed;
    const ty = oy + setup.bleed;
    for (const f of side.fields) {
      const [r, g, b] = hexRgb(f.color);
      const text = fieldText(f, card);
      if (!text) continue;
      if (f.key === 'qr') {
        const m = qrMatrix(text);
        const size = Math.min(f.w, f.h);
        const quiet = 2;
        const mod = size / (m.length + 2 * quiet);
        const x0 = tx + f.x + (f.w - size) / 2;
        const y0 = ty + f.y + (f.h - size) / 2;
        page.drawRectangle({ x: X(x0), y: Y(y0 + size), width: X(size), height: X(size), color: isLight(f.color) ? rgb(0, 0, 0) : rgb(1, 1, 1) });
        for (let rr = 0; rr < m.length; rr += 1)
          for (let cc = 0; cc < m.length; cc += 1) if (m[rr][cc]) page.drawRectangle({ x: X(x0 + (cc + quiet) * mod), y: Y(y0 + (rr + quiet) * mod + mod), width: X(mod) + 0.05, height: X(mod) + 0.05, color: rgb(r, g, b) });
        continue;
      }
      const font = ctx.fonts[f.font] || ctx.fonts.atkinson;
      const { size } = fitSize(f, text, (t, sz) => font.widthOfTextAtSize(t, sz));
      const tw = font.widthOfTextAtSize(text, size) + Math.max(0, text.length - 1) * f.tracking * size;
      let x = X(tx + f.x);
      if (f.align === 'center') x += (X(f.w) - tw) / 2;
      else if (f.align === 'right') x += X(f.w) - tw;
      const baseline = ty + f.y + f.h / 2 + CAP * size * PT_MM;
      if (f.tracking) page.pushOperators(setCharacterSpacing(f.tracking * size));
      page.drawText(text, { x, y: Y(baseline), size, font, color: rgb(r, g, b) });
      if (f.tracking) page.pushOperators(setCharacterSpacing(0));
    }
    page.pushOperators(popGraphicsState());
  }

  /**
   * A4 landscape sheets, 4 × 2 cards touching at the bleed, crop marks in the margins at every cut line,
   * front page then back page (tiro y retiro). The back mirrors the columns so each back lands behind
   * its front when the sheet is printed both sides. jobs: [{ card ctx, design }], 8 per sheet.
   */
  // A4 tiro y retiro: 4 x 2 cards; the back page is mirrored (columns swap) for a sheet flipped left-right.
  // duplex {x, y}: mm the whole back page moves, as seen from the back (+ = right / down), for printers
  // with no front/back registration (single-sheet feed). Measured with buildRegTest.
  async function buildSheets({ base, setup, jobs, title, label, duplex, onProgress = () => {} }) {
    const dx = Number(duplex && duplex.x) || 0;
    const dy = Number(duplex && duplex.y) || 0;
    const { rgb } = window.PDFLib;
    const ctx = await newDoc(base);
    ctx.doc.setTitle(title);
    ctx.doc.setCreator('chacalde.com · Mystery Pack');
    ctx.doc.setProducer('chacalde.com');
    const helv = ctx.fonts.montserrat || ctx.fonts.atkinson;
    const PW = 297;
    const PH = 210;
    const COLS = 4;
    const ROWS = 2;
    const cw = setup.trimW + 2 * setup.bleed;
    const ch = setup.trimH + 2 * setup.bleed;
    if (COLS * cw > PW || ROWS * ch > PH) throw new Error('Las cartas no caben 4 × 2 en un A4.');
    const gx = (PW - COLS * cw) / 2;
    const gy = (PH - ROWS * ch) / 2;
    const X = (mm) => mm * MM;
    const Y = (mm) => (PH - mm) * MM;
    const per = COLS * ROWS;
    const sheets = Math.ceil(jobs.length / per);
    const marks = (page, ox = 0, oy = 0) => {
      const k = rgb(0, 0, 0);
      const t = 0.3;
      const gap = 0.6;
      for (let c = 0; c < COLS; c += 1)
        for (const x of [ox + gx + c * cw + setup.bleed, ox + gx + c * cw + setup.bleed + setup.trimW]) {
          page.drawLine({ start: { x: X(x), y: Y(0) }, end: { x: X(x), y: Y(oy + gy - gap) }, thickness: t, color: k });
          page.drawLine({ start: { x: X(x), y: Y(oy + gy + ROWS * ch + gap) }, end: { x: X(x), y: Y(PH) }, thickness: t, color: k });
        }
      for (let r = 0; r < ROWS; r += 1)
        for (const y of [oy + gy + r * ch + setup.bleed, oy + gy + r * ch + setup.bleed + setup.trimH]) {
          page.drawLine({ start: { x: X(0), y: Y(y) }, end: { x: X(ox + gx - gap), y: Y(y) }, thickness: t, color: k });
          page.drawLine({ start: { x: X(ox + gx + COLS * cw + gap), y: Y(y) }, end: { x: X(PW), y: Y(y) }, thickness: t, color: k });
        }
    };
    // Full-length cut guides, front (tiro) only: every cut line edge to edge, dotted, very thin, 20 % black.
    const guides = (page) => {
      const o = { thickness: 0.25, color: rgb(0, 0, 0), opacity: 0.2, dashArray: [1.2, 1.2], dashPhase: 0 };
      for (let c = 0; c < COLS; c += 1)
        for (const x of [gx + c * cw + setup.bleed, gx + c * cw + setup.bleed + setup.trimW]) page.drawLine({ start: { x: X(x), y: Y(0) }, end: { x: X(x), y: Y(PH) }, ...o });
      for (let r = 0; r < ROWS; r += 1)
        for (const y of [gy + r * ch + setup.bleed, gy + r * ch + setup.bleed + setup.trimH]) page.drawLine({ start: { x: X(0), y: Y(y) }, end: { x: X(PW), y: Y(y) }, ...o });
    };
    const fmt = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
    const adj = ` · reverso X ${fmt(dx)} Y ${fmt(dy)} mm`;
    const tag = (page, sheet, side, slot, ox = 0) => page.drawText(`${typeof label === 'function' ? label(slot) : label} · pliego ${sheet}/${sheets} · ${side}${side === 'RETIRO' ? adj : ''}`, { x: X(gx + Math.max(0, ox)), y: Y(PH - 2.2), size: 5, font: helv, color: rgb(0, 0, 0) });
    let done = 0;
    for (let sh = 0; sh < sheets; sh += 1) {
      const slot = jobs.slice(sh * per, sh * per + per);
      const front = ctx.doc.addPage([X(PW), X(PH)]);
      for (let i = 0; i < slot.length; i += 1) {
        const r = Math.floor(i / COLS);
        const c = i % COLS;
        await drawCardAt(ctx, base, setup, slot[i].design.sides.front, slot[i].card, front, PH, gx + c * cw, gy + r * ch);
        done += 0.5;
        onProgress(done / jobs.length);
      }
      marks(front);
      guides(front);
      tag(front, sh + 1, 'TIRO', slot);
      const back = ctx.doc.addPage([X(PW), X(PH)]);
      for (let i = 0; i < slot.length; i += 1) {
        const r = Math.floor(i / COLS);
        const c = COLS - 1 - (i % COLS);
        const side = slot[i].design.sides.back;
        if (side && (side.file || side.fields.length)) await drawCardAt(ctx, base, setup, side, slot[i].card, back, PH, dx + gx + c * cw, dy + gy + r * ch);
        done += 0.5;
        onProgress(done / jobs.length);
      }
      marks(back, dx, dy);
      tag(back, sh + 1, 'RETIRO', slot, dx);
    }
    return ctx.doc.save();
  }

  /**
   * Registration test for A4 tiro y retiro (2 pages, no codes). Front (tiro): thick crosses at 5 points
   * and a 100 mm bar. Back (retiro): at the mirrored points, millimetre rulers that move with the
   * current back adjustment. Held against a light and seen from the back, the number where the front's
   * line falls on each ruler is the new adjustment to type in the panel (X horizontal, Y vertical).
   */
  async function buildRegTest({ base, duplex }) {
    const { rgb } = window.PDFLib;
    const ctx = await newDoc(base);
    ctx.doc.setTitle('Prueba de registro · A4 tiro y retiro');
    ctx.doc.setCreator('chacalde.com · Mystery Pack');
    ctx.doc.setProducer('chacalde.com');
    const bold = ctx.fonts.atkinson;
    const reg = ctx.fonts['atkinson-regular'] || bold;
    const head = ctx.fonts.montserrat || bold;
    const PW = 297;
    const PH = 210;
    const X = (mm) => mm * MM;
    const Y = (mm) => (PH - mm) * MM;
    const k = rgb(0, 0, 0);
    const grey = rgb(0.45, 0.45, 0.45);
    const red = rgb(0.85, 0.1, 0.15);
    const cx = Number(duplex && duplex.x) || 0;
    const cy = Number(duplex && duplex.y) || 0;
    const num = (v) => {
      const r = Math.round(v * 10) / 10;
      const t = Number.isInteger(r) ? String(Math.abs(r)) : Math.abs(r).toFixed(1);
      return r > 0 ? `+${t}` : r < 0 ? `-${t}` : '0';
    };
    const line = (page, x1, y1, x2, y2, t, color = k) => page.drawLine({ start: { x: X(x1), y: Y(y1) }, end: { x: X(x2), y: Y(y2) }, thickness: t, color });
    const text = (page, s, x, y, size, font = reg, color = k, align = 'left') => {
      const w = font.widthOfTextAtSize(s, size) / MM;
      const x0 = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
      page.drawText(s, { x: X(x0), y: Y(y), size, font, color });
    };
    const POINTS = [
      [148.5, 105],
      [45, 54],
      [252, 54],
      [45, 156],
      [252, 156]
    ];
    const ARM = 22; // half length of the front lines, mm
    const R = 10; // ruler half span, mm
    const OFF = 11; // ruler distance from the point, mm

    // ---- front (tiro)
    const front = ctx.doc.addPage([X(PW), X(PH)]);
    POINTS.forEach(([x, y], i) => {
      line(front, x - ARM, y, x + ARM, y, 1.6);
      line(front, x, y - ARM, x, y + ARM, 1.6);
      front.drawCircle({ x: X(x), y: Y(y), size: X(3), borderColor: k, borderWidth: 0.6 });
      text(front, String(i + 1), x - 6, y - 3, 9, head);
    });
    text(front, 'PRUEBA DE REGISTRO · TIRO (FRENTE)', 148.5, 14, 13, head, k, 'center');
    text(front, '1. Imprime esta cara primero, en el mismo papel y bandeja que las cartas, a "Tamaño real / 100 %".', 148.5, 21, 8, reg, k, 'center');
    text(front, '2. Voltea la hoja igual que con los pliegos y imprime la página 2 (RETIRO) del otro lado.', 148.5, 25.5, 8, reg, k, 'center');
    // 100 mm bar: checks the printer did not scale the page
    const bx = 98.5;
    const by = 196;
    line(front, bx, by, bx + 100, by, 0.8);
    for (let m = 0; m <= 100; m += 10) line(front, bx + m, by - (m % 50 === 0 ? 2.5 : 1.5), bx + m, by, 0.5);
    text(front, 'Esta barra debe medir 100 mm exactos. Si no, la impresora escaló la página: imprime a "Tamaño real / 100 %".', 148.5, 201, 7, reg, grey, 'center');

    // ---- back (retiro): rulers at the mirrored points, moved by the current adjustment
    const back = ctx.doc.addPage([X(PW), X(PH)]);
    const tick = (t) => (Math.abs(t % 2) < 1e-6 ? 3.2 : Math.abs(t % 1) < 1e-6 ? 2.1 : 1.1); // long = labelled (2 mm), mid = 1 mm, short = 0.5 mm
    POINTS.forEach(([fx, fy], i) => {
      const x = PW - fx + cx;
      const y = fy + cy;
      // horizontal ruler (X), below the point
      const ry = y + OFF;
      line(back, x - R - 0.5, ry, x + R + 0.5, ry, 0.35);
      for (let t = -R; t <= R + 1e-6; t += 0.5) line(back, x + t, ry, x + t, ry + tick(t), t === 0 ? 0.6 : 0.3, t === 0 ? red : k);
      // labels every 2 mm, in two staggered rows so they never touch
      for (let t = -R; t <= R + 1e-6; t += 2) text(back, num(cx + t), x + t, ry + (Math.abs(t % 4) < 1e-6 ? 6.2 : 8.6), 5, head, t === 0 ? red : k, 'center');
      text(back, 'X', x - R - 2.5, ry + 2.6, 9, head, k, 'right');
      // vertical ruler (Y), right of the point
      const rx = x + OFF;
      line(back, rx, y - R - 0.5, rx, y + R + 0.5, 0.35);
      for (let t = -R; t <= R + 1e-6; t += 0.5) line(back, rx, y + t, rx + tick(t), y + t, t === 0 ? 0.6 : 0.3, t === 0 ? red : k);
      for (let t = -R; t <= R + 1e-6; t += 2) text(back, num(cy + t), rx + 4.2, y + t + 0.85, 5, head, t === 0 ? red : k);
      text(back, 'Y', rx, y - R - 2.6, 9, head, k, 'center');
      text(back, String(i + 1), x - 6, y - 3, 9, head, grey);
      back.drawCircle({ x: X(x), y: Y(y), size: X(1), borderColor: red, borderWidth: 0.4 });
    });
    text(back, 'PRUEBA DE REGISTRO · RETIRO (REVERSO)', 148.5, 14, 13, head, k, 'center');
    text(back, 'Pon la hoja contra una luz fuerte mirando ESTE lado. En cada cruz, lee el número donde la línea del frente cruza cada regla:', 148.5, 21, 8, reg, k, 'center');
    text(back, 'regla horizontal = X, regla vertical = Y. Escríbelos en el panel: Imprenta > Registro del reverso (si varían, usa el promedio).', 148.5, 25.5, 8, reg, k, 'center');
    text(back, `Ajuste con el que se imprimió: X ${num(cx)} mm · Y ${num(cy)} mm. Si las líneas caen en los números rojos, ya está alineado.`, 148.5, 201, 7, reg, grey, 'center');
    return ctx.doc.save();
  }

  /**
   * Print file: for each card, front page then back page (tiro y retiro). jobs: [{ card ctx, design }]
   */
  async function buildPrint({ base, setup, jobs, title, duplex, onProgress = () => {} }) {
    const shift = { x: Number(duplex && duplex.x) || 0, y: Number(duplex && duplex.y) || 0 };
    const ctx = await newDoc(base);
    ctx.doc.setTitle(title);
    ctx.doc.setCreator('chacalde.com · Mystery Pack');
    ctx.doc.setProducer('chacalde.com');
    let i = 0;
    for (const job of jobs) {
      await drawSide(ctx, base, setup, job.design.sides.front, job.card);
      if (job.design.sides.back && (job.design.sides.back.file || job.design.sides.back.fields.length)) {
        await drawSide(ctx, base, setup, job.design.sides.back, job.card, shift);
      }
      i += 1;
      onProgress(i / jobs.length);
    }
    return ctx.doc.save();
  }

  /** One-page technical sheet for the printer. */
  async function buildSpec({ base, setup, edition, rows, files, generated }) {
    const { rgb } = window.PDFLib;
    const ctx = await newDoc(base);
    ctx.doc.setTitle(`Ficha técnica · ${edition.name}`);
    const page = ctx.doc.addPage([612, 792]);
    const F = ctx.fonts;
    let y = 740;
    const line = (t, { size = 10, font = F['atkinson-regular'], x = 50, color = rgb(0.1, 0.1, 0.1) } = {}) => {
      page.drawText(String(t), { x, y, size, font, color });
    };
    line('FICHA TÉCNICA DE IMPRESIÓN', { size: 22, font: F.archivo });
    y -= 22;
    line(`${edition.name} · Redemption Cards · generado ${generated}`, { size: 11 });
    y -= 30;
    const spec = [
      ['Tamaño final (corte)', `${setup.trimW} × ${setup.trimH} mm`],
      ['Sangrado', `${setup.bleed} mm por lado (archivo: ${(setup.trimW + 2 * setup.bleed).toFixed(1)} × ${(setup.trimH + 2 * setup.bleed).toFixed(1)} mm)`],
      ['Zona segura', `${setup.safe} mm hacia dentro del corte`],
      ['Marcas de corte', setup.marks ? 'Sí, en el margen de cada página' : 'No'],
      ['Impresión', 'Tiro y retiro: páginas impares = frente, pares = reverso. Voltear por el lado largo.'],
      ['Color', 'Archivos en RGB. Si la imprenta trabaja en CMYK, convertir con su perfil.'],
      ['Textos y QR', 'Vectoriales (fuentes incrustadas). Arte de fondo: imagen a resolución original.']
    ];
    for (const [k, v] of spec) {
      line(k, { size: 10, font: F.atkinson });
      line(v, { size: 10, x: 190 });
      y -= 17;
    }
    y -= 14;
    line('VARIANTES', { size: 15, font: F.archivo });
    y -= 20;
    const cols = [50, 150, 200, 250, 380, 470];
    ['Variante', 'Código', 'Tiraje', 'Acabado', 'Protector', 'Archivo'].forEach((h, i) => line(h, { size: 8, font: F.atkinson, x: cols[i], color: rgb(0.4, 0.4, 0.4) }));
    y -= 14;
    let total = 0;
    for (const r of rows) {
      const [cr, cg, cb] = hexRgb(r.color);
      page.drawRectangle({ x: 38, y: y - 2, width: 8, height: 10, color: rgb(cr, cg, cb) });
      line(r.name.slice(0, 18), { size: 9, font: F.atkinson });
      line(r.abbr, { size: 9, x: cols[1] });
      line(String(r.total), { size: 9, x: cols[2] });
      line((r.finish || '—').slice(0, 24), { size: 9, x: cols[3] });
      line((r.protector || '—').slice(0, 18), { size: 9, x: cols[4] });
      line((r.file || '').slice(0, 26), { size: 7, x: cols[5] });
      total += r.total;
      y -= 15;
      if (y < 90) break;
    }
    y -= 8;
    line(`Total de tarjetas: ${total}`, { size: 11, font: F.atkinson });
    y -= 26;
    if (files && files.length) {
      line('Archivos entregados:', { size: 9, font: F.atkinson });
      y -= 13;
      for (const f of files.slice(0, 12)) {
        line(`• ${f}`, { size: 8 });
        y -= 11;
      }
    }
    page.drawText('Los códigos de canje no funcionan hasta que Chacalde active la campaña. No compartir estos archivos.', { x: 50, y: 50, size: 8, font: F['atkinson-regular'], color: rgb(0.35, 0.35, 0.35) });
    return ctx.doc.save();
  }

  /** Delivery slip that travels with the prize. Its QR opens the claim in the panel to mark it delivered. */
  async function buildSlip({ base, claim, card, variant, edition, url }) {
    const { rgb } = window.PDFLib;
    const ctx = await newDoc(base);
    ctx.doc.setTitle(`Comprobante ${claim.no}`);
    const F = ctx.fonts;
    const page = ctx.doc.addPage([396, 612]); // 5.5 x 8.5 in
    const ink = rgb(0.07, 0.07, 0.07);
    const gray = rgb(0.42, 0.42, 0.42);
    let y = 560;
    const t = (s, o = {}) => page.drawText(String(s), { x: o.x ?? 36, y, size: o.size ?? 10, font: o.font ?? F['atkinson-regular'], color: o.color ?? ink });
    t('DISQUE CONSULTORIOS CHACALDE · MYSTERY PACK', { size: 8, font: F.atkinson, color: gray });
    y -= 30;
    t('COMPROBANTE DE ENTREGA', { size: 22, font: F.archivo });
    y -= 40;
    t(claim.no, { size: 30, font: F.doto });
    y -= 20;
    t(new Date(claim.at).toLocaleString('es-PA'), { size: 9, color: gray });
    y -= 28;
    const rows = [
      ['Premio', card.name || '—'],
      ['Variante', `${variant.name || ''} (${variant.abbr || ''})`],
      ['Numeración', card.n ? `${pad(card.n, variant.total)}/${variant.total}` : '—'],
      ['Ubicación', card.location || '—'],
      ['Protector', variant.protector || '—'],
      ['Entregar a', claim.name],
      ['WhatsApp', claim.phone || '—'],
      ['Entrega', claim.delivery || '—'],
      ['Dirección', (claim.address || '—').slice(0, 60)]
    ];
    for (const [k, v] of rows) {
      page.drawLine({ start: { x: 36, y: y + 14 }, end: { x: 360, y: y + 14 }, thickness: 0.4, color: rgb(0.85, 0.85, 0.85) });
      t(k, { size: 9, font: F.atkinson, color: gray });
      t(String(v).slice(0, 52), { size: 10, x: 118 });
      y -= 20;
    }
    const m = qrMatrix(url);
    const size = 96;
    const mod = size / (m.length + 4);
    const x0 = 36;
    const y0 = 70;
    for (let r = 0; r < m.length; r += 1) for (let c = 0; c < m.length; c += 1) if (m[r][c]) page.drawRectangle({ x: x0 + (c + 2) * mod, y: y0 + size - (r + 3) * mod, width: mod + 0.05, height: mod + 0.05, color: ink });
    page.drawText('Escanear desde el panel', { x: 140, y: 150, size: 9, font: F.atkinson, color: ink });
    page.drawText('al entregar.', { x: 140, y: 138, size: 9, font: F['atkinson-regular'], color: ink });
    page.drawLine({ start: { x: 140, y: 96 }, end: { x: 360, y: 96 }, thickness: 0.6, color: ink });
    page.drawText('Recibido por (nombre y firma)', { x: 140, y: 84, size: 8, font: F['atkinson-regular'], color: gray });
    page.drawText(`${edition.name} · chacalde.com`, { x: 36, y: 40, size: 8, font: F['atkinson-regular'], color: gray });
    return ctx.doc.save();
  }

  window.MPPDF = { MM, PT_MM, artBox, artBg, CAP, LABELS, CSS_FONTS, fieldText, fitSize, qrMatrix, measureCss, isLight, buildPrint, buildSpec, buildSlip, buildSheets, buildRegTest, renderSide, pad };
})();
