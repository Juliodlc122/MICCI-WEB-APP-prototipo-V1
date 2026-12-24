// =============================================================================
// server/auth.ts — Autenticación, Cookies HttpOnly, CSRF, Bootstrap, Email OTP y RBAC
// Reglas exactas de verificación por correo (código numérico de 6 dígitos):
// - Login normal: SIN código OTP (acceso directo con correo + contraseña válidos).
// - Creación de usuario (bootstrap super_admin y alta RBAC): CON código OTP al correo.
// - Recuperación de contraseña y cambio de contraseña en panel: CON código OTP al correo.
// =============================================================================

import crypto from 'node:crypto';
import type { Request, Response, NextFunction, Router } from 'express';
import express from 'express';
import { isSmtpConfigured, type AppConfig } from './config.js';
import type {
  MicciRepository,
  UserRecord,
  AdminSessionRecord,
  EmailOtpChallengeRecord,
} from './db.js';
import {
  createLoginLockoutTracker,
  createRateLimiter,
  generateEmailOtpCode,
  generateOpaqueToken,
  getPermissionsForRole,
  hashEmailOtpCode,
  hashPassword,
  hashToken,
  hasPermission,
  isAdminRole,
  maskEmailAddress,
  verifyEmailOtpHash,
  verifyPassword,
  type Permission,
} from './security.js';
import {
  createMailer,
  SmtpDeliveryError,
  type EmailOtpPurpose,
  type MailerService,
} from './mailer.js';
import { validateCreateUserInput, validateEmail, validatePasswordStrength } from './validation.js';
import { recordAudit } from './audit.js';

export const SESSION_COOKIE_NAME = 'micci_sid';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 horas
export const EMAIL_OTP_TTL_MS = 10 * 60 * 1000; // 10 minutos
const EMAIL_OTP_MAX_ATTEMPTS = 5;
const EMAIL_OTP_MAX_RESENDS = 5;

export interface AuthContext {
  user: UserRecord;
  session: AdminSessionRecord;
  permissions: Permission[];
}

export type AuthenticatedRequest = Request & {
  auth?: AuthContext;
  requestId?: string;
};

function isHttpsRequest(req: Request, config: AppConfig): boolean {
  if (config.isProduction) return true;
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return proto.includes('https');
}

function resolveSameSiteAttributes(req: Request, config: AppConfig): string[] {
  const secure = isHttpsRequest(req, config);
  if (config.cookieSameSite === 'strict') {
    return secure ? ['Secure', 'SameSite=Strict'] : ['SameSite=Strict'];
  }
  if (config.cookieSameSite === 'none' && secure) {
    return ['Secure', 'SameSite=None', 'Partitioned'];
  }
  return secure ? ['Secure', 'SameSite=Lax'] : ['SameSite=Lax'];
}

export function setSessionCookie(
  req: Request,
  res: Response,
  config: AppConfig,
  rawToken: string,
): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    ...resolveSameSiteAttributes(req, config),
  ];
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response, config: AppConfig): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    ...resolveSameSiteAttributes(req, config),
  ];
  res.append('Set-Cookie', parts.join('; '));
}

function sanitizeUserPublic(user: UserRecord) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    status: user.status,
    emailOtpEnabled: user.emailOtpEnabled !== false,
    permissions: getPermissionsForRole(user.role),
    createdAt: user.createdAt,
  };
}

function resolveMailerHttpError(err: unknown, fallbackMessage: string): { status: number; error: string } {
  if (err instanceof SmtpDeliveryError) {
    return {
      status: 502,
      error: `Error al enviar correo con Gmail/SMTP: ${err.detail}`,
    };
  }
  if (err instanceof Error && err.message.startsWith('SMTP_SEND_FAILED')) {
    return {
      status: 502,
      error: `Error al enviar correo con Gmail/SMTP: ${err.message.replace(/^SMTP_SEND_FAILED:\s*/, '')}`,
    };
  }
  if (err instanceof Error && err.message.startsWith('SMTP_NOT_CONFIGURED')) {
    return {
      status: 503,
      error:
        'El servicio de correo Gmail/SMTP no está configurado en producción. Configura GMAIL_USER y GMAIL_APP_PASSWORD (o SMTP_*).',
    };
  }
  return {
    status: 503,
    error: fallbackMessage,
  };
}

export function createAuthMiddleware(repo: MicciRepository, config: AppConfig) {
  const loadSession = async (req: AuthenticatedRequest): Promise<AuthContext | null> => {
    const rawCookie = req.cookies?.[SESSION_COOKIE_NAME];
    if (!rawCookie || typeof rawCookie !== 'string') return null;

    const tokenHash = hashToken(rawCookie);
    const session = await repo.findSessionByTokenHash(tokenHash);
    if (!session || session.revokedAt) return null;
    if (Date.parse(session.expiresAt) <= Date.now()) return null;
    if (!session.emailVerified) return null;

    const user = await repo.findUserById(session.userId);
    if (!user || user.status !== 'active') return null;

    return {
      user,
      session,
      permissions: getPermissionsForRole(user.role),
    };
  };

  const requireAuth = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const ctx = await loadSession(req);
      if (!ctx) {
        return res.status(401).json({ error: 'Autenticación requerida.' });
      }
      req.auth = ctx;
      return next();
    } catch {
      return res.status(503).json({ error: 'Servicio de autenticación no disponible.' });
    }
  };

  const requireCsrf = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      return next();
    }
    const origin = req.headers.origin;
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim();
    if (origin) {
      try {
        const originHost = new URL(origin).host;
        const allowedByHost = hostHeader && originHost === hostHeader;
        const allowedByConfig = config.allowedOrigins.includes(origin);
        if (!allowedByHost && !allowedByConfig) {
          return res.status(403).json({ error: 'Origen de solicitud no autorizado (CSRF).' });
        }
      } catch {
        return res.status(403).json({ error: 'Cabecera Origin inválida.' });
      }
    }

    const requestedWith = req.headers['x-requested-with'];
    if (requestedWith !== 'MICCI-Admin' && requestedWith !== 'MICCI-Client') {
      return res.status(403).json({ error: 'Cabecera anti-CSRF requerida.' });
    }

    if (req.auth) {
      const submittedToken = String(req.headers['x-csrf-token'] || '');
      const expectedToken = req.auth.session.csrfToken;
      const a = Buffer.from(submittedToken, 'utf8');
      const b = Buffer.from(expectedToken, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(403).json({ error: 'Token CSRF inválido.' });
      }
    }
    return next();
  };

  const requirePermission = (permission: Permission) => {
    return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      if (!req.auth) {
        return res.status(401).json({ error: 'Autenticación requerida.' });
      }
      if (!hasPermission(req.auth.user.role, permission)) {
        await recordAudit(repo, {
          req,
          actor: req.auth.user,
          action: 'rbac.denied',
          resource: `${req.method} ${req.path}`,
          outcome: 'denied',
          details: { requiredPermission: permission },
        });
        return res.status(403).json({ error: 'No tienes permisos para realizar esta acción.' });
      }
      return next();
    };
  };

  const requireAdminRole = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ) => {
    if (!req.auth) {
      return res.status(401).json({ error: 'Autenticación requerida.' });
    }
    if (!isAdminRole(req.auth.user.role)) {
      await recordAudit(repo, {
        req,
        actor: req.auth.user,
        action: 'rbac.admin_denied',
        resource: `${req.method} ${req.path}`,
        outcome: 'denied',
      });
      return res.status(403).json({ error: 'No tienes permisos para acceder a esta sección.' });
    }
    return next();
  };

  return { loadSession, requireAuth, requireCsrf, requirePermission, requireAdminRole };
}

export async function seedEnvInitialAdminIfConfigured(
  repo: MicciRepository,
  config: AppConfig,
): Promise<void> {
  if (!config.initialAdminEmail || !config.initialAdminPassword) return;
  const superAdminCount = await repo.countSuperAdmins();
  if (superAdminCount > 0) return;

  const email = validateEmail(config.initialAdminEmail);
  const passCheck = validatePasswordStrength(config.initialAdminPassword);
  if (!email || !passCheck.ok) {
    console.warn('[AUTH] INITIAL_ADMIN_EMAIL o INITIAL_ADMIN_PASSWORD no cumplen requisitos mínimos.');
    return;
  }

  const now = new Date().toISOString();
  await repo.createUser({
    id: `usr-${crypto.randomBytes(6).toString('hex')}`,
    email,
    name: 'Administrador Principal',
    role: 'super_admin',
    status: 'active',
    passwordHash: hashPassword(config.initialAdminPassword),
    emailOtpEnabled: true,
    createdAt: now,
    updatedAt: now,
  });
}

export function createAuthRouter(
  repo: MicciRepository,
  config: AppConfig,
  customMailer?: MailerService,
): Router {
  const router = express.Router();
  const mailer = customMailer || createMailer(config);
  const { loadSession, requireAuth, requireCsrf, requirePermission } = createAuthMiddleware(
    repo,
    config,
  );

  const loginRateLimit = createRateLimiter({
    windowMs: 60_000,
    maxRequests: config.isTest ? 100 : 20,
    keyPrefix: 'auth-login',
  });

  const otpVerifyRateLimit = createRateLimiter({
    windowMs: 60_000,
    maxRequests: config.isTest ? 100 : 15,
    keyPrefix: 'auth-otp-verify',
  });

  const otpResendRateLimit = createRateLimiter({
    windowMs: 60_000,
    maxRequests: config.isTest ? 100 : 6,
    keyPrefix: 'auth-otp-resend',
  });

  const emailLoginLockout = createLoginLockoutTracker({
    maxFailures: 5,
    baseLockMs: 15 * 60 * 1000,
  });

  async function issueSession(
    req: Request,
    res: Response,
    user: UserRecord,
  ): Promise<{ session: AdminSessionRecord }> {
    const rawToken = generateOpaqueToken(32);
    const csrfToken = generateOpaqueToken(24);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();

    const session: AdminSessionRecord = {
      id: `ses-${crypto.randomBytes(6).toString('hex')}`,
      tokenHash: hashToken(rawToken),
      csrfToken,
      userId: user.id,
      role: user.role,
      emailVerified: true,
      createdAt: now.toISOString(),
      expiresAt,
      revokedAt: null,
      userAgentSummary: String(req.headers['user-agent'] || 'unknown').slice(0, 120),
    };

    await repo.createSession(session);
    setSessionCookie(req, res, config, rawToken);
    return { session };
  }

  function buildDevOtpPreview(devOtpCode?: string) {
    if (config.isProduction || !devOtpCode) return {};
    return {
      devOtpPreview: {
        code: devOtpCode,
        notice:
          'Modo prueba local: Gmail/SMTP aún no está configurado en el servidor (configura GMAIL_USER y GMAIL_APP_PASSWORD en Secrets para envío real).',
      },
    };
  }

  async function createAndSendEmailOtp(
    user: UserRecord,
    purpose: EmailOtpPurpose,
    requestedByUserId?: string,
  ) {
    await repo.invalidatePendingEmailOtpsForUser(user.id, purpose);

    const challengeId = `otp-${crypto.randomBytes(24).toString('hex')}`;
    const code = generateEmailOtpCode();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + EMAIL_OTP_TTL_MS).toISOString();

    const challenge: EmailOtpChallengeRecord = {
      id: challengeId,
      purpose,
      userId: user.id,
      email: user.email,
      ...(requestedByUserId ? { requestedByUserId } : {}),
      codeHash: hashEmailOtpCode(challengeId, code, config.authSecret),
      attempts: 0,
      maxAttempts: EMAIL_OTP_MAX_ATTEMPTS,
      resendCount: 0,
      lastSentAt: now.toISOString(),
      createdAt: now.toISOString(),
      expiresAt,
      usedAt: null,
    };

    const delivery = await mailer.sendVerificationOtp({
      to: user.email,
      recipientName: user.name,
      code,
      expiresMinutes: Math.round(EMAIL_OTP_TTL_MS / 60_000),
      purpose,
    });

    await repo.createEmailOtpChallenge(challenge);

    return {
      challengeId,
      purpose,
      maskedEmail: maskEmailAddress(user.email),
      expiresInSeconds: Math.round(EMAIL_OTP_TTL_MS / 1000),
      resendCooldownSeconds: Math.max(1, Math.round(config.otpResendCooldownMs / 1000)),
      deliveryMode: delivery.deliveryMode,
      ...buildDevOtpPreview(delivery.devOtpCode),
    };
  }

  async function verifyOtpChallengeCode(params: {
    req: Request;
    res: Response;
    challenge: EmailOtpChallengeRecord | null;
    expectedPurpose: EmailOtpPurpose;
    code: string;
    expectedUserId?: string;
    allowPendingUser?: boolean;
  }): Promise<{ ok: true; challenge: EmailOtpChallengeRecord; user: UserRecord } | { ok: false }> {
    const { req, res, challenge, expectedPurpose, code, expectedUserId, allowPendingUser } = params;

    if (!challenge || challenge.purpose !== expectedPurpose) {
      res.status(401).json({ error: 'Código inválido o expirado. Solicita uno nuevo.' });
      return { ok: false };
    }

    if (expectedUserId && challenge.userId !== expectedUserId) {
      res.status(403).json({ error: 'Este código no corresponde a tu cuenta.' });
      return { ok: false };
    }

    if (challenge.usedAt) {
      res.status(401).json({ error: 'Este código ya fue utilizado. Solicita uno nuevo.' });
      return { ok: false };
    }

    if (Date.parse(challenge.expiresAt) <= Date.now()) {
      res.status(401).json({
        error: 'El código de verificación expiró. Solicita un nuevo código.',
        code: 'OTP_EXPIRED',
      });
      return { ok: false };
    }

    if (challenge.attempts >= challenge.maxAttempts) {
      res.status(429).json({
        error: 'Código bloqueado por demasiados intentos fallidos. Inicia el proceso nuevamente.',
        code: 'OTP_LOCKED',
      });
      return { ok: false };
    }

    const user = await repo.findUserById(challenge.userId);
    const validStatus = allowPendingUser
      ? user?.status === 'pending_verification'
      : user?.status === 'active';
    if (!user || !validStatus) {
      res.status(401).json({ error: 'Cuenta no disponible para esta verificación.' });
      return { ok: false };
    }

    const valid = verifyEmailOtpHash(challenge.id, code, challenge.codeHash, config.authSecret);
    if (!valid) {
      const nextAttempts = challenge.attempts + 1;
      await repo.updateEmailOtpChallenge(challenge.id, { attempts: nextAttempts });
      await recordAudit(repo, {
        req,
        actor: user,
        action: `auth.otp_verify.${expectedPurpose}`,
        resource: `user:${user.id}`,
        outcome: 'failure',
        details: { attempts: nextAttempts },
      });
      const remaining = Math.max(0, challenge.maxAttempts - nextAttempts);
      if (remaining === 0) {
        res.status(429).json({
          error: 'Demasiados intentos fallidos. Este código ha sido bloqueado; solicita uno nuevo.',
          code: 'OTP_LOCKED',
        });
        return { ok: false };
      }
      res.status(401).json({
        error: `Código incorrecto. Te quedan ${remaining} ${remaining === 1 ? 'intento' : 'intentos'}.`,
        remainingAttempts: remaining,
      });
      return { ok: false };
    }

    await repo.updateEmailOtpChallenge(challenge.id, { usedAt: new Date().toISOString() });
    return { ok: true, challenge, user };
  }

  async function handleOtpResend(params: {
    req: Request;
    res: Response;
    challengeId: string;
    allowedPurposes: EmailOtpPurpose[];
    expectedUserId?: string;
  }) {
    const { req, res, challengeId, allowedPurposes, expectedUserId } = params;
    if (!challengeId) {
      return res.status(400).json({ error: 'Solicitud de reenvío inválida.' });
    }

    const challenge = await repo.findEmailOtpChallengeById(challengeId);
    if (!challenge || challenge.usedAt || !allowedPurposes.includes(challenge.purpose)) {
      return res.status(401).json({ error: 'La verificación ya no es válida. Inicia el proceso nuevamente.' });
    }

    if (expectedUserId && challenge.userId !== expectedUserId) {
      return res.status(403).json({ error: 'No autorizado para reenviar este código.' });
    }

    if (challenge.attempts >= challenge.maxAttempts) {
      return res.status(429).json({
        error: 'Verificación bloqueada por demasiados intentos fallidos. Inicia el proceso nuevamente.',
        code: 'OTP_LOCKED',
      });
    }

    if (challenge.resendCount >= EMAIL_OTP_MAX_RESENDS) {
      return res.status(429).json({
        error: 'Has alcanzado el límite de reenvíos. Inicia el proceso nuevamente.',
        code: 'OTP_RESEND_LIMIT',
      });
    }

    const elapsedMs = Date.now() - Date.parse(challenge.lastSentAt);
    if (elapsedMs < config.otpResendCooldownMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((config.otpResendCooldownMs - elapsedMs) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        error: `Espera ${retryAfterSeconds} segundos antes de reenviar otro código.`,
        code: 'OTP_COOLDOWN',
        retryAfterSeconds,
      });
    }

    const user = await repo.findUserById(challenge.userId);
    const expectsPending =
      challenge.purpose === 'bootstrap' ||
      challenge.purpose === 'user_create' ||
      challenge.purpose === 'customer_register';
    const validStatus = expectsPending
      ? user?.status === 'pending_verification'
      : user?.status === 'active';
    if (!user || !validStatus) {
      return res.status(401).json({ error: 'Cuenta no disponible.' });
    }

    const newCode = generateEmailOtpCode();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + EMAIL_OTP_TTL_MS).toISOString();

    const delivery = await mailer.sendVerificationOtp({
      to: user.email,
      recipientName: user.name,
      code: newCode,
      expiresMinutes: Math.round(EMAIL_OTP_TTL_MS / 60_000),
      purpose: challenge.purpose,
    });

    await repo.updateEmailOtpChallenge(challenge.id, {
      codeHash: hashEmailOtpCode(challenge.id, newCode, config.authSecret),
      attempts: 0,
      resendCount: challenge.resendCount + 1,
      lastSentAt: now.toISOString(),
      expiresAt,
    });

    await recordAudit(repo, {
      req,
      actor: user,
      action: `auth.otp_resend.${challenge.purpose}`,
      resource: `user:${user.id}`,
      outcome: 'success',
      details: { resendCount: challenge.resendCount + 1, deliveryMode: delivery.deliveryMode },
    });

    return res.json({
      ok: true,
      challengeId: challenge.id,
      purpose: challenge.purpose,
      maskedEmail: maskEmailAddress(user.email),
      expiresInSeconds: Math.round(EMAIL_OTP_TTL_MS / 1000),
      resendCooldownSeconds: Math.max(1, Math.round(config.otpResendCooldownMs / 1000)),
      deliveryMode: delivery.deliveryMode,
      ...buildDevOtpPreview(delivery.devOtpCode),
    });
  }

  // ---------------------------------------------------------------------------
  // 1. Bootstrap único del primer super_admin (CON código OTP obligatorio al correo)
  // ---------------------------------------------------------------------------

  router.get('/bootstrap/status', async (_req, res) => {
    try {
      const count = await repo.countSuperAdmins();
      return res.json({ needsBootstrap: count === 0 });
    } catch {
      return res.status(503).json({ error: 'Base de datos no disponible.' });
    }
  });

  router.post('/bootstrap', loginRateLimit, requireCsrf, async (req, res) => {
    try {
      const existingAdmins = await repo.countSuperAdmins();
      if (existingAdmins > 0) {
        return res.status(403).json({
          error: 'El sistema ya fue inicializado. El registro público está deshabilitado.',
        });
      }

      const email = validateEmail(req.body?.email);
      const passCheck = validatePasswordStrength(req.body?.password);
      const name = String(req.body?.name || 'Administrador Principal')
        .replace(/[<>${}]/g, '')
        .trim()
        .slice(0, 80);

      if (!email) return res.status(400).json({ error: 'Ingresa un correo electrónico válido.' });
      if (!passCheck.ok || !passCheck.data) {
        return res.status(400).json({ error: passCheck.error });
      }

      if (config.isProduction && !isSmtpConfigured(config)) {
        return res.status(503).json({
          error:
            'El servicio de correo Gmail/SMTP no está configurado en producción. Configura GMAIL_USER y GMAIL_APP_PASSWORD antes de inicializar.',
        });
      }

      // Limpiar cualquier intento previo de bootstrap no verificado para evitar bloqueos
      await repo.deletePendingBootstrapSuperAdmins();

      const now = new Date().toISOString();
      const user: UserRecord = {
        id: `usr-${crypto.randomBytes(6).toString('hex')}`,
        email,
        name: name || 'Administrador Principal',
        role: 'super_admin',
        status: 'pending_verification',
        passwordHash: hashPassword(passCheck.data),
        emailOtpEnabled: true,
        createdAt: now,
        updatedAt: now,
      };

      await repo.createUser(user);
      let otpPayload;
      try {
        otpPayload = await createAndSendEmailOtp(user, 'bootstrap');
      } catch (mailErr) {
        await repo.deleteUserById(user.id);
        throw mailErr;
      }

      await recordAudit(repo, {
        req,
        actor: user,
        action: 'auth.bootstrap_otp_sent',
        resource: `user:${user.id}`,
        outcome: 'success',
        details: { deliveryMode: otpPayload.deliveryMode },
      });

      return res.status(201).json({
        status: 'otp_required',
        ...otpPayload,
      });
    } catch (err) {
      const { status, error } = resolveMailerHttpError(
        err,
        'No fue posible completar la inicialización o enviar el código de verificación.',
      );
      return res.status(status).json({ error });
    }
  });

  // Activación de bootstrap tras validar código de 6 dígitos
  router.post('/otp/verify', otpVerifyRateLimit, requireCsrf, async (req, res) => {
    try {
      const challengeId = typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';
      const code = typeof req.body?.code === 'string' ? req.body.code.replace(/\s+/g, '') : '';

      if (!challengeId || !/^\d{6}$/.test(code)) {
        return res.status(400).json({ error: 'Ingresa un código de verificación válido de 6 dígitos.' });
      }

      const challenge = await repo.findEmailOtpChallengeById(challengeId);
      const verification = await verifyOtpChallengeCode({
        req,
        res,
        challenge,
        expectedPurpose: 'bootstrap',
        code,
        allowPendingUser: true,
      });
      if (!verification.ok) return;

      const activated =
        (await repo.updateUser(verification.user.id, { status: 'active' })) || {
          ...verification.user,
          status: 'active' as const,
        };
      const { session } = await issueSession(req, res, activated);

      await recordAudit(repo, {
        req,
        actor: activated,
        action: 'auth.bootstrap_verified',
        resource: `user:${activated.id}`,
        outcome: 'success',
      });

      return res.json({
        status: 'authenticated',
        user: sanitizeUserPublic(activated),
        csrfToken: session.csrfToken,
      });
    } catch {
      return res.status(500).json({ error: 'No fue posible verificar el código.' });
    }
  });

  // Reenvío público para flujos no autenticados (bootstrap, registro cliente y password_reset) con cooldown 60s
  router.post('/otp/resend', otpResendRateLimit, requireCsrf, async (req, res) => {
    try {
      const challengeId = typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';
      return await handleOtpResend({
        req,
        res,
        challengeId,
        allowedPurposes: ['bootstrap', 'customer_register', 'password_reset'],
      });
    } catch (err) {
      const { status, error } = resolveMailerHttpError(
        err,
        'No fue posible reenviar el código de verificación.',
      );
      return res.status(status).json({ error });
    }
  });

  // ---------------------------------------------------------------------------
  // 1B. Registro público de clientes (rol customer, CON código OTP de 6 dígitos)
  // ---------------------------------------------------------------------------

  router.post('/register', loginRateLimit, requireCsrf, async (req, res) => {
    try {
      const name = String(req.body?.name || '')
        .replace(/[\u0000-\u001F\u007F<>${}]/g, '')
        .trim()
        .slice(0, 80);
      const email = validateEmail(req.body?.email);
      const passCheck = validatePasswordStrength(req.body?.password);

      if (name.length < 2) {
        return res.status(400).json({ error: 'Ingresa tu nombre completo (mínimo 2 caracteres).' });
      }
      if (!email) {
        return res.status(400).json({ error: 'Ingresa un correo electrónico válido.' });
      }
      if (!passCheck.ok || !passCheck.data) {
        return res.status(400).json({ error: passCheck.error });
      }

      if (config.isProduction && !isSmtpConfigured(config)) {
        return res.status(503).json({
          error:
            'El servicio de correo no está disponible temporalmente para verificar nuevas cuentas.',
        });
      }

      const existing = await repo.findUserByEmail(email);
      if (existing) {
        if (existing.status === 'pending_verification' && existing.role === 'customer') {
          await repo.deleteUserById(existing.id);
        } else {
          return res.status(409).json({
            error:
              'Ya existe una cuenta registrada con ese correo. Inicia sesión o recupera tu contraseña.',
          });
        }
      }

      const now = new Date().toISOString();
      const customer: UserRecord = {
        id: `usr-${crypto.randomBytes(6).toString('hex')}`,
        email,
        name,
        role: 'customer',
        status: 'pending_verification',
        passwordHash: hashPassword(passCheck.data),
        emailOtpEnabled: true,
        createdAt: now,
        updatedAt: now,
      };

      await repo.createUser(customer);
      let otpPayload;
      try {
        otpPayload = await createAndSendEmailOtp(customer, 'customer_register');
      } catch (mailErr) {
        await repo.deleteUserById(customer.id);
        throw mailErr;
      }

      await recordAudit(repo, {
        req,
        actor: customer,
        action: 'auth.customer_register_otp_sent',
        resource: `user:${customer.id}`,
        outcome: 'success',
        details: { deliveryMode: otpPayload.deliveryMode },
      });

      return res.status(201).json({
        status: 'otp_required',
        ...otpPayload,
      });
    } catch (err) {
      const { status, error } = resolveMailerHttpError(
        err,
        'No fue posible crear la cuenta o enviar el código de verificación al correo.',
      );
      return res.status(status).json({ error });
    }
  });

  router.post('/register/verify', otpVerifyRateLimit, requireCsrf, async (req, res) => {
    try {
      const challengeId =
        typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';
      const code = typeof req.body?.code === 'string' ? req.body.code.replace(/\s+/g, '') : '';

      if (!challengeId || !/^\d{6}$/.test(code)) {
        return res
          .status(400)
          .json({ error: 'Ingresa un código de verificación válido de 6 dígitos.' });
      }

      const challenge = await repo.findEmailOtpChallengeById(challengeId);
      const verification = await verifyOtpChallengeCode({
        req,
        res,
        challenge,
        expectedPurpose: 'customer_register',
        code,
        allowPendingUser: true,
      });
      if (!verification.ok) return;

      const activated =
        (await repo.updateUser(verification.user.id, { status: 'active' })) || {
          ...verification.user,
          status: 'active' as const,
        };

      // Vincular automáticamente pedidos previos de invitado realizados con este correo verificado
      const linkedOrdersCount = await repo.linkOrdersByEmailToUser(activated.email, activated.id);
      const { session } = await issueSession(req, res, activated);

      await recordAudit(repo, {
        req,
        actor: activated,
        action: 'auth.customer_register_verified',
        resource: `user:${activated.id}`,
        outcome: 'success',
        details: { linkedOrdersCount },
      });

      return res.json({
        status: 'authenticated',
        user: sanitizeUserPublic(activated),
        csrfToken: session.csrfToken,
        redirectTo: null,
        linkedOrdersCount,
      });
    } catch {
      return res.status(500).json({ error: 'No fue posible verificar el código de registro.' });
    }
  });

  // ---------------------------------------------------------------------------
  // 2. Inicio de sesión unificado por roles (SIN código OTP — acceso directo)
  // ---------------------------------------------------------------------------

  router.post('/login', loginRateLimit, requireCsrf, async (req, res) => {
    try {
      const email = validateEmail(req.body?.email);
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!email || !password) {
        return res.status(400).json({ error: 'Ingresa correo y contraseña.' });
      }

      const lockState = emailLoginLockout.checkLocked(email);
      if (lockState.locked) {
        res.setHeader('Retry-After', String(lockState.retryAfterSeconds));
        await recordAudit(repo, {
          req,
          actor: { email },
          action: 'auth.login_locked',
          resource: 'session',
          outcome: 'denied',
          details: { retryAfterSeconds: lockState.retryAfterSeconds },
        });
        return res.status(429).json({
          error:
            'Demasiados intentos fallidos consecutivos. Por seguridad, espera unos minutos antes de intentar nuevamente.',
          code: 'LOGIN_LOCKED',
          retryAfterSeconds: lockState.retryAfterSeconds,
        });
      }

      const user = await repo.findUserByEmail(email);
      const passwordMatches = Boolean(user && verifyPassword(password, user.passwordHash));

      // Mensaje estrictamente genérico ante cualquier fallo de correo, contraseña o cuenta inactiva
      if (!user || !passwordMatches || user.status === 'disabled') {
        const failureState = emailLoginLockout.recordFailure(email);
        await recordAudit(repo, {
          req,
          actor: { email },
          action: 'auth.login',
          resource: 'session',
          outcome: 'failure',
          details: {
            consecutiveFailures: failureState.consecutiveFailures,
            locked: failureState.locked,
          },
        });
        return res.status(401).json({ error: 'Correo o contraseña incorrectos.' });
      }

      if (user.status === 'pending_verification') {
        return res.status(403).json({
          error:
            'Esta cuenta aún no ha sido activada mediante el código de verificación enviado al correo.',
          code: 'ACCOUNT_PENDING_VERIFICATION',
        });
      }

      emailLoginLockout.clear(email);
      const { session } = await issueSession(req, res, user);
      const redirectTo = isAdminRole(user.role) ? '/admin.html' : null;

      await recordAudit(repo, {
        req,
        actor: user,
        action: 'auth.login',
        resource: `session:${session.id}`,
        outcome: 'success',
        details: { role: user.role },
      });

      return res.json({
        status: 'authenticated',
        user: sanitizeUserPublic(user),
        csrfToken: session.csrfToken,
        redirectTo,
      });
    } catch {
      return res.status(503).json({ error: 'No fue posible iniciar sesión.' });
    }
  });

  // Estado de sesión sin error HTTP 401 para hidratar la tienda pública silenciosamente
  router.get('/session', async (req: AuthenticatedRequest, res) => {
    try {
      const ctx = await loadSession(req);
      if (!ctx) {
        return res.json({
          authenticated: false,
          user: null,
          workspaceUrl: null,
          workspaceLabel: null,
        });
      }
      const adminAccess = isAdminRole(ctx.user.role);
      return res.json({
        authenticated: true,
        user: sanitizeUserPublic(ctx.user),
        csrfToken: ctx.session.csrfToken,
        sessionId: ctx.session.id,
        workspaceUrl: adminAccess ? '/admin.html' : null,
        workspaceLabel: adminAccess ? 'Abrir gestión de tienda' : null,
      });
    } catch {
      return res.json({
        authenticated: false,
        user: null,
        workspaceUrl: null,
        workspaceLabel: null,
      });
    }
  });

  // Estado de la sesión actual (estricto 401 si no hay sesión)
  router.get('/me', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { user, session } = req.auth!;
    const adminAccess = isAdminRole(user.role);
    return res.json({
      status: 'authenticated',
      user: sanitizeUserPublic(user),
      csrfToken: session.csrfToken,
      sessionId: session.id,
      workspaceUrl: adminAccess ? '/admin.html' : null,
      workspaceLabel: adminAccess ? 'Abrir gestión de tienda' : null,
    });
  });

  // Cerrar sesión real con revocación en base de datos
  router.post('/logout', requireAuth, requireCsrf, async (req: AuthenticatedRequest, res) => {
    const { user, session } = req.auth!;
    await repo.revokeSessionById(session.id);
    clearSessionCookie(req, res, config);
    await recordAudit(repo, {
      req,
      actor: user,
      action: 'auth.logout',
      resource: `session:${session.id}`,
      outcome: 'success',
    });
    return res.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // 3. Recuperación de contraseña desde Login (CON código OTP de 6 dígitos)
  // ---------------------------------------------------------------------------

  router.post('/password-reset/request', loginRateLimit, requireCsrf, async (req, res) => {
    try {
      const email = validateEmail(req.body?.email);
      const genericMsg =
        'Si existe una cuenta activa asociada a ese correo, recibirás un código de verificación de 6 dígitos válido por 10 minutos.';

      if (!email) {
        return res.status(400).json({ error: 'Ingresa un correo electrónico válido.' });
      }

      const user = await repo.findUserByEmail(email);
      if (!user || user.status !== 'active') {
        return res.json({
          ok: true,
          message: genericMsg,
          maskedEmail: maskEmailAddress(email),
          mailConfigured: isSmtpConfigured(config),
          resendCooldownSeconds: Math.max(1, Math.round(config.otpResendCooldownMs / 1000)),
        });
      }

      const otpPayload = await createAndSendEmailOtp(user, 'password_reset');

      await recordAudit(repo, {
        req,
        actor: user,
        action: 'auth.password_reset_otp_sent',
        resource: `user:${user.id}`,
        outcome: 'success',
        details: { deliveryMode: otpPayload.deliveryMode },
      });

      return res.json({
        ok: true,
        message: genericMsg,
        mailConfigured: isSmtpConfigured(config),
        ...otpPayload,
      });
    } catch (err) {
      const { status, error } = resolveMailerHttpError(
        err,
        'No fue posible enviar el código de recuperación al correo.',
      );
      return res.status(status).json({ error });
    }
  });

  router.post('/password-reset/confirm', otpVerifyRateLimit, requireCsrf, async (req, res) => {
    try {
      const challengeId = typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';
      const email = validateEmail(req.body?.email);
      const code = typeof req.body?.code === 'string' ? req.body.code.replace(/\s+/g, '') : '';
      const passCheck = validatePasswordStrength(req.body?.newPassword);

      if (!/^\d{6}$/.test(code)) {
        return res.status(400).json({ error: 'Ingresa un código de verificación válido de 6 dígitos.' });
      }
      if (!passCheck.ok || !passCheck.data) {
        return res.status(400).json({ error: passCheck.error });
      }

      let challenge: EmailOtpChallengeRecord | null = null;
      if (challengeId) {
        challenge = await repo.findEmailOtpChallengeById(challengeId);
      } else if (email) {
        challenge = await repo.findLatestActiveOtpForEmail(email, 'password_reset');
      }

      const verification = await verifyOtpChallengeCode({
        req,
        res,
        challenge,
        expectedPurpose: 'password_reset',
        code,
        allowPendingUser: false,
      });
      if (!verification.ok) return;

      await repo.updateUser(verification.user.id, { passwordHash: hashPassword(passCheck.data) });
      await repo.revokeAllSessionsForUser(verification.user.id);
      await repo.invalidatePendingEmailOtpsForUser(verification.user.id);

      await recordAudit(repo, {
        req,
        actor: verification.user,
        action: 'auth.password_reset_confirm',
        resource: `user:${verification.user.id}`,
        outcome: 'success',
      });

      return res.json({
        ok: true,
        message: 'Contraseña actualizada correctamente. Todas las sesiones anteriores fueron revocadas.',
      });
    } catch {
      return res.status(500).json({ error: 'No fue posible restablecer la contraseña.' });
    }
  });

  // ---------------------------------------------------------------------------
  // 4. Cambio de contraseña dentro del panel (CON código OTP de 6 dígitos)
  // ---------------------------------------------------------------------------

  router.post(
    '/password-change/request',
    loginRateLimit,
    requireAuth,
    requireCsrf,
    async (req: AuthenticatedRequest, res) => {
      try {
        const currentPassword =
          typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
        const { user } = req.auth!;

        if (!currentPassword || !verifyPassword(currentPassword, user.passwordHash)) {
          return res.status(401).json({ error: 'La contraseña actual no es correcta.' });
        }

        const otpPayload = await createAndSendEmailOtp(user, 'password_change', user.id);

        await recordAudit(repo, {
          req,
          actor: user,
          action: 'auth.password_change_otp_sent',
          resource: `user:${user.id}`,
          outcome: 'success',
          details: { deliveryMode: otpPayload.deliveryMode },
        });

        return res.json({
          status: 'otp_required',
          ...otpPayload,
        });
      } catch (err) {
        const { status, error } = resolveMailerHttpError(
          err,
          'No fue posible enviar el código de confirmación al correo.',
        );
        return res.status(status).json({ error });
      }
    },
  );

  router.post(
    '/password-change/resend',
    otpResendRateLimit,
    requireAuth,
    requireCsrf,
    async (req: AuthenticatedRequest, res) => {
      try {
        const challengeId =
          typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';
        return await handleOtpResend({
          req,
          res,
          challengeId,
          allowedPurposes: ['password_change'],
          expectedUserId: req.auth!.user.id,
        });
      } catch (err) {
        const { status, error } = resolveMailerHttpError(
          err,
          'No fue posible reenviar el código de confirmación.',
        );
        return res.status(status).json({ error });
      }
    },
  );

  router.post(
    '/password-change/confirm',
    otpVerifyRateLimit,
    requireAuth,
    requireCsrf,
    async (req: AuthenticatedRequest, res) => {
      try {
        const challengeId =
          typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';
        const code = typeof req.body?.code === 'string' ? req.body.code.replace(/\s+/g, '') : '';
        const passCheck = validatePasswordStrength(req.body?.newPassword);

        if (!challengeId || !/^\d{6}$/.test(code)) {
          return res.status(400).json({ error: 'Ingresa un código de verificación válido de 6 dígitos.' });
        }
        if (!passCheck.ok || !passCheck.data) {
          return res.status(400).json({ error: passCheck.error });
        }

        const challenge = await repo.findEmailOtpChallengeById(challengeId);
        const verification = await verifyOtpChallengeCode({
          req,
          res,
          challenge,
          expectedPurpose: 'password_change',
          code,
          expectedUserId: req.auth!.user.id,
          allowPendingUser: false,
        });
        if (!verification.ok) return;

        await repo.updateUser(verification.user.id, { passwordHash: hashPassword(passCheck.data) });
        await repo.revokeAllSessionsForUser(verification.user.id);
        await repo.invalidatePendingEmailOtpsForUser(verification.user.id, 'password_change');

        // Emitir nueva sesión fresca para la ventana actual mientras todas las previas quedan revocadas
        const freshUser = (await repo.findUserById(verification.user.id)) || verification.user;
        const { session } = await issueSession(req, res, freshUser);

        await recordAudit(repo, {
          req,
          actor: freshUser,
          action: 'auth.password_change_confirm',
          resource: `user:${freshUser.id}`,
          outcome: 'success',
        });

        return res.json({
          ok: true,
          message: 'Contraseña actualizada correctamente y sesiones anteriores revocadas.',
          csrfToken: session.csrfToken,
        });
      } catch {
        return res.status(500).json({ error: 'No fue posible actualizar la contraseña.' });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 5. Gestión de sesiones activas (super_admin o propias)
  // ---------------------------------------------------------------------------

  router.get('/sessions', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { user, session } = req.auth!;
    const canManageAll = hasPermission(user.role, 'sessions:manage');
    const sessions = await repo.listSessions(canManageAll ? undefined : user.id);
    return res.json({
      sessions: sessions.map((s) => ({
        id: s.id,
        userId: s.userId,
        role: s.role,
        emailVerified: Boolean(s.emailVerified),
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        revokedAt: s.revokedAt,
        userAgentSummary: s.userAgentSummary,
        isCurrent: s.id === session.id,
      })),
    });
  });

  router.post(
    '/sessions/:id/revoke',
    requireAuth,
    requireCsrf,
    async (req: AuthenticatedRequest, res) => {
      const { user } = req.auth!;
      const targetId = String(req.params.id || '');
      const sessions = await repo.listSessions(
        hasPermission(user.role, 'sessions:manage') ? undefined : user.id,
      );
      const target = sessions.find((s) => s.id === targetId);
      if (!target) {
        return res.status(404).json({ error: 'Sesión no encontrada.' });
      }
      await repo.revokeSessionById(targetId);
      await recordAudit(repo, {
        req,
        actor: user,
        action: 'auth.session_revoke',
        resource: `session:${targetId}`,
        outcome: 'success',
      });
      return res.json({ ok: true });
    },
  );

  // ---------------------------------------------------------------------------
  // 6. Gestión de usuarios RBAC (CON código OTP de 6 dígitos obligatorio al correo)
  // ---------------------------------------------------------------------------

  router.get(
    '/users',
    requireAuth,
    requirePermission('users:manage'),
    async (_req, res) => {
      const users = await repo.listUsers();
      return res.json({ users: users.map(sanitizeUserPublic) });
    },
  );

  router.post(
    '/users',
    requireAuth,
    requireCsrf,
    requirePermission('users:manage'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const check = validateCreateUserInput(req.body);
        if (!check.ok || !check.data) {
          return res.status(400).json({ error: check.error });
        }

        if (config.isProduction && !isSmtpConfigured(config)) {
          return res.status(503).json({
            error:
              'El servicio de correo Gmail/SMTP no está configurado en producción para verificar nuevos usuarios.',
          });
        }

        const existing = await repo.findUserByEmail(check.data.email);
        if (existing && existing.status !== 'pending_verification') {
          return res.status(409).json({ error: 'Ya existe una cuenta registrada con ese correo.' });
        }

        if (existing && existing.status === 'pending_verification') {
          await repo.deleteUserById(existing.id);
        }

        const now = new Date().toISOString();
        const newUser: UserRecord = {
          id: `usr-${crypto.randomBytes(6).toString('hex')}`,
          email: check.data.email,
          name: check.data.name,
          role: check.data.role,
          status: 'pending_verification',
          passwordHash: hashPassword(check.data.password),
          emailOtpEnabled: true,
          createdAt: now,
          updatedAt: now,
        };

        await repo.createUser(newUser);
        let otpPayload;
        try {
          otpPayload = await createAndSendEmailOtp(newUser, 'user_create', req.auth!.user.id);
        } catch (mailErr) {
          await repo.deleteUserById(newUser.id);
          throw mailErr;
        }

        await recordAudit(repo, {
          req,
          actor: req.auth!.user,
          action: 'users.create_otp_sent',
          resource: `user:${newUser.id}`,
          outcome: 'success',
          details: { role: newUser.role, deliveryMode: otpPayload.deliveryMode },
        });

        return res.status(201).json({
          status: 'otp_required',
          user: sanitizeUserPublic(newUser),
          ...otpPayload,
        });
      } catch (err) {
        const { status, error } = resolveMailerHttpError(
          err,
          'No fue posible crear el usuario o enviar el código de verificación al correo.',
        );
        return res.status(status).json({ error });
      }
    },
  );

  router.post(
    '/users/verify',
    otpVerifyRateLimit,
    requireAuth,
    requireCsrf,
    requirePermission('users:manage'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const challengeId =
          typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';
        const code = typeof req.body?.code === 'string' ? req.body.code.replace(/\s+/g, '') : '';

        if (!challengeId || !/^\d{6}$/.test(code)) {
          return res.status(400).json({ error: 'Ingresa un código de verificación válido de 6 dígitos.' });
        }

        const challenge = await repo.findEmailOtpChallengeById(challengeId);
        const verification = await verifyOtpChallengeCode({
          req,
          res,
          challenge,
          expectedPurpose: 'user_create',
          code,
          allowPendingUser: true,
        });
        if (!verification.ok) return;

        const activated =
          (await repo.updateUser(verification.user.id, { status: 'active' })) || {
            ...verification.user,
            status: 'active' as const,
          };

        await recordAudit(repo, {
          req,
          actor: req.auth!.user,
          action: 'users.create_verified',
          resource: `user:${activated.id}`,
          outcome: 'success',
          details: { role: activated.role },
        });

        return res.json({
          status: 'activated',
          user: sanitizeUserPublic(activated),
        });
      } catch {
        return res.status(500).json({ error: 'No fue posible verificar y activar el usuario.' });
      }
    },
  );

  router.post(
    '/users/resend',
    otpResendRateLimit,
    requireAuth,
    requireCsrf,
    requirePermission('users:manage'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const challengeId =
          typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';
        return await handleOtpResend({
          req,
          res,
          challengeId,
          allowedPurposes: ['user_create'],
        });
      } catch (err) {
        const { status, error } = resolveMailerHttpError(
          err,
          'No fue posible reenviar el código de verificación al correo del usuario.',
        );
        return res.status(status).json({ error });
      }
    },
  );

  router.patch(
    '/users/:id',
    requireAuth,
    requireCsrf,
    requirePermission('users:manage'),
    async (req: AuthenticatedRequest, res) => {
      const targetId = String(req.params.id || '');
      const target = await repo.findUserById(targetId);
      if (!target) return res.status(404).json({ error: 'Usuario no encontrado.' });

      const roleRaw = req.body?.role;
      const statusRaw = req.body?.status;
      const patch: Partial<UserRecord> = {};

      if (roleRaw !== undefined) {
        if (
          roleRaw !== 'super_admin' &&
          roleRaw !== 'editor' &&
          roleRaw !== 'analyst' &&
          roleRaw !== 'customer'
        ) {
          return res.status(400).json({ error: 'Rol inválido.' });
        }
        if (target.id === req.auth!.user.id && roleRaw !== 'super_admin') {
          return res.status(400).json({ error: 'No puedes degradar tu propio rol de super_admin.' });
        }
        patch.role = roleRaw;
      }

      if (statusRaw !== undefined) {
        if (statusRaw !== 'active' && statusRaw !== 'disabled') {
          return res.status(400).json({ error: 'Estado de usuario inválido.' });
        }
        if (target.status === 'pending_verification' && statusRaw === 'active') {
          return res.status(400).json({
            error:
              'Esta cuenta está pendiente de verificación. Valida primero el código de 6 dígitos enviado al correo.',
          });
        }
        if (target.id === req.auth!.user.id && statusRaw === 'disabled') {
          return res.status(400).json({ error: 'No puedes desactivar tu propia cuenta.' });
        }
        patch.status = statusRaw;
      }

      const updated = await repo.updateUser(targetId, patch);
      if (patch.status === 'disabled' || patch.role) {
        await repo.revokeAllSessionsForUser(targetId);
        await repo.invalidatePendingEmailOtpsForUser(targetId);
      }

      await recordAudit(repo, {
        req,
        actor: req.auth!.user,
        action: 'users.update',
        resource: `user:${targetId}`,
        outcome: 'success',
        details: {
          role: patch.role || target.role,
          status: patch.status || target.status,
        },
      });

      return res.json({ user: sanitizeUserPublic(updated || target) });
    },
  );

  return router;
}
