// Mystery Pack · página de canje (chacalde.com/canje, only while the campaign is on; the console has a preview).
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import Lobby from './Lobby.jsx';
import { loadFonts } from './lib.js';
import { setSpriteUrl } from './sound.js';
import './canje.css';
import { stopIfCopy } from '../guard.js';

// Make copying the card art a chore: no right-click menu (except in the text fields), no dragging images
// out, no long-press "save image" on phones (CSS), no Ctrl/Cmd+S. Not a lock, a deterrent.
document.addEventListener('contextmenu', (e) => {
  if (!(e.target instanceof Element && e.target.closest('input, textarea'))) e.preventDefault();
});
document.addEventListener('dragstart', (e) => {
  if (e.target instanceof Element && (e.target.tagName === 'IMG' || e.target.closest('.holo, .sample-card, .rv-card, .cardbox, .pk'))) e.preventDefault();
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) e.preventDefault();
});

const root = document.getElementById('app');
if (!stopIfCopy(root)) {
  const cfg = JSON.parse(root.dataset.cfg);
  loadFonts(cfg.assets);
  setSpriteUrl(cfg.sfx || `${cfg.assets}/sfx.mp3`);
  createRoot(root).render(cfg.lobby ? <Lobby cfg={cfg} /> : <App cfg={cfg} />);
}
