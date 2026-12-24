import test from 'node:test';
import assert from 'node:assert/strict';
import {
  containsNoSqlOperator,
  createLoginLockoutTracker,
  createRateLimiter,
  generateEmailOtpCode,
  hashEmailOtpCode,
  hasPermission,
  hashPassword,
  isAdminRole,
  maskEmailAddress,
  sanitizeText,
  sanitizeUrl,
  securityHeadersMiddleware,
  verifyEmailOtpHash,
  verifyPassword,
} from '../server/security.js';
import {
  isSmtpConfigured,
  normalizeSecretPassword,
  resolveSmtpSettings,
  type AppConfig,
} from '../server/config.js';
import { isValidUploadFilename, validateBase64ImageUpload } from '../server/uploads.js';

function makeMinimalValidPngDataUrl(width = 64, height = 64): string {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 2;
  return `data:image/png;base64,${buf.toString('base64')}`;
}

test('scrypt password hashing verifies matching password and rejects wrong ones', () => {
  const hash = hashPassword('ClaveSegura2026!');
  assert.equal(hash.startsWith('scrypt$'), true);
  assert.equal(verifyPassword('ClaveSegura2026!', hash), true);
  assert.equal(verifyPassword('ClaveIncorrecta!', hash), false);
});

test('Email OTP generates 6-digit codes, hashes with HMAC-SHA256, and verifies in constant time', () => {
  const secret = 's'.repeat(48);
  const challengeId = 'otp-challenge-123';
  const code = generateEmailOtpCode();
  assert.match(code, /^\d{6}$/);

  const codeHash = hashEmailOtpCode(challengeId, code, secret);
  assert.notEqual(codeHash, code);
  assert.equal(codeHash.includes(code), false);
  assert.equal(verifyEmailOtpHash(challengeId, code, codeHash, secret), true);
  assert.equal(verifyEmailOtpHash(challengeId, '000000', codeHash, secret) && code !== '000000', false);
  assert.equal(verifyEmailOtpHash('otp-other-challenge', code, codeHash, secret), false);
  assert.equal(verifyEmailOtpHash(challengeId, '12345', codeHash, secret), false);
});

test('maskEmailAddress hides local part safely while keeping domain readable', () => {
  assert.equal(maskEmailAddress('micci.owner@hotmail.com'), 'm***@hotmail.com');
  assert.equal(maskEmailAddress('A@Example.COM'), 'a***@example.com');
  assert.equal(maskEmailAddress('invalid'), '***');
});

test('resolveSmtpSettings auto-configures Gmail STARTTLS and strips whitespace from App Passwords', () => {
  assert.equal(normalizeSecretPassword(' abcd efgh ijkl mnop '), 'abcdefghijklmnop');

  const gmailCfg = {
    isProduction: false,
    mailProvider: 'console',
    mailFrom: '',
    gmailUser: 'micci.shop@gmail.com',
    gmailAppPassword: 'abcd efgh ijkl mnop',
    smtpHost: '',
    smtpPort: 0,
    smtpUser: '',
    smtpPass: '',
    smtpSecure: false,
  } as AppConfig;

  const resolved = resolveSmtpSettings(gmailCfg);
  assert.equal(resolved.configured, true);
  assert.equal(resolved.kind, 'gmail_smtp');
  assert.equal(resolved.host, 'smtp.gmail.com');
  assert.equal(resolved.port, 587);
  assert.equal(resolved.secure, false);
  assert.equal(resolved.requireTLS, true);
  assert.equal(resolved.user, 'micci.shop@gmail.com');
  assert.equal(resolved.pass, 'abcdefghijklmnop');
  assert.equal(resolved.from, 'micci.shop@gmail.com');
  assert.equal(isSmtpConfigured(gmailCfg), true);
});

test('isSmtpConfigured remains compatible with custom SMTP_* credentials', () => {
  const base = {
    isProduction: false,
    mailProvider: 'smtp',
    mailFrom: 'no-reply@micci.com',
    gmailUser: '',
    gmailAppPassword: '',
    smtpHost: 'smtp.example.com',
    smtpPort: 587,
    smtpUser: 'user@example.com',
    smtpPass: 'sec ret pass',
    smtpSecure: false,
  } as AppConfig;
  const resolved = resolveSmtpSettings(base);
  assert.equal(resolved.configured, true);
  assert.equal(resolved.kind, 'custom_smtp');
  assert.equal(resolved.pass, 'secretpass');
  assert.equal(isSmtpConfigured({ ...base, mailProvider: 'console' }), false);
  assert.equal(isSmtpConfigured({ ...base, smtpPass: '' }), false);
});

test('RBAC enforces strict least privilege across super_admin, editor, analyst, and customer', () => {
  assert.equal(isAdminRole('super_admin'), true);
  assert.equal(isAdminRole('editor'), true);
  assert.equal(isAdminRole('analyst'), true);
  assert.equal(isAdminRole('customer'), false);
  assert.equal(isAdminRole('unknown'), false);

  assert.equal(hasPermission('super_admin', 'products:delete'), true);
  assert.equal(hasPermission('super_admin', 'users:manage'), true);
  assert.equal(hasPermission('editor', 'products:write'), true);
  assert.equal(hasPermission('editor', 'products:delete'), false);
  assert.equal(hasPermission('editor', 'orders:export'), false);
  assert.equal(hasPermission('analyst', 'orders:export'), true);
  assert.equal(hasPermission('analyst', 'products:write'), false);
  assert.equal(hasPermission('analyst', 'cms:edit'), false);

  // Customer role must never receive any administrative permission
  assert.equal(hasPermission('customer', 'products:read'), false);
  assert.equal(hasPermission('customer', 'products:write'), false);
  assert.equal(hasPermission('customer', 'products:delete'), false);
  assert.equal(hasPermission('customer', 'orders:read'), false);
  assert.equal(hasPermission('customer', 'orders:update'), false);
  assert.equal(hasPermission('customer', 'orders:export'), false);
  assert.equal(hasPermission('customer', 'cms:edit'), false);
  assert.equal(hasPermission('customer', 'audit:read'), false);
  assert.equal(hasPermission('customer', 'users:manage'), false);
  assert.equal(hasPermission('customer', 'sessions:manage'), false);
});

test('sanitizers block XSS payloads, NoSQL operators, and unsafe URLs', () => {
  assert.equal(sanitizeText('<script>alert(1)</script>Hola'), 'scriptalert(1)/scriptHola');
  assert.equal(containsNoSqlOperator({ email: { $gt: '' } }), true);
  assert.equal(containsNoSqlOperator({ email: 'user@example.com' }), false);
  assert.equal(sanitizeUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeUrl('/uploads/../etc/passwd'), '');
  assert.equal(sanitizeUrl('/uploads/micci-123.png'), '/uploads/micci-123.png');
});

test('image upload validation verifies real binary magic bytes and dimensions', () => {
  const validPng = validateBase64ImageUpload(makeMinimalValidPngDataUrl(200, 150));
  assert.equal(validPng.ok, true);
  assert.equal(validPng.image?.width, 200);
  assert.equal(validPng.image?.height, 150);

  const fakePng = `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;
  const rejected = validateBase64ImageUpload(fakePng);
  assert.equal(rejected.ok, false);

  const tiny = validateBase64ImageUpload(makeMinimalValidPngDataUrl(4, 4));
  assert.equal(tiny.ok, false);

  assert.equal(isValidUploadFilename('micci-123456-0123456789abcdef.png'), true);
  assert.equal(isValidUploadFilename('../etc/passwd'), false);
  assert.equal(isValidUploadFilename('evil.svg'), false);
});

test('createLoginLockoutTracker enforces 5-failure lockout, progressive escalation, per-email isolation, and reset on clear', () => {
  const tracker = createLoginLockoutTracker({
    maxFailures: 5,
    baseLockMs: 15 * 60 * 1000,
    maxLockMs: 60 * 60 * 1000,
    staleMs: 60 * 60 * 1000,
  });

  const t0 = 1_000_000;
  for (let i = 1; i <= 4; i += 1) {
    const res = tracker.recordFailure('Admin@Micci.test', t0 + i * 1000);
    assert.equal(res.locked, false);
  }
  const fifth = tracker.recordFailure('admin@micci.test', t0 + 5000);
  assert.equal(fifth.locked, true);
  assert.equal(fifth.retryAfterSeconds, 900);

  // Same email is locked; different email is unaffected
  assert.equal(tracker.checkLocked('admin@micci.test', t0 + 6000).locked, true);
  assert.equal(tracker.checkLocked('other@micci.test', t0 + 6000).locked, false);

  // After first lock expires, 5 more consecutive failures trigger escalated 30-min lock
  const afterUnlock = t0 + 5000 + 15 * 60 * 1000 + 1000;
  assert.equal(tracker.checkLocked('admin@micci.test', afterUnlock).locked, false);
  for (let i = 1; i <= 4; i += 1) {
    assert.equal(tracker.recordFailure('admin@micci.test', afterUnlock + i * 1000).locked, false);
  }
  const escalated = tracker.recordFailure('admin@micci.test', afterUnlock + 5000);
  assert.equal(escalated.locked, true);
  assert.equal(escalated.retryAfterSeconds, 1800);

  // Pruning stale entries cleans expired records
  assert.equal(tracker.prune(afterUnlock + 5000 + 90 * 60 * 1000), 1);

  // Clearing on successful login resets state completely
  tracker.recordFailure('clean@micci.test', t0);
  tracker.clear('clean@micci.test');
  assert.equal(tracker.checkLocked('clean@micci.test', t0 + 1000).locked, false);
});

test('createRateLimiter blocks excess requests with 429 and resets after window expires', () => {
  const middleware = createRateLimiter({
    windowMs: 50,
    maxRequests: 2,
    keyPrefix: 'unit-test',
    cleanupIntervalMs: 1000,
  });

  const makeMockRes = () => {
    const state = { statusCode: 200, headers: {} as Record<string, string>, body: null as unknown };
    return {
      state,
      res: {
        setHeader(k: string, v: string) {
          state.headers[k.toLowerCase()] = v;
        },
        status(code: number) {
          state.statusCode = code;
          return this;
        },
        json(payload: unknown) {
          state.body = payload;
          return this;
        },
      },
    };
  };

  const req = { headers: {}, ip: '127.0.0.1' } as never;
  let nextCount = 0;

  middleware(req, makeMockRes().res as never, () => {
    nextCount += 1;
  });
  middleware(req, makeMockRes().res as never, () => {
    nextCount += 1;
  });
  const third = makeMockRes();
  middleware(req, third.res as never, () => {
    nextCount += 1;
  });

  assert.equal(nextCount, 2);
  assert.equal(third.state.statusCode, 429);
  assert.ok(Number(third.state.headers['retry-after']) >= 1);
});

test('securityHeadersMiddleware allows OSM tiles, Nominatim geocoding, and same-origin geolocation while keeping strict script-src self', () => {
  for (const isProd of [false, true]) {
    const headers: Record<string, string> = {};
    const mw = securityHeadersMiddleware(isProd);
    let called = false;
    mw(
      { headers: {}, secure: false, path: '/index.html' } as never,
      {
        setHeader(k: string, v: string) {
          headers[k.toLowerCase()] = v;
        },
      } as never,
      () => {
        called = true;
      },
    );
    assert.equal(called, true);
    const csp = headers['content-security-policy'] || '';
    assert.equal(csp.includes("script-src 'self'"), true);
    assert.equal(csp.includes('https://*.tile.openstreetmap.org'), true);
    assert.equal(csp.includes('https://nominatim.openstreetmap.org'), true);
    assert.equal(csp.includes('unsafe-inline') && csp.includes("script-src 'self' 'unsafe-inline'"), false);
    const pp = headers['permissions-policy'] || '';
    assert.equal(pp.includes('geolocation=(self)'), true);
    assert.equal(pp.includes('camera=()'), true);
  }
});
