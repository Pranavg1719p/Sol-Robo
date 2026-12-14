import crypto from 'crypto';
import os from 'os';
import type { NextFunction, Request, Response } from 'express';

export interface EncryptedVaultEnvelope {
  v: 1;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  data: string;
}

const VAULT_SALT = 'sol-companion-vault-salt-v1';

function deriveVaultKey(): Buffer {
  const secretSeed =
    process.env.SOL_STATE_SECRET?.trim() ||
    `${os.hostname()}:${process.env.USER || process.env.USERNAME || 'sol'}:laptop-local-key-v1`;
  return crypto.scryptSync(secretSeed, VAULT_SALT, 32);
}

const CACHED_KEY = deriveVaultKey();

export function encryptVaultJson(payload: unknown): string {
  const plaintext = JSON.stringify(payload);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', CACHED_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  const envelope: EncryptedVaultEnvelope = {
    v: 1,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  };
  return JSON.stringify(envelope, null, 2);
}

export function decryptVaultJson<T = any>(rawContent: string): { data: T; wasEncrypted: boolean } {
  const parsed = JSON.parse(rawContent);
  if (
    parsed &&
    typeof parsed === 'object' &&
    parsed.v === 1 &&
    parsed.alg === 'aes-256-gcm' &&
    typeof parsed.iv === 'string' &&
    typeof parsed.tag === 'string' &&
    typeof parsed.data === 'string'
  ) {
    const iv = Buffer.from(parsed.iv, 'base64');
    const tag = Buffer.from(parsed.tag, 'base64');
    const ciphertext = Buffer.from(parsed.data, 'base64');

    const decipher = crypto.createDecipheriv('aes-256-gcm', CACHED_KEY, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return { data: JSON.parse(decrypted) as T, wasEncrypted: true };
  }

  // Legacy plaintext JSON -> signal caller to re-save encrypted
  return { data: parsed as T, wasEncrypted: false };
}

export function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=*, microphone=*, geolocation=(), payment=(), usb=*');
  next();
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

export function createRateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, BucketEntry>();

  // Periodic cleanup of expired entries
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of buckets.entries()) {
      if (v.resetAt <= now) buckets.delete(k);
    }
  }, Math.max(30000, windowMs)).unref?.();

  return (req: Request, res: Response, next: NextFunction) => {
    const ip =
      String(req.headers['x-forwarded-for'] || '')
        .split(',')[0]
        .trim() ||
      req.ip ||
      'local';
    const now = Date.now();
    const entry = buckets.get(ip);

    if (!entry || entry.resetAt <= now) {
      buckets.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }

    if (entry.count >= maxRequests) {
      return res.status(429).json({
        error: true,
        text: 'Thoda ruk ja bhai, bahut fast bol raha hai! 2 second me firse bol.',
      });
    }

    entry.count += 1;
    return next();
  };
}

export function sanitizeUserPrompt(input: unknown, maxLength = 2000): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLength);
}
