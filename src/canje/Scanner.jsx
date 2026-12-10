import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { grab, readCode, templates } from './scan.js';
import { buzz, sfx } from './sound.js';

const AR = 63.5 / 88.9; // the card

/** Where the card guide sits on screen (CSS px). */
function guideRect() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.min(vw * 0.78, vh * 0.6 * AR, 380);
  const h = w / AR;
  return { x: (vw - w) / 2, y: Math.max(70, (vh - h) / 2 - 20), w, h };
}

/** Same rectangle in the video's own pixels (the video fills the screen like object-fit: cover). */
function toVideo(v, r) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const s = Math.max(vw / v.videoWidth, vh / v.videoHeight);
  const ox = (vw - v.videoWidth * s) / 2;
  const oy = (vh - v.videoHeight * s) / 2;
  return { x: (r.x - ox) / s, y: (r.y - oy) / s, w: r.w / s, h: r.h / s };
}

async function jpeg(src, x, y, w, h, max = 1600) {
  const k = Math.min(1, max / Math.max(w, h));
  const cv = document.createElement('canvas');
  cv.width = Math.round(w * k);
  cv.height = Math.round(h * k);
  cv.getContext('2d').drawImage(src, x, y, w, h, 0, 0, cv.width, cv.height);
  return new Promise((ok) => cv.toBlob((b) => ok(b), 'image/jpeg', 0.9));
}

/**
 * Full-screen camera with a card-shaped guide. Reads the code like a bank card app: frame after frame,
 * until the same code comes out twice. Then gives back the code and a photo of the card (used as the
 * claim's front photo). Without a camera (or if it is refused), a photo from the gallery works too.
 */
export default function Scanner({ onDone, onClose }) {
  const video = useRef(null);
  const stream = useRef(null);
  const [rect, setRect] = useState(guideRect);
  const [state, setState] = useState('start'); // start · live · nocam · reading · ok
  const [msg, setMsg] = useState('');
  const [torch, setTorch] = useState(null);

  useEffect(() => {
    const onResize = () => setRect(guideRect());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // camera
  useEffect(() => {
    let off = false;
    (async () => {
      try {
        await document.fonts.load('40px MPMontI');
        templates();
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('nocam');
        const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
        if (off) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream.current = s;
        const v = video.current;
        v.srcObject = s;
        await v.play().catch(() => {});
        const tr = s.getVideoTracks()[0];
        const caps = tr && tr.getCapabilities ? tr.getCapabilities() : {};
        if (caps.torch) setTorch(false);
        setState('live');
      } catch {
        if (!off) setState('nocam');
      }
    })();
    return () => {
      off = true;
      if (stream.current) stream.current.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // read frames
  useEffect(() => {
    if (state !== 'live') return undefined;
    let stop = false;
    let timer = 0;
    const seen = [];
    const tick = async () => {
      if (stop) return;
      const v = video.current;
      if (v && v.videoWidth) {
        const r = toVideo(v, rect);
        // the lower part of the card, a little wider than the guide (people never align it exactly)
        const sx = Math.max(0, r.x - r.w * 0.06);
        const sy = Math.max(0, r.y + r.h * 0.55);
        const sw = Math.min(v.videoWidth - sx, r.w * 1.12);
        const sh = Math.min(v.videoHeight - sy, r.h * 0.5);
        const res = sw > 50 && sh > 30 ? readCode(grab(v, sx, sy, sw, sh, 800)) : null;
        if (res) {
          seen.push(res.code);
          if (seen.length > 4) seen.shift();
          if (seen.filter((c) => c === res.code).length >= 2) {
            stop = true;
            setState('ok');
            sfx('scan');
            buzz([30, 40, 30]);
            const px = Math.max(0, r.x - r.w * 0.05);
            const py = Math.max(0, r.y - r.h * 0.05);
            const photo = await jpeg(v, px, py, Math.min(v.videoWidth - px, r.w * 1.1), Math.min(v.videoHeight - py, r.h * 1.1));
            setTimeout(() => onDone({ code: res.code, photo }), 450);
            return;
          }
        }
      }
      timer = setTimeout(tick, 160);
    };
    timer = setTimeout(tick, 400);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [state, rect, onDone]);

  const fromFile = async (file) => {
    if (!file) return;
    setState('reading');
    setMsg('');
    try {
      await document.fonts.load('40px MPMontI');
      const bmp = await createImageBitmap(file);
      let res = null;
      for (const w of [1000, 1500]) {
        res = readCode(grab(bmp, 0, 0, bmp.width, bmp.height, w));
        if (res) break;
      }
      if (!res) throw new Error('No encontramos el código en esa foto. Prueba con más luz, de frente, o escríbelo a mano.');
      sfx('scan');
      buzz(40);
      const photo = await jpeg(bmp, 0, 0, bmp.width, bmp.height);
      setState('ok');
      setTimeout(() => onDone({ code: res.code, photo }), 350);
    } catch (e) {
      sfx('error');
      setMsg(e.message && !/nocam/.test(e.message) ? e.message : 'No pudimos leer esa foto.');
      setState(stream.current ? 'live' : 'nocam');
    }
  };

  const toggleTorch = async () => {
    const tr = stream.current && stream.current.getVideoTracks()[0];
    if (!tr) return;
    try {
      await tr.applyConstraints({ advanced: [{ torch: !torch }] });
      setTorch(!torch);
    } catch {
      setTorch(null);
    }
  };

  const zone = { left: rect.x - rect.w * 0.02, top: rect.y + rect.h * 0.77, width: rect.w * 1.04, height: rect.h * 0.13 };
  return (
    <motion.div className="scanner" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} role="dialog" aria-label="Escanear la tarjeta">
      <video ref={video} playsInline muted autoPlay />
      {state !== 'nocam' ? (
        <>
          <div className={`sc-guide${state === 'ok' ? ' ok' : ''}`} style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }} />
          <div className="sc-zone" style={zone}>
            <span />
          </div>
        </>
      ) : null}
      <div className="sc-top">
        <button type="button" className="sc-x" onClick={onClose} aria-label="Cerrar">
          ✕
        </button>
        {torch !== null ? (
          <button type="button" className={`sc-x${torch ? ' on' : ''}`} onClick={toggleTorch} aria-label="Linterna">
            ⚡
          </button>
        ) : null}
      </div>
      <div className="sc-bottom">
        <p className="sc-msg" aria-live="polite">
          {state === 'start'
            ? 'Abriendo la cámara…'
            : state === 'ok'
              ? '¡Código leído!'
              : state === 'reading'
                ? 'Leyendo la foto…'
                : state === 'nocam'
                  ? 'No pudimos abrir la cámara. Sube una foto del frente de tu tarjeta.'
                  : 'Pon el frente de la tarjeta dentro del marco, con buena luz.'}
        </p>
        {msg ? <p className="sc-err">{msg}</p> : null}
        <label className="btn line sc-file">
          Usar una foto
          <input type="file" accept="image/*" onChange={(e) => fromFile(e.target.files[0])} />
        </label>
      </div>
    </motion.div>
  );
}
