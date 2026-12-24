// =============================================================================
// server/mailer.ts — Envío de Correo Real vía Gmail/SMTP (Nodemailer) + Respaldo Dev
// - Usa automáticamente smtp.gmail.com:587 (STARTTLS) con GMAIL_USER y GMAIL_APP_PASSWORD.
// - Si SMTP/Gmail falla al enviar, registra el error real y lanza SmtpDeliveryError
//   (nunca confunde un error de envío con "SMTP no configurado").
// - Nunca expone códigos en consola ni respuestas cuando NODE_ENV === 'production'.
// =============================================================================

import nodemailer from 'nodemailer';
import { resolveSmtpSettings, type AppConfig } from './config.js';
import { maskEmailAddress } from './security.js';

export type EmailOtpPurpose =
  | 'bootstrap'
  | 'user_create'
  | 'customer_register'
  | 'password_reset'
  | 'password_change';

export interface EmailOtpDeliveryResult {
  deliveryMode: 'gmail_smtp' | 'custom_smtp' | 'dev_console';
  devOtpCode?: string;
}

export interface MailerService {
  sendVerificationOtp(params: {
    to: string;
    recipientName: string;
    code: string;
    expiresMinutes: number;
    purpose: EmailOtpPurpose;
  }): Promise<EmailOtpDeliveryResult>;
}

export class SmtpDeliveryError extends Error {
  public readonly code = 'SMTP_SEND_FAILED';
  public readonly detail: string;

  constructor(detail: string) {
    super(`SMTP_SEND_FAILED: ${detail}`);
    this.name = 'SmtpDeliveryError';
    this.detail = detail;
  }
}

function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getPurposeCopy(purpose: EmailOtpPurpose) {
  switch (purpose) {
    case 'bootstrap':
      return {
        subjectPrefix: 'Activación de Administrador Principal',
        heading: 'Activa tu cuenta administrativa',
        intro:
          'Ingresa el siguiente código de 6 dígitos para verificar tu correo y activar la cuenta de Administrador Principal en MICCI The Shop Empire:',
        footer:
          'Este código es de un solo uso y expira en {min} minutos. Si no solicitaste esta activación, ignora este correo.',
      };
    case 'user_create':
      return {
        subjectPrefix: 'Verificación de nueva cuenta',
        heading: 'Confirma tu nueva cuenta',
        intro:
          'Se ha creado una cuenta para ti en MICCI The Shop Empire. Ingresa el siguiente código de 6 dígitos para activarla:',
        footer:
          'Este código es de un solo uso y expira en {min} minutos. Si no esperabas esta invitación, ignora este correo.',
      };
    case 'customer_register':
      return {
        subjectPrefix: 'Confirma tu cuenta en MICCI The Shop Empire',
        heading: 'Verifica tu correo electrónico',
        intro:
          'Ingresa el siguiente código de 6 dígitos para confirmar tu correo y activar tu cuenta en MICCI The Shop Empire:',
        footer:
          'Este código es de un solo uso y expira en {min} minutos. Si no creaste esta cuenta, puedes ignorar este mensaje.',
      };
    case 'password_reset':
      return {
        subjectPrefix: 'Código para recuperar contraseña',
        heading: 'Recuperación de contraseña',
        intro:
          'Recibimos una solicitud para restablecer la contraseña de tu cuenta en MICCI The Shop Empire. Ingresa el siguiente código de 6 dígitos para continuar:',
        footer:
          'Este código es de un solo uso y expira en {min} minutos. Si no solicitaste restablecer tu contraseña, ignora este mensaje.',
      };
    case 'password_change':
      return {
        subjectPrefix: 'Código para cambiar contraseña',
        heading: 'Confirma el cambio de contraseña',
        intro:
          'Ingresa el siguiente código de 6 dígitos para confirmar el cambio de contraseña de tu cuenta en MICCI The Shop Empire:',
        footer:
          'Este código es de un solo uso y expira en {min} minutos. Si no solicitaste este cambio, cierra tus sesiones activas de inmediato.',
      };
  }
}

function formatSmtpErrorReason(err: unknown): string {
  if (!err || typeof err !== 'object') {
    return 'Error desconocido al conectar con el servidor de correo.';
  }
  const e = err as {
    code?: string;
    responseCode?: number;
    response?: string;
    message?: string;
  };
  const code = e.code || '';
  const responseCode = e.responseCode;
  const rawMsg = String(e.message || e.response || '');

  if (responseCode === 535 || /535|Invalid login|Username and Password not accepted/i.test(rawMsg)) {
    return 'Gmail/SMTP rechazó las credenciales (535). Verifica GMAIL_USER y que GMAIL_APP_PASSWORD sea una Contraseña de aplicación de 16 caracteres válida.';
  }
  if (code === 'EAUTH') {
    return 'Error de autenticación SMTP (EAUTH). Verifica el correo y la contraseña de aplicación configurados.';
  }
  if (code === 'ETIMEDOUT' || code === 'ECONNECTION' || code === 'ESOCKET') {
    return `No se pudo establecer conexión con el servidor SMTP (${code}). Verifica red o puerto SMTP.`;
  }
  const clean = rawMsg.replace(/[\r\n]+/g, ' ').slice(0, 180);
  return clean || 'Error al enviar correo a través del servidor SMTP.';
}

export function createMailer(config: AppConfig): MailerService {
  const smtp = resolveSmtpSettings(config);

  const transporter = smtp.configured
    ? nodemailer.createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        requireTLS: smtp.requireTLS,
        auth: {
          user: smtp.user,
          pass: smtp.pass,
        },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      })
    : null;

  return {
    async sendVerificationOtp({ to, recipientName, code, expiresMinutes, purpose }) {
      const copy = getPurposeCopy(purpose);
      const footerText = copy.footer.replace('{min}', String(expiresMinutes));

      if (transporter && smtp.configured) {
        const displayName = recipientName || 'Cliente';
        const safeName = escapeHtml(displayName);
        const safeCode = escapeHtml(code);
        const safeHeading = escapeHtml(copy.heading);
        const safeIntro = escapeHtml(copy.intro);
        const safeFooter = escapeHtml(footerText);

        try {
          await transporter.sendMail({
            from: smtp.from,
            to,
            subject: `${copy.subjectPrefix} — MICCI The Shop Empire (${code})`,
            text: [
              `Hola ${displayName},`,
              '',
              copy.intro,
              '',
              `    ${code}`,
              '',
              footerText,
            ].join('\n'),
            html: `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #141414; max-width: 520px; margin: 0 auto; padding: 24px; background: #faf8f6; border: 1px solid #e8e1dc; border-radius: 8px;">
                <p style="font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; color: #9e664d; margin: 0 0 8px;">MICCI THE SHOP EMPIRE</p>
                <h1 style="font-size: 22px; margin: 0 0 12px; font-weight: 600;">${safeHeading}</h1>
                <p style="font-size: 14px; color: #4a4542; line-height: 1.6; margin: 0 0 20px;">
                  Hola ${safeName}, ${safeIntro}
                </p>
                <div style="background: #ffffff; border: 1px solid #e8e1dc; border-radius: 6px; padding: 18px; text-align: center; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 28px; font-weight: 700; letter-spacing: 0.24em; color: #141414; margin-bottom: 20px;">
                  ${safeCode}
                </div>
                <p style="font-size: 13px; color: #6b645f; line-height: 1.5; margin: 0;">
                  ${safeFooter}
                </p>
              </div>
            `,
          });

          return {
            deliveryMode: smtp.kind === 'gmail_smtp' ? 'gmail_smtp' : 'custom_smtp',
          };
        } catch (err) {
          const reason = formatSmtpErrorReason(err);
          console.error('[MAIL:SMTP_ERROR]', {
            host: smtp.host,
            port: smtp.port,
            purpose,
            to: maskEmailAddress(to),
            error: err instanceof Error ? err.message : String(err),
          });
          throw new SmtpDeliveryError(reason);
        }
      }

      if (config.isProduction) {
        throw new Error(
          'SMTP_NOT_CONFIGURED: El servicio de correo Gmail/SMTP es obligatorio en producción para enviar códigos de verificación.',
        );
      }

      if (!config.isTest) {
        console.info(
          `[MAIL:DEV] Código de verificación (${purpose}) para ${maskEmailAddress(to)}: ${code} (expira en ${expiresMinutes} min; configura GMAIL_USER y GMAIL_APP_PASSWORD para envío real).`,
        );
      }

      return {
        deliveryMode: 'dev_console',
        devOtpCode: code,
      };
    },
  };
}
