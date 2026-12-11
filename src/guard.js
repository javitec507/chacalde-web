// This site only runs on chacalde.com. A copy hosted on another domain shows a notice instead of the page,
// and anything it manages to generate carries a watermark. (Code in a browser can always be copied:
// this makes a copy useless and obvious, it is not a lock.)
const h = (s) => {
  let x = 0x811c9dc5;
  for (const ch of String(s)) {
    x ^= ch.charCodeAt(0);
    x = Math.imul(x, 0x01000193) >>> 0;
  }
  return x;
};
// chacalde.com, www.chacalde.com, localhost, 127.0.0.1 (by hash, not by name)
const OK = new Set([1439778511, 3129174252, 22050618, 144953630]);

export const ours = () => typeof location === 'undefined' || OK.has(h(location.hostname)) || /\.localhost$/.test(location.hostname);

export const WATERMARK = 'COPIA NO AUTORIZADA · ORIGINAL EN CHACALDE.COM';

/** Replaces the page with a notice pointing to the real site. Returns true when it did. */
export function stopIfCopy(root) {
  if (ours()) return false;
  const el = root || document.body;
  el.innerHTML =
    '<div style="min-height:100vh;display:grid;place-items:center;background:#0a0a0a;color:#fff;font:16px system-ui,sans-serif;padding:24px;text-align:center"><div style="max-width:440px"><p style="font-size:13px;letter-spacing:.2em;text-transform:uppercase;color:#ff5a5a;margin:0 0 10px">Copia no autorizada</p><h1 style="font-size:28px;margin:0 0 12px">Esta página no es la original</h1><p style="color:#bbb;line-height:1.5;margin:0 0 20px">El Certificado de No Incapacidad y el canje del Mystery Pack existen solo en chacalde.com. No escribas aquí tus datos ni tus códigos.</p><a href="https://chacalde.com" style="display:inline-block;background:#fff;color:#000;padding:12px 18px;font-weight:700;text-decoration:none">Ir a chacalde.com</a></div></div>';
  return true;
}

/** Diagonal band over a canvas when running outside chacalde.com. */
export function markIfCopy(canvas) {
  if (ours()) return;
  const g = canvas.getContext('2d');
  const { width: w, height: hh } = canvas;
  g.save();
  g.translate(w / 2, hh / 2);
  g.rotate(-Math.atan2(hh, w));
  const size = Math.max(18, Math.round(w / 22));
  g.fillStyle = 'rgba(200,0,0,.78)';
  g.fillRect(-w, -size * 0.9, w * 2, size * 1.8);
  g.fillStyle = '#fff';
  g.font = `900 ${size}px system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(WATERMARK, 0, 0);
  g.restore();
}
