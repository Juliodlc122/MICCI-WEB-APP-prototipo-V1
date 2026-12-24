// =============================================================================
// server/config.ts — Configuración centralizada y validación al arrancar
// =============================================================================

import crypto from 'node:crypto';
import path from 'node:path';

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  isTest: boolean;
  port: number;
  appUrl: string;
  allowedOrigins: string[];
  mongoUri: string;
  mongoDbName: string;
  authSecret: string;
  authSecretIsEphemeral: boolean;
  initialAdminEmail: string;
  initialAdminPassword: string;
  uploadStorageDriver: 'mongodb' | 'local_dev';
  cookieSameSite: 'lax' | 'none' | 'strict';
  mailProvider: string;
  mailFrom: string;
  gmailUser: string;
  gmailAppPassword: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  smtpSecure: boolean;
  otpResendCooldownMs: number;
  paymentCardProvider: string;
  dataDir: string;
  uploadsDir: string;
}

export interface ResolvedSmtpSettings {
  configured: boolean;
  kind: 'gmail_smtp' | 'custom_smtp' | 'dev_console' | 'unconfigured';
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  user: string;
  pass: string;
  from: string;
}

export function normalizeSecretPassword(raw: string | undefined): string {
  return String(raw || '').replace(/\s+/g, '');
}

export function resolveSmtpSettings(config: AppConfig): ResolvedSmtpSettings {
  const customHost = (config.smtpHost || '').trim();
  const customPort = Number.isInteger(config.smtpPort) && config.smtpPort > 0 ? config.smtpPort : 0;
  const customUser = (config.smtpUser || '').trim();
  const customPass = normalizeSecretPassword(config.smtpPass);
  const mailFrom = (config.mailFrom || '').trim();
  const provider = (config.mailProvider || '').trim().toLowerCase();

  const gmailUser = (config.gmailUser || '').trim();
  const gmailPass = normalizeSecretPassword(config.gmailAppPassword);

  const hasCustomSmtp = Boolean(
    customHost && customPort > 0 && customUser && customPass && provider !== 'console',
  );

  // Prioridad 1: SMTP personalizado completo si el usuario lo configuró explícitamente con SMTP_HOST
  if (hasCustomSmtp) {
    return {
      configured: true,
      kind: customHost.toLowerCase() === 'smtp.gmail.com' ? 'gmail_smtp' : 'custom_smtp',
      host: customHost,
      port: customPort,
      secure: Boolean(config.smtpSecure),
      requireTLS: !config.smtpSecure && customPort === 587,
      user: customUser,
      pass: customPass,
      from: mailFrom || customUser,
    };
  }

  // Prioridad 2: Configuración automática con Gmail (GMAIL_USER + GMAIL_APP_PASSWORD)
  if (gmailUser && gmailPass) {
    return {
      configured: true,
      kind: 'gmail_smtp',
      host: 'smtp.gmail.com',
      port: 587,
      secure: false,
      requireTLS: true,
      user: gmailUser,
      pass: gmailPass,
      from: mailFrom || gmailUser,
    };
  }

  return {
    configured: false,
    kind: config.isProduction ? 'unconfigured' : 'dev_console',
    host: '',
    port: 0,
    secure: false,
    requireTLS: false,
    user: '',
    pass: '',
    from: '',
  };
}

export function isSmtpConfigured(config: AppConfig): boolean {
  return resolveSmtpSettings(config).configured;
}

let cachedDevSecret: string | null = null;

function resolveAuthSecret(isProduction: boolean): { secret: string; ephemeral: boolean } {
  const envSecret = (process.env.AUTH_SECRET || '').trim();
  if (envSecret.length >= 32) {
    return { secret: envSecret, ephemeral: false };
  }
  if (isProduction) {
    throw new Error(
      'CONFIG_ERROR: AUTH_SECRET es obligatorio en producción y debe tener al menos 32 caracteres.',
    );
  }
  if (!cachedDevSecret) {
    cachedDevSecret = crypto.randomBytes(32).toString('hex');
  }
  return { secret: cachedDevSecret, ephemeral: true };
}

export function loadConfig(): AppConfig {
  const rawEnv = (process.env.NODE_ENV || 'development').toLowerCase();
  const nodeEnv: AppConfig['nodeEnv'] =
    rawEnv === 'production' ? 'production' : rawEnv === 'test' ? 'test' : 'development';
  const isProduction = nodeEnv === 'production';
  const isTest = nodeEnv === 'test';

  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`CONFIG_ERROR: PORT inválido (${process.env.PORT}).`);
  }

  const mongoUri = (process.env.MONGO_URI || '').trim();
  if (isProduction && !mongoUri) {
    throw new Error(
      'CONFIG_ERROR: MONGO_URI es obligatorio en producción. El respaldo local está restringido a desarrollo.',
    );
  }

  const { secret: authSecret, ephemeral: authSecretIsEphemeral } = resolveAuthSecret(isProduction);

  const appUrl = (process.env.APP_URL || `http://localhost:${port}`).trim().replace(/\/+$/, '');
  const extraOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const allowedOrigins = Array.from(new Set([appUrl, ...extraOrigins]));

  const uploadDriverRaw = (process.env.UPLOAD_STORAGE_DRIVER || 'mongodb').trim().toLowerCase();
  const uploadStorageDriver: AppConfig['uploadStorageDriver'] =
    uploadDriverRaw === 'local_dev' ? 'local_dev' : 'mongodb';

  const cookieSameSiteRaw = (process.env.COOKIE_SAMESITE || '').trim().toLowerCase();
  const cookieSameSite: AppConfig['cookieSameSite'] =
    cookieSameSiteRaw === 'lax' || cookieSameSiteRaw === 'none' || cookieSameSiteRaw === 'strict'
      ? cookieSameSiteRaw
      : isProduction
        ? 'lax'
        : 'none';

  const gmailUser = (process.env.GMAIL_USER || '').trim();
  const gmailAppPassword = normalizeSecretPassword(process.env.GMAIL_APP_PASSWORD);

  const rawSmtpHost = (process.env.SMTP_HOST || '').trim();
  const smtpPortRaw = Number(process.env.SMTP_PORT || 0);
  const rawSmtpPort =
    Number.isInteger(smtpPortRaw) && smtpPortRaw > 0 && smtpPortRaw <= 65535 ? smtpPortRaw : 0;
  const rawSmtpUser = (process.env.SMTP_USER || '').trim();
  const rawSmtpPass = normalizeSecretPassword(process.env.SMTP_PASS);
  const smtpSecureRaw = (process.env.SMTP_SECURE || '').trim().toLowerCase();
  const rawSmtpSecure = smtpSecureRaw ? smtpSecureRaw === 'true' : rawSmtpPort === 465;

  const envMailProvider = (process.env.MAIL_PROVIDER || '').trim().toLowerCase();
  const rawMailFrom = (process.env.MAIL_FROM || process.env.SMTP_FROM || '').trim();

  const useGmailDefaults = Boolean(gmailUser && gmailAppPassword && !rawSmtpHost);
  const smtpHost = useGmailDefaults ? 'smtp.gmail.com' : rawSmtpHost;
  const smtpPort = useGmailDefaults ? 587 : rawSmtpPort;
  const smtpSecure = useGmailDefaults ? false : rawSmtpSecure;
  const smtpUser = useGmailDefaults ? gmailUser : rawSmtpUser;
  const smtpPass = useGmailDefaults ? gmailAppPassword : rawSmtpPass;
  const mailFrom = rawMailFrom || (useGmailDefaults ? gmailUser : rawSmtpUser);

  const mailProvider = useGmailDefaults
    ? 'smtp'
    : envMailProvider ||
      (rawSmtpHost && rawSmtpPort > 0 && rawSmtpUser && rawSmtpPass
        ? 'smtp'
        : isProduction
          ? 'unconfigured'
          : 'console');

  const dataDir = path.resolve(process.cwd(), isTest ? '.data/test' : '.data');
  const uploadsDir = path.resolve(dataDir, 'uploads');

  return {
    nodeEnv,
    isProduction,
    isTest,
    port,
    appUrl,
    allowedOrigins,
    mongoUri,
    mongoDbName: (process.env.MONGO_DB_NAME || 'micci_empire').trim(),
    authSecret,
    authSecretIsEphemeral,
    initialAdminEmail: (process.env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase(),
    initialAdminPassword: process.env.INITIAL_ADMIN_PASSWORD || '',
    uploadStorageDriver,
    cookieSameSite,
    mailProvider,
    mailFrom,
    gmailUser,
    gmailAppPassword,
    smtpHost,
    smtpPort,
    smtpUser,
    smtpPass,
    smtpSecure,
    otpResendCooldownMs: 60_000,
    paymentCardProvider: (process.env.PAYMENT_CARD_PROVIDER || 'unconfigured').trim(),
    dataDir,
    uploadsDir,
  };
}

export function getPublicIntegrationsStatus(config: AppConfig, dbEngine: string) {
  const cardConfigured =
    config.paymentCardProvider !== '' && config.paymentCardProvider !== 'unconfigured';
  const smtp = resolveSmtpSettings(config);
  return {
    paymentMethods: [
      {
        id: 'Transferencia Bancaria',
        label: 'Transferencia Bancaria',
        enabled: true,
        requiresManualVerification: true,
        note: 'Recibirás el número de orden con estado "Pago pendiente" para confirmar transferencia.',
      },
      {
        id: 'Pago Contra Entrega',
        label: 'Pago Contra Entrega',
        enabled: true,
        requiresManualVerification: true,
        note: 'Sujeto a cobertura de entrega confirmada por el equipo MICCI.',
      },
      {
        id: 'Tarjeta de Crédito / Débito',
        label: 'Tarjeta de Crédito / Débito (Pendiente de pasarela)',
        enabled: cardConfigured,
        requiresManualVerification: false,
        note: cardConfigured
          ? 'Procesamiento seguro vía proveedor configurado en servidor.'
          : 'Desactivado temporalmente hasta configurar credenciales reales de pasarela de pago en el servidor.',
      },
    ],
    integrations: {
      database: {
        engine: dbEngine,
        durable: dbEngine === 'mongodb',
        status: dbEngine === 'mongodb' ? 'configured' : 'local_dev_fallback',
      },
      email: {
        provider: smtp.configured ? smtp.kind : config.mailProvider,
        configured: smtp.configured,
        mode: smtp.kind,
      },
      uploads: {
        driver: dbEngine === 'mongodb' ? 'mongodb_media' : 'local_dev',
        durable: dbEngine === 'mongodb',
      },
      paymentsCard: {
        provider: config.paymentCardProvider,
        configured: cardConfigured,
      },
      currency: {
        code: 'DOP',
        symbol: 'RD$',
      },
    },
  };
}

