// chacalde.com home: a lobby to pick where to go. Main: the Mystery Pack card claim. Also: the
// Disque Consultorios certificate. Opens with a short loading screen ("toca para entrar" wakes the sound).
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { isMuted, onMute, setMuted, sfx, unlock } from './sound.js';

const EASE = [0.22, 1, 0.36, 1];

const preload = (src) =>
  new Promise((ok) => {
    const i = new Image();
    i.onload = ok;
    i.onerror = ok;
    i.src = src;
  });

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

/** Loading screen: logo, a bar that fills while the pictures load, then "toca para entrar". */
function Intro({ assets, onEnter }) {
  const reduce = useReducedMotion();
  const [pct, setPct] = useState(0);
  const [ready, setReady] = useState(false);
  const done = useRef(false);
  const enter = (tapped) => {
    if (done.current) return;
    done.current = true;
    if (tapped) {
      unlock();
      setTimeout(() => {
        sfx('scan');
        sfx('whoosh', { delay: 0.12 });
      }, 60);
    }
    onEnter();
  };
  useEffect(() => {
    const list = ['/img/logo-white.png', `${assets}/hero-front.jpg`, `${assets}/hero-back.jpg`, '/og-v4.jpg'];
    let n = 0;
    let alive = true;
    const start = Date.now();
    Promise.all(list.map((s) => preload(s).then(() => alive && setPct(Math.round((++n / list.length) * 100))))).then(async () => {
      if (document.fonts) await document.fonts.ready.catch(() => {});
      const wait = Math.max(0, (reduce ? 200 : 1100) - (Date.now() - start));
      setTimeout(() => alive && setReady(true), wait);
    });
    return () => {
      alive = false;
    };
  }, [assets, reduce]);
  // nobody taps: go in by itself (silently) after a moment
  useEffect(() => {
    if (!ready) return undefined;
    const t = setTimeout(() => enter(false), reduce ? 300 : 2600);
    return () => clearTimeout(t);
  });
  return (
    <motion.div className="lb-intro" onClick={() => ready && enter(true)} role="button" tabIndex={0} aria-label="Entrar a Chacalde" onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && ready && enter(true)} exit={{ opacity: 0, scale: 1.04 }} transition={{ duration: 0.45, ease: EASE }}>
      <div className="lb-rays" aria-hidden="true" />
      <motion.img className="lb-logo" src="/img/logo-white.png" alt="Chacalde" initial={reduce ? false : { opacity: 0, scale: 0.7, rotate: -6 }} animate={{ opacity: 1, scale: 1, rotate: -3 }} transition={{ type: 'spring', stiffness: 160, damping: 14 }} />
      <div className="lb-bar" aria-hidden="true">
        <motion.i initial={{ scaleX: 0 }} animate={{ scaleX: pct / 100 }} transition={{ duration: 0.35, ease: EASE }} />
      </div>
      <AnimatePresence mode="wait">
        {ready ? (
          <motion.p key="go" className="lb-tap" initial={{ opacity: 0, y: 8 }} animate={{ opacity: [0.4, 1, 0.4], y: 0 }} transition={{ opacity: { duration: 1.4, repeat: Infinity }, y: { duration: 0.3 } }}>
            Toca para entrar
          </motion.p>
        ) : (
          <motion.p key="ld" className="lb-tap dim" exit={{ opacity: 0 }}>
            Cargando… {pct}%
          </motion.p>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

function Tile({ href, main = false, label, title, sub, cta, children, i, onGo }) {
  const reduce = useReducedMotion();
  return (
    <motion.a
      href={href}
      className={`lb-tile${main ? ' main' : ''}`}
      initial={reduce ? false : { opacity: 0, y: 28, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ delay: 0.15 + i * 0.12, type: 'spring', stiffness: 150, damping: 18 }}
      whileHover={reduce ? undefined : { y: -4 }}
      whileTap={{ scale: 0.98 }}
      onPointerEnter={() => sfx('tick')}
      onFocus={() => sfx('tick')}
      onClick={(e) => {
        e.preventDefault();
        onGo(href);
      }}
    >
      <div className="lb-thumb">{children}</div>
      <div className="lb-info">
        <div className="lb-text">
          {label ? <span className="lb-badge">{label}</span> : null}
          <b className="lb-title">{title}</b>
          <small>{sub}</small>
        </div>
        <span className="lb-cta">
          {cta} <span aria-hidden="true">→</span>
        </span>
      </div>
    </motion.a>
  );
}

// The loading screen shows once per tab: coming back to the lobby goes straight to the choices.
const SEEN = 'chx_lobby';
const seen = () => {
  try {
    return sessionStorage.getItem(SEEN) === '1';
  } catch {
    return false;
  }
};

export default function Lobby({ cfg }) {
  const [intro, setIntro] = useState(() => !seen());
  const [leaving, setLeaving] = useState('');
  const timer = useRef(0);
  const go = (href) => {
    if (leaving) return;
    sfx('tap');
    sfx('whoosh', { delay: 0.08 });
    setLeaving(href);
    timer.current = setTimeout(() => (location.href = href), 420);
  };
  const entered = () => {
    try {
      sessionStorage.setItem(SEEN, '1');
    } catch {
      /* private mode: the intro just shows again */
    }
    setIntro(false);
  };
  // Back button: the browser may restore this page exactly as it was left (faded out = black).
  // Bring the choices back.
  useEffect(() => {
    const back = (e) => {
      if (!e.persisted) return;
      clearTimeout(timer.current);
      setLeaving('');
      setIntro(false);
    };
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, []);
  return (
    <div className="app lb">
      <AnimatePresence>{intro ? <Intro key="in" assets={cfg.assets} onEnter={entered} /> : null}</AnimatePresence>
      <header className="top">
        <img src="/img/logo-white.png" alt="Chacalde" />
        <span>Inicio</span>
        <SoundToggle />
      </header>
      <motion.main className="lb-main" animate={leaving ? { opacity: 0, scale: 0.98 } : { opacity: 1, scale: 1 }} transition={{ duration: 0.35, ease: EASE }}>
        {!intro ? (
          <>
            <motion.div className="lb-head" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE }}>
              <p className="lbl">Bienvenido a Chacalde</p>
              <h1 className="display h1">¿Qué vienes a hacer?</h1>
            </motion.div>
            <div className="lb-grid">
              <Tile href="/canje" main i={0} label="Nuevo" title="Canjear mi tarjeta" sub="Mystery Pack · Redemption Card" cta="Canjear" onGo={go}>
                <div className="lb-mp">
                  <div className="lb-mp-rays" aria-hidden="true" />
                  <img className="lb-card back" src={`${cfg.assets}/hero-back.jpg`} alt="" draggable="false" />
                  <img className="lb-card front" src={`${cfg.assets}/hero-front.jpg`} alt="Redemption Card del Mystery Pack" draggable="false" />
                </div>
              </Tile>
              <Tile href="/certificado" i={1} title="Certificado de No Incapacidad" sub="Disque Consultorios Chacalde" cta="Entrar" onGo={go}>
                <img className="lb-cert-bg" src="/og-v4.jpg" alt="" draggable="false" />
                <img className="lb-cert" src="/og-v4.jpg" alt="Certificado de No Incapacidad" draggable="false" />
              </Tile>
            </div>
          </>
        ) : null}
      </motion.main>
    </div>
  );
}
