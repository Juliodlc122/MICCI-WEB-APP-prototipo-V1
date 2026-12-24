// =============================================================================
// server/security.ts — Criptografía, Email OTP, RBAC, Sanitización y Rate Limiting
// =============================================================================

import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';

export type UserRole = 'super_admin' | 'editor' | 'analyst' | 'customer';

export const ADMIN_ROLES: readonly UserRole[] = ['super_admin', 'editor', 'analyst'];

export function isAdminRole(role: string): boolean {
  return role === 'super_admin' || role === 'editor' || role === 'analyst';
}

export type Permission =
  | 'products:read'
  | 'products:write'
  | 'products:delete'
  | 'orders:read'
  | 'orders:update'
  | 'orders:export'
  | 'cms:read'
  | 'cms:edit'
  | 'cms:rollback'
  | 'uploads:write'
  | 'audit:read'
  | 'users:manage'
  | 'sessions:manage';

export const ROLE_PERMISSIONS: Record<UserRole, readonly Permission[]> = {
  super_admin: [
    'products:read',
    'products:write',
    'products:delete',
    'orders:read',
    'orders:update',
    'orders:export',
    'cms:read',
    'cms:edit',
    'cms:rollback',
    'uploads:write',
    'audit:read',
    'users:manage',
    'sessions:manage',
  ],
  editor: [
    'products:read',
    'products:write',
    'orders:read',
    'cms:read',
    'cms:edit',
    'cms:rollback',
    'uploads:write',
  ],
  analyst: ['products:read', 'orders:read', 'orders:export', 'cms:read'],
  customer: [],
};

export function getPermissionsForRole(role: string): Permission[] {
  if (role === 'super_admin' || role === 'editor' || role === 'analyst') {
    return [...ROLE_PERMISSIONS[role]];
  }
  return [];
}

export function hasPermission(role: string, permission: Permission): boolean {
  return getPermissionsForRole(role).includes(permission);
}

// -----------------------------------------------------------------------------
// Hashing de Contraseñas (scrypt + salt aleatorio 16B + timingSafeEqual)
// -----------------------------------------------------------------------------

const SCRYPT_KEYLEN = 64;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, SCRYPT_PARAMS).toString('hex');
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!password || !storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, nStr, rStr, pStr, salt, expectedHex] = parts;
  const N = Number(nStr);
  const r = Number(rStr);
  const p = Number(pStr);
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !expectedHex) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, expectedBuf.length, { N, r, p });
  if (derivedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derivedBuf, expectedBuf);
}

// -----------------------------------------------------------------------------
// Tokens Opacos y Hashing SHA-256
// -----------------------------------------------------------------------------

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// -----------------------------------------------------------------------------
// Verificación en Dos Pasos por Correo (Email OTP de 6 dígitos)
// Los códigos jamás se guardan en texto plano; se protegen con HMAC-SHA256.
// -----------------------------------------------------------------------------

export function generateEmailOtpCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

export function hashEmailOtpCode(challengeId: string, code: string, secret: string): string {
  const normalized = String(code || '').replace(/\s+/g, '');
  return crypto
    .createHmac('sha256', secret)
    .update(`micci-email-otp:${challengeId}:${normalized}`)
    .digest('hex');
}

export function verifyEmailOtpHash(
  challengeId: string,
  submittedCode: string,
  expectedHash: string,
  secret: string,
): boolean {
  const normalized = String(submittedCode || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalized) || !expectedHash) return false;
  const candidateHex = hashEmailOtpCode(challengeId, normalized, secret);
  const candidateBuf = Buffer.from(candidateHex, 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (candidateBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(candidateBuf, expectedBuf);
}

export function maskEmailAddress(email: string): string {
  const normalized = String(email || '').trim().toLowerCase();
  const atIndex = normalized.indexOf('@');
  if (atIndex <= 0) return '***';
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  const firstChar = local[0] || '*';
  return `${firstChar}***@${domain}`;
}

// -----------------------------------------------------------------------------
// Sanitización XSS / NoSQL Injection / URLs Seguras
// -----------------------------------------------------------------------------

export function sanitizeText(value: unknown, maxLength = 500): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[<>${}]/g, '')
    .trim()
    .slice(0, maxLength);
}

export function sanitizeUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  // Permitir únicamente rutas locales seguras sin traversal o HTTPS explícito
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.includes('..') || /[\s<>"'`]/.test(trimmed)) {
      return '';
    }
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

export function containsNoSqlOperator(input: unknown): boolean {
  if (input === null || input === undefined) return false;
  if (typeof input !== 'object') return false;
  if (Array.isArray(input)) {
    return input.some((item) => containsNoSqlOperator(item));
  }
  for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
    if (key.startsWith('$') || key.includes('.')) return true;
    if (containsNoSqlOperator(val)) return true;
  }
  return false;
}

// -----------------------------------------------------------------------------
// Rate Limiter en Memoria (ventana deslizante + limpieza periódica de expirados)
// -----------------------------------------------------------------------------

interface RateBucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  cleanupIntervalMs?: number;
}) {
  const buckets = new Map<string, RateBucket>();
  const cleanupEveryMs = Math.max(
    1_000,
    options.cleanupIntervalMs ?? Math.max(options.windowMs, 60_000),
  );

  const pruneExpired = (now: number) => {
    for (const [k, bucket] of buckets.entries()) {
      if (bucket.resetAt <= now) {
        buckets.delete(k);
      }
    }
  };

  const timer = setInterval(() => pruneExpired(Date.now()), cleanupEveryMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (buckets.size > 1000) {
      pruneExpired(now);
    }

    const ip =
      (typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0].trim()
        : req.ip) || 'unknown';
    const key = `${options.keyPrefix}:${ip}`;
    const existing = buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      return next();
    }

    if (existing.count >= options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: 'Demasiadas solicitudes. Intenta nuevamente en unos momentos.',
        code: 'RATE_LIMITED',
      });
    }

    existing.count += 1;
    return next();
  };
}

// -----------------------------------------------------------------------------
// Bloqueo Temporal Progresivo por Correo Electrónico (Anti Fuerza Bruta)
// Tras 5 intentos fallidos consecutivos bloquea el correo 15 min (escalable).
// -----------------------------------------------------------------------------

interface EmailLockoutEntry {
  consecutiveFailures: number;
  lockCount: number;
  lockedUntil: number;
  lastFailureAt: number;
}

export interface LoginLockoutTracker {
  checkLocked(email: string, now?: number): { locked: boolean; retryAfterSeconds: number };
  recordFailure(email: string, now?: number): {
    consecutiveFailures: number;
    locked: boolean;
    retryAfterSeconds: number;
  };
  clear(email: string): void;
  prune(now?: number): number;
}

export function createLoginLockoutTracker(options?: {
  maxFailures?: number;
  baseLockMs?: number;
  maxLockMs?: number;
  staleMs?: number;
}): LoginLockoutTracker {
  const maxFailures = options?.maxFailures ?? 5;
  const baseLockMs = options?.baseLockMs ?? 15 * 60 * 1000; // 15 minutos
  const maxLockMs = options?.maxLockMs ?? 60 * 60 * 1000; // 60 minutos máximo progresivo
  const staleMs = options?.staleMs ?? 60 * 60 * 1000;
  const entries = new Map<string, EmailLockoutEntry>();

  const normalizeKey = (email: string) => String(email || '').trim().toLowerCase();

  const prune = (now = Date.now()): number => {
    let removed = 0;
    for (const [key, entry] of entries.entries()) {
      const lockExpired = entry.lockedUntil <= now;
      const isStale = now - entry.lastFailureAt >= staleMs;
      if (lockExpired && isStale) {
        entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  };

  const timer = setInterval(() => prune(Date.now()), 5 * 60 * 1000);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return {
    checkLocked(email: string, now = Date.now()) {
      const key = normalizeKey(email);
      if (!key) return { locked: false, retryAfterSeconds: 0 };
      const entry = entries.get(key);
      if (!entry) return { locked: false, retryAfterSeconds: 0 };
      if (entry.lockedUntil > now) {
        return {
          locked: true,
          retryAfterSeconds: Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000)),
        };
      }
      return { locked: false, retryAfterSeconds: 0 };
    },

    recordFailure(email: string, now = Date.now()) {
      const key = normalizeKey(email);
      if (!key) return { consecutiveFailures: 0, locked: false, retryAfterSeconds: 0 };
      if (entries.size > 2000) prune(now);

      const prev = entries.get(key);
      const resetWindow = prev && prev.lockedUntil <= now && now - prev.lastFailureAt >= staleMs;
      const entry: EmailLockoutEntry =
        !prev || resetWindow
          ? { consecutiveFailures: 0, lockCount: 0, lockedUntil: 0, lastFailureAt: now }
          : { ...prev };

      entry.consecutiveFailures += 1;
      entry.lastFailureAt = now;

      let locked = false;
      let retryAfterSeconds = 0;
      if (entry.consecutiveFailures >= maxFailures && entry.consecutiveFailures % maxFailures === 0) {
        entry.lockCount += 1;
        const durationMs = Math.min(maxLockMs, baseLockMs * Math.pow(2, entry.lockCount - 1));
        entry.lockedUntil = now + durationMs;
        locked = true;
        retryAfterSeconds = Math.max(1, Math.ceil(durationMs / 1000));
      }

      entries.set(key, entry);
      return {
        consecutiveFailures: entry.consecutiveFailures,
        locked,
        retryAfterSeconds,
      };
    },

    clear(email: string) {
      const key = normalizeKey(email);
      if (key) entries.delete(key);
    },

    prune,
  };
}

// -----------------------------------------------------------------------------
// Cabeceras HTTP de Seguridad (CSP, HSTS condicional, nosniff, Referrer-Policy)
// -----------------------------------------------------------------------------

export function securityHeadersMiddleware(isProduction: boolean) {
  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(self), payment=(), usb=()',
    );

    // Content Security Policy estricta sin unsafe-eval ni scripts inline no autorizados
    const connectSrc = isProduction
      ? "connect-src 'self' https://nominatim.openstreetmap.org"
      : "connect-src 'self' https://nominatim.openstreetmap.org ws: wss:";
    const csp = [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob: https://*.tile.openstreetmap.org",
      connectSrc,
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; ');
    res.setHeader('Content-Security-Policy', csp);

    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    if (isProduction && isHttps) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
    }

    next();
  };
}
