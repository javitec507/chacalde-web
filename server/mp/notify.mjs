// Mystery Pack · messages out: Telegram (to the team, when someone claims) and email through Mailjet
// (sign-in codes and claim updates to the person). Keys live in /data/mp/secrets.json (0600, encrypted with
// the data key: DATA_KEY in Coolify), set from the console by the owner; they are never sent back to the browser.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { open, seal } from '../vault.mjs';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const dmy = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || '') ? iso.slice(0, 10).split('-').reverse().join('/') : '');
const pad = (n, t) => String(n).padStart(String(t).length, '0');

/** wa.me number: digits only; an 8-digit Panamanian number gets 507 in front. */
export function waNumber(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length === 8 ? `507${d}` : d;
}

export function createNotify(dir, { log = () => {}, vault = null } = {}) {
  const file = join(dir, 'secrets.json');
  let sec = {};
  let raw = null;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    raw = null;
  }
  if (raw && raw.sealed && vault) {
    // encrypted file: the current key, or the old file key when the data key just moved to Coolify
    for (const k of [vault.key, vault.old].filter(Boolean)) {
      try {
        sec = JSON.parse(open(k, raw.sealed));
        break;
      } catch {
        /* other key */
      }
    }
  } else if (raw && !raw.sealed) sec = raw; // plain file from before: sealed on the next line
  const save = () => {
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(vault ? { sealed: seal(vault.key, JSON.stringify(sec)) } : sec), { mode: 0o600 });
    renameSync(tmp, file);
  };
  if (raw && vault && (!raw.sealed || vault.old)) save();
  // Messages being sent right now are not awaited by the request: a slow Telegram never slows a claim.
  const later = (p, what) => p.catch((e) => console.error(`mp notify (${what}): ${e.message}`));

  // ---------- Telegram ----------
  async function tg(method, payload, form) {
    const t = sec.telegram && sec.telegram.token;
    if (!t) throw new Error('Telegram no está configurado.');
    const r = await fetch(`https://api.telegram.org/bot${t}/${method}`, form ? { method: 'POST', body: form } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}) });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error(j.description || `Telegram respondió ${r.status}`);
    return j.result;
  }

  async function setTelegramToken(token) {
    const t = String(token || '').trim();
    if (!/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(t)) throw new Error('Ese no parece un token de BotFather (números:letras).');
    const prev = sec.telegram;
    sec.telegram = { token: t };
    try {
      const me = await tg('getMe');
      sec.telegram = { token: t, bot: me.username, nonce: randomBytes(6).toString('hex'), chatId: prev && prev.token === t ? prev.chatId : null, who: prev && prev.token === t ? prev.who : null };
      save();
      return me.username;
    } catch (e) {
      sec.telegram = prev;
      throw new Error(`Telegram no aceptó el token: ${e.message}`);
    }
  }

  /** Looks for the "/start <nonce>" the owner sent to the bot and keeps that chat. */
  async function linkTelegram() {
    const t = sec.telegram;
    if (!t || !t.token) throw new Error('Primero guarda el token del bot.');
    const ups = await tg('getUpdates', { allowed_updates: ['message'], limit: 50 });
    const hit = [...ups].reverse().find((u) => u.message && u.message.text && u.message.text.trim() === `/start ${t.nonce}`);
    if (!hit) throw new Error('Todavía no veo tu mensaje. En Telegram toca "Iniciar" (Start) en el chat del bot y vuelve a probar.');
    const m = hit.message;
    t.chatId = m.chat.id;
    t.who = [m.from.first_name, m.from.last_name].filter(Boolean).join(' ') || m.from.username || 'tú';
    save();
    await tg('sendMessage', { chat_id: t.chatId, text: '✅ Listo. Aquí te aviso cada vez que alguien reclame un premio del Mystery Pack.' });
    return t.who;
  }

  function telegramView() {
    const t = sec.telegram;
    return t && t.token ? { configured: true, bot: t.bot, linked: Boolean(t.chatId), who: t.who || null, link: t.chatId ? `https://t.me/${t.bot}` : `https://t.me/${t.bot}?start=${t.nonce}` } : { configured: false };
  }

  function clearTelegram() {
    delete sec.telegram;
    save();
  }

  /** New claim → message to the owner's Telegram, with the card photo and buttons to WhatsApp and the console. */
  function claimToTelegram({ claim, card, variant, origin, consoleBase, photo, test, demo }) {
    const t = sec.telegram;
    if (!t || !t.token || !t.chatId) return;
    const first = String(claim.name || '').split(/\s+/)[0];
    const wa = waNumber(claim.phone);
    const prize = `${card.name || 'Premio'} — ${variant.name || ''} N° ${pad(card.n, variant.total || 1)}/${variant.total || 1}`;
    const text = [
      `${test ? '🧪 <b>PRUEBA</b> · ' : ''}${demo ? '🎬 <b>DEMO</b> (carta de marketing) · ' : ''}🎉 <b>Nuevo canje ${esc(claim.no)}</b>`,
      '',
      `🃏 <b>${esc(prize)}</b>`,
      `👤 ${esc(claim.name)}`,
      `📱 WhatsApp: ${esc(claim.phone)}`,
      `✉️ ${esc(claim.email || '—')}${claim.emailVerified ? ' (verificado)' : ' (sin verificar)'}`,
      `📦 Retiro en persona`,
      `🕒 ${new Date(claim.at || Date.now()).toLocaleString('es-PA', { timeZone: 'America/Panama', dateStyle: 'medium', timeStyle: 'short' })}`
    ].join('\n');
    const hello = `Hola ${first}, te escribimos de Chacalde por tu canje ${claim.no} (${prize}).`;
    const buttons = [[{ text: '💬 Escribir por WhatsApp', url: `https://wa.me/${wa}?text=${encodeURIComponent(hello)}` }]];
    if (!test && claim.id && /^https:\/\//.test(origin)) buttons.push([{ text: '🗂 Abrir en la consola', url: `${origin}${consoleBase}#entrega=${claim.id}` }]);
    const reply_markup = { inline_keyboard: buttons };
    let p;
    if (photo) {
      const form = new FormData();
      form.append('chat_id', String(t.chatId));
      form.append('caption', text);
      form.append('parse_mode', 'HTML');
      form.append('reply_markup', JSON.stringify(reply_markup));
      form.append('photo', new Blob([photo], { type: 'image/jpeg' }), 'tarjeta.jpg');
      p = tg('sendPhoto', null, form);
    } else p = tg('sendMessage', { chat_id: t.chatId, text, parse_mode: 'HTML', reply_markup });
    later(p, 'telegram');
  }

  async function telegramTest() {
    const t = sec.telegram;
    if (!t || !t.chatId) throw new Error('Conecta tu Telegram primero.');
    await tg('sendMessage', { chat_id: t.chatId, text: '🔔 Prueba desde la consola del Mystery Pack. Los avisos de canje llegan aquí.' });
  }

  // ---------- email (Mailjet) ----------
  const mailOn = () => Boolean(sec.mailjet && sec.mailjet.key && sec.mailjet.secret && sec.mailjet.from);
  const devMail = []; // without Mailjet, in the console preview: the last messages, so a test can be finished

  async function sendMail({ to, name, subject, text, html }) {
    if (!mailOn()) {
      devMail.unshift({ at: new Date().toISOString(), to, subject, text });
      devMail.length = Math.min(devMail.length, 20);
      if (process.env.MP_MAIL_LOG) console.log(`mp mail (sin Mailjet) → ${to}: ${subject}\n${text}`);
      return { dev: true };
    }
    const m = sec.mailjet;
    const r = await fetch('https://api.mailjet.com/v3.1/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`${m.key}:${m.secret}`).toString('base64')}` },
      body: JSON.stringify({ Messages: [{ From: { Email: m.from, Name: m.fromName || 'Chacalde' }, To: [{ Email: to, Name: name || to }], Subject: subject, TextPart: text, HTMLPart: html }] })
    });
    const j = await r.json().catch(() => ({}));
    const st = j.Messages && j.Messages[0] && j.Messages[0].Status;
    if (!r.ok || st !== 'success') {
      const why = (j.Messages && j.Messages[0] && j.Messages[0].Errors && j.Messages[0].Errors[0] && j.Messages[0].Errors[0].ErrorMessage) || j.ErrorMessage || `Mailjet respondió ${r.status}`;
      throw new Error(why);
    }
    return { ok: true };
  }

  async function setMailjet({ key, secret, from, fromName, testTo }) {
    const m = { key: String(key || '').trim(), secret: String(secret || '').trim(), from: String(from || '').trim(), fromName: String(fromName || 'Chacalde').trim().slice(0, 60) };
    if (!m.key && sec.mailjet) m.key = sec.mailjet.key;
    if (!m.secret && sec.mailjet) m.secret = sec.mailjet.secret;
    if (!/^[a-f0-9]{32}$/i.test(m.key) || !/^[a-f0-9]{32}$/i.test(m.secret)) throw new Error('La API Key y la Secret Key de Mailjet son de 32 letras y números.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m.from)) throw new Error('Escribe el correo remitente (el que validaste en Mailjet).');
    const prev = sec.mailjet;
    sec.mailjet = m;
    try {
      if (testTo) await sendMail({ to: testTo, subject: 'Prueba · Mystery Pack Chacalde', text: 'Si te llegó este correo, Mailjet quedó conectado.', html: wrap('Correo de prueba', '<p>Si te llegó este correo, Mailjet quedó conectado.</p>') });
      save();
    } catch (e) {
      sec.mailjet = prev;
      throw new Error(`Mailjet no lo envió: ${e.message}`);
    }
  }

  function mailView() {
    return mailOn() ? { configured: true, from: sec.mailjet.from, fromName: sec.mailjet.fromName, key: `${sec.mailjet.key.slice(0, 4)}…` } : { configured: false };
  }

  function clearMailjet() {
    delete sec.mailjet;
    save();
  }

  function wrap(title, body, cta) {
    return `<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:#0a1a33"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:24px 12px"><tr><td align="center"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:14px;overflow:hidden"><tr><td style="background:#02234e;padding:18px 24px;color:#ffffff;font-weight:bold;letter-spacing:.08em;font-size:13px">CHACALDE · MYSTERY PACK</td></tr><tr><td style="padding:26px 24px 8px"><h1 style="margin:0 0 14px;font-size:22px;line-height:1.2;color:#02234e">${esc(title)}</h1>${body}</td></tr>${cta ? `<tr><td style="padding:8px 24px 26px"><a href="${esc(cta.url)}" style="display:inline-block;background:#02234e;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 18px;border-radius:8px">${esc(cta.text)}</a></td></tr>` : '<tr><td style="padding:0 0 18px"></td></tr>'}<tr><td style="padding:14px 24px;background:#f4f5f7;color:#6b7280;font-size:12px">Recibes este correo porque canjeaste una Redemption Card en chacalde.com.</td></tr></table></td></tr></table></body></html>`;
  }

  function pickupLines(pickup) {
    const p = pickup || {};
    const t = (x) => String(x || '').trim().replace(/\.$/, '');
    return [p.from ? `Disponible para retirar desde el ${dmy(p.from)}.` : '', p.place ? `Lugar: ${t(p.place)}.` : '', p.hours ? `Horario: ${t(p.hours)}.` : '', p.note ? `${t(p.note)}.` : ''].filter(Boolean);
  }

  /** Sign-in code. Awaited: if it cannot be sent, the page has to say so. */
  function otpMail(to, code) {
    return (
      sendMail({
        to,
        subject: `${code} es tu código de Chacalde`,
        text: `Tu código para entrar es ${code}. Vence en 10 minutos. Si no lo pediste, ignora este correo.`,
        html: wrap('Tu código', `<p style="margin:0 0 12px">Escríbelo en la página para seguir con tu canje:</p><p style="margin:0 0 16px;font-size:34px;letter-spacing:.3em;font-weight:bold;color:#02234e">${esc(code)}</p><p style="margin:0;color:#6b7280;font-size:13px">Vence en 10 minutos. Si no lo pediste, ignora este correo.</p>`)
      })
    );
  }

  const STATUS_MAIL = {
    pending: ['Recibimos tu canje', 'Ya lo registramos. Lo revisamos y te avisamos por aquí y por WhatsApp.'],
    approved: ['Tu canje fue aprobado', 'Ya estamos preparando tu premio. Te avisamos cuando esté listo para retirar.'],
    prepared: ['Tu premio está listo para retirar', 'Ya puedes pasar a buscarlo. Lleva tu Redemption Card y tu número de canje.'],
    delivered: ['Entregado', '¡Gracias por participar! Disfruta tu premio.'],
    rejected: ['No pudimos aprobar tu canje', 'Escríbenos por WhatsApp para revisarlo contigo.']
  };

  function statusMail({ claim, card, variant, pickup, origin }) {
    if (!claim.email || !STATUS_MAIL[claim.status]) return;
    const [title, line] = STATUS_MAIL[claim.status];
    const prize = `${card.name || 'Premio'} · ${variant.name || ''} N° ${pad(card.n, variant.total || 1)}/${variant.total || 1}`;
    const extra = ['pending', 'approved', 'prepared'].includes(claim.status) ? pickupLines(pickup) : [];
    const note = claim.status === 'rejected' ? (claim.history[claim.history.length - 1].what.split(': ')[1] || '') : '';
    const html = `<p style="margin:0 0 12px">${esc(line)}</p><table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 14px;font-size:14px"><tr><td style="color:#6b7280;padding:2px 12px 2px 0">Canje</td><td style="font-weight:bold">${esc(claim.no)}</td></tr><tr><td style="color:#6b7280;padding:2px 12px 2px 0">Premio</td><td style="font-weight:bold">${esc(prize)}</td></tr></table>${note ? `<p style="margin:0 0 12px">Motivo: ${esc(note)}</p>` : ''}${extra.map((l) => `<p style="margin:0 0 6px;font-size:14px">${esc(l)}</p>`).join('')}`;
    const text = [line, `Canje: ${claim.no}`, `Premio: ${prize}`, note ? `Motivo: ${note}` : '', ...extra, origin ? `Mira el estado en ${origin}/canje#mis-canjes` : ''].filter(Boolean).join('\n');
    later(sendMail({ to: claim.email, name: claim.name, subject: `${title} · ${claim.no}`, text, html: wrap(title, html, origin ? { text: 'Ver mi canje', url: `${origin}/canje#mis-canjes` } : null) }), 'status');
  }

  return { setTelegramToken, linkTelegram, telegramView, clearTelegram, claimToTelegram, telegramTest, setMailjet, mailView, clearMailjet, mailOn, otpMail, statusMail, devMail };
}
