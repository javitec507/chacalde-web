// Mystery Pack · canje: one screen per step, each fits the screen (no scrolling), button at the bottom.
// code (typed or scanned) → reveal → datos → verificar (email code) → foto → confirmar → done.
// Plus "Mis canjes": sign in with the email and follow the claim (approved, ready for pickup, delivered).
// Phone: one column. Desktop: card left, step right.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import BlurText from '../components/reactbits/BlurText.jsx';
import DecryptedText from '../components/reactbits/DecryptedText.jsx';
import Holo from './Holo.jsx';
import PackLoader from './PackLoader.jsx';
import Reveal, { Burst } from './Reveal.jsx';
import Sample from './Sample.jsx';
import Scanner from './Scanner.jsx';
import { loadImg, num, post, renderCard, shareOrDownload, shrinkPhoto } from './lib.js';
import { buzz, isMuted, onMute, setMuted, sfx } from './sound.js';

const EMPTY_FORM = { name: '', phone: '', email: '', consent: false };
const EASE = [0.22, 1, 0.36, 1];
const PHONE_OK = (p) => String(p || '').replace(/\D/g, '').length >= 7;
const EMAIL_OK = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const dmy = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || '') ? iso.slice(0, 10).split('-').reverse().join('/') : '');
// What people type, shaped like the printed code: XXXX-XXXX-XXXX (letters and numbers only).
const shape = (v) =>
  String(v || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .slice(0, 12)
    .replace(/(.{4})(?=.)/g, '$1-');
const fade = (i = 0) => ({ initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { delay: 0.1 + i * 0.07, duration: 0.4, ease: EASE } });

function readHash() {
  try {
    return decodeURIComponent(location.hash.slice(1));
  } catch {
    return '';
  }
}

const flow = (S) => ['code', 'reveal', 'datos', ...(S.mail ? ['verificar'] : []), ...(S.photoCheck ? ['fotos'] : []), 'confirmar', 'done'];
const FORM = ['datos', 'verificar', 'fotos', 'confirmar'];

const STATUS = {
  pending: ['Recibido', 'Lo estamos revisando.'],
  approved: ['Aprobado', 'Tu premio se está preparando.'],
  prepared: ['Listo para retirar', 'Ya puedes pasar a buscarlo.'],
  delivered: ['Entregado', '¡Disfrútalo!'],
  rejected: ['No aprobado', 'Escríbenos por WhatsApp para revisarlo.']
};
const ORDER = ['pending', 'approved', 'prepared', 'delivered'];

/** Pickup info as short lines (place, hours, from when). */
function pickupLines(p) {
  if (!p) return [];
  const t = (x) => String(x || '').trim().replace(/\.$/, '');
  return [p.from ? `Listo para retirar desde el ${dmy(p.from)}` : '', t(p.place), t(p.hours), t(p.note)].filter(Boolean);
}

/** One screen: visual (card) + body + the button at the bottom. Phone: stacked. Desktop: side by side. */
function Step({ visual, mobileVisual = true, children, actions, className = '' }) {
  const kind = `${visual && mobileVisual ? 'step--v' : 'step--nv'}${visual ? ' step--dv' : ''}`;
  return (
    <div className={`step ${kind} ${className}`}>
      {visual ? <div className={`step-visual${mobileVisual ? '' : ' desk'}`}>{visual}</div> : null}
      <div className="step-main">
        <div className="step-body">{children}</div>
        {actions ? <div className="step-actions">{actions}</div> : null}
      </div>
    </div>
  );
}

function PrizeChip({ S }) {
  return (
    <div className="chip">
      <img src={S.img} alt="" />
      <span>
        <b>{S.card.name}</b>
        <small>
          {S.card.variant} · N° {num(S.card)}
        </small>
      </span>
    </div>
  );
}

function FormHead({ S, title, onBack }) {
  const steps = FORM.filter((k) => flow(S).includes(k));
  const i = steps.indexOf(S.step) + 1;
  return (
    <>
      <div className="formhead">
        <button type="button" className="back" onClick={onBack}>
          ← Atrás
        </button>
        <span className="lbl">
          Paso {i} de {steps.length}
        </span>
      </div>
      <PrizeChip S={S} />
      <BlurText key={title} tag="h2" className="display h2" text={title} animateBy="words" trigger="load" delay={70} />
    </>
  );
}

function CamIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </svg>
  );
}

function SoundToggle() {
  const [off, setOff] = useState(isMuted);
  useEffect(() => onMute(setOff), []);
  return (
    <button type="button" className="mute" onClick={() => setMuted(!off)} aria-label={off ? 'Activar sonido' : 'Silenciar'} aria-pressed={off}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 9h4l5-4v14l-5-4H4z" />
        {off ? <path d="M17 9l5 6M22 9l-5 6" /> : <path d="M17 8.5a5 5 0 0 1 0 7M19.5 6a8.5 8.5 0 0 1 0 12" />}
      </svg>
    </button>
  );
}

/** Image of the prize: the real card if it was uploaded, else the Redemption Card drawn like the print. */
async function prizeImage(card, assets) {
  if (card.prize) {
    const src = `${assets}/art/${card.prize}`;
    try {
      const im = await loadImg(src);
      return { img: src, ar: im.naturalWidth / im.naturalHeight };
    } catch {
      /* fall back to the drawn card */
    }
  }
  const cv = await renderCard(card, assets);
  return { img: cv.toDataURL('image/jpeg', 0.92), ar: card.card.trimW / card.card.trimH };
}

export default function App({ cfg }) {
  const reduce = useReducedMotion();
  const [hash] = useState(() => {
    const c = readHash();
    if (c) history.replaceState(null, '', location.pathname);
    return c;
  });
  const wantsAccount = /^mis-canjes$/i.test(hash);
  const hashCode = wantsAccount ? '' : hash;
  const [S, setS] = useState(() => ({
    step: cfg.closed && !wantsAccount ? 'closed' : 'loading',
    dir: 1,
    code: shape(hashCode),
    card: null,
    taken: false,
    photoCheck: true,
    mail: false,
    user: null,
    pickup: null,
    photos: {},
    previews: {},
    uploading: {},
    img: null,
    result: null,
    err: '',
    busy: false,
    shown: false,
    form: EMPTY_FORM,
    otp: '',
    devCode: '',
    sentAt: 0,
    scanning: false,
    scanPhoto: null,
    acct: { email: '', sent: false, otp: '', claims: null, devCode: '' }
  }));
  const patch = useCallback((o) => setS((s) => ({ ...s, ...(typeof o === 'function' ? o(s) : o) })), []);
  const api = (action, data, headers) => post(cfg.api, action, data, headers);
  const stepRef = useRef(S.step);
  useLayoutEffect(() => {
    stepRef.current = S.step;
  });

  // Forward pushes a history entry, so the phone's back button walks back through the steps.
  const go = (step, extra = {}) => {
    history.pushState({ s: step }, '');
    sfx('whoosh');
    patch({ step, dir: 1, err: '', ...extra });
  };
  const back = () => history.back();
  useEffect(() => {
    const onPop = (e) => {
      const cur = stepRef.current;
      if (cur === 'done' || cur === 'closed' || cur === 'loading') {
        history.pushState({ s: cur }, '');
        return;
      }
      const to = (e.state && e.state.s) || 'code';
      sfx('whoosh2');
      patch((s) => ({ step: ['code', 'cuenta', 'mis'].includes(to) || s.card ? to : 'code', dir: -1, err: '' }));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [patch]);

  const photo = async (side, file, code) => {
    if (!file) return;
    patch((s) => ({ err: '', uploading: { ...s.uploading, [side]: true } }));
    try {
      const blob = await shrinkPhoto(file);
      const url = URL.createObjectURL(blob);
      patch((s) => ({ previews: { ...s.previews, [side]: url } }));
      const r = await api('photo', blob, { 'Content-Type': 'image/jpeg', 'X-Code': code });
      if (r.status !== 200) throw new Error(r.error);
      patch((s) => ({ photos: { ...s.photos, [side]: r.photo }, uploading: { ...s.uploading, [side]: false } }));
    } catch (e) {
      patch((s) => {
        const previews = { ...s.previews };
        delete previews[side];
        return { previews, uploading: { ...s.uploading, [side]: false }, err: e.message || 'No pudimos subir la foto. Prueba otra vez.' };
      });
    }
  };

  const check = async (input, scanPhoto = null) => {
    const code = shape(input);
    if (code.replace(/-/g, '').length < 12) return;
    sfx('tap');
    patch({ code, busy: true, err: '' });
    const r = await api('check', { code });
    if (r.status === 200 || r.status === 409) {
      const { img, ar } = await prizeImage(r.card, cfg.assets);
      const form = { ...EMPTY_FORM, email: r.user || '' };
      go('reveal', { card: { ...r.card, ar }, taken: r.status === 409, photoCheck: r.photoCheck !== false, mail: Boolean(r.mail), user: r.user || null, pickup: r.pickup || null, img, busy: false, shown: false, photos: {}, previews: {}, uploading: {}, form, otp: '', devCode: '' });
      if (r.status === 200 && scanPhoto && r.photoCheck !== false) photo('front', scanPhoto, code);
    } else {
      sfx('error');
      buzz(60);
      patch({ busy: false, step: 'code', err: r.error || 'No pudimos revisar el código.' });
    }
  };
  const checkRef = useRef(check);
  useLayoutEffect(() => {
    checkRef.current = check;
  });

  const openAccount = async () => {
    const r = await api('me', {});
    if (r.status === 200) go('mis', { acct: { email: r.user, sent: false, otp: '', claims: r.claims, devCode: '' }, pickup: r.pickup });
    else go('cuenta', { acct: { email: S.form.email || '', sent: false, otp: '', claims: null, devCode: '' } });
  };
  const openRef = useRef(openAccount);
  useLayoutEffect(() => {
    openRef.current = openAccount;
  });

  // A link to #mis-canjes while the page is already open (e.g. from the done screen of another tab).
  useEffect(() => {
    const onHash = () => {
      if (/^#mis-canjes$/i.test(location.hash)) {
        history.replaceState(null, '', location.pathname);
        openRef.current();
      }
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const afterLoader = () => {
    history.replaceState({ s: 'code' }, '');
    if (wantsAccount) {
      patch({ step: cfg.closed ? 'closed' : 'code' });
      openRef.current();
    } else if (hashCode) {
      patch({ step: 'checking' });
      checkRef.current(hashCode);
    } else patch({ step: 'code' });
  };

  const onScanned = useCallback(({ code, photo: blob }) => {
    patch({ scanning: false, code: shape(code), scanPhoto: blob });
    checkRef.current(code, blob);
  }, [patch]);

  // ---------- email code ----------
  const sendOtp = async (email, toAccount) => {
    patch({ busy: true, err: '' });
    const r = await api('otp', { email, purpose: toAccount ? 'account' : 'claim' });
    if (r.status !== 200) {
      sfx('error');
      patch({ busy: false, err: r.error || 'No pudimos enviar el código.' });
      return false;
    }
    // the email service is down: the claim goes on without the code (the card's code is the proof); we confirm by WhatsApp
    if (r.fallback) {
      patch({ busy: false, mailFail: true });
      return 'fallback';
    }
    if (toAccount) patch((s) => ({ busy: false, acct: { ...s.acct, email, sent: true, otp: '', devCode: r.devCode || '' }, sentAt: Date.now() }));
    else patch({ busy: false, devCode: r.devCode || '', otp: '', sentAt: Date.now() });
    return 'sent';
  };
  const verify = async (email, code, toAccount) => {
    patch({ busy: true, err: '' });
    const r = await api('verify', { email, code });
    if (r.status !== 200) {
      sfx('error');
      buzz(60);
      patch({ busy: false, err: r.error || 'Ese código no es.' });
      return;
    }
    sfx('scan');
    if (toAccount) {
      const me = await api('me', {});
      patch({ busy: false, user: r.user });
      go('mis', { acct: { email: r.user, sent: false, otp: '', claims: me.claims || [], devCode: '' }, pickup: me.pickup || S.pickup });
    } else {
      patch({ busy: false, user: r.user });
      const order = flow(S);
      go(order[order.indexOf('verificar') + 1]);
    }
  };

  const claim = async () => {
    patch({ busy: true, err: '' });
    const r = await api('claim', { code: S.code, ...S.form, email: S.form.email.trim(), photos: S.photos });
    if (r.status === 200) {
      history.replaceState({ s: 'done' }, '');
      patch({ busy: false, result: r, step: 'done', dir: 1, pickup: r.pickup || S.pickup });
    } else {
      sfx('error');
      const msg = r.error || 'No se pudo registrar. Intenta otra vez.';
      const to = r.verify ? 'datos' : /foto/i.test(msg) && S.photoCheck ? 'fotos' : /nombre|whatsapp|correo/i.test(msg) ? 'datos' : null;
      patch({ busy: false, err: msg, ...(to ? { step: to, dir: -1 } : {}) });
    }
  };

  // ---------- validation, one step at a time ----------
  const f = S.form;
  const upd = (k) => (e) => patch({ form: { ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }, err: '' });
  const uploading = S.uploading.front;
  const next = async () => {
    const order = flow(S);
    const i = order.indexOf(S.step);
    let miss = '';
    if (S.step === 'datos') miss = f.name.trim().length < 3 ? 'Escribe tu nombre completo.' : !PHONE_OK(f.phone) ? 'Escribe un número de WhatsApp válido.' : !EMAIL_OK(f.email.trim()) ? 'Escribe tu correo: ahí te avisamos cuándo retirar tu premio.' : '';
    if (S.step === 'fotos') miss = uploading ? 'Espera a que termine de subir.' : !S.photos.front ? 'Sube la foto del frente de tu tarjeta.' : '';
    if (S.step === 'confirmar') miss = !f.consent ? 'Marca la casilla para aceptar.' : '';
    if (miss) {
      sfx('error');
      return patch({ err: miss });
    }
    if (S.step === 'datos' && S.mail) {
      const email = f.email.trim().toLowerCase();
      if (S.user === email) return go(order[order.indexOf('verificar') + 1]);
      const sent = await sendOtp(email, false);
      if (sent === 'sent') go('verificar');
      else if (sent === 'fallback') go(order[order.indexOf('verificar') + 1]);
      return undefined;
    }
    if (S.step === 'confirmar') return claim();
    return go(order[i + 1]);
  };
  const enter = (e) => {
    e.preventDefault();
    next();
  };

  // ---------- screens ----------
  const ar = (c) => ({ '--ar': (c.ar || c.card.trimW / c.card.trimH).toFixed(4) });
  const prizeVisual = S.card ? (
    <div className="cardbox" style={ar(S.card)}>
      <Holo card={S.card} img={S.img} />
    </div>
  ) : null;
  const errLine = S.err ? (
    <p className="err" role="alert">
      {S.err}
    </p>
  ) : null;
  const pickup = pickupLines(S.pickup);

  let screen = null;
  if (S.step === 'closed') {
    screen = (
      <Step
        actions={
          <button className="btn line" type="button" onClick={openAccount}>
            Ver mis canjes
          </button>
        }
      >
        <BlurText tag="h1" className="display h1" text="La campaña de canje terminó" animateBy="words" trigger="load" delay={90} />
        <motion.p className="lead" {...fade(2)}>
          Gracias a todos los que reclamaron su premio. Si ya canjeaste, aquí puedes ver cómo va tu entrega.
        </motion.p>
      </Step>
    );
  } else if (S.step === 'checking') {
    screen = (
      <Step className="step--wait">
        <span className="spin" aria-hidden="true" />
        <p className="lead">Buscando tu premio…</p>
      </Step>
    );
  } else if (S.step === 'code') {
    const ready = S.code.replace(/[^0-9A-Z]/gi, '').length === 12;
    screen = (
      <Step
        className="step--code"
        visual={<Sample assets={cfg.assets} />}
        actions={
          <>
            <button className="btn" type="submit" form="code-form" disabled={S.busy || !ready}>
              {S.busy ? 'Revisando…' : 'Revisar código'}
            </button>
            <button className="linkbtn" type="button" onClick={openAccount}>
              ¿Ya canjeaste? Ver mis canjes
            </button>
          </>
        }
      >
        <BlurText tag="h1" className="display h1" text="Canjea tu tarjeta" animateBy="words" trigger="load" delay={90} />
        <motion.p className="lead" {...fade(2)}>
          Escanea tu Redemption Card o escribe el código.
        </motion.p>
        <motion.form id="code-form" className="codeform" autoComplete="off" onSubmit={(e) => (e.preventDefault(), check(S.code))} {...fade(3)}>
          <motion.input
            key={S.err || 'ok'}
            animate={S.err ? { x: [0, -9, 9, -6, 6, -2, 0] } : { x: 0 }}
            transition={{ duration: 0.4 }}
            className="code"
            name="code"
            inputMode="text"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck="false"
            maxLength={14}
            placeholder="XXXX-XXXX-XXXX"
            value={S.code}
            onChange={(e) => {
              const v = shape(e.target.value);
              if (v.length > S.code.length) sfx('tick');
              patch({ code: v, err: '', scanPhoto: null });
            }}
            aria-label="Código de canje"
            aria-invalid={Boolean(S.err)}
          />
          <button type="button" className="scanbtn" onClick={() => (sfx('tap'), patch({ scanning: true, err: '' }))} aria-label="Escanear la tarjeta con la cámara">
            <CamIcon />
          </button>
        </motion.form>
        {errLine}
      </Step>
    );
  } else if (S.step === 'reveal' && S.card) {
    const c = S.card;
    screen = (
      <Step
        className="step--reveal"
        visual={<Reveal card={c} img={S.img} assets={cfg.assets} taken={S.taken} onShown={() => patch({ shown: true })} />}
        actions={
          S.shown ? (
            <motion.div {...fade(3)}>
              {S.taken ? (
                <button className="btn line" type="button" onClick={() => go('code', { code: '', card: null, scanPhoto: null })}>
                  Probar otro código
                </button>
              ) : (
                <button className="btn" type="button" onClick={() => go('datos')}>
                  Reclamar mi premio
                </button>
              )}
            </motion.div>
          ) : null
        }
      >
        {S.shown ? (
          <>
            <motion.p className="lbl" {...fade(0)}>
              {S.taken ? 'Este código ya se usó' : '¡Te ganaste!'}
            </motion.p>
            <BlurText tag="h2" className="display h2" text={c.name || 'Tu premio'} animateBy="words" trigger="load" delay={80} />
            <motion.p className="meta" {...fade(2)}>
              <span className="sw" style={{ background: c.color }} />
              {c.variant} · N° <DecryptedText text={num(c)} animateOn="view" sequential characters="0123456789" speed={60} />
            </motion.p>
            {S.taken ? (
              <motion.p className="lead" {...fade(3)}>
                Este premio ya fue reclamado. Si crees que es un error, escríbenos con una foto de tu tarjeta.
              </motion.p>
            ) : null}
          </>
        ) : (
          <motion.p className="lbl" animate={{ opacity: [0.3, 1, 0.3] }} transition={{ duration: 1.1, repeat: Infinity }}>
            Revelando tu premio…
          </motion.p>
        )}
      </Step>
    );
  } else if (S.step === 'datos' && S.card) {
    screen = (
      <Step
        visual={prizeVisual}
        mobileVisual={false}
        actions={
          <button className="btn" type="submit" form="step-form" disabled={S.busy}>
            {S.busy ? 'Enviando código…' : 'Siguiente'}
          </button>
        }
      >
        <FormHead S={S} title="¿A quién se lo entregamos?" onBack={back} />
        <form id="step-form" className="fields" onSubmit={enter} noValidate>
          <label className="f">
            Nombre completo
            <input name="name" maxLength={80} autoComplete="name" value={f.name} onChange={upd('name')} />
          </label>
          <label className="f">
            WhatsApp
            <input name="phone" maxLength={30} inputMode="tel" autoComplete="tel" placeholder="+507 6000-0000" value={f.phone} onChange={upd('phone')} />
          </label>
          <label className="f">
            Correo
            <input name="email" type="email" maxLength={120} autoComplete="email" value={f.email} onChange={upd('email')} />
            <small className="hint">{S.mail ? (S.user && S.user === f.email.trim().toLowerCase() ? 'Correo ya verificado.' : 'Te enviamos un código para confirmarlo. Con él ves tu canje cuando quieras.') : 'Ahí te avisamos cuándo retirar tu premio.'}</small>
          </label>
        </form>
        {errLine}
      </Step>
    );
  } else if (S.step === 'verificar' && S.card) {
    const email = f.email.trim().toLowerCase();
    const wait = Math.max(0, 40 - Math.floor((Date.now() - S.sentAt) / 1000));
    screen = (
      <Step
        visual={prizeVisual}
        mobileVisual={false}
        actions={
          <button className="btn" type="submit" form="step-form" disabled={S.busy || S.otp.length !== 6}>
            {S.busy ? 'Revisando…' : 'Confirmar'}
          </button>
        }
      >
        <FormHead S={S} title="Revisa tu correo" onBack={back} />
        <form id="step-form" className="fields" onSubmit={(e) => (e.preventDefault(), verify(email, S.otp, false))} noValidate>
          <p className="note">
            Te enviamos un código de 6 números a <b>{email}</b>. Si no lo ves, revisa en Promociones o Spam.
          </p>
          <OtpInput value={S.otp} onChange={(v) => patch({ otp: v, err: '' })} onFull={(v) => verify(email, v, false)} />
          {S.devCode ? <p className="note">Vista previa sin correo configurado · código: {S.devCode}</p> : null}
          <Resend wait={wait} onResend={async () => (await sendOtp(email, false)) === 'fallback' && go(order[order.indexOf('verificar') + 1])} />
        </form>
        {errLine}
      </Step>
    );
  } else if (S.step === 'fotos' && S.card) {
    screen = (
      <Step
        visual={prizeVisual}
        mobileVisual={false}
        actions={
          <button className="btn" type="submit" form="step-form" disabled={uploading}>
            {uploading ? 'Subiendo foto…' : 'Siguiente'}
          </button>
        }
      >
        <FormHead S={S} title="Foto de tu tarjeta" onBack={back} />
        <form id="step-form" className="fields" onSubmit={enter} noValidate>
          <p className="note">{S.photos.front && S.scanPhoto ? 'Usamos la foto de cuando la escaneaste. Si quieres, tómala otra vez.' : 'El frente de tu Redemption Card, que se lea bien el código.'}</p>
          <div className="photos one">
            <label className={`ph${S.photos.front ? ' ok' : ''}`}>
              {S.previews.front ? <img src={S.previews.front} alt="" /> : <span>+ Foto del frente</span>}
              {S.uploading.front ? <em>Subiendo…</em> : S.photos.front ? <i>✓</i> : null}
              <input
                type="file"
                accept="image/*"
                capture="environment"
                aria-label="Foto del frente"
                onChange={(e) => {
                  sfx('shutter');
                  photo('front', e.target.files[0], S.code);
                }}
              />
            </label>
          </div>
        </form>
        {errLine}
      </Step>
    );
  } else if (S.step === 'confirmar' && S.card) {
    screen = (
      <Step
        visual={prizeVisual}
        mobileVisual={false}
        actions={
          <button className="btn" type="submit" form="step-form" disabled={S.busy}>
            {S.busy ? 'Enviando…' : 'Canjear'}
          </button>
        }
      >
        <FormHead S={S} title="Confirma tu canje" onBack={back} />
        <form id="step-form" className="fields" onSubmit={enter} noValidate>
          <dl className="sum">
            <div>
              <dt>Nombre</dt>
              <dd>{f.name}</dd>
            </div>
            <div>
              <dt>WhatsApp</dt>
              <dd>{f.phone}</dd>
            </div>
            <div>
              <dt>Correo</dt>
              <dd>{f.email}{S.mailFail ? ' · no pudimos enviarte el código ahora: te confirmamos por WhatsApp' : ''}</dd>
            </div>
            <div>
              <dt>Entrega</dt>
              <dd>
                Retiro en persona
                {pickup.length ? <small className="pick">{pickup.join(' · ')}</small> : null}
              </dd>
            </div>
          </dl>
          <label className="consent">
            <input type="checkbox" name="consent" checked={f.consent} onChange={upd('consent')} /> Acepto que usen estos datos solo para entregarme el premio. Se borran 90 días después de la entrega.
          </label>
        </form>
        {errLine}
      </Step>
    );
  } else if (S.step === 'done' && S.result) {
    const share = { card: S.card, img: S.img, no: S.result.no };
    screen = (
      <Step
        className="step--done"
        visual={<DoneCard S={S} />}
        actions={
          <motion.div className="two-btns" {...fade(4)}>
            <button className="btn" type="button" onClick={() => shareOrDownload({ kind: 'story', ...share })}>
              Compartir
            </button>
            {S.mail && !S.result.test ? (
              <button className="btn line" type="button" onClick={openAccount}>
                Ver el estado de mi canje
              </button>
            ) : (
              <button className="btn line" type="button" onClick={() => shareOrDownload({ kind: 'story', ...share }, true)}>
                Descargar imagen
              </button>
            )}
          </motion.div>
        }
      >
        <motion.p className="lbl" {...fade(0)}>
          Canje registrado
        </motion.p>
        <p className="ticket">
          <DecryptedText text={S.result.no} animateOn="view" sequential characters="0123456789" speed={70} />
        </p>
        <BlurText tag="h2" className="display h2" text="¡Listo!" animateBy="words" trigger="load" delay={100} />
        <motion.p className="lead" {...fade(2)}>
          {S.result.test
            ? 'Fue con el código de prueba: no se registró nada ni se guardaron datos.'
            : `Retiro en persona. ${S.pickup && S.pickup.from ? `Tu premio estará listo desde el ${dmy(S.pickup.from)}.` : 'Te avisamos cuando esté listo para retirar.'} Te escribimos por WhatsApp${S.mail ? ' y por correo' : ''}.`}
        </motion.p>
      </Step>
    );
  } else if (S.step === 'cuenta') {
    const a = S.acct;
    const wait = Math.max(0, 40 - Math.floor((Date.now() - S.sentAt) / 1000));
    screen = (
      <Step
        actions={
          a.sent ? (
            <button className="btn" type="submit" form="acct-form" disabled={S.busy || a.otp.length !== 6}>
              {S.busy ? 'Revisando…' : 'Entrar'}
            </button>
          ) : (
            <button className="btn" type="submit" form="acct-form" disabled={S.busy || !EMAIL_OK(a.email.trim())}>
              {S.busy ? 'Enviando…' : 'Enviarme un código'}
            </button>
          )
        }
      >
        <div className="formhead">
          <button type="button" className="back" onClick={back}>
            ← Atrás
          </button>
        </div>
        <BlurText tag="h2" className="display h2" text="Mis canjes" animateBy="words" trigger="load" delay={70} />
        <form
          id="acct-form"
          className="fields"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (a.sent) verify(a.email.trim().toLowerCase(), a.otp, true);
            else sendOtp(a.email.trim().toLowerCase(), true);
          }}
        >
          {a.sent ? (
            <>
              <p className="note">
                Escribe el código que te enviamos a <b>{a.email}</b>.
              </p>
              <OtpInput value={a.otp} onChange={(v) => patch((s) => ({ acct: { ...s.acct, otp: v }, err: '' }))} onFull={(v) => verify(a.email.trim().toLowerCase(), v, true)} />
              {a.devCode ? <p className="note">Vista previa sin correo configurado · código: {a.devCode}</p> : null}
              <Resend wait={wait} onResend={() => sendOtp(a.email.trim().toLowerCase(), true)} />
              <button type="button" className="linkbtn left" onClick={() => patch((s) => ({ acct: { ...s.acct, sent: false, otp: '' }, err: '' }))}>
                Usar otro correo
              </button>
            </>
          ) : (
            <label className="f">
              El correo con el que canjeaste
              <input name="email" type="email" maxLength={120} autoComplete="email" value={a.email} onChange={(e) => patch((s) => ({ acct: { ...s.acct, email: e.target.value }, err: '' }))} />
            </label>
          )}
        </form>
        {errLine}
      </Step>
    );
  } else if (S.step === 'mis') {
    const a = S.acct;
    screen = (
      <Step
        className="step--mis"
        actions={
          <button
            className="btn line"
            type="button"
            onClick={async () => {
              await api('logout', {});
              patch({ user: null });
              go('code', { code: '', card: null });
            }}
          >
            Salir
          </button>
        }
      >
        <div className="formhead">
          <button type="button" className="back" onClick={() => go('code', { code: '', card: null })}>
            ← Canjear otro código
          </button>
        </div>
        <BlurText tag="h2" className="display h2" text="Mis canjes" animateBy="words" trigger="load" delay={70} />
        <p className="note">{a.email}</p>
        <div className="claims">
          {a.claims && a.claims.length ? a.claims.map((c) => <ClaimCard key={c.no} c={c} pickup={S.pickup} assets={cfg.assets} />) : <p className="lead">Todavía no tienes canjes con este correo.</p>}
        </div>
      </Step>
    );
  }

  const order = flow(S);
  const at = order.indexOf(S.step);
  const progress = at < 0 ? 0 : at / (order.length - 1);

  return (
    <div className="app">
      <AnimatePresence>{S.step === 'loading' ? <PackLoader key="pk" assets={cfg.assets} onDone={afterLoader} /> : null}</AnimatePresence>
      <AnimatePresence>{S.scanning ? <Scanner key="sc" onDone={onScanned} onClose={() => patch({ scanning: false })} /> : null}</AnimatePresence>
      <header className="top">
        <a href="/" className="home" aria-label="Chacalde, ir al inicio">
          <img src="/img/logo-white.png" alt="Chacalde" />
        </a>
        <span>Mystery Pack</span>
        <SoundToggle />
      </header>
      <div className="bar" aria-hidden="true">
        <motion.i initial={false} animate={{ scaleX: progress }} transition={{ duration: 0.5, ease: EASE }} />
      </div>
      <div className="stage">
        <AnimatePresence mode="wait" custom={S.dir} initial={false}>
          {screen ? (
            <motion.div
              key={S.step}
              className="slide"
              custom={S.dir}
              variants={{ in: (d) => ({ opacity: 0, x: reduce ? 0 : d * 48 }), on: { opacity: 1, x: 0 }, out: (d) => ({ opacity: 0, x: reduce ? 0 : d * -48 }) }}
              initial="in"
              animate="on"
              exit="out"
              transition={{ duration: 0.28, ease: EASE }}
            >
              {screen}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
      {(S.step === 'code' || S.step === 'closed') && cfg.cert !== false ? (
        <footer className="foot">
          <a href="/certificado">Certificado de No Incapacidad · Disque Consultorios Chacalde →</a>
        </footer>
      ) : null}
    </div>
  );
}

/** Six boxes for the email code; fills by itself from the keyboard's suggestion (one-time-code). */
function OtpInput({ value, onChange, onFull }) {
  const ref = useRef(null);
  useEffect(() => {
    const t = setTimeout(() => ref.current && ref.current.focus(), 350);
    return () => clearTimeout(t);
  }, []);
  return (
    <label className="otp">
      <input
        ref={ref}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={6}
        value={value}
        aria-label="Código de 6 números"
        onChange={(e) => {
          const v = e.target.value.replace(/\D/g, '').slice(0, 6);
          if (v.length > value.length) sfx('tick');
          onChange(v);
          if (v.length === 6) onFull(v);
        }}
      />
      {Array.from({ length: 6 }, (_, i) => (
        <span key={i} className={i === value.length ? 'cur' : ''}>
          {value[i] || ''}
        </span>
      ))}
    </label>
  );
}

function Resend({ wait, onResend }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (wait <= 0) return undefined;
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [wait]);
  return wait > 0 ? (
    <p className="note">Puedes pedir otro código en {wait} s.</p>
  ) : (
    <button type="button" className="linkbtn left" onClick={onResend}>
      Enviarme otro código
    </button>
  );
}

/** One claim in "Mis canjes": the prize and where it is (received → approved → ready → delivered). */
function ClaimCard({ c, pickup, assets }) {
  const card = c.card || {};
  const [label, line] = STATUS[c.status] || [c.status, ''];
  const at = ORDER.indexOf(c.status);
  const img = card.prize ? `${assets}/art/${card.prize}` : null;
  const lines = c.status === 'approved' || c.status === 'prepared' || c.status === 'pending' ? pickupLines(pickup) : [];
  return (
    <div className="claim">
      {img ? <img src={img} alt="" /> : <div className="claim-ph" style={{ background: card.color || '#333' }} />}
      <div>
        <p className="lbl">
          Canje {c.no} · {new Date(c.at).toLocaleDateString('es-PA')}
        </p>
        <b>{card.name || 'Premio'}</b>
        <small>
          {card.variant} · N° {card.n && card.total ? num(card) : ''}
        </small>
        <p className={`st st-${c.status}`}>
          {label}
          <span> · {line}</span>
        </p>
        {c.status !== 'rejected' ? (
          <ol className="steps" aria-label="Avance">
            {ORDER.map((k, i) => (
              <li key={k} className={i <= at ? 'on' : ''}>
                {STATUS[k][0]}
              </li>
            ))}
          </ol>
        ) : null}
        {lines.length ? <p className="note">{lines.join(' · ')}</p> : null}
      </div>
    </div>
  );
}

function DoneCard({ S }) {
  const [slam, setSlam] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      setSlam(true);
      sfx('stamp');
      buzz(50);
      sfx('chime', { delay: 0.35 });
    }, 450);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="cardbox" style={{ '--ar': (S.card.ar || S.card.card.trimW / S.card.card.trimH).toFixed(4) }}>
      <Holo card={S.card} img={S.img} stamp={slam ? <div className="stamp">CANJEADO</div> : null} />
      {slam ? <Burst seed={7} count={30} /> : null}
    </div>
  );
}
