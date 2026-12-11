// Secrets at rest: one data key, from the environment (Coolify) when set, otherwise a file in /data.
// DATA_KEY lives outside the /data volume, so a copy of the volume alone does not open what it seals.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 32-byte key from env NAME (base64), else from dataDir/file (created once, mode 0600).
 * When the env key exists and the old file is still there, it comes back as { old, file } so the caller
 * can re-seal what the old key protected and then delete the file.
 */
export function keyFrom(name, dataDir, file) {
  const p = join(dataDir, file);
  let fileKey = null;
  try {
    const k = readFileSync(p);
    if (k.length >= 32) fileKey = k.subarray(0, 32);
  } catch {
    /* none yet */
  }
  const env = String(process.env[name] || '').trim();
  if (env) {
    const k = Buffer.from(env, 'base64');
    if (k.length !== 32) throw new Error(`${name} debe ser base64 de 32 bytes (openssl rand -base64 32).`);
    return fileKey ? { key: k, from: 'env', old: fileKey, file: p } : { key: k, from: 'env' };
  }
  if (fileKey) return { key: fileKey, from: 'file' };
  const k = randomBytes(32);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(p, k, { mode: 0o600 });
  return { key: k, from: 'file' };
}

export function seal(key, text) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}

export function open(key, b64) {
  const b = Buffer.from(String(b64), 'base64');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
