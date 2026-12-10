// Mystery Pack · canje sounds: one sprite of short effects (made with Magnific), played with Web Audio.
// Browsers only allow sound after a tap, so the first tap wakes the audio.
// iPhone: it plays with the silent switch on too. Two ways, for old and new iOS:
//   1) navigator.audioSession.type = 'playback' (Safari 16.4+)
//   2) a silent <audio> loop started on that tap, which puts the page in "media playback" mode.
// The person can still turn the sound off with the button in the header (remembered on the device).
const SFX = {
  whoosh: [0.0, 0.242],
  whoosh2: [0.362, 0.556],
  tap: [1.038, 0.135],
  scan: [1.292, 0.31],
  tick: [1.722, 0.12],
  shutter: [1.962, 0.095],
  rip: [2.177, 1.425],
  riser: [3.722, 1.825],
  fanfare: [5.668, 1.978],
  chime: [7.766, 1.283],
  error: [9.169, 0.4],
  stamp: [9.689, 0.42]
};
const LEVEL = { whoosh: 0.32, whoosh2: 0.28, tap: 0.4, scan: 0.6, tick: 0.18, shutter: 0.7, rip: 0.7, riser: 0.55, fanfare: 0.75, chime: 0.6, error: 0.5, stamp: 0.85 };
const KEY = 'chacalde:sonido';

let ctx = null;
let out = null;
let sprite = null;
let bytes = null;
let loading = null;
let keepAlive = null;
let muted = readMuted();
const subs = new Set();

function readMuted() {
  try {
    return localStorage.getItem(KEY) === 'off';
  } catch {
    return false;
  }
}

/** Starts downloading the sprite right away, so it is ready by the first tap. */
export function setSpriteUrl(url) {
  bytes = fetch(url)
    .then((r) => (r.ok ? r.arrayBuffer() : null))
    .catch(() => null);
}

/** Half a second of silence as a WAV, for the <audio> that keeps iOS in playback mode. */
function silentWav() {
  const n = 4000;
  const b = new ArrayBuffer(44 + n);
  const v = new DataView(b);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  v.setUint32(4, 36 + n, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true);
  v.setUint32(28, 8000, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true);
  w(36, 'data');
  v.setUint32(40, n, true);
  for (let i = 0; i < n; i += 1) v.setUint8(44 + i, 128);
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
}

/** Wake the audio. Must run inside a tap or key press. */
export function unlock() {
  if (typeof window === 'undefined' || muted) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try {
    if (navigator.audioSession && navigator.audioSession.type !== 'playback') navigator.audioSession.type = 'playback';
  } catch {
    /* not supported */
  }
  if (!keepAlive && /iP(hone|ad|od)|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document) {
    try {
      keepAlive = document.createElement('audio');
      keepAlive.setAttribute('x-webkit-airplay', 'deny');
      keepAlive.setAttribute('playsinline', '');
      keepAlive.disableRemotePlayback = true;
      keepAlive.loop = true;
      keepAlive.preload = 'auto';
      keepAlive.src = silentWav();
      keepAlive.play().catch(() => {});
    } catch {
      keepAlive = null;
    }
  } else if (keepAlive && keepAlive.paused) keepAlive.play().catch(() => {});
  if (!ctx) {
    try {
      ctx = new AC({ latencyHint: 'interactive' });
    } catch {
      ctx = new AC();
    }
    out = ctx.createGain();
    out.gain.value = 0.9;
    out.connect(ctx.destination);
  }
  if (ctx.state !== 'running') {
    const s = ctx.createBufferSource();
    s.buffer = ctx.createBuffer(1, 1, 22050);
    s.connect(out);
    s.start(0);
    ctx.resume().catch(() => {});
  }
  if (!sprite && !loading && bytes) {
    loading = bytes
      .then((b) => (b ? new Promise((res, rej) => ctx.decodeAudioData(b.slice(0), res, rej)) : Promise.reject(new Error('sin audio'))))
      .then((buf) => (sprite = buf))
      .catch(() => (loading = null));
  }
}

if (typeof window !== 'undefined') {
  ['pointerdown', 'touchend', 'keydown'].forEach((e) =>
    window.addEventListener(
      e,
      () => {
        if (!ctx || ctx.state !== 'running' || (keepAlive && keepAlive.paused)) unlock();
      },
      { capture: true, passive: true }
    )
  );
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (keepAlive) keepAlive.pause();
    } else if (ctx && !muted) {
      if (ctx.state !== 'running') ctx.resume().catch(() => {});
    }
  });
}

const ready = () => Boolean(ctx && out && sprite && ctx.state === 'running' && !muted && !document.hidden);

/** Play an effect: whoosh, whoosh2, tap, scan, tick, shutter, rip, riser, fanfare, chime, error, stamp. */
export function sfx(name, { delay = 0, gain = 1, rate = 1 } = {}) {
  if (!ready() || !SFX[name]) return;
  const [offset, length] = SFX[name];
  const s = ctx.createBufferSource();
  s.buffer = sprite;
  s.playbackRate.value = rate;
  const g = ctx.createGain();
  g.gain.value = LEVEL[name] * gain;
  s.connect(g);
  g.connect(out);
  s.start(ctx.currentTime + delay, offset, length);
}

/** A short buzz on phones that have it (Android; iPhone ignores it). */
export function buzz(p = 30) {
  try {
    if (!muted && navigator.vibrate) navigator.vibrate(p);
  } catch {
    /* no vibration */
  }
}

export const isMuted = () => muted;
export function setMuted(v) {
  muted = Boolean(v);
  try {
    localStorage.setItem(KEY, muted ? 'off' : 'on');
  } catch {
    /* private mode */
  }
  if (ctx) {
    if (muted) ctx.suspend().catch(() => {});
    else ctx.resume().catch(() => {});
  }
  if (muted && keepAlive) keepAlive.pause();
  if (!muted) unlock();
  subs.forEach((f) => f(muted));
}
export function onMute(f) {
  subs.add(f);
  return () => subs.delete(f);
}
