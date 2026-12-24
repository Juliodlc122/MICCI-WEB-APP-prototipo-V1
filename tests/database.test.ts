import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MicciRepository } from '../server/db.js';
import type { AppConfig } from '../server/config.js';

function createTempConfig(dir: string, overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: 'test',
    isProduction: false,
    isTest: true,
    port: 0,
    appUrl: 'http://localhost:3000',
    allowedOrigins: ['http://localhost:3000'],
    mongoUri: '',
    mongoDbName: 'micci_test',
    authSecret: 'test-secret-key-minimum-32-characters-long',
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

test('repository blocks production mode when MONGO_URI is missing', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'micci-db-prod-'));
  const prodCfg = createTempConfig(dir, {
    nodeEnv: 'production',
    isProduction: true,
    isTest: false,
    mongoUri: '',
  });
  const repo = new MicciRepository(prodCfg);
  await assert.rejects(() => repo.connect(), /MONGODB_REQUIRED/);
  await fs.rm(dir, { recursive: true, force: true });
});

test('repository enforces CMS optimistic concurrency and preserves version history across reload', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'micci-db-cms-'));
  const cfg = createTempConfig(dir);
  const repo = new MicciRepository(cfg);
  await repo.connect();

  const initial = await repo.getCmsCurrent();
  assert.equal(initial.version, 1);
  assert.equal(initial.currency, 'DOP');

  const pub1 = await repo.publishCms({
    expectedVersion: 1,
    config: {
      ...initial,
      commerce: { shippingFeeDop: 450, freeShippingThresholdDop: 6500, taxRatePercent: 16 },
    },
    note: 'Ajuste de tarifas DOP',
    publishedBy: 'admin@test.local',
  });
  assert.equal(pub1.saved?.version, 2);

  // Concurrent stale write expecting v1 must conflict
  const conflict = await repo.publishCms({
    expectedVersion: 1,
    config: { ...initial, fontPreset: 'boutique' },
    note: 'Escritura obsoleta',
    publishedBy: 'editor@test.local',
  });
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.currentVersion, 2);

  // Reload new repository instance from disk to verify persistence
  const repo2 = new MicciRepository(cfg);
  await repo2.connect();
  const currentAfterReload = await repo2.getCmsCurrent();
  const versions = await repo2.listCmsVersions();
  assert.equal(currentAfterReload.version, 2);
  assert.equal(currentAfterReload.currency, 'DOP');
  assert.deepEqual(currentAfterReload.commerce, {
    shippingFeeDop: 450,
    freeShippingThresholdDop: 6500,
    taxRatePercent: 16,
  });
  assert.equal(versions.length, 2);

  await fs.rm(dir, { recursive: true, force: true });
});

test('repository persists and retrieves binary media_assets across reloads', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'micci-db-media-'));
  const cfg = createTempConfig(dir);
  const repo = new MicciRepository(cfg);
  await repo.connect();

  const sampleBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  await repo.saveMediaAsset({
    filename: 'micci-test-asset.png',
    mimeType: 'image/png',
    data: sampleBytes,
    sizeBytes: sampleBytes.length,
    width: 120,
    height: 90,
    createdAt: new Date().toISOString(),
  });

  const repoReloaded = new MicciRepository(cfg);
  await repoReloaded.connect();
  const loaded = await repoReloaded.findMediaAssetByFilename('micci-test-asset.png');
  assert.ok(loaded);
  assert.equal(loaded.mimeType, 'image/png');
  assert.equal(loaded.width, 120);
  assert.equal(loaded.height, 90);
  assert.deepEqual(loaded.data, sampleBytes);

  const missing = await repoReloaded.findMediaAssetByFilename('nonexistent.png');
  assert.equal(missing, null);

  await fs.rm(dir, { recursive: true, force: true });
});
