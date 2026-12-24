import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.js';
import { MicciRepository } from '../server/db.js';
import type { AppConfig } from '../server/config.js';
import {
  SmtpDeliveryError,
  type EmailOtpPurpose,
  type MailerService,
} from '../server/mailer.js';

function makeTestConfig(dir: string, overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: 'test',
    isProduction: false,
    isTest: true,
    port: 0,
    appUrl: 'http://localhost:3000',
    allowedOrigins: ['http://localhost:3000'],
    mongoUri: '',
    mongoDbName: 'micci_test',
    authSecret: 'integration-test-secret-minimum-32-chars-ok',
    authSecretIsEphemeral: false,
    cookieSameSite: 'lax',
    initialAdminEmail: '',
    initialAdminPassword: '',
    uploadStorageDriver: 'mongodb',
    mailProvider: 'console',
    mailFrom: '',
    gmailUser: '',
    gmailAppPassword: '',
    smtpHost: '',
    smtpPort: 0,
    smtpUser: '',
    smtpPass: '',
    smtpSecure: false,
    otpResendCooldownMs: 60_000,
    paymentCardProvider: 'unconfigured',
    dataDir: dir,
    uploadsDir: path.join(dir, 'uploads'),
    ...overrides,
  };
}

function extractCookieHeader(res: Response): string {
  const raw = res.headers.get('set-cookie') || '';
  return raw.split(';')[0] || '';
}

test('full integration: bootstrap OTP, direct login without OTP, RBAC user OTP, password reset/change OTP, checkout, exports, and audit logs', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'micci-api-'));
  const cfg = makeTestConfig(dir);
  const repo = new MicciRepository(cfg);
  await repo.connect();

  const app = createApp(cfg, repo);
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Bootstrap status
    const bootStatus = await fetch(`${baseUrl}/api/auth/bootstrap/status`).then((r) => r.json());
    assert.equal(bootStatus.needsBootstrap, true);

    // 2. First-run bootstrap creates pending super_admin and requires 6-digit Email OTP
    const bootRes = await fetch(`${baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'MICCI-Admin',
      },
      body: JSON.stringify({
        name: 'Owner MICCI',
        email: 'micci.owner@hotmail.com',
        password: 'SuperSecurePassword123',
      }),
    });
    assert.equal(bootRes.status, 201);
    assert.equal(extractCookieHeader(bootRes), '');
    const bootData = await bootRes.json();
    assert.equal(bootData.status, 'otp_required');
    assert.equal(bootData.purpose, 'bootstrap');
    assert.equal(bootData.maskedEmail, 'm***@hotmail.com');
    assert.equal('mfaSetup' in bootData, false);
    assert.match(bootData.devOtpPreview.code, /^\d{6}$/);

    // Cannot log in before verifying bootstrap Email OTP
    const loginBeforeVerify = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        email: 'micci.owner@hotmail.com',
        password: 'SuperSecurePassword123',
      }),
    });
    assert.equal(loginBeforeVerify.status, 403);

    // Stored OTP challenge contains only hash, never plaintext code
    const storedChallenge = await repo.findEmailOtpChallengeById(bootData.challengeId);
    assert.ok(storedChallenge);
    assert.equal(storedChallenge.codeHash.includes(bootData.devOtpPreview.code), false);
    assert.equal(JSON.stringify(storedChallenge).includes(bootData.devOtpPreview.code), false);

    // 3. Unauthenticated access to protected routes MUST fail with 401
    const unauthOrders = await fetch(`${baseUrl}/api/orders`);
    assert.equal(unauthOrders.status, 401);

    // 4. Verify 6-digit bootstrap OTP -> activates account & issues HttpOnly session cookie + CSRF token
    const otpVerifyRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'MICCI-Admin',
      },
      body: JSON.stringify({
        challengeId: bootData.challengeId,
        code: bootData.devOtpPreview.code,
      }),
    });
    assert.equal(otpVerifyRes.status, 200);
    const adminCookie = extractCookieHeader(otpVerifyRes);
    assert.match(adminCookie, /^micci_sid=/);
    const verifyData = await otpVerifyRes.json();
    assert.equal(verifyData.status, 'authenticated');
    assert.equal(verifyData.user.status, 'active');
    const adminCsrf = verifyData.csrfToken;

    // 4b. Second bootstrap attempt is permanently blocked once super_admin is active
    const bootAgain = await fetch(`${baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        email: 'attacker@micci.test',
        password: 'SuperSecurePassword123',
      }),
    });
    assert.equal(bootAgain.status, 403);

    // 4c. Single-use enforcement: replaying the same bootstrap OTP MUST fail with 401
    const replayRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        challengeId: bootData.challengeId,
        code: bootData.devOtpPreview.code,
      }),
    });
    assert.equal(replayRes.status, 401);

    // 4d. Normal login enters directly WITHOUT requiring OTP
    const directLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        email: 'micci.owner@hotmail.com',
        password: 'SuperSecurePassword123',
      }),
    });
    assert.equal(directLoginRes.status, 200);
    const directLoginData = await directLoginRes.json();
    assert.equal(directLoginData.status, 'authenticated');
    assert.equal('challengeId' in directLoginData, false);
    assert.match(extractCookieHeader(directLoginRes), /^micci_sid=/);

    // 5. CSRF enforcement: mutation without X-CSRF-Token must fail with 403
    const noCsrfRes = await fetch(`${baseUrl}/api/products`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        'X-Requested-With': 'MICCI-Admin',
      },
      body: JSON.stringify({ name: 'Test', category: 'Test', price: 10 }),
    });
    assert.equal(noCsrfRes.status, 403);

    // 6. Idempotent checkout recalculates prices server-side & protects receipt lookup against IDOR
    const idemKey = 'idem-test-001';
    const orderPayload = {
      customer: {
        name: 'Sofía Gómez',
        email: 'sofia@example.com',
        phone: '809-555-0101',
        address: 'Calle El Conde 123',
      },
      paymentMethod: 'Transferencia Bancaria',
      currency: 'DOP',
      items: [{ productId: 'prod-passport-01', quantity: 2, customization: 'S.G.' }],
    };

    const ordRes1 = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'MICCI-Client',
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify(orderPayload),
    });
    assert.equal(ordRes1.status, 201);
    const ordData1 = await ordRes1.json();
    assert.match(ordData1.order.id, /^MICCI-\d{8}-[A-F0-9]{4,}$/);
    assert.equal(ordData1.order.currency, 'DOP');
    // 2 x 4200 DOP = 8400 subtotal (>= 5000 free threshold -> shipping 0, ITBIS 18% = 1512, total = 9912)
    assert.equal(ordData1.order.totals.subtotal, 8400);
    assert.equal(ordData1.order.totals.tax, 1512);
    assert.equal(ordData1.order.totals.shipping, 0);
    assert.equal(ordData1.order.totals.total, 9912);

    const ordRes2 = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'MICCI-Client',
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify(orderPayload),
    });
    assert.equal(ordRes2.status, 200);
    const ordData2 = await ordRes2.json();
    assert.equal(ordData2.order.id, ordData1.order.id);
    assert.equal(ordData2.idempotentReplay, true);

    const badLookup = await fetch(`${baseUrl}/api/orders/lookup/${ordData1.order.id}?token=wrong`);
    assert.equal(badLookup.status, 403);
    const goodLookup = await fetch(
      `${baseUrl}/api/orders/lookup/${ordData1.order.id}?token=${ordData1.receiptLookupToken}`,
    );
    assert.equal(goodLookup.status, 200);

    // 7. Create editor user via RBAC -> requires 6-digit Email OTP before account is active
    const createEditor = await fetch(`${baseUrl}/api/auth/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        'X-Requested-With': 'MICCI-Admin',
        'X-CSRF-Token': adminCsrf,
      },
      body: JSON.stringify({
        name: 'Editor MICCI',
        email: 'editor@micci.test',
        password: 'EditorPassword123',
        role: 'editor',
      }),
    });
    assert.equal(createEditor.status, 201);
    const createEditorData = await createEditor.json();
    assert.equal(createEditorData.status, 'otp_required');
    assert.equal(createEditorData.purpose, 'user_create');
    assert.equal(createEditorData.user.status, 'pending_verification');
    assert.match(createEditorData.devOtpPreview.code, /^\d{6}$/);

    // Pending user cannot log in yet
    const editorPendingLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({ email: 'editor@micci.test', password: 'EditorPassword123' }),
    });
    assert.equal(editorPendingLogin.status, 403);

    // Cannot bypass OTP by PATCHing status to active
    const bypassPatch = await fetch(`${baseUrl}/api/auth/users/${createEditorData.user.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        'X-Requested-With': 'MICCI-Admin',
        'X-CSRF-Token': adminCsrf,
      },
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(bypassPatch.status, 400);

    // Verify 6-digit Email OTP to activate editor
    const editorActivate = await fetch(`${baseUrl}/api/auth/users/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        'X-Requested-With': 'MICCI-Admin',
        'X-CSRF-Token': adminCsrf,
      },
      body: JSON.stringify({
        challengeId: createEditorData.challengeId,
        code: createEditorData.devOtpPreview.code,
      }),
    });
    assert.equal(editorActivate.status, 200);
    const activatedData = await editorActivate.json();
    assert.equal(activatedData.user.status, 'active');

    // Now editor logs in DIRECTLY without OTP
    const editorLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({ email: 'editor@micci.test', password: 'EditorPassword123' }),
    });
    assert.equal(editorLogin.status, 200);
    const editorCookie = extractCookieHeader(editorLogin);
    const editorData = await editorLogin.json();
    assert.equal(editorData.status, 'authenticated');

    // Editor RBAC restrictions still enforced
    const editorDel = await fetch(`${baseUrl}/api/products/prod-passport-01`, {
      method: 'DELETE',
      headers: {
        Cookie: editorCookie,
        'X-Requested-With': 'MICCI-Admin',
        'X-CSRF-Token': editorData.csrfToken,
      },
    });
    assert.equal(editorDel.status, 403);

    const editorExport = await fetch(`${baseUrl}/api/orders/export/csv`, {
      headers: { Cookie: editorCookie },
    });
    assert.equal(editorExport.status, 403);

    // 8. super_admin exports CSV and PDF exclusively in DOP (RD$)
    const csvRes = await fetch(`${baseUrl}/api/orders/export/csv`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.equal(csvText.includes(ordData1.order.id), true);
    assert.equal(csvText.includes('RD$ 9,912.00'), true);
    assert.equal(csvText.includes('DOP'), true);
    assert.equal(csvText.includes('USD'), false);

    const pdfRes = await fetch(`${baseUrl}/api/orders/export/pdf`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(pdfRes.status, 200);
    const pdfText = Buffer.from(await pdfRes.arrayBuffer()).toString('utf8');
    assert.equal(pdfText.slice(0, 8), '%PDF-1.4');
    assert.equal(pdfText.includes('RD$'), true);
    assert.equal(pdfText.includes('USD'), false);

    // 9. Password reset ("¿Olvidaste tu contraseña?") uses 6-digit OTP and revokes all editor sessions
    const resetReq = await fetch(`${baseUrl}/api/auth/password-reset/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({ email: 'editor@micci.test' }),
    });
    assert.equal(resetReq.status, 200);
    const resetData = await resetReq.json();
    assert.equal(resetData.purpose, 'password_reset');
    assert.match(resetData.devOtpPreview.code, /^\d{6}$/);

    const resetConfirm = await fetch(`${baseUrl}/api/auth/password-reset/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        challengeId: resetData.challengeId,
        code: resetData.devOtpPreview.code,
        newPassword: 'NewEditorPassword456',
      }),
    });
    assert.equal(resetConfirm.status, 200);

    // Previous editor session MUST be revoked
    const revokedCheck = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: editorCookie },
    });
    assert.equal(revokedCheck.status, 401);

    // Editor can log in directly with new password
    const editorNewLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({ email: 'editor@micci.test', password: 'NewEditorPassword456' }),
    });
    assert.equal(editorNewLogin.status, 200);
    const editorCookie2 = extractCookieHeader(editorNewLogin);
    const editorData2 = await editorNewLogin.json();

    // 10. In-panel "Cambiar contraseña" requires current password + 6-digit Email OTP
    const pwChangeReq = await fetch(`${baseUrl}/api/auth/password-change/request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: editorCookie2,
        'X-Requested-With': 'MICCI-Admin',
        'X-CSRF-Token': editorData2.csrfToken,
      },
      body: JSON.stringify({ currentPassword: 'NewEditorPassword456' }),
    });
    assert.equal(pwChangeReq.status, 200);
    const pwChangeReqData = await pwChangeReq.json();
    assert.equal(pwChangeReqData.status, 'otp_required');
    assert.equal(pwChangeReqData.purpose, 'password_change');
    assert.match(pwChangeReqData.devOtpPreview.code, /^\d{6}$/);

    const pwChangeConfirm = await fetch(`${baseUrl}/api/auth/password-change/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: editorCookie2,
        'X-Requested-With': 'MICCI-Admin',
        'X-CSRF-Token': editorData2.csrfToken,
      },
      body: JSON.stringify({
        challengeId: pwChangeReqData.challengeId,
        code: pwChangeReqData.devOtpPreview.code,
        newPassword: 'UpdatedEditorPass789',
      }),
    });
    assert.equal(pwChangeConfirm.status, 200);

    // Old session cookie revoked after password change, new password works
    const oldSessionAfterChange = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: editorCookie2 },
    });
    assert.equal(oldSessionAfterChange.status, 401);

    const loginAfterChange = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({ email: 'editor@micci.test', password: 'UpdatedEditorPass789' }),
    });
    assert.equal(loginAfterChange.status, 200);

    // 11. Audit logs contain recorded events without secrets or OTP codes
    const auditRes = await fetch(`${baseUrl}/api/audit`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(auditRes.status, 200);
    const auditData = await auditRes.json();
    assert.equal(auditData.logs.length >= 6, true);
    const auditSerialized = JSON.stringify(auditData.logs);
    assert.equal(auditSerialized.includes('SuperSecurePassword123'), false);
    assert.equal(auditSerialized.includes(bootData.devOtpPreview.code), false);
    assert.equal(auditSerialized.includes(pwChangeReqData.devOtpPreview.code), false);
  } finally {
    server.close();
    await repo.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Email OTP lifecycle: Gmail SMTP mode, 60s resend cooldown, expiry, 5-attempt lockout, and real SMTP error propagation', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'micci-otp-'));
  const sentEmails: Array<{ to: string; code: string; purpose: EmailOtpPurpose }> = [];
  let shouldFailSmtp = false;

  const fakeGmailMailer: MailerService = {
    async sendVerificationOtp({ to, code, purpose }) {
      if (shouldFailSmtp) {
        throw new SmtpDeliveryError(
          'Gmail/SMTP rechazó las credenciales (535). Verifica GMAIL_USER y GMAIL_APP_PASSWORD.',
        );
      }
      sentEmails.push({ to, code, purpose });
      return { deliveryMode: 'gmail_smtp' };
    },
  };

  const cfg = makeTestConfig(dir, {
    gmailUser: 'sender@gmail.com',
    gmailAppPassword: 'abcd efgh ijkl mnop',
    otpResendCooldownMs: 60_000,
  });
  const repo = new MicciRepository(cfg);
  await repo.connect();

  const app = createApp(cfg, repo, fakeGmailMailer);
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Integrations status reports gmail_smtp automatically
    const intStatus = await fetch(`${baseUrl}/api/integrations/status`).then((r) => r.json());
    assert.equal(intStatus.integrations.email.configured, true);
    assert.equal(intStatus.integrations.email.mode, 'gmail_smtp');

    // 2. If Gmail SMTP throws an error, API surfaces the real error (502) and does NOT fall back to dev preview
    shouldFailSmtp = true;
    const failedBoot = await fetch(`${baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        name: 'Gmail Admin',
        email: 'gmail.admin@micci.test',
        password: 'StrongPassword2026!',
      }),
    });
    assert.equal(failedBoot.status, 502);
    const failedBootBody = await failedBoot.json();
    assert.match(failedBootBody.error, /535|Gmail\/SMTP/);
    assert.equal('devOtpPreview' in failedBootBody, false);
    shouldFailSmtp = false;

    // 3. Bootstrap with Gmail SMTP active -> dispatches real mailer and NEVER returns devOtpPreview
    const bootRes = await fetch(`${baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        name: 'Gmail Admin',
        email: 'gmail.admin@micci.test',
        password: 'StrongPassword2026!',
      }),
    });
    assert.equal(bootRes.status, 201);
    const bootData = await bootRes.json();
    assert.equal(bootData.deliveryMode, 'gmail_smtp');
    assert.equal('devOtpPreview' in bootData, false);
    assert.equal(sentEmails.length, 1);
    const firstCode = sentEmails[0].code;

    // 4. Immediate resend MUST be blocked by 60-second cooldown (429 OTP_COOLDOWN)
    const earlyResend = await fetch(`${baseUrl}/api/auth/otp/resend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({ challengeId: bootData.challengeId }),
    });
    assert.equal(earlyResend.status, 429);
    const earlyData = await earlyResend.json();
    assert.equal(earlyData.code, 'OTP_COOLDOWN');
    assert.ok(earlyData.retryAfterSeconds >= 1);

    // 5. Simulate cooldown elapsed -> resend succeeds, issues new code, invalidates old code
    await repo.updateEmailOtpChallenge(bootData.challengeId, {
      lastSentAt: new Date(Date.now() - 65_000).toISOString(),
    });
    const okResend = await fetch(`${baseUrl}/api/auth/otp/resend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({ challengeId: bootData.challengeId }),
    });
    assert.equal(okResend.status, 200);
    assert.equal(sentEmails.length, 2);
    const secondCode = sentEmails[1].code;

    if (firstCode !== secondCode) {
      const staleAttempt = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
        body: JSON.stringify({ challengeId: bootData.challengeId, code: firstCode }),
      });
      assert.equal(staleAttempt.status, 401);
    }

    // 6. Expired challenge MUST fail with 401 OTP_EXPIRED even with the right code
    await repo.updateEmailOtpChallenge(bootData.challengeId, {
      expiresAt: new Date(Date.now() - 5_000).toISOString(),
    });
    const expiredRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({ challengeId: bootData.challengeId, code: secondCode }),
    });
    assert.equal(expiredRes.status, 401);
    assert.equal((await expiredRes.json()).code, 'OTP_EXPIRED');

    // 7. Failed attempts lockout: 5 wrong codes lock challenge (429 OTP_LOCKED)
    const freshBoot = await fetch(`${baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        name: 'Gmail Admin',
        email: 'gmail.admin@micci.test',
        password: 'StrongPassword2026!',
      }),
    });
    assert.equal(freshBoot.status, 201);
    const freshBootData = await freshBoot.json();
    const realCode = sentEmails[sentEmails.length - 1].code;
    const wrongCode = realCode === '999999' ? '888888' : '999999';

    for (let i = 1; i <= 4; i += 1) {
      const bad = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
        body: JSON.stringify({ challengeId: freshBootData.challengeId, code: wrongCode }),
      });
      assert.equal(bad.status, 401);
    }

    const fifthBad = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({ challengeId: freshBootData.challengeId, code: wrongCode }),
    });
    assert.equal(fifthBad.status, 429);
    assert.equal((await fifthBad.json()).code, 'OTP_LOCKED');

    const lockedTry = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({ challengeId: freshBootData.challengeId, code: realCode }),
    });
    assert.equal(lockedTry.status, 429);
  } finally {
    server.close();
    await repo.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('public storefront HTML and JS hide admin panel completely and robots.txt / sitemap.xml exclude /admin', async () => {
  const publicFiles = ['index.html', 'js/account.js', 'js/app.js', 'js/cart.js'];
  for (const relPath of publicFiles) {
    const content = await fs.readFile(path.resolve(process.cwd(), relPath), 'utf8');
    assert.equal(content.includes('/admin.html'), false, `${relPath} must not reference /admin.html`);
    assert.equal(
      content.includes('Acceso Administrativo'),
      false,
      `${relPath} must not mention Acceso Administrativo`,
    );
    assert.equal(
      /Panel\s+Administrativo/i.test(content),
      false,
      `${relPath} must not mention Panel Administrativo`,
    );
  }

  const indexHtml = await fs.readFile(path.resolve(process.cwd(), 'index.html'), 'utf8');
  assert.equal(/>Admin</i.test(indexHtml), false);
  assert.equal(indexHtml.includes('Iniciar sesión'), true);

  const adminHtml = await fs.readFile(path.resolve(process.cwd(), 'admin.html'), 'utf8');
  assert.equal(adminHtml.includes('<meta name="robots" content="noindex, nofollow"'), true);
  assert.equal(adminHtml.includes('Volver a tienda'), true);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'micci-seo-'));
  const cfg = makeTestConfig(dir);
  const repo = new MicciRepository(cfg);
  await repo.connect();
  const app = createApp(cfg, repo);
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const robots = await fetch(`${baseUrl}/robots.txt`).then((r) => r.text());
    assert.equal(robots.includes('Disallow: /admin.html'), true);
    assert.equal(robots.includes('Disallow: /admin\n'), true);

    const sitemap = await fetch(`${baseUrl}/sitemap.xml`).then((r) => r.text());
    assert.equal(sitemap.includes('admin'), false);
  } finally {
    server.close();
    await repo.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('unified role-based login, customer registration OTP, anti-IDOR order history, and strict server-side /admin.html protection', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'micci-unified-'));
  const cfg = makeTestConfig(dir);
  const repo = new MicciRepository(cfg);
  await repo.connect();

  const app = createApp(cfg, repo);
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 0. Before any super_admin exists, /admin.html is reachable for one-time bootstrap
    const bootPageRes = await fetch(`${baseUrl}/admin.html`, { redirect: 'manual' });
    assert.equal(bootPageRes.status, 200);

    // Bootstrap & activate super_admin
    const bootRes = await fetch(`${baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        name: 'Admin Principal',
        email: 'admin@micci.test',
        password: 'AdminPassword2026!',
      }),
    });
    assert.equal(bootRes.status, 201);
    const bootData = await bootRes.json();

    const bootVerifyRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        challengeId: bootData.challengeId,
        code: bootData.devOtpPreview.code,
      }),
    });
    assert.equal(bootVerifyRes.status, 200);

    // 1. Visitor (unauthenticated) requesting /admin.html MUST be redirected 302 to /index.html?cuenta=login
    const visitorAdminPage = await fetch(`${baseUrl}/admin.html`, { redirect: 'manual' });
    assert.equal(visitorAdminPage.status, 302);
    assert.equal(visitorAdminPage.headers.get('location'), '/index.html?cuenta=login');

    const visitorAdminApi = await fetch(`${baseUrl}/api/admin/status`);
    assert.equal(visitorAdminApi.status, 401);

    // 2. Place a guest order for Customer A before registration (must auto-link after verified signup)
    const guestOrderRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({
        customer: {
          name: 'Camila Cliente',
          email: 'camila.cliente@example.com',
          phone: '809-555-0144',
          address: 'Av. Winston Churchill 101',
        },
        paymentMethod: 'Transferencia Bancaria',
        currency: 'USD',
        items: [{ productId: 'prod-passport-01', quantity: 1, customization: 'C.C.' }],
      }),
    });
    assert.equal(guestOrderRes.status, 201);
    const guestOrderData = await guestOrderRes.json();

    // 3. Customer A registers -> requires 6-digit Email OTP and blocks login until verified
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({
        name: 'Camila Cliente',
        email: 'camila.cliente@example.com',
        password: 'CustomerPass2026!',
      }),
    });
    assert.equal(regRes.status, 201);
    const regData = await regRes.json();
    assert.equal(regData.status, 'otp_required');
    assert.equal(regData.purpose, 'customer_register');
    assert.match(regData.devOtpPreview.code, /^\d{6}$/);

    // Login fails with 403 while account is unverified (with right password)
    const unverifiedLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({
        email: 'camila.cliente@example.com',
        password: 'CustomerPass2026!',
      }),
    });
    assert.equal(unverifiedLogin.status, 403);

    // Generic error message for wrong password on admin, customer, or nonexistent account
    const wrongAdminPass = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({ email: 'admin@micci.test', password: 'WrongPassword123' }),
    });
    const wrongUnknown = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({ email: 'noexiste@micci.test', password: 'WrongPassword123' }),
    });
    assert.equal(wrongAdminPass.status, 401);
    assert.equal(wrongUnknown.status, 401);
    assert.equal((await wrongAdminPass.json()).error, 'Correo o contraseña incorrectos.');
    assert.equal((await wrongUnknown.json()).error, 'Correo o contraseña incorrectos.');

    // 4. Verify Customer A registration OTP -> activates account & auto-links prior guest order
    const regVerifyRes = await fetch(`${baseUrl}/api/auth/register/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({
        challengeId: regData.challengeId,
        code: regData.devOtpPreview.code,
      }),
    });
    assert.equal(regVerifyRes.status, 200);
    const regVerifyData = await regVerifyRes.json();
    assert.equal(regVerifyData.status, 'authenticated');
    assert.equal(regVerifyData.user.role, 'customer');
    assert.equal(regVerifyData.redirectTo, null);
    assert.equal(regVerifyData.linkedOrdersCount, 1);

    // 5. Unified login as Customer A -> direct WITHOUT OTP, redirectTo: null
    const custLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({
        email: 'camila.cliente@example.com',
        password: 'CustomerPass2026!',
      }),
    });
    assert.equal(custLoginRes.status, 200);
    const custCookie = extractCookieHeader(custLoginRes);
    const custLoginData = await custLoginRes.json();
    assert.equal(custLoginData.status, 'authenticated');
    assert.equal(custLoginData.user.role, 'customer');
    assert.equal(custLoginData.redirectTo, null);

    // Customer /me exposes workspaceUrl: null
    const custMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: custCookie },
    }).then((r) => r.json());
    assert.equal(custMe.workspaceUrl, null);

    // 6. Authenticated checkout MUST enforce CSRF token (403 without token, 201 with valid X-CSRF-Token)
    const authOrderNoCsrf = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: custCookie,
        'X-Requested-With': 'MICCI-Client',
      },
      body: JSON.stringify({
        customer: {
          name: 'Camila Cliente',
          email: 'camila.cliente@example.com',
          phone: '809-555-0144',
          address: 'Av. Winston Churchill 101',
        },
        paymentMethod: 'Pago Contra Entrega',
        currency: 'USD',
        items: [{ productId: 'prod-passport-01', quantity: 1, customization: 'M.C.' }],
      }),
    });
    assert.equal(authOrderNoCsrf.status, 403);

    const authOrderRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: custCookie,
        'X-Requested-With': 'MICCI-Client',
        'X-CSRF-Token': custLoginData.csrfToken,
      },
      body: JSON.stringify({
        customer: {
          name: 'Camila Cliente',
          email: 'camila.cliente@example.com',
          phone: '809-555-0144',
          address: 'Av. Winston Churchill 101',
        },
        paymentMethod: 'Pago Contra Entrega',
        currency: 'USD',
        items: [{ productId: 'prod-passport-01', quantity: 1, customization: 'M.C.' }],
      }),
    });
    assert.equal(authOrderRes.status, 201);
    const authOrderData = await authOrderRes.json();

    // Customer A sees BOTH linked guest order and new authenticated order in "Mi cuenta"
    const custOrdersRes = await fetch(`${baseUrl}/api/account/orders`, {
      headers: { Cookie: custCookie },
    });
    assert.equal(custOrdersRes.status, 200);
    const custOrdersData = await custOrdersRes.json();
    assert.equal(custOrdersData.orders.length, 2);
    const ids = custOrdersData.orders.map((o: { id: string }) => o.id);
    assert.equal(ids.includes(guestOrderData.order.id), true);
    assert.equal(ids.includes(authOrderData.order.id), true);

    const ownReceiptRes = await fetch(`${baseUrl}/api/account/orders/${authOrderData.order.id}`, {
      headers: { Cookie: custCookie },
    });
    assert.equal(ownReceiptRes.status, 200);

    // 7. Customer A is strictly blocked from /admin.html and ALL admin endpoints
    const custAdminPage = await fetch(`${baseUrl}/admin.html`, {
      headers: { Cookie: custCookie },
      redirect: 'manual',
    });
    assert.equal(custAdminPage.status, 302);
    assert.equal(custAdminPage.headers.get('location'), '/index.html?cuenta=login');

    for (const [method, endpoint] of [
      ['GET', '/api/admin/status'],
      ['GET', '/api/orders'],
      ['GET', '/api/orders/export/csv'],
      ['GET', '/api/audit'],
      ['GET', '/api/auth/users'],
      ['POST', '/api/products'],
      ['PUT', '/api/cms'],
    ] as const) {
      const blocked = await fetch(`${baseUrl}${endpoint}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Cookie: custCookie,
          'X-Requested-With': 'MICCI-Client',
          'X-CSRF-Token': custLoginData.csrfToken,
        },
        body: method === 'GET' ? undefined : JSON.stringify({}),
      });
      assert.equal(blocked.status, 403, `Customer must receive 403 on ${method} ${endpoint}`);
    }

    // 8. Anti-IDOR: Customer B cannot list or inspect Customer A's orders
    const regB = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({
        name: 'Carlos Otro',
        email: 'carlos.otro@example.com',
        password: 'OtherCustomer2026!',
      }),
    }).then((r) => r.json());

    const verifyBRes = await fetch(`${baseUrl}/api/auth/register/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({ challengeId: regB.challengeId, code: regB.devOtpPreview.code }),
    });
    const cookieB = extractCookieHeader(verifyBRes);

    const ordersB = await fetch(`${baseUrl}/api/account/orders`, {
      headers: { Cookie: cookieB },
    }).then((r) => r.json());
    assert.equal(ordersB.orders.length, 0);

    const idorAttempt = await fetch(`${baseUrl}/api/account/orders/${authOrderData.order.id}`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(idorAttempt.status, 403);

    // 9. Customer A changes password via 6-digit OTP -> revokes prior session
    const pwdReq = await fetch(`${baseUrl}/api/auth/password-change/request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: custCookie,
        'X-Requested-With': 'MICCI-Client',
        'X-CSRF-Token': custLoginData.csrfToken,
      },
      body: JSON.stringify({ currentPassword: 'CustomerPass2026!' }),
    });
    assert.equal(pwdReq.status, 200);
    const pwdReqData = await pwdReq.json();
    assert.match(pwdReqData.devOtpPreview.code, /^\d{6}$/);

    const pwdConfirm = await fetch(`${baseUrl}/api/auth/password-change/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: custCookie,
        'X-Requested-With': 'MICCI-Client',
        'X-CSRF-Token': custLoginData.csrfToken,
      },
      body: JSON.stringify({
        challengeId: pwdReqData.challengeId,
        code: pwdReqData.devOtpPreview.code,
        newPassword: 'CustomerNewPass2026!',
      }),
    });
    assert.equal(pwdConfirm.status, 200);

    const oldCustSession = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: custCookie },
    });
    assert.equal(oldCustSession.status, 401);

    // 10. Unified login as Admin -> direct WITHOUT OTP, redirectTo: '/admin.html', /admin.html returns 200
    const adminLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({ email: 'admin@micci.test', password: 'AdminPassword2026!' }),
    });
    assert.equal(adminLoginRes.status, 200);
    const adminCookie = extractCookieHeader(adminLoginRes);
    const adminLoginData = await adminLoginRes.json();
    assert.equal(adminLoginData.status, 'authenticated');
    assert.equal(adminLoginData.user.role, 'super_admin');
    assert.equal(adminLoginData.redirectTo, '/admin.html');

    const adminMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: adminCookie },
    }).then((r) => r.json());
    assert.equal(adminMe.workspaceUrl, '/admin.html');

    const adminPageOk = await fetch(`${baseUrl}/admin.html`, {
      headers: { Cookie: adminCookie },
      redirect: 'manual',
    });
    assert.equal(adminPageOk.status, 200);

    const adminStatusOk = await fetch(`${baseUrl}/api/admin/status`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(adminStatusOk.status, 200);
  } finally {
    server.close();
    await repo.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function makeValidPngBuffer(width = 80, height = 60): Buffer {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 2;
  return buf;
}

test('image upload persists in media_assets and serves with immutable caching & nosniff headers (MongoDB media mode)', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'micci-media-api-'));
  const cfg = makeTestConfig(dir, { uploadStorageDriver: 'mongodb' });
  const repo = new MicciRepository(cfg);
  await repo.connect();
  // Simulate active MongoDB engine to verify mongodb_media persistence & serving path end-to-end
  repo.engine = 'mongodb';

  const app = createApp(cfg, repo);
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Integrations status reports mongodb_media + durable: true
    const intRes = await fetch(`${baseUrl}/api/integrations/status`).then((r) => r.json());
    assert.equal(intRes.integrations.uploads.driver, 'mongodb_media');
    assert.equal(intRes.integrations.uploads.durable, true);

    // 2. Bootstrap & authenticate super_admin
    const bootRes = await fetch(`${baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        name: 'Media Admin',
        email: 'media.admin@micci.test',
        password: 'MediaPassword2026!',
      }),
    }).then((r) => r.json());

    const verifyRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({ challengeId: bootRes.challengeId, code: bootRes.devOtpPreview.code }),
    });
    const adminCookie = extractCookieHeader(verifyRes);
    const adminData = await verifyRes.json();

    // 3. Upload valid PNG via POST /api/upload -> stored in media_assets, returns /uploads/<filename>
    const pngBuf = makeValidPngBuffer(128, 96);
    const dataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`;

    const uploadRes = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        'X-Requested-With': 'MICCI-Admin',
        'X-CSRF-Token': adminData.csrfToken,
      },
      body: JSON.stringify({ dataUrl }),
    });
    assert.equal(uploadRes.status, 201);
    const uploadData = await uploadRes.json();
    assert.match(uploadData.url, /^\/uploads\/micci-\d+-[a-f0-9]{16}\.png$/);
    assert.equal(uploadData.durable, true);
    assert.match(uploadData.storageNotice, /MongoDB \(media_assets\)/);
    assert.equal(uploadData.width, 128);
    assert.equal(uploadData.height, 96);

    // Confirm asset exists in media_assets collection/store
    const filename = uploadData.url.replace('/uploads/', '');
    const stored = await repo.findMediaAssetByFilename(filename);
    assert.ok(stored);
    assert.deepEqual(stored.data, pngBuf);

    // 4. GET /uploads/:filename serves exact bytes with security & cache headers
    const getImg = await fetch(`${baseUrl}${uploadData.url}`);
    assert.equal(getImg.status, 200);
    assert.equal(getImg.headers.get('content-type'), 'image/png');
    assert.equal(getImg.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(getImg.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    const servedBytes = Buffer.from(await getImg.arrayBuffer());
    assert.deepEqual(servedBytes, pngBuf);

    // 5. Valid-format missing upload returns 404; invalid filename returns 400
    const notFound = await fetch(`${baseUrl}/uploads/micci-9999999999-0123456789abcdef.png`);
    assert.equal(notFound.status, 404);
    const badName = await fetch(`${baseUrl}/uploads/evil.svg`);
    assert.equal(badName.status, 400);
  } finally {
    server.close();
    await repo.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('POST /api/auth/login enforces per-email temporary lockout after 5 consecutive failed attempts and respects COOKIE_SAMESITE', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'micci-lockout-'));
  const cfg = makeTestConfig(dir, {
    cookieSameSite: 'lax',
  });
  const repo = new MicciRepository(cfg);
  await repo.connect();

  const app = createApp(cfg, repo);
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Bootstrap user 1 (admin) and register user 2 (customer)
    const bootRes = await fetch(`${baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        name: 'Owner Lockout',
        email: 'owner.lock@micci.test',
        password: 'OwnerPassword2026!',
      }),
    }).then((r) => r.json());

    const verifyRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({ challengeId: bootRes.challengeId, code: bootRes.devOtpPreview.code }),
    });
    assert.equal(verifyRes.status, 200);
    // Verify COOKIE_SAMESITE=lax sets SameSite=Lax on session cookie
    const setCookieHeader = verifyRes.headers.get('set-cookie') || '';
    assert.equal(setCookieHeader.includes('SameSite=Lax'), true);
    assert.equal(setCookieHeader.includes('HttpOnly'), true);

    const regCust = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({
        name: 'Other User',
        email: 'other.ok@micci.test',
        password: 'OtherPassword2026!',
      }),
    }).then((r) => r.json());
    await fetch(`${baseUrl}/api/auth/register/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({ challengeId: regCust.challengeId, code: regCust.devOtpPreview.code }),
    });

    // 5 consecutive failed attempts return generic 401 (preserving zero account enumeration) and arm lockout
    for (let i = 1; i <= 5; i += 1) {
      const bad = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
        body: JSON.stringify({ email: 'owner.lock@micci.test', password: `WrongPass${i}!` }),
      });
      assert.equal(bad.status, 401);
      assert.equal((await bad.json()).error, 'Correo o contraseña incorrectos.');
    }

    // 6th attempt is blocked with 429 LOGIN_LOCKED + Retry-After even with the CORRECT password
    const blockedValid = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({ email: 'owner.lock@micci.test', password: 'OwnerPassword2026!' }),
    });
    assert.equal(blockedValid.status, 429);
    assert.equal((await blockedValid.json()).code, 'LOGIN_LOCKED');
    assert.ok(Number(blockedValid.headers.get('retry-after')) >= 60);

    // Another email is completely unaffected and logs in normally
    const otherLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({ email: 'other.ok@micci.test', password: 'OtherPassword2026!' }),
    });
    assert.equal(otherLogin.status, 200);
  } finally {
    server.close();
    await repo.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('workspace cleanliness: logo at /images/logo-micci.jpg, no residual Next.js/AI Studio assets, and public JS isolated from admin API', async () => {
  const cwd = process.cwd();

  // Official logo exists at clean path
  const logoStat = await fs.stat(path.resolve(cwd, 'public/images/logo-micci.jpg'));
  assert.equal(logoStat.isFile(), true);
  assert.ok(logoStat.size > 1000);

  // Sensitive/residual paths must not exist
  for (const forbidden of [
    'public/assets/aistudio',
    'app',
    'hooks',
    'lib',
    '.eslintrc.json',
    'eslint.config.mjs',
    'postcss.config.mjs',
  ]) {
    const exists = await fs
      .access(path.resolve(cwd, forbidden))
      .then(() => true)
      .catch(() => false);
    assert.equal(exists, false, `Residual path must not exist: ${forbidden}`);
  }

  // Public js/data.js must not contain admin headers or admin-only routes
  const dataJs = await fs.readFile(path.resolve(cwd, 'js/data.js'), 'utf8');
  assert.equal(dataJs.includes('MICCI-Admin'), false);
  assert.equal(dataJs.includes('/api/audit'), false);
  assert.equal(dataJs.includes('/api/auth/users'), false);
  assert.equal(dataJs.includes('/api/cms/rollback'), false);

  // If production dist/ exists, verify public bundle & assets cleanliness
  const distDir = path.resolve(cwd, 'dist');
  const hasDist = await fs
    .access(distDir)
    .then(() => true)
    .catch(() => false);
  if (hasDist) {
    const distLogo = await fs.stat(path.resolve(distDir, 'images/logo-micci.jpg'));
    assert.equal(distLogo.isFile(), true);

    const hasDistAistudio = await fs
      .access(path.resolve(distDir, 'assets/aistudio'))
      .then(() => true)
      .catch(() => false);
    assert.equal(hasDistAistudio, false);

    const distAssets = await fs.readdir(path.resolve(distDir, 'assets'));
    const publicChunks = distAssets.filter(
      (f) => f.endsWith('.js') && (f.startsWith('main-') || f.startsWith('data-')),
    );
    assert.ok(publicChunks.length >= 2);
    for (const chunk of publicChunks) {
      const code = await fs.readFile(path.resolve(distDir, 'assets', chunk), 'utf8');
      assert.equal(code.includes('MICCI-Admin'), false, `${chunk} must not contain MICCI-Admin`);
      assert.equal(code.includes('/api/audit'), false, `${chunk} must not contain /api/audit`);
      assert.equal(code.includes('/api/auth/users'), false, `${chunk} must not contain /api/auth/users`);
      assert.equal(code.includes('/admin.html'), false, `${chunk} must not contain /admin.html`);
    }
  }
});

test('full mock product editing (super_admin & editor), dynamic CMS shipping/ITBIS rates in POST /api/orders, and exclusive DOP/RD$ UI', async () => {
  // 1. Static check: zero USD selector or $150 USD remnants across HTML and JS
  for (const relPath of [
    'index.html',
    'admin.html',
    'js/app.js',
    'js/cart.js',
    'js/account.js',
    'js/admin.js',
    'js/core.js',
  ]) {
    const content = await fs.readFile(path.resolve(process.cwd(), relPath), 'utf8');
    assert.equal(content.includes('cms-currency'), false, `${relPath} must not contain cms-currency`);
    assert.equal(content.includes('cms-fx-rate'), false, `${relPath} must not contain cms-fx-rate`);
    assert.equal(content.includes('$150 USD'), false, `${relPath} must not mention $150 USD`);
    assert.equal(content.includes('FX_USD_TO_DOP'), false, `${relPath} must not mention FX_USD_TO_DOP`);
  }

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'micci-dop-commerce-'));
  const cfg = makeTestConfig(dir);
  const repo = new MicciRepository(cfg);
  await repo.connect();

  const app = createApp(cfg, repo);
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Bootstrap super_admin
    const bootRes = await fetch(`${baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        name: 'DOP Admin',
        email: 'dop.admin@micci.test',
        password: 'DopPassword2026!',
      }),
    }).then((r) => r.json());
    const verifyRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({ challengeId: bootRes.challengeId, code: bootRes.devOtpPreview.code }),
    });
    const adminCookie = extractCookieHeader(verifyRes);
    const adminData = await verifyRes.json();

    // Create & verify an editor to confirm editor can also edit existing mock products
    const createEditor = await fetch(`${baseUrl}/api/auth/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        'X-Requested-With': 'MICCI-Admin',
        'X-CSRF-Token': adminData.csrfToken,
      },
      body: JSON.stringify({
        name: 'Catalog Editor',
        email: 'catalog.editor@micci.test',
        password: 'EditorPassword2026!',
        role: 'editor',
      }),
    }).then((r) => r.json());
    await fetch(`${baseUrl}/api/auth/users/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        'X-Requested-With': 'MICCI-Admin',
        'X-CSRF-Token': adminData.csrfToken,
      },
      body: JSON.stringify({
        challengeId: createEditor.challengeId,
        code: createEditor.devOtpPreview.code,
      }),
    });
    const editorLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({ email: 'catalog.editor@micci.test', password: 'EditorPassword2026!' }),
    });
    const editorCookie = extractCookieHeader(editorLogin);
    const editorData = await editorLogin.json();

    // 2. Editor updates an existing initial mock product (prod-passport-01) with custom DOP price, name, description, image
    const editByEditor = await fetch(`${baseUrl}/api/products/prod-passport-01`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: editorCookie,
        'X-Requested-With': 'MICCI-Admin',
        'X-CSRF-Token': editorData.csrfToken,
      },
      body: JSON.stringify({
        name: 'Porta Pasaporte Edición Santo Domingo',
        category: 'Personalizados',
        price: 3500,
        badge: 'Edición Especial',
        placeholderCode: 'MIC-SD',
        description: 'Versión editada con precio real en pesos dominicanos.',
        image: '/images/logo-micci.jpg',
        customizable: true,
        active: true,
      }),
    });
    assert.equal(editByEditor.status, 200);
    const editedProd = (await editByEditor.json()).product;
    assert.equal(editedProd.name, 'Porta Pasaporte Edición Santo Domingo');
    assert.equal(editedProd.price, 3500);
    assert.equal(editedProd.image, '/images/logo-micci.jpg');

    // Public catalog reflects the edited mock product immediately
    const pubCatalog = await fetch(`${baseUrl}/api/products`).then((r) => r.json());
    const foundEdited = pubCatalog.products.find((p: { id: string }) => p.id === 'prod-passport-01');
    assert.equal(foundEdited.price, 3500);
    assert.equal(foundEdited.name, 'Porta Pasaporte Edición Santo Domingo');

    // 3. Super admin updates CMS commerce rates (shipping 600 DOP, free threshold 8000 DOP, ITBIS 10%)
    const currentCms = (await fetch(`${baseUrl}/api/cms`).then((r) => r.json())).config;
    const cmsUpdate1 = await fetch(`${baseUrl}/api/cms`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        'X-Requested-With': 'MICCI-Admin',
        'X-CSRF-Token': adminData.csrfToken,
      },
      body: JSON.stringify({
        expectedVersion: currentCms.version,
        note: 'Nuevas tarifas de envío e ITBIS',
        config: {
          ...currentCms,
          commerce: {
            shippingFeeDop: 600,
            freeShippingThresholdDop: 8000,
            taxRatePercent: 10,
          },
        },
      }),
    });
    assert.equal(cmsUpdate1.status, 200);
    const cmsAfter1 = (await cmsUpdate1.json()).config;
    assert.equal(cmsAfter1.currency, 'DOP');
    assert.deepEqual(cmsAfter1.commerce, {
      shippingFeeDop: 600,
      freeShippingThresholdDop: 8000,
      taxRatePercent: 10,
    });

    // 4. POST /api/orders uses updated mock product price (3500) AND updated CMS rates (600 shipping, 10% ITBIS)
    const ord1 = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({
        customer: {
          name: 'Cliente DOP',
          email: 'cliente.dop@example.com',
          phone: '809-555-0177',
          address: 'Av. Sarasota 55, Santo Domingo',
        },
        paymentMethod: 'Transferencia Bancaria',
        currency: 'USD', // Ignored; server enforces DOP
        items: [{ productId: 'prod-passport-01', quantity: 2, customization: 'D.O.' }],
      }),
    });
    assert.equal(ord1.status, 201);
    const ord1Data = await ord1.json();
    assert.equal(ord1Data.order.currency, 'DOP');
    // 2 * 3500 = 7000 (< 8000 threshold -> shipping 600; 10% ITBIS = 700; total = 8300)
    assert.equal(ord1Data.order.totals.subtotal, 7000);
    assert.equal(ord1Data.order.totals.tax, 700);
    assert.equal(ord1Data.order.totals.shipping, 600);
    assert.equal(ord1Data.order.totals.total, 8300);

    // 5. Update CMS to disable automatic free shipping (threshold = 0) and set shippingFeeDop = 0 (cortesía/por acordar)
    const cmsUpdate2 = await fetch(`${baseUrl}/api/cms`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        'X-Requested-With': 'MICCI-Admin',
        'X-CSRF-Token': adminData.csrfToken,
      },
      body: JSON.stringify({
        expectedVersion: cmsAfter1.version,
        note: 'Envío por acordar y sin ITBIS',
        config: {
          ...cmsAfter1,
          commerce: {
            shippingFeeDop: 0,
            freeShippingThresholdDop: 0,
            taxRatePercent: 0,
          },
        },
      }),
    });
    assert.equal(cmsUpdate2.status, 200);

    const ord2 = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
      body: JSON.stringify({
        customer: {
          name: 'Cliente DOP 2',
          email: 'cliente2.dop@example.com',
          phone: '829-555-0188',
          address: 'Calle Duarte 12, Santiago',
        },
        paymentMethod: 'Pago Contra Entrega',
        items: [{ productId: 'prod-passport-01', quantity: 1 }],
      }),
    });
    assert.equal(ord2.status, 201);
    const ord2Data = await ord2.json();
    assert.equal(ord2Data.order.totals.subtotal, 3500);
    assert.equal(ord2Data.order.totals.tax, 0);
    assert.equal(ord2Data.order.totals.shipping, 0);
    assert.equal(ord2Data.order.totals.total, 3500);

    // 6. Verify audit log recorded the products.price_update action
    const auditLogs = (
      await fetch(`${baseUrl}/api/audit`, { headers: { Cookie: adminCookie } }).then((r) => r.json())
    ).logs;
    assert.equal(
      auditLogs.some(
        (l: { action: string; resource: string }) =>
          l.action === 'products.price_update' && l.resource === 'product:prod-passport-01',
      ),
      true,
    );
  } finally {
    server.close();
    await repo.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('checkout delivery map & phone E2E: mandatory phone, server-only mapUrl, exports, and OSM/geolocation headers', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'micci-map-e2e-'));
  const cfg = makeTestConfig(dir);
  const repo = new MicciRepository(cfg);
  await repo.connect();
  const app = createApp(cfg, repo);
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Check live security headers allow OSM tiles, Nominatim, and geolocation=(self)
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const csp = healthRes.headers.get('content-security-policy') || '';
    const pp = healthRes.headers.get('permissions-policy') || '';
    assert.equal(csp.includes('https://*.tile.openstreetmap.org'), true);
    assert.equal(csp.includes('https://nominatim.openstreetmap.org'), true);
    assert.equal(csp.includes("script-src 'self'"), true);
    assert.equal(pp.includes('geolocation=(self)'), true);

    // 2. Reject missing phone, invalid phone, out-of-range coordinates, and client-injected mapUrl
    const badPayloads = [
      {
        customer: { name: 'Ana', email: 'ana@example.com', address: 'Av. Lincoln 45, Santo Domingo' },
        paymentMethod: 'Transferencia Bancaria',
        items: [{ productId: 'prod-passport-01', quantity: 1 }],
      },
      {
        customer: {
          name: 'Ana',
          email: 'ana@example.com',
          phone: '1234',
          address: 'Av. Lincoln 45, Santo Domingo',
        },
        paymentMethod: 'Transferencia Bancaria',
        items: [{ productId: 'prod-passport-01', quantity: 1 }],
      },
      {
        customer: {
          name: 'Ana',
          email: 'ana@example.com',
          phone: '809-555-0199',
          address: 'Av. Lincoln 45, Santo Domingo',
          location: { lat: 99, lng: -69.9 },
        },
        paymentMethod: 'Transferencia Bancaria',
        items: [{ productId: 'prod-passport-01', quantity: 1 }],
      },
      {
        customer: {
          name: 'Ana',
          email: 'ana@example.com',
          phone: '809-555-0199',
          address: 'Av. Lincoln 45, Santo Domingo',
          mapUrl: 'https://evil.example/maps',
        },
        paymentMethod: 'Transferencia Bancaria',
        items: [{ productId: 'prod-passport-01', quantity: 1 }],
      },
    ];

    for (const payload of badPayloads) {
      const r = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Client' },
        body: JSON.stringify(payload),
      });
      assert.equal(r.status, 400);
    }

    // 3. Valid order with phone, reference, and map coordinates generates mapUrl server-side
    const okRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'MICCI-Client',
        'Idempotency-Key': 'idem-map-001',
      },
      body: JSON.stringify({
        customer: {
          name: 'Valeria Peña',
          email: 'valeria@example.com',
          phone: '809-555-0199',
          address: 'Av. Winston Churchill 88, Piantini, Santo Domingo',
          reference: 'Apto 4B, frente al parque',
          location: { lat: 18.4861, lng: -69.9312 },
        },
        paymentMethod: 'Transferencia Bancaria',
        items: [{ productId: 'prod-passport-01', quantity: 1 }],
      }),
    });
    assert.equal(okRes.status, 201);
    const okData = await okRes.json();
    assert.equal(okData.order.customer.phone, '809-555-0199');
    assert.equal(okData.order.customer.reference, 'Apto 4B, frente al parque');
    assert.deepEqual(okData.order.customer.location, { lat: 18.4861, lng: -69.9312 });
    assert.equal(okData.order.customer.mapUrl, 'https://www.google.com/maps?q=18.4861,-69.9312');

    // 4. Bootstrap super_admin -> view order, search by phone, export CSV & PDF containing phone/reference/mapUrl
    const bootRes = await fetch(`${baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        name: 'Owner Map',
        email: 'owner.map@micci.test',
        password: 'SuperSecurePassword123',
      }),
    });
    const bootData = await bootRes.json();
    const verifyRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MICCI-Admin' },
      body: JSON.stringify({
        challengeId: bootData.challengeId,
        code: bootData.devOtpPreview.code,
      }),
    });
    assert.equal(verifyRes.status, 200);
    const adminCookie = extractCookieHeader(verifyRes);

    const ordersList = await fetch(`${baseUrl}/api/orders?search=809555`, {
      headers: { Cookie: adminCookie },
    }).then((r) => r.json());
    assert.equal(ordersList.orders.length, 1);
    assert.equal(ordersList.orders[0].customer.phone, '809-555-0199');
    assert.equal(
      ordersList.orders[0].customer.mapUrl,
      'https://www.google.com/maps?q=18.4861,-69.9312',
    );

    const csvText = await fetch(`${baseUrl}/api/orders/export/csv`, {
      headers: { Cookie: adminCookie },
    }).then((r) => r.text());
    assert.equal(csvText.includes('Teléfono'), true);
    assert.equal(csvText.includes('Referencia'), true);
    assert.equal(csvText.includes('Enlace de Mapa'), true);
    assert.equal(csvText.includes('809-555-0199'), true);
    assert.equal(csvText.includes('Apto 4B, frente al parque'), true);
    assert.equal(csvText.includes('https://www.google.com/maps?q=18.4861,-69.9312'), true);

    const pdfBuf = await fetch(`${baseUrl}/api/orders/export/pdf`, {
      headers: { Cookie: adminCookie },
    }).then((r) => r.arrayBuffer());
    const pdfText = new TextDecoder().decode(new Uint8Array(pdfBuf));
    assert.equal(pdfText.includes('Telefono: 809-555-0199'), true);
    assert.equal(pdfText.includes('Referencia: Apto 4B, frente al parque'), true);
  } finally {
    server.close();
    await repo.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
