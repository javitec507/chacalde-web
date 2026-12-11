// Mystery Pack console: campaign switch, variants, numbered cards, card designs (drag & drop) and print files.
(() => {
  const root = document.getElementById('app');
  const CFG = JSON.parse(root.dataset.cfg);
  const B = CFG.base;
  const P = window.MPPDF;
  const EFFECTS = { holo: 'Holo (arcoíris)', reverse: 'Reverse holo', refractor: 'Refractor (prisma)', super: 'Super refractor (oro)', oneofone: '1 de 1 (negro y oro)', none: 'Sin brillo' };
  const FONTS = { archivo: 'Archivo display', atkinson: 'Atkinson negrita', 'atkinson-regular': 'Atkinson regular', doto: 'Doto (LED)', montserrat: 'Montserrat ExtraBold', 'montserrat-italic': 'Montserrat ExtraBold itálica' };
  const PROTECTORS = ['One-Touch magnético 35pt', 'One-Touch magnético 55pt', 'Toploader + funda', 'Card saver + funda', 'Funda suave'];

  let S = null;
  const ui = { tab: CFG.owner ? 'campana' : 'canjes', variantId: null, vform: null, designId: null, d: null, dirty: false, side: 'front', field: null, sample: null, confirm: null, codes: {}, edits: {}, pre: {}, busy: '' };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const $ = (s, el = root) => el.querySelector(s);
  const $$ = (s, el = root) => [...el.querySelectorAll(s)];
  const setup = () => S.settings.card;
  const bleedW = () => setup().trimW + 2 * setup().bleed;
  const bleedH = () => setup().trimH + 2 * setup().bleed;
  /** Art box in mm (from the bleed box's top-left) with the side's fit; null without pixel size. */
  const artBoxOf = (side) => (side.file && side.px && side.px.w ? P.artBox(setup(), side, side.px.w, side.px.h) : null);
  /** Effective dpi of the art as placed. */
  function artDpi(side) {
    const a = artBoxOf(side);
    return a ? Math.min(side.px.w / (a.w / 25.4), side.px.h / (a.h / 25.4)) : 0;
  }
  /** Share of the art (0..1) that falls outside carta + sangrado and gets cut. */
  function artCrop(side) {
    const a = artBoxOf(side);
    if (!a) return 0;
    const vw = Math.max(0, Math.min(a.x + a.w, bleedW()) - Math.max(a.x, 0));
    const vh = Math.max(0, Math.min(a.y + a.h, bleedH()) - Math.max(a.y, 0));
    return 1 - (vw * vh) / (a.w * a.h);
  }
  /** True when the art leaves part of the card (inside the cut) showing the background color. */
  function artGap(side) {
    const a = artBoxOf(side);
    if (!a) return false;
    const st = setup();
    const e = 0.05;
    return a.x > st.bleed + e || a.y > st.bleed + e || a.x + a.w < st.bleed + st.trimW - e || a.y + a.h < st.bleed + st.trimH - e;
  }
  const variants = () => Object.values(S.variants).sort((a, b) => (a.created < b.created ? -1 : 1));
  const designs = () => Object.values(S.designs).sort((a, b) => (a.created < b.created ? -1 : 1));
  // Each card's numbers together, in the order of the variant's list (Chacalde 01–10, then Chacalde Móvil 01–10…).
  const cardsOf = (vid) => {
    const order = new Map((((S.variants[vid] || {}).names) || []).map((nm, i) => [nm, i]));
    const at = (c) => (order.has(c.series) ? order.get(c.series) : 999);
    return S.cards.filter((c) => c.variantId === vid).sort((a, b) => at(a) - at(b) || a.n - b.n);
  };
  const cardById = (cid) => S.cards.find((x) => x.id === cid) || (S.demos || []).find((x) => x.id === cid) || null;
  const designFor = (card) => S.designs[card.designId] || S.designs[(S.variants[card.variantId] || {}).designId] || S.designs[S.settings.defaultDesign] || null;
  const slug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();

  const toasts = document.createElement('div');
  toasts.className = 'toasts';
  document.body.appendChild(toasts);
  function toast(msg, bad = false) {
    const t = document.createElement('div');
    t.className = `toast${bad ? ' bad' : ''}`;
    t.setAttribute('role', bad ? 'alert' : 'status');
    t.textContent = msg;
    toasts.appendChild(t);
    while (toasts.children.length > 3) toasts.firstChild.remove();
    setTimeout(() => t.remove(), bad ? 6000 : 3200);
  }

  async function api(action, data) {
    const r = await fetch(`${B}/api/${action}`, {
      method: data === undefined ? 'GET' : 'POST',
      headers: data === undefined ? {} : { 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
      credentials: 'same-origin'
    });
    if (r.status === 401) {
      location.href = B;
      throw new Error('Sesión vencida');
    }
    const j = await r.json().catch(() => ({ error: `Error ${r.status}` }));
    if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
    if (j.settings) S = j;
    return j;
  }

  async function act(fn, ok) {
    try {
      await fn();
      if (ok) toast(ok);
      render();
    } catch (e) {
      toast(e.message, true);
    }
  }

  function download(bytes, name, type) {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 8000);
  }

  // ---------- card data used to print ----------
  function ctxFor(card, code) {
    const v = S.variants[card.variantId] || {};
    const full = code || `••••-••••-${card.last4 || '••••'}`;
    return { name: card.name, variant: v.name, n: card.n, total: v.total, code: full, edition: S.settings.edition.name, expires: S.settings.edition.expires, url: `${location.origin}/canje#${full}` };
  }
  function sampleCtx() {
    const card = S.cards.find((c) => c.id === ui.sample) || S.cards[0];
    if (!card) return { name: 'Nombre del premio', variant: 'Black Refractor', n: 3, total: 10, code: 'K7Q4-9XWD-M3PA', edition: S.settings.edition.name, expires: S.settings.edition.expires, url: `${location.origin}/canje#K7Q4-9XWD-M3PA` };
    const code = (ui.codes[card.variantId] || {})[card.id];
    return { ...ctxFor(card, code), name: card.name || 'Nombre del premio' };
  }
  async function loadCodes(variantId) {
    if (ui.codes[variantId]) return ui.codes[variantId];
    const { codes } = await api('codes', { variantId, purpose: 'preview' });
    ui.codes[variantId] = Object.fromEntries(codes.map((c) => [c.id, c.code]));
    return ui.codes[variantId];
  }

  // ---------- preflight ----------
  function sideIssues(side, label, out) {
    const st = setup();
    if (side.file && side.px && side.px.w) {
      const dpi = artDpi(side);
      const diff = artCrop(side);
      if (dpi < 200) out.push(['bad', `${label}: resolución baja (${Math.round(dpi)} dpi; mínimo 300). Súbela más grande.`]);
      else if (dpi < 300) out.push(['warn', `${label}: ${Math.round(dpi)} dpi (ideal 300 o más).`]);
      if (diff > 0.02) out.push(['warn', `${label}: un ${Math.round(diff * 100)}% del arte queda fuera del sangrado y se recorta. Ajusta la escala en Diseños si hace falta.`]);
    }
    for (const f of side.fields) {
      const L = P.LABELS[f.key];
      if (f.key === 'qr') {
        const s = Math.min(f.w, f.h);
        if (s < 10) out.push(['bad', `${label}: el QR mide ${s.toFixed(1)} mm (mínimo 12, ideal 15+).`]);
        else if (s < 15) out.push(['warn', `${label}: el QR mide ${s.toFixed(1)} mm (ideal 15 o más).`]);
      }
      if (f.x < st.safe || f.y < st.safe || f.x + f.w > st.trimW - st.safe || f.y + f.h > st.trimH - st.safe) out.push(['warn', `${label}: "${L}" se sale de la zona segura (${st.safe} mm del corte).`]);
    }
  }

  function preflight(v) {
    const out = [];
    const cards = cardsOf(v.id);
    const used = new Map();
    for (const c of cards) {
      const d = designFor(c);
      if (!d) {
        out.push(['bad', `N° ${P.pad(c.n, v.total)} no tiene diseño asignado.`]);
        continue;
      }
      if (!used.has(d.id)) used.set(d.id, []);
      used.get(d.id).push(c);
    }
    for (const [did, list] of used) {
      const d = S.designs[did];
      const name = `Diseño "${d.name}"`;
      if (!d.sides.front.file) out.push(['bad', `${name}: falta el arte del frente.`]);
      if (!d.sides.back.file) out.push(['warn', `${name}: sin arte de reverso (se imprime solo con los campos del reverso o solo frente).`]);
      sideIssues(d.sides.front, `${name} · frente`, out);
      sideIssues(d.sides.back, `${name} · reverso`, out);
      const all = [...d.sides.front.fields, ...d.sides.back.fields];
      if (!all.some((f) => f.key === 'code' || f.key === 'qr')) out.push(['bad', `${name}: la carta no lleva código ni QR de canje.`]);
      if (!all.some((f) => f.key === 'number')) out.push(['warn', `${name}: no lleva numeración.`]);
      const nameFields = all.filter((f) => f.key === 'name' || (f.key === 'text' && /\{name\}/.test(f.text)));
      if (nameFields.length) {
        const empty = list.filter((c) => !c.name.trim());
        if (empty.length) out.push(['bad', `Faltan nombres en ${empty.length} carta(s): N° ${empty.slice(0, 8).map((c) => P.pad(c.n, v.total)).join(', ')}${empty.length > 8 ? '…' : ''}.`]);
        for (const f of nameFields) {
          const m = P.measureCss(f.font);
          const long = list.filter((c) => c.name && P.fitSize(f, P.fieldText(f, ctxFor(c)), m).size < Math.max(5, f.size * 0.55));
          if (long.length) out.push(['warn', `${long.length} nombre(s) se achican mucho para caber: N° ${long.slice(0, 6).map((c) => P.pad(c.n, v.total)).join(', ')}. Considera nombres más cortos o una caja más ancha.`]);
        }
      }
    }
    if (!out.length) out.push(['ok', 'Todo listo para imprenta.']);
    ui.pre[v.id] = out;
    return out;
  }
  const level = (issues) => (issues.some((i) => i[0] === 'bad') ? 'bad' : issues.some((i) => i[0] === 'warn') ? 'warn' : 'ok');

  // ---------- layout ----------
  function render() {
    const pend = S.claims.filter((c) => c.status === 'pending').length;
    // the team only handles claims: one tab, nothing about codes, designs or print files
    const tabs = CFG.owner
      ? [
          ['campana', 'Campaña'],
          ['variantes', 'Variantes y cartas'],
          ['disenos', 'Diseños'],
          ['imprenta', 'Imprenta'],
          ['canjes', `Canjes${pend ? ` (${pend})` : ''}`]
        ]
      : [['canjes', `Canjes${pend ? ` (${pend})` : ''}`]];
    if (!tabs.some(([k]) => k === ui.tab)) ui.tab = 'canjes';
    const st = S.settings.campaign.state;
    root.innerHTML = `<header class="top"><div class="in"><a class="brand" href="${B}"><img src="/img/logo-white.png" alt="Chacalde"><span>Mystery Pack · Redemption Cards</span></a>
<span class="pill ${st === 'on' ? 'ok' : st === 'off' ? 'warn' : ''}">Campaña ${st === 'on' ? 'activa' : st === 'off' ? 'apagada' : 'cerrada'}</span>
<nav><span class="note" style="margin:0;align-self:center">${esc(CFG.user)}${CFG.owner ? ' · dueño' : ' · equipo (canjes)'}</span><form method="post" action="${B}/logout" style="margin:0"><button class="btn" type="submit">Salir</button></form></nav></div></header>
<div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" data-act="tab" data-k="${k}" aria-selected="${ui.tab === k}">${l}</button>`).join('')}</div>
<main id="main"></main>`;
    const main = $('#main');
    if (ui.tab === 'campana') main.innerHTML = viewCampaign();
    if (ui.tab === 'variantes') main.innerHTML = viewVariants();
    if (ui.tab === 'disenos') {
      main.innerHTML = viewDesigns();
      mountEditor();
    }
    if (ui.tab === 'imprenta') main.innerHTML = viewPrint();
    if (ui.tab === 'canjes') main.innerHTML = viewClaims();
  }

  // ---------- claims ----------
  const CLAIM_STATUS = { pending: ['Por aprobar', 'warn'], approved: ['Aprobado', 'ok'], prepared: ['Listo para retirar', 'ok'], delivered: ['Entregado', 'ok'], rejected: ['Rechazado', 'bad'] };
  function viewClaims() {
    const f = ui.claimFilter || 'open';
    const list = S.claims.filter((c) => (f === 'open' ? ['pending', 'approved', 'prepared'].includes(c.status) : f === 'all' ? true : c.status === f));
    const tabs = [['open', 'Abiertos'], ['pending', 'Por aprobar'], ['approved', 'Aprobados'], ['prepared', 'Listos para retirar'], ['delivered', 'Entregados'], ['rejected', 'Rechazados'], ['all', 'Todos']]
      .map(([k, l]) => `<button class="btn sm${f === k ? ' on' : ''}" data-act="cfilter" data-k="${k}">${l}</button>`)
      .join('');
    const fmt = (iso) => new Date(iso).toLocaleString('es-PA', { dateStyle: 'medium', timeStyle: 'short' });
    const items = list
      .map((c) => {
        const card = cardById(c.cardId) || {};
        const v = S.variants[card.variantId] || {};
        const [label, lv] = CLAIM_STATUS[c.status] || [c.status, ''];
        const wn = c.phone ? c.phone.replace(/\D/g, '') : '';
        const wa = wn ? `https://wa.me/${wn.length === 8 ? `507${wn}` : wn}?text=${encodeURIComponent(`Hola ${c.name.split(/\s+/)[0]}, te escribimos de Chacalde por tu canje ${c.no}.`)}` : '';
        const photo = (f2, t) => (f2 ? `<a href="${B}/claim-photo/${f2}" target="_blank" rel="noopener"><img src="${B}/claim-photo/${f2}" alt="${t}" style="width:110px;height:146px;object-fit:cover;border:1px solid var(--line-2);border-radius:3px;display:block"></a>` : `<div class="note" style="width:110px">Sin foto (${t})</div>`);
        const acts = {
          pending: `<button class="btn sm primary" data-act="claim" data-a="approve" data-id="${c.id}">Aprobar</button><button class="btn sm danger" data-act="claim" data-a="reject" data-id="${c.id}">Rechazar</button>`,
          approved: `<button class="btn sm primary" data-act="claim" data-a="prepare" data-id="${c.id}">Listo para retirar</button><button class="btn sm" data-act="slip" data-id="${c.id}">Comprobante PDF</button><button class="btn sm danger" data-act="claim" data-a="reject" data-id="${c.id}">Rechazar</button>`,
          prepared: `<button class="btn sm primary" data-act="claim" data-a="deliver" data-id="${c.id}">Marcar entregado</button><button class="btn sm" data-act="slip" data-id="${c.id}">Comprobante PDF</button>`,
          delivered: `<button class="btn sm" data-act="slip" data-id="${c.id}">Comprobante PDF</button>`,
          rejected: ''
        }[c.status];
        return `<section class="card" id="claim-${c.id}"${ui.focusClaim === c.id ? ' style="border-color:#ffe14d"' : ''}><div class="row" style="justify-content:space-between;align-items:flex-start"><div><p class="lbl" style="margin:0">Canje ${esc(c.no)} · ${esc(fmt(c.at))}${c.demo ? ' <span class="pill warn">DEMO · marketing</span>' : ''}</p>
<h2 class="display" style="font-size:24px;margin-top:6px"><span class="sw" style="display:inline-block;width:14px;height:18px;vertical-align:middle;background:${esc(v.color || '#888')}"></span> ${esc(card.name || '—')}</h2>
<p class="note" style="margin:4px 0 0">${esc(v.name || '')} ${esc(v.abbr || '')} · N° ${card.n != null && v.total ? `${P.pad(card.n, v.total)}/${v.total}` : '—'} · Ubicación: ${esc(card.location || 'sin definir')} · Protector: ${esc(v.protector || '—')}</p></div><span class="pill ${lv}">${label}</span></div>
<div class="row" style="margin-top:14px;align-items:flex-start;gap:24px"><div style="min-width:240px;flex:1"><p style="margin:0"><b>${esc(c.name)}</b></p><p class="note" style="margin:4px 0 0">${wa ? `<a href="${wa}" target="_blank" rel="noopener">WhatsApp ${esc(c.phone)}</a>` : ''}${c.email ? ` · ${esc(c.email)}${c.emailVerified ? ' <span class="pill ok">verificado</span>' : ' <span class="pill warn">sin verificar</span>'}` : ''}</p><p class="note" style="margin:4px 0 0">Entrega: ${esc(c.delivery)}${c.address ? ` · ${esc(c.address)}` : ''}</p>${c.notes ? `<p class="note" style="margin:4px 0 0">${esc(c.notes)}</p>` : ''}
<ul class="issues" style="margin-top:10px">${c.history.map((h) => `<li>${esc(fmt(h.at))} · ${esc(h.what)} · ${esc(h.by)}</li>`).join('')}</ul></div>
<div class="row">${photo(c.photos.front, 'frente')}${c.photos.back ? photo(c.photos.back, 'reverso') : ''}</div></div>
<div class="row" style="margin-top:14px">${acts}</div></section>`;
      })
      .join('');
    return `<section class="card"><div class="row" style="justify-content:space-between;align-items:center"><div><h2 class="display">Canjes</h2><p class="note">Revisa las fotos, aprueba y marca cada paso. Los datos personales se borran solos 90 días después de entregar.</p></div><a class="btn" href="${B}/canje" target="_blank" rel="noopener">Ver página de canje (vista previa)</a></div><div class="row">${tabs}</div></section>
${items || '<section class="card"><p class="note">No hay canjes en esta lista.</p></section>'}`;
  }

  // ---------- campaign ----------
  function viewCampaign() {
    const s = S.settings;
    const st = s.campaign.state;
    const named = S.cards.filter((c) => c.name.trim()).length;
    const label = { off: 'APAGADA', on: 'ACTIVA', closed: 'CERRADA' }[st];
    const explain = {
      off: 'Ningún código se puede canjear, aunque alguien lo tenga en la mano (imprenta, empaque…). La página de canje no existe para el público.',
      on: 'Los códigos ya se pueden canjear en chacalde.com/canje (hasta el vencimiento de la edición).',
      closed: 'La campaña terminó: ningún código se puede canjear.'
    }[st];
    let buttons = '';
    if (!CFG.owner) buttons = '<p class="note">Solo el dueño puede encender o apagar la campaña.</p>';
    else if (ui.confirm) {
      const what = { on: 'ENCENDER: desde ese momento los códigos impresos se pueden canjear.', off: 'APAGAR: los códigos dejan de funcionar hasta que la vuelvas a encender.', closed: 'CERRAR: la campaña termina y nadie más puede canjear.' }[ui.confirm];
      buttons = `<p style="margin:14px 0 10px;font-weight:700">¿Seguro que quieres ${esc(what)}</p><div class="row"><button class="btn primary" data-act="camp-yes">Sí, confirmar</button><button class="btn" data-act="camp-no">Cancelar</button></div>`;
    } else {
      buttons = `<div class="row" style="margin-top:14px">${st !== 'on' ? '<button class="btn primary" data-act="camp" data-s="on">Encender campaña</button>' : ''}${st === 'on' ? '<button class="btn" data-act="camp" data-s="off">Apagar</button>' : ''}${st !== 'closed' ? '<button class="btn danger" data-act="camp" data-s="closed">Cerrar campaña</button>' : ''}${st === 'closed' ? '<button class="btn" data-act="camp" data-s="off">Reabrir (apagada)</button>' : ''}</div>`;
    }
    const e = s.edition;
    const c = s.card;
    return `<section class="card"><p class="lbl">Estado de la campaña</p><div class="led ${st}">${label}</div><p class="note" style="max-width:70ch;font-size:14px">${esc(explain)}${s.campaign.changedAt ? ` · Último cambio: ${esc(new Date(s.campaign.changedAt).toLocaleString('es-PA'))} por ${esc(s.campaign.changedBy)}` : ''}</p>${buttons}
<div class="stats"><div><p class="lbl">Variantes</p><b>${variants().length}</b></div><div><p class="lbl">Cartas</p><b>${S.cards.length}</b></div><div><p class="lbl">Con nombre</p><b>${named}</b></div><div><p class="lbl">Canjeadas</p><b>${S.cards.filter((x) => x.status !== 'available' && x.status !== 'void').length}</b></div></div></section>
${viewSite()}
${viewTest()}
<section class="card"><h2 class="display">Edición y medida de la carta</h2><p class="note">Todo se calcula con esto: posiciones, PDFs y revisión. Medida estándar de carta: 63.5 × 88.9 mm (2.5 × 3.5 in).</p>
<div class="row"><div class="f w1"><label>Código</label><input id="e-code" value="${esc(e.code)}" maxlength="8"></div><div class="f w3"><label>Nombre de la edición</label><input id="e-name" value="${esc(e.name)}" maxlength="60"></div><div class="f w2"><label>Vence</label><input id="e-exp" type="date" value="${esc(e.expires)}"></div></div>
<div class="row" style="margin-top:12px"><div class="f w1"><label>Ancho (mm)</label><input id="c-w" type="number" step="0.1" value="${c.trimW}"></div><div class="f w1"><label>Alto (mm)</label><input id="c-h" type="number" step="0.1" value="${c.trimH}"></div><div class="f w1"><label>Sangrado</label><input id="c-b" type="number" step="0.5" value="${c.bleed}"></div><div class="f w1"><label>Zona segura</label><input id="c-s" type="number" step="0.5" value="${c.safe}"></div>
<div class="f w2"><label>Diseño por defecto</label><select id="c-dd"><option value="">—</option>${designs().map((d) => `<option value="${d.id}"${d.id === s.defaultDesign ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div>
<label class="check"><input id="c-m" type="checkbox"${c.marks ? ' checked' : ''}> Marcas de corte</label><label class="check"><input id="c-pc" type="checkbox"${s.photoCheck ? ' checked' : ''}> Pedir foto del frente de la tarjeta al canjear</label></div>
<h2 class="display" style="margin-top:22px">Retiro del premio</h2><p class="note" style="max-width:72ch">Solo retiro en persona. Esto lo ve la persona al confirmar su canje, en "Mis canjes" y en los correos. Si todavía no está listo, pon desde qué fecha se puede retirar (tiempo de preparación).</p>
<div class="row"><div class="f w3"><label>Lugar de retiro</label><input id="p-place" value="${esc(s.pickup.place)}" maxlength="160" placeholder="Ej.: Oficina, dirección o punto de referencia"></div><div class="f w3"><label>Horario</label><input id="p-hours" value="${esc(s.pickup.hours)}" maxlength="120" placeholder="Ej.: lunes a viernes, 9:00 a.m. – 4:00 p.m."></div><div class="f w2"><label>Se puede retirar desde</label><input id="p-from" type="date" value="${esc(s.pickup.from)}"></div></div>
<div class="row" style="margin-top:12px"><div class="f grow"><label>Nota (opcional)</label><input id="p-note" value="${esc(s.pickup.note)}" maxlength="240" placeholder="Ej.: trae tu Redemption Card y tu número de canje"></div><button class="btn primary" data-act="save-settings">Guardar</button></div></section>
${viewNotify()}
${viewSecurity()}
<section class="card"><h2 class="display">Bitácora</h2><div class="tablewrap" style="max-height:340px"><table><tbody>${S.audit.map((a) => `<tr><td style="white-space:nowrap;color:var(--muted)">${esc(new Date(a.at).toLocaleString('es-PA'))}</td><td>${esc(a.by)}</td><td>${esc(a.what)}</td></tr>`).join('') || '<tr><td>Sin movimientos todavía.</td></tr>'}</tbody></table></div></section>`;
  }

  // What chacalde.com opens: the claim page alone (certificate hidden) or the lobby (canje + certificado).
  function viewSite() {
    if (!CFG.owner) return '';
    const on = S.settings.certificate !== false;
    const st = S.settings.campaign.state;
    const now = on
      ? 'chacalde.com muestra el selector: canjear la tarjeta o sacar el Certificado de No Incapacidad (chacalde.com/certificado).'
      : `chacalde.com abre directo la página de canje. El certificado está oculto: sus enlaces viejos (chacalde.com/certificado) llevan a la página de canje.${st === 'off' ? ' Con la campaña apagada, chacalde.com solo muestra el logo y "Muy pronto".' : ''}`;
    return `<section class="card"><h2 class="display">Página principal (chacalde.com)</h2><p class="note" style="max-width:72ch">${esc(now)}</p>
<div class="row" style="margin-top:12px"><button class="btn${on ? '' : ' primary'}" data-act="site" data-c="0" aria-pressed="${!on}">${on ? '' : '✓ '}Solo canje · certificado oculto</button><button class="btn${on ? ' primary' : ''}" data-act="site" data-c="1" aria-pressed="${on}">${on ? '✓ ' : ''}Selector: canje + certificado</button></div></section>`;
  }

  // Keys at rest (where they live) and the code regeneration (owner only).
  function viewSecurity() {
    if (!CFG.owner || !S.security) return '';
    const sec = S.security;
    const names = ['DATA_KEY', 'MP_CODE_KEY', 'MP_CODE_PEPPER', 'MP_USER_KEY'];
    const what = { DATA_KEY: 'Verificación en dos pasos, Telegram y Mailjet', MP_CODE_KEY: 'Cifra los códigos', MP_CODE_PEPPER: 'Busca los códigos sin guardarlos en claro', MP_USER_KEY: 'Sesiones de "Mis canjes"' };
    const rows = names.map((n) => `<tr><td style="font-family:ui-monospace,monospace">${n}</td><td>${esc(what[n])}</td><td>${sec[n] === 'env' ? '<span class="pill ok">En Coolify</span>' : '<span class="pill warn">En /data (muévela)</span>'}</td></tr>`).join('');
    const allEnv = names.every((n) => sec[n] === 'env');
    const gen = ui.genKeys
      ? `<div class="f" style="margin-top:12px"><label>Copia estas 4 líneas en Coolify → tu app → Environment Variables (una por variable). Luego "Redeploy". Se generaron en tu navegador y no se guardaron en ningún lado: si cierras esto, genera otras.</label><textarea readonly rows="4" style="font-family:ui-monospace,monospace;font-size:13px">${esc(ui.genKeys)}</textarea></div>`
      : '';
    return `<section class="card"><h2 class="display">Seguridad</h2>
<p class="note" style="max-width:80ch">Dónde viven las llaves que protegen los códigos y los secretos. En Coolify quedan fuera del disco de datos: una copia de /data por sí sola no abre nada. Al desplegar con ellas, el servidor re-cifra todo y borra los archivos viejos.</p>
<div class="tablewrap"><table><tbody>${rows}</tbody></table></div>
${allEnv ? '<p class="note" style="color:#7dffa1">Todas las llaves están en Coolify.</p>' : `<div class="row" style="margin-top:10px"><button class="btn" data-act="gen-keys">Generar llaves para Coolify</button></div>${gen}`}
<h2 class="display" style="margin-top:22px;font-size:22px">Regenerar todos los códigos</h2>
<p class="note" style="max-width:80ch">Códigos nuevos para las ${S.cards.length} cartas, las cartas demo y el código de prueba. Todo PDF, imagen o lista descargada antes deja de servir: hazlo solo si todavía no se imprimió ni se entregó nada, y borra esos archivos de tu computadora.</p>
<div class="row"><button class="btn danger" data-act="codes-regen"${S.claims.some((c) => !c.demo) ? ' disabled title="Ya hay canjes reales"' : ''}>Regenerar todos los códigos</button></div></section>`;
  }

  // Telegram (claims reach the owner's phone) and Mailjet (sign-in codes and updates to the person).
  function viewNotify() {
    if (!CFG.owner || !S.notify) return '';
    const t = S.notify.telegram || {};
    const m = S.notify.mail || {};
    const tg = !t.configured
      ? `<ol class="note" style="max-width:72ch;line-height:1.6;margin:8px 0 12px;padding-left:18px"><li>En Telegram abre <a href="https://t.me/BotFather" target="_blank" rel="noopener">@BotFather</a>, escribe <b>/newbot</b> y ponle nombre (ej. "Chacalde Canjes").</li><li>BotFather te da un token (números:letras). Pégalo aquí:</li></ol><div class="row"><div class="f w4"><label>Token del bot</label><input id="tg-token" type="password" autocomplete="off" placeholder="123456789:AA…"></div><button class="btn primary" data-act="tg-token">Guardar token</button></div>`
      : !t.linked
        ? `<p class="note">Bot: <b>@${esc(t.bot)}</b>. Falta conectarlo contigo:</p><div class="row" style="align-items:center"><a class="btn primary" href="${esc(t.link)}" target="_blank" rel="noopener">1 · Abrir el bot en Telegram y tocar Iniciar</a><button class="btn" data-act="tg-link">2 · Ya le di Iniciar</button><button class="btn danger sm" data-act="tg-clear">Quitar bot</button></div>`
        : `<p class="note">Conectado: <b>@${esc(t.bot)}</b> le avisa a <b>${esc(t.who || '')}</b> cada vez que alguien reclama (con la foto, los datos y un botón para escribirle por WhatsApp).</p><div class="row"><button class="btn" data-act="tg-test">Enviar mensaje de prueba</button><a class="btn" href="${esc(t.link)}" target="_blank" rel="noopener">Abrir el chat</a><button class="btn danger sm" data-act="tg-clear">Desconectar</button></div>`;
    const mail = m.configured
      ? `<p class="note">Conectado. Los correos salen de <b>${esc(m.fromName || '')} &lt;${esc(m.from)}&gt;</b> (API Key ${esc(m.key)}). La persona verifica su correo con un código de 6 dígitos y recibe un aviso en cada cambio de su canje.</p><div class="row"><div class="f w3"><label>Enviar prueba a</label><input id="mj-test" type="email" placeholder="tu@correo.com"></div><button class="btn" data-act="mj-test">Enviar prueba</button><button class="btn danger sm" data-act="mj-clear">Desconectar</button></div>`
      : `<p class="note" style="max-width:72ch">Sin conectar: mientras tanto la página pide el correo pero no lo verifica. Con Mailjet, la persona confirma su correo con un código, tiene su cuenta para ver el estado del canje y le llegan los avisos.</p><div class="row"><div class="f w3"><label>API Key</label><input id="mj-key" type="password" autocomplete="off"></div><div class="f w3"><label>Secret Key</label><input id="mj-secret" type="password" autocomplete="off"></div></div><div class="row" style="margin-top:12px"><div class="f w3"><label>Remitente (validado en Mailjet)</label><input id="mj-from" type="email" placeholder="canjes@chacalde.com"></div><div class="f w2"><label>Nombre</label><input id="mj-name" value="Chacalde"></div><div class="f w3"><label>Enviar prueba a</label><input id="mj-to" type="email" placeholder="tu@correo.com"></div><button class="btn primary" data-act="mj-save">Guardar y probar</button></div>`;
    return `<section class="card"><h2 class="display">Avisos</h2><p class="lbl" style="margin-top:6px">Telegram · cuando alguien reclama</p>${tg}<p class="lbl" style="margin-top:22px">Correo · Mailjet</p>${mail}</section>`;
  }

  // The test code: works again and again, shows a demo prize, saves nothing.
  function viewTest() {
    const t = S.test || {};
    if (!t.code) return '';
    const where = t.public ? 'en la vista previa y, con la campaña encendida, también en chacalde.com/canje' : 'solo en la vista previa de esta consola';
    return `<section class="card"><h2 class="display">Código de prueba</h2><p class="note" style="max-width:72ch">Sirve todas las veces que quieras: muestra un premio de prueba y recorre todo el canje (formulario, fotos, imagen para compartir), pero no gasta ninguna carta ni guarda datos ni fotos. Funciona ${where}.</p>
<div class="row" style="align-items:center;margin-top:14px;gap:12px"><span style="font:900 26px/1 Doto,monospace;letter-spacing:.06em;user-select:all">${esc(t.code)}</span><button class="btn" data-act="test-copy">Copiar</button><a class="btn primary" href="${B}/canje#${esc(t.code)}" target="_blank" rel="noopener">Probarlo en la vista previa</a></div>
${CFG.owner ? `<div class="row" style="margin-top:14px;align-items:center;gap:16px"><label class="check"><input type="checkbox" data-act="test-pub"${t.public ? ' checked' : ''}> También en la página pública (cuando la campaña esté encendida)</label><button class="btn" data-act="test-rotate">Cambiar código</button></div>` : ''}</section>`;
  }

  // ---------- variants & cards ----------
  function viewVariants() {
    const list = variants();
    if (!ui.variantId && list[0]) ui.variantId = list[0].id;
    const sel = S.variants[ui.variantId];
    const f = ui.vform;
    const items = list
      .map((v) => {
        const cs = cardsOf(v.id);
        return `<button class="vitem" data-act="pick-v" data-id="${v.id}" aria-current="${v.id === ui.variantId}"><span class="sw" style="background:${esc(v.color)}"></span><span><b>${esc(v.name)} <span class="pill">${esc(v.abbr)}</span></b><small>${v.names && v.names.length ? `${v.names.length} cartas × ${v.total} = ${cs.length}` : `${cs.length} cartas · ${cs.filter((c) => c.name.trim()).length} con nombre`} · ${esc(EFFECTS[v.effect] || '')}</small></span></button>`;
      })
      .join('');
    const form = f
      ? `<section class="card"><h2 class="display">${f.id ? 'Editar variante' : 'Nueva variante'}</h2>
<div class="row"><div class="f grow"><label>Nombre</label><input id="v-name" value="${esc(f.name)}" placeholder="Holo, Refractor, Super Refractor…" maxlength="50"></div><div class="f w1"><label>Abreviatura</label><input id="v-abbr" value="${esc(f.abbr)}" placeholder="HL" maxlength="3"></div></div>
<div class="row" style="margin-top:10px"><div class="f"><label>Color</label><input id="v-color" type="color" value="${esc(f.color)}"></div><div class="f grow"><label>Brillo en la web</label><select id="v-effect">${Object.entries(EFFECTS).map(([k, l]) => `<option value="${k}"${k === f.effect ? ' selected' : ''}>${l}</option>`).join('')}</select></div><div class="f w1"><label>Tiraje por carta</label><input id="v-total" type="number" min="1" max="5000" value="${f.total}"></div></div>
<div class="row" style="margin-top:10px"><div class="f grow"><label>Cartas de esta variante (una por línea)</label><textarea id="v-names" style="min-height:120px" placeholder="Chacalde&#10;Chacalde Móvil&#10;Tina">${esc((f.names || []).join('\n'))}</textarea></div></div>
<div class="row" style="margin-top:10px"><div class="f grow"><label>Acabado de imprenta</label><input id="v-finish" value="${esc(f.finish)}" placeholder="Foil holográfico, cartulina refractora…" maxlength="80"></div></div>
<div class="row" style="margin-top:10px"><div class="f grow"><label>Protector para entregar</label><input id="v-prot" list="prot" value="${esc(f.protector)}" maxlength="60"><datalist id="prot">${PROTECTORS.map((p) => `<option value="${esc(p)}">`).join('')}</datalist></div></div>
<div class="row" style="margin-top:10px"><div class="f grow"><label>Diseño de la variante</label><select id="v-design"><option value="">Usar el diseño por defecto</option>${designs().map((d) => `<option value="${d.id}"${d.id === f.designId ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div></div>
<p class="note" style="margin-top:12px">Al guardar, el sistema crea cada carta numerada del 1 al tiraje (ej. 01/10 … 10/10 por carta), cada una con su código único al azar: XXXX-XXXX-XXXX. Si dejas la lista vacía, es una sola serie y le pones nombre a cada carta después.</p>
<div class="row">${f.confirmShrink ? '<p class="note" style="color:var(--warn)">Esta variante ya se exportó: guardar baja el tiraje y anula los números de arriba.</p>' : ''}<button class="btn primary" data-act="save-v">Guardar variante</button><button class="btn" data-act="cancel-v">Cancelar</button>${f.id ? '<button class="btn danger" data-act="del-v">Borrar</button>' : ''}</div></section>`
      : '';
    let cardsHtml = '<section class="card"><p class="note">Crea tu primera variante para generar sus cartas.</p></section>';
    if (sel && !f) {
      const cs = cardsOf(sel.id);
      const codes = ui.codes[sel.id];
      const rows = cs
        .map((c) => {
          const e = ui.edits[c.id] || {};
          const name = 'name' in e ? e.name : c.name;
          const loc = 'location' in e ? e.location : c.location;
          const dsel = 'designId' in e ? e.designId : c.designId;
          return `<tr><td class="n">${P.pad(c.n, sel.total)}/${sel.total}</td><td><input data-edit="name" data-id="${c.id}" value="${esc(name)}" placeholder="Nombre del premio" maxlength="80"></td>
<td><input data-edit="location" data-id="${c.id}" value="${esc(loc)}" placeholder="Caja A · 12" maxlength="40"></td>
<td><select data-edit="designId" data-id="${c.id}"><option value="">De la variante</option>${designs().map((d) => `<option value="${d.id}"${d.id === dsel ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select></td>
<td style="font-family:Doto,monospace;font-weight:900;white-space:nowrap">${esc(codes ? codes[c.id] : `••••-••••-${c.last4}`)}</td>
<td><span class="pill${c.status === 'available' ? '' : ' ok'}">${esc({ available: 'Sin canjear', claimed: 'Canjeada', approved: 'Aprobada', prepared: 'Preparada', delivered: 'Entregada', void: 'Anulada' }[c.status] || c.status)}</span></td>
<td><button class="btn sm" data-act="pdf-card" data-id="${c.id}">PDF</button></td></tr>`;
        })
        .join('');
      const dirty = Object.keys(ui.edits).length;
      cardsHtml = `<section class="card"><div class="row" style="justify-content:space-between;align-items:center"><div><h2 class="display">${esc(sel.name)} <span class="pill">${esc(sel.abbr)}</span></h2><p class="note">${cs.length} cartas · ${esc(EFFECTS[sel.effect] || '')} · ${esc(sel.finish || 'sin acabado definido')} · ${esc(sel.protector || 'sin protector definido')}</p></div>
<div class="row"><button class="btn" data-act="edit-v">Editar variante</button><button class="btn" data-act="show-codes">${codes ? 'Ocultar códigos' : 'Mostrar códigos'}</button><button class="btn" data-act="paste">Pegar nombres</button><button class="btn primary" data-act="save-cards"${dirty ? '' : ' disabled'}>Guardar cambios${dirty ? ` (${dirty})` : ''}</button></div></div>
${ui.paste ? `<div class="f" style="margin:6px 0 14px"><label>Un nombre por línea, en orden desde el N° 1</label><textarea id="paste-box" placeholder="Nombre del premio 1&#10;Nombre del premio 2"></textarea><div class="row" style="margin-top:8px"><button class="btn primary" data-act="paste-apply">Poner nombres</button><button class="btn" data-act="paste">Cerrar</button></div></div>` : ''}
<div class="tablewrap"><table><thead><tr><th>N°</th><th>Nombre del premio</th><th>Ubicación</th><th>Diseño</th><th>Código</th><th>Estado</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
    }
    return `<div class="grid2"><div><section class="card"><div class="row" style="justify-content:space-between"><h2 class="display">Variantes</h2><button class="btn primary sm" data-act="new-v">+ Nueva</button></div><p class="note">Tú defines cuántas y de qué tipo.</p><div class="vlist">${items || '<p class="note">Todavía no hay variantes.</p>'}</div></section></div><div>${form}${cardsHtml}</div></div>${viewPrizes()}`;
  }

  // The real prize card each code wins: shown on the claim page when the prize is revealed.
  // One picture per card and variant: Chacalde in Black Refractor, Red Refractor and Superfractor…
  // The claim page shows the picture of the variant that was won (else the same card from another variant).
  function prizeNames() {
    const seen = new Set();
    const out = [];
    for (const v of variants()) for (const nm of v.names || []) if (!seen.has(nm)) seen.add(nm) && out.push(nm);
    return out;
  }
  function viewPrizes() {
    const vs = variants().filter((v) => v.names && v.names.length);
    const names = prizeNames();
    if (!vs.length || !names.length) return '';
    let have = 0;
    let slots = 0;
    const groups = names
      .map((nm) => {
        const mine = vs.filter((v) => v.names.includes(nm));
        const tiles = mine
          .map((v) => {
            slots += 1;
            const f = (v.prizes || {})[nm];
            if (f) have += 1;
            const o = !f && mine.find((x) => x.prizes && x.prizes[nm]);
            const img = f || (o && o.prizes[nm]);
            const busy = ui.prizeBusy === `${v.id}|${nm}`;
            return `<div class="prize"><label class="ptile${f ? ' on' : ''}" title="${esc(nm)} · ${esc(v.name)}">${img ? `<img src="${B}/file/${img}" alt=""${f ? '' : ' style="opacity:.35"'}>` : '<span>+ Subir</span>'}${busy ? '<em>Subiendo…</em>' : ''}<input type="file" accept="image/png,image/jpeg,image/webp" data-prize="${esc(nm)}" data-v="${v.id}" hidden></label><span class="pv"><i style="background:${esc(v.color)}"></i>${esc(v.name)}</span><small>${f ? 'Cargada' : o ? `Usa la de ${esc(o.abbr)}` : 'Sin imagen'}</small>${f ? `<button class="btn sm danger" data-act="prize-del" data-k="${esc(nm)}" data-v="${v.id}">Quitar</button>` : ''}</div>`;
          })
          .join('');
        return `<div class="pgroup"><b class="pname">${esc(nm)}</b><div class="pvars" style="--n:${mine.length}">${tiles}</div></div>`;
      })
      .join('');
    return `<section class="card"><div class="row" style="justify-content:space-between;align-items:flex-start"><div><h2 class="display">Imágenes del premio</h2><p class="note" style="max-width:80ch">La carta real que se entrega, <b>una por variante</b>: es lo que ve la persona al revelar su premio (con el brillo de la variante y el festejo). Si falta la de una variante, se muestra la misma carta de otra variante (atenuada aquí).</p></div><div style="text-align:right"><span class="pill${have === slots ? ' ok' : ''}">${have} de ${slots} cargadas</span></div></div>
<div class="row" style="margin:10px 0 4px;align-items:center"><label class="btn">${ui.prizeBusy === 'bulk' ? 'Subiendo…' : 'Subir varias a la vez'}<input type="file" accept="image/png,image/jpeg,image/webp" multiple data-prize-bulk hidden></label><span class="note" style="margin:0">Nombra cada archivo con la carta y la variante, por ejemplo <b>chacalde-BR.png</b>, <b>chacalde movil red refractor.jpg</b>, <b>tina_SF.png</b>.</span></div>
<div class="pgrid">${groups}</div></section>`;
  }

  // Picture → server file (max 1600 px) → this card's prize in that variant.
  async function sendPrize(v, name, file) {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    const blob = k < 1 || file.type === 'image/webp' ? await c.convertToBlob({ type, quality: 0.9 }) : file;
    const r = await fetch(`${B}/api/file`, { method: 'POST', headers: { 'Content-Type': blob.type || type }, body: blob, credentials: 'same-origin' });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'No se pudo subir');
    await api('prize', { variantId: v.id, name, file: j.file });
  }

  async function uploadPrize(v, name, file) {
    ui.prizeBusy = `${v.id}|${name}`;
    render();
    try {
      await sendPrize(v, name, file);
      toast(`Imagen de ${name} · ${v.name} cargada.`);
    } catch (e) {
      toast(e.message, true);
    }
    ui.prizeBusy = '';
    render();
  }

  // Several files at once: the file name says which card and which variant.
  function matchPrize(fileName) {
    const norm = (x) => String(x).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const base = norm(fileName.replace(/\.[a-z0-9]+$/i, ''));
    const tokens = base.split(/[^a-z0-9]+/).filter(Boolean);
    const compact = tokens.join('');
    const vs = variants().filter((v) => v.names && v.names.length);
    const first = (v) => norm(v.name).split(/[^a-z0-9]+/).filter(Boolean)[0] || '';
    const v = vs.find((x) => tokens.includes(norm(x.abbr)) || compact.includes(norm(x.name).replace(/[^a-z0-9]/g, '')) || (first(x) && vs.filter((y) => first(y) === first(x)).length === 1 && tokens.includes(first(x))));
    if (!v) return null;
    const name = v.names
      .map((nm) => [nm, norm(nm).replace(/[^a-z0-9]/g, '')])
      .filter(([, c]) => c && compact.includes(c))
      .sort((a, b) => b[1].length - a[1].length)[0];
    return name ? { v, name: name[0] } : null;
  }

  async function uploadPrizes(files) {
    ui.prizeBusy = 'bulk';
    render();
    const ok = [];
    const miss = [];
    for (const f of files) {
      const m = matchPrize(f.name);
      if (!m) {
        miss.push(f.name);
        continue;
      }
      try {
        await sendPrize(m.v, m.name, f);
        ok.push(`${m.name} ${m.v.abbr}`);
      } catch (e) {
        miss.push(`${f.name} (${e.message})`);
      }
    }
    ui.prizeBusy = '';
    render();
    if (ok.length) toast(`Cargadas ${ok.length}: ${ok.join(', ')}.`);
    if (miss.length) toast(`No reconocí la carta o la variante de: ${miss.join(', ')}. Súbelas en su casilla o renómbralas (ej. chacalde-BR.png).`, true);
  }

  // ---------- designs (editor) ----------
  function viewDesigns() {
    const list = designs();
    if (!ui.d && ui.designId && S.designs[ui.designId]) ui.d = clone(S.designs[ui.designId]);
    if (!ui.d && list[0]) {
      ui.designId = list[0].id;
      ui.d = clone(list[0]);
    }
    const items = list.map((d) => `<button class="btn${d.id === ui.designId ? ' on' : ''}" data-act="pick-d" data-id="${d.id}">${esc(d.name)}${d.id === S.settings.defaultDesign ? ' ★' : ''}</button>`).join('');
    const head = `<section class="card"><div class="row" style="justify-content:space-between;align-items:center"><div class="row">${items}<button class="btn primary" data-act="new-d">+ Nuevo diseño</button></div></div><p class="note" style="margin:10px 0 0">★ = diseño por defecto. Cada variante puede usar el suyo, y cada carta también.</p></section>`;
    if (!ui.d) return `${head}<section class="card"><p class="note">Crea un diseño y sube el arte del frente y del reverso.</p></section>`;
    const d = ui.d;
    const side = d.sides[ui.side];
    const sample = S.cards.length
      ? `<div class="f grow"><label>Vista previa con</label><select id="sample">${variants()
          .map((v) => cardsOf(v.id).map((c) => `<option value="${c.id}"${c.id === (ui.sample || S.cards[0].id) ? ' selected' : ''}>${esc(v.abbr)} ${P.pad(c.n, v.total)}/${v.total} · ${esc(c.name || 'sin nombre')}</option>`).join(''))
          .join('')}</select></div>`
      : '';
    let info = '<p class="note">Sin arte todavía.</p>';
    let fitBox = '';
    if (side.file && side.px) {
      const dpi = artDpi(side);
      const diff = artCrop(side);
      info = `<p class="note">${side.px.w} × ${side.px.h} px · <span class="pill ${dpi >= 300 ? 'ok' : dpi >= 200 ? 'warn' : 'bad'}">${Math.round(dpi)} dpi</span> ${diff > 0.02 ? `<span class="pill warn">se recorta ${Math.round(diff * 100)}%</span>` : '<span class="pill ok">no se recorta</span>'}${artGap(side) ? ' <span class="pill">con borde de fondo</span>' : ''}</p>`;
      const fit = { scale: 1, x: 0, y: 0, bg: '#ffffff', ...(side.fit || {}) };
      fitBox = `<div class="fitbox"><p class="lbl" style="margin-top:0">Posición del arte</p><div class="fitgrid">
<div class="f"><label>Escala (%)</label><input id="fit-s" type="number" step="0.1" min="30" max="200" value="${+(fit.scale * 100).toFixed(2)}"></div>
<div class="f"><label>Fondo</label><input id="fit-bg" type="color" value="${esc(fit.bg)}"></div>
<div class="f"><label>Mover X (mm)</label><input id="fit-x" type="number" step="0.1" min="-40" max="40" value="${fit.x}"></div>
<div class="f"><label>Mover Y (mm)</label><input id="fit-y" type="number" step="0.1" min="-40" max="40" value="${fit.y}"></div></div>
<div class="row" style="margin-top:10px;gap:6px"><button class="btn sm" data-act="fit" data-p="center">Centrar</button><button class="btn sm" data-act="fit" data-p="cover">Llenar sangrado (100%)</button><button class="btn sm" data-act="fit" data-p="trim">Encajar en el corte</button><button class="btn sm" data-act="fit" data-p="safe">Encajar en zona segura</button></div>
<label class="note" style="display:flex;gap:8px;align-items:center;margin:10px 0 0"><input type="checkbox" id="fit-follow"${ui.fitFollow ? ' checked' : ''}> Mover y escalar los campos junto con el arte</label>
<p class="note" style="margin:6px 0 0">100% = el arte llena carta + sangrado. Si el arte trae su propio marco, bájale la escala hasta que el marco quede dentro de la línea roja; lo que el arte no cubra se imprime con el color de fondo.</p></div>`;
    }
    const need = `Ideal: ${Math.ceil((bleedW() / 25.4) * 300)} × ${Math.ceil((bleedH() / 25.4) * 300)} px o más (carta + sangrado a 300 dpi).`;
    return `${head}<section class="card"><div class="row" style="justify-content:space-between;align-items:flex-end"><div class="f w3"><label>Nombre del diseño</label><input id="d-name" value="${esc(d.name)}" maxlength="60"></div>
<div class="row"><button class="btn" data-act="default-d"${d.id === S.settings.defaultDesign ? ' disabled' : ''}>Usar por defecto</button><button class="btn danger" data-act="del-d">Borrar</button><button class="btn primary" data-act="save-d">${ui.dirty ? 'Guardar diseño •' : 'Guardado'}</button></div></div></section>
<section class="card ed"><div><div class="sidebtns"><button class="btn${ui.side === 'front' ? ' on' : ''}" data-act="side" data-s="front">Frente</button><button class="btn${ui.side === 'back' ? ' on' : ''}" data-act="side" data-s="back">Reverso</button>
<label class="btn" style="margin-left:auto">Subir arte (PNG o JPG)<input id="art" type="file" accept="image/png,image/jpeg,image/webp" hidden></label>${side.file ? '<button class="btn danger sm" data-act="clear-art" style="height:38px">Quitar arte</button>' : ''}</div>
${info}<p class="note" style="margin-top:-8px">${need}</p>
<div class="stagewrap"><div class="stage" id="stage"></div></div>
<div class="legend"><span><i></i>Corte</span><span><i class="s"></i>Zona segura</span><span>Lo que queda fuera del corte es sangrado.</span><span>Flechas del teclado: mover 0.5 mm (Shift: 2 mm).</span></div></div>
<div>${fitBox}<div class="row">${sample}</div><p class="lbl" style="margin-top:16px">Agregar campo</p><div class="palette">${Object.entries(P.LABELS).map(([k, l]) => `<button class="btn sm" data-act="add-f" data-k="${k}">+ ${l}</button>`).join('')}</div>
<div class="flist">${side.fields.map((f) => `<button class="btn sm${f.id === ui.field ? ' on' : ''}" data-act="pick-f" data-id="${f.id}">${esc(P.LABELS[f.key])}${f.key === 'text' && f.text ? ` · ${esc(f.text.slice(0, 18))}` : ''}</button>`).join('') || '<p class="note">Sin campos en este lado.</p>'}</div>
<div id="props"></div></div></section>`;
  }

  const DEFAULTS = {
    name: { font: 'archivo', size: 16, h: 9, upper: true },
    variant: { font: 'atkinson', size: 9, h: 5, upper: true, tracking: 0.15 },
    number: { font: 'doto', size: 11, h: 6, text: 'N° {n}/{total}' },
    code: { font: 'doto', size: 11, h: 6 },
    qr: { w: 18, h: 18 },
    edition: { font: 'atkinson', size: 8, h: 5, upper: true, tracking: 0.2 },
    expires: { font: 'archivo', size: 9, h: 5 },
    text: { font: 'atkinson', size: 9, h: 5, text: 'Texto' }
  };

  function addField(key) {
    const st = setup();
    const count = ui.d.sides[ui.side].fields.length;
    const base = { id: `f_${Math.random().toString(36).slice(2, 8)}`, key, x: st.safe + 2, y: st.safe + 6 + (count % 6) * 11, w: st.trimW - 2 * (st.safe + 2), h: 8, font: 'atkinson', size: 10, color: '#111111', align: 'center', upper: false, tracking: 0, text: '', ...DEFAULTS[key] };
    if (key === 'qr') {
      base.x = (st.trimW - base.w) / 2;
      base.y = st.trimH - st.safe - base.h - 4;
    }
    ui.d.sides[ui.side].fields.push(base);
    ui.field = base.id;
    ui.dirty = true;
  }

  /** New art placement for the current side; with "follow", the fields keep their spot on the art. */
  function setFit(next) {
    const s = ui.d.sides[ui.side];
    const before = artBoxOf(s);
    s.fit = {
      scale: Math.min(2, Math.max(0.3, Number(next.scale) || 1)),
      x: Math.min(40, Math.max(-40, Number(next.x) || 0)),
      y: Math.min(40, Math.max(-40, Number(next.y) || 0)),
      bg: /^#[0-9a-f]{6}$/i.test(next.bg || '') ? next.bg : '#ffffff'
    };
    const after = artBoxOf(s);
    if (ui.fitFollow && before && after) {
      const r = after.w / before.w;
      const b = setup().bleed;
      const q = (v) => Math.round(v * 100) / 100;
      for (const f of s.fields) {
        f.x = q(after.x + (f.x + b - before.x) * r - b);
        f.y = q(after.y + (f.y + b - before.y) * r - b);
        f.w = q(f.w * r);
        f.h = q(f.h * r);
        if (f.key !== 'qr') f.size = q(f.size * r);
      }
    }
    ui.dirty = true;
  }

  function mountEditor() {
    const stage = $('#stage');
    if (!stage || !ui.d) return;
    const side = ui.d.sides[ui.side];
    const maxW = Math.min(560, ($('.stagewrap').clientWidth || 600) - 48);
    const k = Math.min(maxW / bleedW(), 640 / bleedH());
    const W = bleedW() * k;
    const H = bleedH() * k;
    const st = setup();
    stage.style.width = `${W}px`;
    stage.style.height = `${H}px`;
    const art = side.preview || side.file;
    stage.innerHTML = `${art ? `<div class="artclip"><img class="art" src="${B}/file/${art}" alt=""></div>` : '<div class="empty">Sube el arte de este lado.<br>Debe cubrir la carta + sangrado.</div>'}
<div class="trim" style="left:${st.bleed * k}px;top:${st.bleed * k}px;width:${st.trimW * k}px;height:${st.trimH * k}px"></div>
<div class="safe" style="left:${(st.bleed + st.safe) * k}px;top:${(st.bleed + st.safe) * k}px;width:${(st.trimW - 2 * st.safe) * k}px;height:${(st.trimH - 2 * st.safe) * k}px"></div>
<svg class="ink" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg"></svg>
${side.fields.map((f) => `<div class="fbox${f.id === ui.field ? ' sel' : ''}" data-f="${f.id}"><span class="tag">${esc(P.LABELS[f.key])}</span><span class="rz"></span></div>`).join('')}`;
    function paintArt() {
      const clipBox = $('.artclip', stage);
      const img = $('img.art', stage);
      if (!clipBox || !img) return;
      const a = artBoxOf(side);
      clipBox.style.background = P.artBg(side);
      if (a) Object.assign(img.style, { inset: 'auto', objectFit: 'fill', left: `${a.x * k}px`, top: `${a.y * k}px`, width: `${a.w * k}px`, height: `${a.h * k}px` });
    }
    paintArt();
    ui.paintArt = paintArt;
    const ctx = sampleCtx();
    const svg = $('svg.ink', stage);
    const ns = 'http://www.w3.org/2000/svg';
    const ox = st.bleed;
    function paint() {
      svg.textContent = '';
      for (const f of side.fields) {
        const box = $(`.fbox[data-f="${f.id}"]`, stage);
        if (box) Object.assign(box.style, { left: `${(ox + f.x) * k}px`, top: `${(ox + f.y) * k}px`, width: `${f.w * k}px`, height: `${f.h * k}px` });
        if (f.key === 'qr') {
          const text = P.fieldText(f, ctx);
          if (!text) continue;
          const m = P.qrMatrix(text);
          const size = Math.min(f.w, f.h);
          const quiet = 2;
          const mod = size / (m.length + 2 * quiet);
          const x0 = ox + f.x + (f.w - size) / 2;
          const y0 = ox + f.y + (f.h - size) / 2;
          const bg = document.createElementNS(ns, 'rect');
          Object.entries({ x: x0 * k, y: y0 * k, width: size * k, height: size * k, fill: P.isLight(f.color) ? '#000' : '#fff' }).forEach(([a, v]) => bg.setAttribute(a, v));
          svg.appendChild(bg);
          let d = '';
          for (let r = 0; r < m.length; r += 1) for (let c = 0; c < m.length; c += 1) if (m[r][c]) d += `M${((x0 + (c + quiet) * mod) * k).toFixed(2)} ${((y0 + (r + quiet) * mod) * k).toFixed(2)}h${(mod * k).toFixed(2)}v${(mod * k).toFixed(2)}h-${(mod * k).toFixed(2)}z`;
          const p = document.createElementNS(ns, 'path');
          p.setAttribute('d', d);
          p.setAttribute('fill', f.color);
          svg.appendChild(p);
          continue;
        }
        const text = P.fieldText(f, ctx);
        if (!text) continue;
        const { size } = P.fitSize(f, text, P.measureCss(f.font));
        const t = document.createElementNS(ns, 'text');
        const x = ox + f.x + (f.align === 'center' ? f.w / 2 : f.align === 'right' ? f.w : 0);
        const baseline = ox + f.y + f.h / 2 + P.CAP * size * P.PT_MM;
        const px = size * P.PT_MM * k;
        Object.entries({ x: x * k, y: baseline * k, fill: f.color, 'font-family': P.CSS_FONTS[f.font], 'font-weight': f.font === 'atkinson' ? 700 : 400, 'font-size': px, 'text-anchor': { left: 'start', center: 'middle', right: 'end' }[f.align], 'letter-spacing': f.tracking * px }).forEach(([a, v]) => t.setAttribute(a, v));
        t.textContent = text;
        svg.appendChild(t);
      }
    }
    paint();
    renderProps(paint);
    ui.paint = () => {
      paint();
      syncProps();
    };

    // drag & resize
    let drag = null;
    stage.addEventListener('pointerdown', (e) => {
      const box = e.target.closest('.fbox');
      if (!box) return;
      const f = side.fields.find((x) => x.id === box.dataset.f);
      if (ui.field !== f.id) {
        ui.field = f.id;
        $$('.fbox', stage).forEach((b) => b.classList.toggle('sel', b === box));
        $$('.flist .btn').forEach((b) => b.classList.toggle('on', b.dataset.id === f.id));
        renderProps(paint);
      }
      drag = { f, mode: e.target.classList.contains('rz') ? 'size' : 'move', sx: e.clientX, sy: e.clientY, x: f.x, y: f.y, w: f.w, h: f.h };
      box.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    stage.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = (e.clientX - drag.sx) / k;
      const dy = (e.clientY - drag.sy) / k;
      const snap = (v) => Math.round(v * 2) / 2;
      if (drag.mode === 'move') {
        drag.f.x = snap(drag.x + dx);
        drag.f.y = snap(drag.y + dy);
      } else {
        drag.f.w = Math.max(3, snap(drag.w + dx));
        drag.f.h = Math.max(3, snap(drag.h + dy));
        if (drag.f.key === 'qr') drag.f.h = drag.f.w;
      }
      ui.dirty = true;
      paint();
      syncProps();
    });
    const end = () => {
      if (drag) {
        drag = null;
        markDirty();
      }
    };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
  }

  function markDirty() {
    const b = $('[data-act="save-d"]');
    if (b) b.textContent = ui.dirty ? 'Guardar diseño •' : 'Guardado';
  }

  function syncProps() {
    const f = ui.d && ui.d.sides[ui.side].fields.find((x) => x.id === ui.field);
    if (!f) return;
    for (const k of ['x', 'y', 'w', 'h']) {
      const el = $(`#p-${k}`);
      if (el && document.activeElement !== el) el.value = f[k];
    }
  }

  function renderProps(paint) {
    const box = $('#props');
    if (!box) return;
    const f = ui.d.sides[ui.side].fields.find((x) => x.id === ui.field);
    if (!f) {
      box.innerHTML = '<p class="note">Selecciona un campo en la carta para moverlo o editarlo.</p>';
      return;
    }
    const isQr = f.key === 'qr';
    box.innerHTML = `<p class="lbl" style="margin-top:12px">${esc(P.LABELS[f.key])}</p>
<div class="row"><div class="f w1"><label>X (mm)</label><input id="p-x" type="number" step="0.5" value="${f.x}"></div><div class="f w1"><label>Y (mm)</label><input id="p-y" type="number" step="0.5" value="${f.y}"></div></div>
<div class="row" style="margin-top:8px"><div class="f w1"><label>Ancho</label><input id="p-w" type="number" step="0.5" value="${f.w}"></div><div class="f w1"><label>Alto</label><input id="p-h" type="number" step="0.5" value="${f.h}"></div></div>
${isQr ? '<p class="note" style="margin-top:8px">El QR abre chacalde.com/canje con el código de esa carta. Se imprime con fondo de contraste.</p>' : `<div class="row" style="margin-top:8px"><div class="f grow"><label>Fuente</label><select id="p-font">${Object.entries(FONTS).map(([k, l]) => `<option value="${k}"${k === f.font ? ' selected' : ''}>${l}</option>`).join('')}</select></div><div class="f w1"><label>Tamaño (pt)</label><input id="p-size" type="number" step="0.5" value="${f.size}"></div></div>
<div class="row" style="margin-top:8px"><div class="f w2"><label>Alineación</label><select id="p-align">${[['left', 'Izquierda'], ['center', 'Centro'], ['right', 'Derecha']].map(([k, l]) => `<option value="${k}"${k === f.align ? ' selected' : ''}>${l}</option>`).join('')}</select></div><div class="f w1"><label>Espaciado</label><input id="p-tr" type="number" step="0.02" value="${f.tracking}"></div></div>
<div class="row" style="margin-top:8px"><label class="check"><input id="p-up" type="checkbox"${f.upper ? ' checked' : ''}> MAYÚSCULAS</label></div>`}
<div class="row" style="margin-top:8px"><div class="f"><label>Color</label><input id="p-color" type="color" value="${f.color}"></div></div>
${f.key === 'number' || f.key === 'text' ? `<div class="f" style="margin-top:8px"><label>${f.key === 'number' ? 'Formato' : 'Texto'} · variables: {name} {variant} {n} {total} {code} {edition} {expires}</label><input id="p-text" value="${esc(f.text)}" maxlength="160"></div>` : ''}
<div class="row" style="margin-top:12px"><button class="btn danger sm" data-act="del-f">Quitar campo</button></div>`;
    const bind = (id, key, cast) => {
      const el = $(`#${id}`);
      if (!el) return;
      el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' || el.type === 'color' ? 'change' : 'input', () => {
        f[key] = el.type === 'checkbox' ? el.checked : cast ? cast(el.value) : el.value;
        if (key === 'w' && f.key === 'qr') f.h = f.w;
        ui.dirty = true;
        markDirty();
        paint();
        if (key === 'w' && f.key === 'qr') syncProps();
      });
    };
    const n = (v) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : 0);
    bind('p-x', 'x', n);
    bind('p-y', 'y', n);
    bind('p-w', 'w', n);
    bind('p-h', 'h', n);
    bind('p-font', 'font');
    bind('p-size', 'size', n);
    bind('p-align', 'align');
    bind('p-tr', 'tracking', n);
    bind('p-up', 'upper');
    bind('p-color', 'color');
    bind('p-text', 'text');
  }

  async function uploadArt(file) {
    const st = setup();
    ui.busy = 'Subiendo arte…';
    toast('Subiendo arte…');
    const bmp = await createImageBitmap(file);
    let original = file;
    let type = file.type;
    if (type === 'image/webp') {
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      c.getContext('2d').drawImage(bmp, 0, 0);
      original = await c.convertToBlob({ type: 'image/png' });
      type = 'image/png';
    }
    const scale = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
    const pc = new OffscreenCanvas(Math.round(bmp.width * scale), Math.round(bmp.height * scale));
    pc.getContext('2d').drawImage(bmp, 0, 0, pc.width, pc.height);
    const preview = await pc.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    const up = async (blob, t) => {
      const r = await fetch(`${B}/api/file`, { method: 'POST', headers: { 'Content-Type': t }, body: blob, credentials: 'same-origin' });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'No se pudo subir');
      return j.file;
    };
    const side = ui.d.sides[ui.side];
    side.file = await up(original, type);
    side.preview = await up(preview, 'image/jpeg');
    side.px = { w: bmp.width, h: bmp.height };
    ui.dirty = true;
    ui.busy = '';
    const dpi = Math.min(bmp.width / (bleedW() / 25.4), bmp.height / (bleedH() / 25.4));
    toast(`Arte cargado: ${bmp.width} × ${bmp.height} px (${Math.round(dpi)} dpi a ${st.trimW} × ${st.trimH} mm + sangrado). Guarda el diseño.`);
  }

  // ---------- print ----------
  function viewPrint() {
    const list = variants();
    const rows = list
      .map((v) => {
        const issues = ui.pre[v.id] || preflight(v);
        const lv = level(issues);
        const cs = cardsOf(v.id);
        const ds = [...new Set(cs.map((c) => (designFor(c) || {}).name).filter(Boolean))];
        return `<section class="card"><div class="row" style="justify-content:space-between;align-items:flex-start"><div class="row" style="align-items:center"><span class="sw" style="background:${esc(v.color)}"></span><div><h2 class="display" style="font-size:24px">${esc(v.name)} <span class="pill">${esc(v.abbr)}</span></h2><p class="note" style="margin:2px 0 0">${cs.length} cartas · diseño: ${esc(ds.join(', ') || '—')} · ${esc(v.finish || 'acabado sin definir')}</p></div></div>
<div class="row"><span class="pill ${lv}">${lv === 'ok' ? 'Listo' : lv === 'warn' ? 'Con advertencias' : 'Con errores'}</span><button class="btn sm" data-act="check" data-id="${v.id}">Revisar</button><button class="btn sm" data-act="csv" data-id="${v.id}">Listado CSV</button><button class="btn sm" data-act="images" data-id="${v.id}"${lv === 'bad' ? ' disabled' : ''}>Imágenes PNG (ZIP)</button><button class="btn sm" data-act="print" data-id="${v.id}"${lv === 'bad' ? ' disabled' : ''}>PDF carta por carta</button><button class="btn sm primary" data-act="a4" data-id="${v.id}"${lv === 'bad' ? ' disabled' : ''}>A4 tiro y retiro</button></div></div>
<ul class="issues">${issues.map(([l, m]) => `<li class="${l}">${l === 'ok' ? '✓' : l === 'warn' ? '▲' : '✕'} ${esc(m)}</li>`).join('')}</ul></section>`;
      })
      .join('');
    const ex = S.exports.map((e) => `<tr><td style="white-space:nowrap;color:var(--muted)">${esc(new Date(e.at).toLocaleString('es-PA'))}</td><td>${esc(e.by)}</td><td>${esc(e.variant)}</td><td>${e.count} cartas</td></tr>`).join('');
    return `<section class="card"><div class="row" style="justify-content:space-between;align-items:center"><div><h2 class="display">Imprenta</h2><p class="note">A4 tiro y retiro: pliegos A4 horizontales de 8 cartas (4 × 2) con sangrado y marcas de corte; la hoja 2 es el reverso, en espejo para imprimir a doble cara. "Carta por carta": una página por lado, a tamaño final. Textos y QR en vectores. Las imágenes PNG traen una carta por archivo, con su código, y una lista.csv.</p><label class="check" style="margin-top:6px"><input id="img-bleed" type="checkbox"${ui.imgBleed ? ' checked' : ''}> Imágenes con sangrado (${S.settings.card.bleed} mm por lado)</label></div>
<div class="row"><button class="btn" data-act="codes-all"${S.cards.length ? '' : ' disabled'}>Lista completa de códigos (CSV)</button><button class="btn" data-act="images-all"${S.cards.length ? '' : ' disabled'}>Imágenes de todas las cartas (ZIP)</button><button class="btn primary" data-act="a4-all"${S.cards.length ? '' : ' disabled'}>A4 tiro y retiro de todas</button><button class="btn" data-act="spec">Ficha técnica (PDF)</button></div></div>${ui.busy ? `<p class="note" style="color:#fff">${esc(ui.busy)}</p>` : ''}</section>${viewDuplex()}${viewDemos()}${rows || '<section class="card"><p class="note">Crea variantes y diseños primero.</p></section>'}
<section class="card"><h2 class="display">Exportaciones</h2><p class="note">Cada descarga con códigos (PDF, imágenes o lista) queda registrada.</p><div class="tablewrap"><table><tbody>${ex || '<tr><td>Ninguna todavía.</td></tr>'}</tbody></table></div></section>`;
  }

  // Front/back registration for A4 tiro y retiro on a printer without it (single-sheet feed).
  function viewDuplex() {
    const d = S.settings.duplex || { x: 0, y: 0 };
    const f = (v) => `${v > 0 ? '+' : ''}${Number(v).toFixed(1)}`;
    return `<section class="card"><h2 class="display" style="font-size:24px">Registro del reverso (A4 tiro y retiro)</h2>
<p class="note">Para impresoras que no alinean el frente con el reverso, como la Epson L8050 con hoja individual. Este ajuste corre todo el reverso en <b>todos los PDF de impresión</b> (A4 tiro y retiro, A4 demo y carta por carta) y se mide con la prueba de registro (no lleva códigos). Se guarda solo al cambiar el número.</p>
<ol class="note" style="margin:8px 0 12px;padding-left:20px;line-height:1.55">
<li>Descarga la <b>prueba de registro</b> e imprímela igual que los pliegos, en el mismo papel y a <b>tamaño real / 100 %</b>: la página 1 de un lado, volteas la hoja como siempre y la página 2 del otro lado.</li>
<li>Pon la hoja contra una luz fuerte (lámpara o linterna del celular) mirando el lado del <b>RETIRO</b>. En cada cruz, mira dónde pasa la línea del frente: en la regla horizontal lees <b>X</b> y en la vertical lees <b>Y</b>.</li>
<li>Escribe esos números aquí y guarda. Si cambian un poco entre cruces, usa el promedio.</li>
<li>Imprime la prueba otra vez para confirmar: si las líneas pasan por los números rojos, ya está alineado. Los PDF que descargues después salen con el ajuste (abajo a la izquierda del reverso dice con cuál).</li>
</ol>
<div class="row" style="align-items:flex-end"><div class="f w1"><label>Horizontal X (mm)</label><input id="dx" type="number" step="0.1" min="-15" max="15" inputmode="decimal" value="${d.x}"></div><div class="f w1"><label>Vertical Y (mm)</label><input id="dy" type="number" step="0.1" min="-15" max="15" inputmode="decimal" value="${d.y}"></div><button class="btn" data-act="duplex-save">Guardar ajuste</button><button class="btn primary" data-act="regtest">Prueba de registro (PDF)</button></div>
<p class="note" style="margin-top:8px">Ajuste actual: <b style="color:#fff">X ${f(d.x)} mm · Y ${f(d.y)} mm</b>. +X corre el reverso a la derecha y +Y hacia abajo, visto desde el reverso. El frente (tiro), con sus marcas de corte, no se mueve.</p></section>`;
  }

  // Demo redemption cards for marketing: their own codes, one claim each, then switched off.
  function viewDemos() {
    const list = S.demos || [];
    const vs = variants();
    const opts = vs.flatMap((v) => (v.names && v.names.length ? v.names : ['']).map((nm) => `<option value="${esc(v.id)}|${esc(nm)}">${esc(v.name)} · ${esc(nm || 'sin nombre')}</option>`)).join('');
    const claimNo = (d) => (S.claims.find((c) => c.id === d.claimId) || {}).no;
    const rows = list
      .map((d) => {
        const v = S.variants[d.variantId] || {};
        const used = d.status !== 'available';
        const [st, lv] = !d.active ? ['Desactivada: el código ya no existe', 'bad'] : used ? [`Usada${claimNo(d) ? ` · canje ${claimNo(d)}` : ''}`, 'warn'] : ['Activa · sin usar', 'ok'];
        return `<tr><td><span class="sw" style="display:inline-block;width:12px;height:16px;vertical-align:middle;background:${esc(v.color || '#888')}"></span> ${esc(v.name || '—')}</td><td><b>${esc(d.name)}</b></td><td>N° ${v.total ? `${P.pad(d.n, v.total)}/${v.total}` : d.n}</td><td style="font-family:MPMontI,monospace;letter-spacing:.04em;white-space:nowrap">${esc(d.code)}</td><td><span class="pill ${lv}">${esc(st)}</span></td>
<td style="white-space:nowrap">${d.active ? `<button class="btn sm danger" data-act="demo-set" data-a="off" data-id="${d.id}">Desactivar</button>` : `<button class="btn sm" data-act="demo-set" data-a="on" data-id="${d.id}">Activar</button>`}${used ? `<button class="btn sm" data-act="demo-set" data-a="reset" data-id="${d.id}">Reiniciar</button>` : ''}<button class="btn sm" data-act="demo-set" data-a="delete" data-id="${d.id}">Borrar</button></td></tr>`;
      })
      .join('');
    return `<section class="card"><h2 class="display" style="font-size:24px">Cartas demo (marketing)</h2>
<p class="note">Redemption Cards reales con su propio código, para grabar contenido. Van aparte de la edición: no cuentan en las variantes, listas, exportaciones ni pliegos normales. Cada código sirve para <b>un canje completo</b> en la página (queda marcado DEMO en Canjes y en Telegram). Cuando el código salga en un video, dale <b>Desactivar</b>: deja de existir para la página. <b>Reiniciar</b> lo deja sin usar para otra toma.</p>
${rows ? `<div class="tablewrap" style="margin:10px 0"><table><thead><tr><th>Variante</th><th>Carta</th><th>Número</th><th>Código</th><th>Estado</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="note" style="color:#fff">Todavía no hay cartas demo.</p>'}
<div class="row" style="align-items:flex-end;margin-top:6px"><div class="f w3"><label>Variante y carta</label><select id="demo-pick">${opts}</select></div><div class="f w1"><label>Número (N°)</label><input id="demo-n" type="number" min="0" step="1" value="0"></div><button class="btn" data-act="demo-create"${vs.length ? '' : ' disabled'}>Crear carta demo</button></div>
<p class="note" style="margin-top:6px">El número 0 sale como "N° 00/10": se ve como una carta real sin repetir ninguna de la edición (la Superfractor 1/1 sigue siendo única).</p>
<div class="row" style="margin-top:10px"><button class="btn" data-act="demo-images"${list.length ? '' : ' disabled'}>Imágenes PNG demo (ZIP)</button><button class="btn primary" data-act="demo-a4"${list.length ? '' : ' disabled'}>A4 tiro y retiro demo</button></div></section>`;
  }

  // The back adjustment the print files use: what the boxes say right now (saved first if it changed),
  // then the server's value, so a file never comes out with an old adjustment.
  const mmVal = (v) => Math.round(Math.min(15, Math.max(-15, Number(String(v ?? '').replace(',', '.')) || 0)) * 10) / 10;
  function duplexBoxes() {
    const x = $('#dx');
    const y = $('#dy');
    return x && y ? { x: mmVal(x.value), y: mmVal(y.value) } : null;
  }
  async function duplexNow(boxes) {
    const d = S.settings.duplex || { x: 0, y: 0 };
    if (boxes && (boxes.x !== d.x || boxes.y !== d.y)) await api('settings', { duplex: boxes });
    await api('state');
    return S.settings.duplex || { x: 0, y: 0 };
  }

  async function demoJobs() {
    const { codes } = await api('demo-codes', {});
    const byId = Object.fromEntries(codes.map((r) => [r.id, r.code]));
    const jobs = (S.demos || []).map((d) => ({ card: ctxFor(d, byId[d.id]), design: designFor(d), variant: S.variants[d.variantId] || {}, demo: d })).filter((j) => j.design && byId[j.demo.id]);
    if (!jobs.length) throw new Error('No hay cartas demo con diseño.');
    return jobs;
  }

  async function demoA4(boxes) {
    const duplex = await duplexNow(boxes);
    const jobs = await demoJobs();
    const e = S.settings.edition;
    const bytes = await P.buildSheets({ base: B, setup: S.settings.card, duplex, jobs, title: `${e.name} · cartas demo · A4 tiro y retiro`, label: () => `${e.code} · CARTAS DEMO (MARKETING)` });
    download(bytes, `${e.code}_DEMO_A4_tiro-retiro_${jobs.length}-cartas.pdf`, 'application/pdf');
  }

  async function demoImages() {
    const jobs = await demoJobs();
    const e = S.settings.edition;
    const st = S.settings.card;
    const bleed = Boolean(ui.imgBleed);
    const enc = new TextEncoder();
    const q = (x) => `"${String(x).replace(/"/g, '""')}"`;
    const files = [];
    const csv = [['archivo', 'carta', 'variante', 'numero', 'codigo'].join(',')];
    const backs = new Set();
    const put = async (name, side, ctx) => files.push({ name, data: new Uint8Array(await (await P.renderSide({ base: B, setup: st, side, card: ctx, dpi: dpiFor(side), bleed })).arrayBuffer()) });
    for (const j of jobs) {
      const v = j.variant;
      const file = `${e.code}_DEMO_${v.abbr}_${slug(j.demo.name || 'carta')}_${P.pad(j.demo.n, v.total)}-${v.total}`;
      await put(`${file}.png`, j.design.sides.front, j.card);
      const back = j.design.sides.back;
      if (back && back.fields.length) await put(`${file}_reverso.png`, back, j.card);
      else if (back && back.file && !backs.has(j.design.id)) {
        backs.add(j.design.id);
        await put(`reverso${backs.size > 1 ? `_${slug(j.design.name)}` : ''}.png`, back, j.card);
      }
      csv.push([`${file}.png`, j.demo.name, v.name, `${P.pad(j.demo.n, v.total)}/${v.total}`, j.card.code].map(q).join(','));
    }
    files.push({ name: 'lista.csv', data: enc.encode(`\ufeff${csv.join('\n')}\n`) });
    download(zip(files), `${e.code}_DEMO_imagenes${bleed ? '_con-sangrado' : ''}.zip`, 'application/zip');
  }

  async function printVariant(v, onlyCard, boxes) {
    const duplex = await duplexNow(boxes);
    const cs = cardsOf(v.id).filter((c) => !onlyCard || c.id === onlyCard);
    const { codes } = await api('codes', { variantId: v.id, purpose: onlyCard ? 'preview' : 'print' });
    const byId = Object.fromEntries(codes.map((c) => [c.id, c.code]));
    const jobs = cs.map((c) => ({ card: ctxFor(c, byId[c.id]), design: designFor(c) })).filter((j) => j.design);
    if (!jobs.length) throw new Error('No hay cartas con diseño para imprimir.');
    const e = S.settings.edition;
    const name = onlyCard ? `${e.code}_${v.abbr}_${P.pad(cs[0].n, v.total)}-${v.total}_${slug(cs[0].name || 'carta')}.pdf` : `${e.code}_${v.abbr}_${slug(v.name)}_tiro-retiro.pdf`;
    const bytes = await P.buildPrint({
      base: B,
      setup: S.settings.card,
      duplex,
      jobs,
      title: `${e.name} · ${v.name}`,
      onProgress: (p) => {
        ui.busy = `Generando ${name}… ${Math.round(p * 100)}%`;
        const n = $('.note[style*="color:#fff"]');
        if (n) n.textContent = ui.busy;
      }
    });
    download(bytes, name, 'application/pdf');
    if (!onlyCard) {
      const s = await api('state');
      S = s;
    }
    ui.busy = '';
  }

  /** A4 landscape sheets, 8 cards each (tiro y retiro), for one variant or all of them. */
  async function printA4(list, boxes) {
    const duplex = await duplexNow(boxes);
    const all = list.length > 1;
    const byId = {};
    for (const v of list) {
      const { codes } = await api('codes', { variantId: v.id, purpose: 'print' });
      codes.forEach((c) => (byId[c.id] = c.code));
    }
    const jobs = list.flatMap((v) => cardsOf(v.id).map((c) => ({ card: ctxFor(c, byId[c.id]), design: designFor(c), variant: v }))).filter((j) => j.design && /^[2-9A-Z]{4}-/.test(j.card.code));
    if (!jobs.length) throw new Error('No hay cartas con diseño para imprimir.');
    const e = S.settings.edition;
    const name = all ? `${e.code}_A4_tiro-retiro_${jobs.length}-cartas.pdf` : `${e.code}_${list[0].abbr}_${slug(list[0].name)}_A4_tiro-retiro.pdf`;
    const bytes = await P.buildSheets({
      base: B,
      setup: S.settings.card,
      duplex,
      jobs,
      title: `${e.name} · ${all ? 'todas las variantes' : list[0].name} · A4 tiro y retiro`,
      label: (slot) => `${e.code} · ${[...new Set(slot.map((j) => j.variant.name.toUpperCase()))].join(' + ')}`,
      onProgress: (p) => {
        ui.busy = `Generando ${name}… ${Math.round(p * 100)}%`;
        const n = $('.note[style*="color:#fff"]');
        if (n) n.textContent = ui.busy;
      }
    });
    download(bytes, name, 'application/pdf');
    S = await api('state');
    ui.busy = '';
  }

  function csvFor(v) {
    const cs = cardsOf(v.id);
    const lines = [['numero', 'variante', 'abreviatura', 'nombre', 'ultimos4', 'paginas_pdf', 'ubicacion'].join(',')];
    const hasBack = (c) => {
      const d = designFor(c);
      return d && (d.sides.back.file || d.sides.back.fields.length);
    };
    let page = 1;
    for (const c of cs) {
      const pages = hasBack(c) ? `${page}-${page + 1}` : `${page}`;
      page += hasBack(c) ? 2 : 1;
      lines.push([`${P.pad(c.n, v.total)}/${v.total}`, v.name, v.abbr, c.name, c.last4, pages, c.location].map((x) => `"${String(x).replace(/"/g, '""')}"`).join(','));
    }
    return `﻿${lines.join('\n')}\n`;
  }

  // ---------- images: one PNG per card, in a ZIP (stored, no compression: PNG is already compressed) ----------
  const CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let j = 0; j < 8; j += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i += 1) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function zip(files) {
    const enc = new TextEncoder();
    const d = new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const parts = [];
    const central = [];
    let off = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const crc = crc32(f.data);
      const size = f.data.length;
      const h = new DataView(new ArrayBuffer(30));
      [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, time, 2], [12, date, 2], [14, crc, 4], [18, size, 4], [22, size, 4], [26, name.length, 2], [28, 0, 2]].forEach(([o, v, n]) => (n === 4 ? h.setUint32(o, v, true) : h.setUint16(o, v, true)));
      parts.push(h.buffer, name, f.data);
      const c = new DataView(new ArrayBuffer(46));
      [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, time, 2], [14, date, 2], [16, crc, 4], [20, size, 4], [24, size, 4], [28, name.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, off, 4]].forEach(([o, v, n]) => (n === 4 ? c.setUint32(o, v, true) : c.setUint16(o, v, true)));
      central.push(c.buffer, name);
      off += 30 + name.length + size;
    }
    const csize = central.reduce((a, b) => a + b.byteLength, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, files.length, true);
    e.setUint16(10, files.length, true);
    e.setUint32(12, csize, true);
    e.setUint32(16, off, true);
    return new Blob([...parts, ...central, e.buffer], { type: 'application/zip' });
  }
  /** Picture resolution: the art's own (no upscaling), between 300 and 600 dpi. */
  function dpiFor(side) {
    if (!side.px || !side.px.w) return 450;
    const own = artDpi(side);
    return Math.round(Math.min(600, Math.max(300, own)));
  }
  async function imagesZip(list) {
    const all = list.length > 1;
    const bleed = Boolean(ui.imgBleed);
    const e = S.settings.edition;
    const st = S.settings.card;
    const { codes } = all ? await api('codes-all', { purpose: 'images' }) : await api('codes', { variantId: list[0].id, purpose: 'images' });
    const byId = Object.fromEntries(codes.map((r) => [r.id, r.code]));
    const cards = list.flatMap((v) => cardsOf(v.id)).filter((c) => designFor(c) && byId[c.id]);
    if (!cards.length) throw new Error('No hay cartas con diseño.');
    const enc = new TextEncoder();
    const q = (x) => `"${String(x).replace(/"/g, '""')}"`;
    const files = [];
    const csv = [['archivo', 'carta', 'variante', 'numero', 'codigo'].join(',')];
    const backs = new Set();
    const put = async (name, side, ctx) => files.push({ name, data: new Uint8Array(await (await P.renderSide({ base: B, setup: st, side, card: ctx, dpi: dpiFor(side), bleed })).arrayBuffer()) });
    let i = 0;
    for (const c of cards) {
      const v = S.variants[c.variantId];
      const d = designFor(c);
      const ctx = ctxFor(c, byId[c.id]);
      const folder = all ? `${v.abbr}_${slug(v.name)}/` : '';
      const file = `${folder}${e.code}_${v.abbr}_${slug(c.name || 'carta')}_${P.pad(c.n, v.total)}-${v.total}`;
      await put(`${file}.png`, d.sides.front, ctx);
      const back = d.sides.back;
      if (back && back.fields.length) await put(`${file}_reverso.png`, back, ctx);
      else if (back && back.file && !backs.has(d.id)) {
        backs.add(d.id);
        await put(`reverso${backs.size > 1 ? `_${slug(d.name)}` : ''}.png`, back, ctx);
      }
      csv.push([`${file}.png`, c.name, v.name, `${P.pad(c.n, v.total)}/${v.total}`, ctx.code].map(q).join(','));
      i += 1;
      ui.busy = `Generando imágenes… ${i} de ${cards.length}`;
      const n = $('.note[style*="color:#fff"]');
      if (n) n.textContent = ui.busy;
    }
    files.push({ name: 'lista.csv', data: enc.encode(`\ufeff${csv.join('\n')}\n`) });
    const name = all ? `${e.code}_imagenes_${cards.length}-cartas${bleed ? '_sangrado' : ''}.zip` : `${e.code}_${list[0].abbr}_${slug(list[0].name)}_imagenes${bleed ? '_sangrado' : ''}.zip`;
    download(zip(files), name, 'application/zip');
    S = await api('state');
    ui.busy = '';
  }

  // ---------- events ----------
  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const a = t.dataset.act;
    const id = t.dataset.id;
    switch (a) {
      case 'tab':
        if (ui.tab === 'disenos' && ui.dirty && !window.confirm('Hay cambios sin guardar en el diseño. ¿Salir igual?')) return;
        if (ui.tab === 'disenos' && ui.dirty) {
          ui.d = null;
          ui.dirty = false;
        }
        ui.tab = t.dataset.k;
        ui.confirm = null;
        if (ui.tab === 'imprenta') ui.pre = {};
        return render();
      case 'camp':
        ui.confirm = t.dataset.s;
        return render();
      case 'site': {
        const on = t.dataset.c === '1';
        if (on === (S.settings.certificate !== false)) return;
        return act(() => api('settings', { certificate: on }), on ? 'Listo: chacalde.com muestra el selector con el certificado.' : 'Listo: chacalde.com abre directo el canje; el certificado quedó oculto.');
      }
      case 'camp-no':
        ui.confirm = null;
        return render();
      case 'camp-yes': {
        const s = ui.confirm;
        ui.confirm = null;
        return act(() => api('campaign', { state: s }), s === 'on' ? 'Campaña encendida.' : s === 'off' ? 'Campaña apagada.' : 'Campaña cerrada.');
      }
      case 'prize-del':
        return act(() => api('prize', { variantId: t.dataset.v || ui.variantId, name: t.dataset.k, file: null }), 'Imagen quitada.');
      case 'tg-token':
        return act(async () => {
          S = await api('telegram-token', { token: $('#tg-token').value });
        }, 'Token guardado. Ahora conecta tu Telegram.');
      case 'tg-link':
        return act(async () => {
          S = await api('telegram-link', {});
        }, 'Telegram conectado. Te llegó un mensaje de confirmación.');
      case 'tg-test':
        return act(() => api('telegram-test', {}), 'Mensaje de prueba enviado a tu Telegram.');
      case 'tg-clear':
        if (!window.confirm('¿Quitar el bot de Telegram? Dejan de llegar los avisos.')) return;
        return act(async () => {
          S = await api('telegram-clear', {});
        }, 'Telegram desconectado.');
      case 'mj-save':
        return act(async () => {
          S = await api('mailjet', { key: $('#mj-key').value, secret: $('#mj-secret').value, from: $('#mj-from').value, fromName: $('#mj-name').value, testTo: $('#mj-to').value.trim() || undefined });
        }, 'Mailjet conectado.');
      case 'mj-test': {
        const to = $('#mj-test').value.trim();
        if (!to) return toast('Escribe a qué correo enviar la prueba.', true);
        return act(() => api('mailjet', { from: S.notify.mail.from, fromName: S.notify.mail.fromName, testTo: to }), `Correo de prueba enviado a ${to}.`);
      }
      case 'mj-clear':
        if (!window.confirm('¿Desconectar Mailjet? La página deja de verificar correos y de enviar avisos.')) return;
        return act(async () => {
          S = await api('mailjet-clear', {});
        }, 'Mailjet desconectado.');
      case 'test-copy':
        return navigator.clipboard.writeText(S.test.code).then(
          () => toast('Código de prueba copiado.'),
          () => toast('No se pudo copiar: selecciónalo y cópialo a mano.', true)
        );
      case 'test-pub':
        return act(() => api('test', { public: t.checked }), t.checked ? 'El código de prueba también funciona en la página pública.' : 'El código de prueba ahora solo funciona en la vista previa.');
      case 'test-rotate':
        if (!window.confirm('¿Cambiar el código de prueba? El actual deja de servir.')) return;
        return act(() => api('test', { rotate: true }), 'Código de prueba nuevo.');
      case 'save-settings':
        return act(
          () =>
            api('settings', {
              edition: { code: $('#e-code').value, name: $('#e-name').value, expires: $('#e-exp').value },
              card: { trimW: $('#c-w').value, trimH: $('#c-h').value, bleed: $('#c-b').value, safe: $('#c-s').value, marks: $('#c-m').checked },
              defaultDesign: $('#c-dd').value || null,
              photoCheck: $('#c-pc').checked,
              pickup: { place: $('#p-place').value, hours: $('#p-hours').value, from: $('#p-from').value, note: $('#p-note').value }
            }),
          'Ajustes guardados.'
        );
      case 'pick-v':
        ui.variantId = id;
        ui.vform = null;
        ui.edits = {};
        ui.paste = false;
        return render();
      case 'new-v':
        ui.vform = { name: '', abbr: '', color: '#c9c9c9', effect: 'holo', total: 10, names: [], protector: PROTECTORS[0], finish: '', designId: '' };
        return render();
      case 'edit-v':
        ui.vform = { ...S.variants[ui.variantId] };
        return render();
      case 'cancel-v':
        ui.vform = null;
        return render();
      case 'save-v': {
        const f = ui.vform;
        const data = { ...f, name: $('#v-name').value, abbr: $('#v-abbr').value, color: $('#v-color').value, effect: $('#v-effect').value, total: $('#v-total').value, names: $('#v-names').value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean), finish: $('#v-finish').value, protector: $('#v-prot').value, designId: $('#v-design').value };
        return act(async () => {
          try {
            const r = await api('variant', data);
            ui.variantId = r.saved;
            ui.vform = null;
            ui.codes = {};
          } catch (err) {
            if (/Confirma/.test(err.message)) {
              ui.vform = { ...data, confirmShrink: true };
            }
            throw err;
          }
        }, 'Variante guardada.');
      }
      case 'del-v':
        if (!window.confirm('¿Borrar esta variante y todas sus cartas sin canjear?')) return;
        return act(async () => {
          await api('variant-delete', { id: ui.vform.id });
          ui.vform = null;
          ui.variantId = null;
        }, 'Variante borrada.');
      case 'show-codes':
        if (ui.codes[ui.variantId]) {
          delete ui.codes[ui.variantId];
          return render();
        }
        return act(() => loadCodes(ui.variantId));
      case 'paste':
        ui.paste = !ui.paste;
        return render();
      case 'paste-apply': {
        const names = $('#paste-box').value.split(/\r?\n/).map((s) => s.trim());
        while (names.length && !names[names.length - 1]) names.pop();
        cardsOf(ui.variantId).forEach((c, i) => {
          if (i < names.length) ui.edits[c.id] = { ...(ui.edits[c.id] || {}), name: names[i] };
        });
        ui.paste = false;
        render();
        return toast(`${Math.min(names.length, cardsOf(ui.variantId).length)} nombres puestos. Revisa y dale a Guardar cambios.`);
      }
      case 'save-cards':
        return act(async () => {
          await api('cards', { cards: Object.entries(ui.edits).map(([cid, e]) => ({ id: cid, ...e })) });
          ui.edits = {};
        }, 'Cartas guardadas.');
      case 'pdf-card': {
        const c = S.cards.find((x) => x.id === id);
        return act(() => printVariant(S.variants[c.variantId], id), 'PDF listo.');
      }
      case 'pick-d':
        if (ui.dirty && !window.confirm('Hay cambios sin guardar en el diseño. ¿Cambiar igual?')) return;
        ui.designId = id;
        ui.d = clone(S.designs[id]);
        ui.dirty = false;
        ui.field = null;
        return render();
      case 'new-d':
        if (ui.dirty && !window.confirm('Hay cambios sin guardar en el diseño. ¿Crear otro igual?')) return;
        return act(async () => {
          const r = await api('design', { name: `Diseño ${designs().length + 1}`, sides: { front: { fields: [] }, back: { fields: [] } } });
          ui.designId = r.saved;
          ui.d = clone(S.designs[r.saved]);
          ui.dirty = false;
          ui.field = null;
          ui.side = 'front';
        }, 'Diseño creado. Sube el arte del frente.');
      case 'save-d':
        ui.d.name = $('#d-name').value;
        return act(async () => {
          const r = await api('design', ui.d);
          ui.designId = r.saved;
          ui.d = clone(S.designs[r.saved]);
          ui.dirty = false;
          ui.pre = {};
        }, 'Diseño guardado.');
      case 'del-d':
        if (!window.confirm('¿Borrar este diseño?')) return;
        return act(async () => {
          await api('design-delete', { id: ui.d.id });
          ui.d = null;
          ui.designId = null;
          ui.dirty = false;
        }, 'Diseño borrado.');
      case 'default-d':
        return act(() => api('settings', { defaultDesign: ui.d.id }), 'Diseño por defecto actualizado.');
      case 'side':
        ui.side = t.dataset.s;
        ui.field = null;
        return render();
      case 'clear-art': {
        const s = ui.d.sides[ui.side];
        s.file = null;
        s.preview = null;
        s.px = null;
        s.fit = null;
        ui.dirty = true;
        return render();
      }
      case 'fit': {
        const s = ui.d.sides[ui.side];
        if (!s.px || !s.px.w) return;
        const st = setup();
        const f = { scale: 1, x: 0, y: 0, bg: '#ffffff', ...(s.fit || {}) };
        const cover = Math.max(bleedW() / s.px.w, bleedH() / s.px.h);
        const inside = (w, h) => Math.min(w / s.px.w, h / s.px.h) / cover;
        const next = { ...f, x: 0, y: 0 };
        if (t.dataset.p === 'cover') next.scale = 1;
        if (t.dataset.p === 'trim') next.scale = inside(st.trimW, st.trimH);
        if (t.dataset.p === 'safe') next.scale = inside(st.trimW - 2 * st.safe, st.trimH - 2 * st.safe);
        setFit(next);
        return render();
      }
      case 'add-f':
        addField(t.dataset.k);
        return render();
      case 'pick-f':
        ui.field = id;
        return render();
      case 'del-f': {
        const s = ui.d.sides[ui.side];
        s.fields = s.fields.filter((f) => f.id !== ui.field);
        ui.field = null;
        ui.dirty = true;
        return render();
      }
      case 'cfilter':
        ui.claimFilter = t.dataset.k;
        return render();
      case 'claim': {
        const action = t.dataset.a;
        let note = '';
        if (action === 'reject') {
          note = window.prompt('Motivo del rechazo (el código vuelve a quedar disponible):', '');
          if (note === null) return;
        }
        return act(() => api('claim', { id, action, note }), { approve: 'Canje aprobado.', prepare: 'Marcado como preparado.', deliver: 'Marcado como entregado.', reject: 'Canje rechazado; el código quedó libre.' }[action]);
      }
      case 'slip': {
        const c = S.claims.find((x) => x.id === id);
        const card = cardById(c.cardId) || {};
        const v = S.variants[card.variantId] || {};
        return act(async () => {
          const bytes = await P.buildSlip({ base: B, claim: c, card, variant: v, edition: S.settings.edition, url: `${location.origin}${B}#entrega=${c.id}` });
          download(bytes, `comprobante-${c.no}.pdf`, 'application/pdf');
        }, 'Comprobante listo.');
      }
      case 'check':
        preflight(S.variants[id]);
        return render();
      case 'csv': {
        const v = S.variants[id];
        return download(csvFor(v), `${S.settings.edition.code}_${v.abbr}_${slug(v.name)}_listado.csv`, 'text/csv');
      }
      case 'print': {
        const v = S.variants[id];
        const boxes = duplexBoxes();
        ui.busy = `Generando PDF de ${v.name}…`;
        render();
        return act(() => printVariant(v, undefined, boxes), 'PDF de imprenta listo.');
      }
      case 'gen-keys': {
        const k = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
        ui.genKeys = ['DATA_KEY', 'MP_CODE_KEY', 'MP_CODE_PEPPER', 'MP_USER_KEY'].map((n) => `${n}=${k()}`).join('\n');
        return render();
      }
      case 'codes-regen': {
        const typed = window.prompt('Esto cambia TODOS los códigos y anula los archivos descargados antes. Escribe REGENERAR para confirmar:', '');
        if (typed !== 'REGENERAR') return;
        return act(() => api('codes-regen', { force: true, confirm: 'REGENERAR' }), 'Códigos regenerados. Borra los PDF, imágenes y listas que descargaste antes.');
      }
      case 'demo-create': {
        const [variantId, name] = String(($('#demo-pick') || {}).value || '').split('|');
        return act(() => api('demo-create', { variantId, name, n: ($('#demo-n') || {}).value || 0 }), 'Carta demo creada.');
      }
      case 'demo-set': {
        const a2 = t.dataset.a;
        const d = (S.demos || []).find((x) => x.id === id) || {};
        if (a2 === 'delete' && !window.confirm(`¿Borrar la carta demo ${d.name}? Su código deja de existir para siempre.`)) return;
        if (a2 === 'reset' && !window.confirm(`¿Reiniciar ${d.name}? El código vuelve a servir para un canje. Hazlo solo si ese código no ha salido en ningún video.`)) return;
        return act(() => api('demo-set', { id, action: a2 }), { off: 'Código desactivado: ya no funciona en la página.', on: 'Código activado de nuevo.', reset: 'Carta demo sin usar otra vez.', delete: 'Carta demo borrada.' }[a2]);
      }
      case 'demo-a4': {
        const boxes = duplexBoxes();
        ui.busy = 'Generando pliego A4 de las cartas demo…';
        render();
        return act(() => demoA4(boxes).finally(() => (ui.busy = '')), 'Pliego A4 demo listo (tiro y retiro).');
      }
      case 'demo-images':
        ui.imgBleed = Boolean(($('#img-bleed') || {}).checked);
        ui.busy = 'Generando imágenes de las cartas demo…';
        render();
        return act(() => demoImages().finally(() => (ui.busy = '')), 'Imágenes demo listas.');
      case 'duplex-save': {
        const v = (id) => String(($(id) || {}).value || '0').replace(',', '.');
        return act(() => api('settings', { duplex: { x: v('#dx'), y: v('#dy') } }), 'Ajuste del reverso guardado. Los próximos PDF de impresión salen con él.');
      }
      case 'regtest': {
        const boxes = duplexBoxes();
        return act(async () => {
          const d = await duplexNow(boxes);
          const bytes = await P.buildRegTest({ base: B, duplex: d });
          download(bytes, `${S.settings.edition.code}_prueba-registro_X${d.x}_Y${d.y}.pdf`, 'application/pdf');
        }, 'Prueba de registro lista.');
      }
      case 'a4':
      case 'a4-all': {
        const list = a === 'a4' ? [S.variants[id]] : variants();
        const boxes = duplexBoxes();
        ui.busy = 'Generando pliegos A4…';
        render();
        return act(() => printA4(list, boxes).finally(() => (ui.busy = '')), 'Pliegos A4 listos (tiro y retiro).');
      }
      case 'images':
      case 'images-all': {
        const list = a === 'images' ? [S.variants[id]] : variants();
        ui.imgBleed = Boolean(($('#img-bleed') || {}).checked);
        ui.busy = 'Generando imágenes…';
        render();
        return act(
          () => imagesZip(list).finally(() => (ui.busy = '')),
          'Imágenes listas. Guárdalas en un lugar seguro: cada una trae su código.'
        );
      }
      case 'codes-all':
        return act(async () => {
          const { codes } = await api('codes-all', {});
          const head = ['n', 'carta', 'variante', 'abreviatura', 'numero', 'codigo', 'enlace_qr', 'estado'];
          const lines = [head.join(',')];
          codes.forEach((r, i) => {
            const row = [i + 1, r.name, r.variant, r.abbr, `${P.pad(r.n, r.total)}/${r.total}`, r.code, `${location.origin}/canje#${r.code}`, r.status === 'available' ? 'sin canjear' : r.status];
            lines.push(row.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(','));
          });
          download(`\ufeff${lines.join('\n')}\n`, `${S.settings.edition.code}_lista-de-codigos_${codes.length}.csv`, 'text/csv');
          S = await api('state');
        }, 'Lista descargada. Guárdala en un lugar seguro: con esos códigos se canjean los premios.');
      case 'spec':
        return act(async () => {
          const rows = variants().map((v) => ({ ...v, file: `${S.settings.edition.code}_${v.abbr}_${slug(v.name)}_tiro-retiro.pdf` }));
          const bytes = await P.buildSpec({ base: B, setup: S.settings.card, edition: S.settings.edition, rows, files: rows.map((r) => r.file), generated: new Date().toLocaleDateString('es-PA') });
          download(bytes, `${S.settings.edition.code}_ficha-tecnica.pdf`, 'application/pdf');
        }, 'Ficha técnica lista.');
      default:
    }
  });

  root.addEventListener('input', (e) => {
    const el = e.target;
    if (el.dataset.edit) {
      ui.edits[el.dataset.id] = { ...(ui.edits[el.dataset.id] || {}), [el.dataset.edit]: el.value };
      const b = $('[data-act="save-cards"]');
      if (b) {
        b.disabled = false;
        b.textContent = `Guardar cambios (${Object.keys(ui.edits).length})`;
      }
    }
    if (el.id === 'd-name' && ui.d) {
      ui.d.name = el.value;
      ui.dirty = true;
      markDirty();
    }
  });
  root.addEventListener('change', (e) => {
    const el = e.target;
    if (el.id === 'img-bleed') ui.imgBleed = el.checked;
    if (el.id === 'fit-follow') ui.fitFollow = el.checked;
    if (['fit-s', 'fit-x', 'fit-y', 'fit-bg'].includes(el.id) && ui.d) {
      const v = (i) => $(`#${i}`).value;
      if (v('fit-s') === '' || Number.isNaN(Number(v('fit-s')))) return;
      setFit({ scale: Number(v('fit-s')) / 100, x: Number(v('fit-x')) || 0, y: Number(v('fit-y')) || 0, bg: v('fit-bg') });
      return render();
    }
    if (el.id === 'dx' || el.id === 'dy') {
      const b = duplexBoxes();
      const d = S.settings.duplex || { x: 0, y: 0 };
      if (b && (b.x !== d.x || b.y !== d.y)) return act(() => api('settings', { duplex: b }), `Ajuste del reverso guardado: X ${b.x} mm · Y ${b.y} mm.`);
      return;
    }
    if (el.dataset && el.dataset.prize && el.files && el.files[0]) {
      uploadPrize(S.variants[el.dataset.v || ui.variantId], el.dataset.prize, el.files[0]);
      return;
    }
    if (el.dataset && 'prizeBulk' in el.dataset && el.files && el.files.length) {
      uploadPrizes([...el.files]);
      return;
    }
    if (el.dataset.edit) el.dispatchEvent(new Event('input', { bubbles: true }));
    if (el.id === 'sample') {
      ui.sample = el.value;
      const c = S.cards.find((x) => x.id === el.value);
      return act(() => loadCodes(c.variantId));
    }
    if (el.id === 'art' && el.files[0]) {
      act(() => uploadArt(el.files[0]));
    }
  });
  document.addEventListener('keydown', (e) => {
    if (ui.tab !== 'disenos' || !ui.d || !ui.field) return;
    if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
    const f = ui.d.sides[ui.side].fields.find((x) => x.id === ui.field);
    if (!f) return;
    const step = e.shiftKey ? 2 : 0.5;
    const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!mv) return;
    e.preventDefault();
    f.x += mv[0];
    f.y += mv[1];
    ui.dirty = true;
    if (ui.paint) ui.paint();
    markDirty();
  });
  window.addEventListener('beforeunload', (e) => {
    if (ui.dirty) e.preventDefault();
  });

  // ---------- start ----------
  Promise.all(Object.values(P.CSS_FONTS).map((f) => document.fonts.load(`700 40px ${f}`).catch(() => null)))
    .then(() => api('state'))
    .then(() => {
      if (S.cards[0]) ui.sample = S.cards[0].id;
      const m = location.hash.match(/^#entrega=([a-f0-9]{16})$/);
      if (m && S.claims.some((c) => c.id === m[1])) {
        ui.tab = 'canjes';
        ui.claimFilter = 'all';
        ui.focusClaim = m[1];
      }
      render();
      if (ui.focusClaim) document.getElementById(`claim-${ui.focusClaim}`)?.scrollIntoView({ block: 'center' });
    })
    .catch((e) => {
      root.innerHTML = `<p class="boot">No se pudo cargar: ${esc(e.message)}</p>`;
    });
})();
