// =============================================================================
// server/db.ts — Repositorio MongoDB 7 + Índices + Fallback Exclusivo de Desarrollo
// En producción (NODE_ENV=production), MongoDB es la única fuente de verdad.
// =============================================================================

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Binary, MongoClient, type Db, type Collection } from 'mongodb';
import {
  BRAND_LOGO_PATH,
  DEFAULT_CMS_CONFIG,
  INITIAL_PRODUCTS,
  normalizeCommerceSettings,
} from '../js/core.js';
import type { AppConfig } from './config.js';
import type { AuditEntry, AuditStore } from './audit.js';
import type { UserRole } from './security.js';
import type { EmailOtpPurpose } from './mailer.js';

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  status: 'active' | 'disabled' | 'pending_verification';
  passwordHash: string;
  emailOtpEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProductRecord {
  id: string;
  name: string;
  category: string;
  price: number;
  badge: string;
  description: string;
  customizable: boolean;
  active: boolean;
  image: string;
  placeholderCode: string;
  placeholderNote?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface OrderItemSnapshot {
  productId: string;
  name: string;
  category: string;
  unitPrice: number;
  quantity: number;
  customization: string;
  lineSubtotal: number;
}

export interface OrderRecord {
  id: string;
  userId?: string;
  lookupTokenHash: string;
  createdAt: string;
  updatedAt: string;
  status: string;
  paymentStatus: string;
  paymentMethod: string;
  currency: 'DOP';
  customer: {
    name: string;
    email: string;
    phone?: string;
    address: string;
    reference?: string;
    location?: {
      lat: number;
      lng: number;
    };
    mapUrl?: string;
  };
  items: OrderItemSnapshot[];
  totals: {
    subtotalCents: number;
    taxCents: number;
    shippingCents: number;
    totalCents: number;
    subtotal: number;
    tax: number;
    shipping: number;
    total: number;
    taxRate: number;
  };
  isTestOrder?: boolean;
}

export interface AdminSessionRecord {
  id: string;
  tokenHash: string;
  csrfToken: string;
  userId: string;
  role: UserRole;
  emailVerified: boolean;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  userAgentSummary: string;
}

export interface EmailOtpChallengeRecord {
  id: string;
  purpose: EmailOtpPurpose;
  userId: string;
  email: string;
  requestedByUserId?: string;
  codeHash: string;
  attempts: number;
  maxAttempts: number;
  resendCount: number;
  lastSentAt: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
}

export interface CmsVersionRecord {
  version: number;
  note: string;
  publishedBy: string;
  publishedAt: string;
  restoredFromVersion?: number | null;
  config: Record<string, unknown>;
}

export interface MediaAssetRecord {
  filename: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  data: Buffer;
  sizeBytes: number;
  width: number;
  height: number;
  createdAt: string;
}

interface StoredLocalMediaAsset {
  filename: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  dataBase64: string;
  sizeBytes: number;
  width: number;
  height: number;
  createdAt: string;
}

interface MongoMediaAssetDoc {
  filename: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  data: Binary | string;
  sizeBytes: number;
  width: number;
  height: number;
  createdAt: Date | string;
}

export interface IdempotencyRecord {
  key: string;
  orderId: string;
  lookupToken: string;
  createdAt: string;
}

interface LocalStoreData {
  users: UserRecord[];
  products: ProductRecord[];
  orders: OrderRecord[];
  cmsCurrent: Record<string, unknown> & { version: number; updatedAt: string };
  cmsVersions: CmsVersionRecord[];
  adminSessions: AdminSessionRecord[];
  emailOtpChallenges: EmailOtpChallengeRecord[];
  auditLogs: AuditEntry[];
  idempotencyKeys: IdempotencyRecord[];
  mediaAssets: StoredLocalMediaAsset[];
}

function toIsoDateString(value: Date | string | null | undefined): string {
  if (!value) return '';
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function normalizeCmsDocument<T extends Record<string, unknown>>(doc: T): {
  doc: T;
  changed: boolean;
} {
  let changed = false;
  const next: Record<string, unknown> = { ...doc };

  const branding = next.branding as Record<string, unknown> | undefined;
  if (branding && typeof branding.logoUrl === 'string' && branding.logoUrl.startsWith('/assets/')) {
    next.branding = { ...branding, logoUrl: BRAND_LOGO_PATH };
    changed = true;
  }

  if (next.currency !== 'DOP') {
    next.currency = 'DOP';
    changed = true;
  }

  if ('fxRateDop' in next) {
    delete next.fxRateDop;
    changed = true;
  }

  const normalizedCommerce = normalizeCommerceSettings(next.commerce);
  const currentCommerce = next.commerce as Record<string, unknown> | undefined;
  if (
    !currentCommerce ||
    currentCommerce.shippingFeeDop !== normalizedCommerce.shippingFeeDop ||
    currentCommerce.freeShippingThresholdDop !== normalizedCommerce.freeShippingThresholdDop ||
    currentCommerce.taxRatePercent !== normalizedCommerce.taxRatePercent
  ) {
    next.commerce = normalizedCommerce;
    changed = true;
  }

  const hero = next.hero as Record<string, unknown> | undefined;
  if (hero && typeof hero.commercialNote === 'string' && /\$150\s*USD/i.test(hero.commercialNote)) {
    next.hero = {
      ...hero,
      commercialNote: DEFAULT_CMS_CONFIG.hero.commercialNote,
    };
    changed = true;
  }

  return { doc: (changed ? next : doc) as T, changed };
}

const IDEMPOTENCY_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 días

export class MicciRepository implements AuditStore {
  private config: AppConfig;
  private client: MongoClient | null = null;
  private db: Db | null = null;
  private localState: LocalStoreData | null = null;
  private localFilePath: string;
  private writeQueue: Promise<void> = Promise.resolve();
  public engine: 'mongodb' | 'local_dev_fallback' | 'unavailable' = 'unavailable';

  constructor(config: AppConfig) {
    this.config = config;
    this.localFilePath = path.join(config.dataDir, 'micci_store.json');
  }

  async connect(): Promise<void> {
    if (this.config.mongoUri) {
      try {
        this.client = new MongoClient(this.config.mongoUri, {
          serverSelectionTimeoutMS: 5000,
          maxPoolSize: 20,
        });
        await this.client.connect();
        await this.client.db(this.config.mongoDbName).command({ ping: 1 });
        this.db = this.client.db(this.config.mongoDbName);
        this.engine = 'mongodb';
        await this.ensureMongoIndexes();
        await this.seedInitialDataIfEmpty();
        return;
      } catch (err) {
        if (this.config.isProduction) {
          this.engine = 'unavailable';
          throw new Error(
            `MONGODB_CONNECTION_FAILED: No se pudo conectar a MongoDB en producción (${err instanceof Error ? err.message : 'unknown'}).`,
          );
        }
        console.warn(
          '[DB] MongoDB no disponible en desarrollo; activando respaldo local (.data/micci_store.json).',
        );
      }
    } else if (this.config.isProduction) {
      this.engine = 'unavailable';
      throw new Error('MONGODB_REQUIRED: MONGO_URI es obligatorio en producción.');
    }

    // Respaldo local restringido estrictamente a desarrollo / pruebas
    this.engine = 'local_dev_fallback';
    await fs.mkdir(this.config.dataDir, { recursive: true });
    await this.loadLocalStore();
  }

  async close(): Promise<void> {
    if (this.client) {
      await this.client.close();
      this.client = null;
      this.db = null;
    }
  }

  private assertAvailable(): void {
    if (this.engine === 'unavailable') {
      throw new Error('DB_UNAVAILABLE');
    }
    if (this.config.isProduction && this.engine !== 'mongodb') {
      throw new Error('DB_UNAVAILABLE');
    }
  }

  private col<T extends object>(name: string): Collection<T> {
    if (!this.db) throw new Error('DB_UNAVAILABLE');
    return this.db.collection<T>(name);
  }

  private async ensureMongoIndexes(): Promise<void> {
    await Promise.all([
      this.col<UserRecord>('users').createIndex({ email: 1 }, { unique: true }),
      this.col<UserRecord>('users').createIndex({ id: 1 }, { unique: true }),
      this.col<ProductRecord>('products').createIndex({ id: 1 }, { unique: true }),
      this.col<ProductRecord>('products').createIndex({ category: 1, active: 1 }),
      this.col<OrderRecord>('orders').createIndex({ id: 1 }, { unique: true }),
      this.col<OrderRecord>('orders').createIndex({ createdAt: -1 }),
      this.col<OrderRecord>('orders').createIndex({ status: 1, createdAt: -1 }),
      this.col<OrderRecord>('orders').createIndex({ userId: 1, createdAt: -1 }),
      this.col<OrderRecord>('orders').createIndex({ 'customer.email': 1, createdAt: -1 }),
      this.col<AdminSessionRecord>('admin_sessions').createIndex({ tokenHash: 1 }, { unique: true }),
      this.col<AdminSessionRecord>('admin_sessions').createIndex({ userId: 1 }),
      this.col<AdminSessionRecord>('admin_sessions').createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0 },
      ),
      this.col<EmailOtpChallengeRecord>('email_otp_challenges').createIndex(
        { id: 1 },
        { unique: true },
      ),
      this.col<EmailOtpChallengeRecord>('email_otp_challenges').createIndex({ userId: 1, usedAt: 1 }),
      this.col<EmailOtpChallengeRecord>('email_otp_challenges').createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0 },
      ),
      this.col<CmsVersionRecord>('cms_versions').createIndex({ version: -1 }, { unique: true }),
      this.col<AuditEntry>('audit_logs').createIndex({ timestamp: -1 }),
      this.col<IdempotencyRecord>('idempotency_keys').createIndex({ key: 1 }, { unique: true }),
      this.col<IdempotencyRecord>('idempotency_keys').createIndex(
        { createdAt: 1 },
        { expireAfterSeconds: IDEMPOTENCY_TTL_SECONDS },
      ),
      this.col<MongoMediaAssetDoc>('media_assets').createIndex({ filename: 1 }, { unique: true }),
    ]);
  }

  private createSeedState(): LocalStoreData {
    const now = new Date().toISOString();
    const initialCms = {
      ...structuredClone(DEFAULT_CMS_CONFIG),
      version: 1,
      updatedAt: now,
    };
    return {
      users: [],
      products: INITIAL_PRODUCTS.map((p) => ({
        ...structuredClone(p),
        createdAt: now,
        updatedAt: now,
      })),
      orders: [],
      cmsCurrent: initialCms,
      cmsVersions: [
        {
          version: 1,
          note: 'Versión inicial MICCI The Shop Empire',
          publishedBy: 'system',
          publishedAt: now,
          restoredFromVersion: null,
          config: structuredClone(initialCms),
        },
      ],
      adminSessions: [],
      emailOtpChallenges: [],
      auditLogs: [],
      idempotencyKeys: [],
      mediaAssets: [],
    };
  }

  private async seedInitialDataIfEmpty(): Promise<void> {
    if (!this.db) return;
    const now = new Date().toISOString();
    const productCount = await this.col<ProductRecord>('products').countDocuments();
    if (productCount === 0) {
      await this.col<ProductRecord>('products').insertMany(
        INITIAL_PRODUCTS.map((p) => ({ ...structuredClone(p), createdAt: now, updatedAt: now })),
      );
    }
    const cmsCount = await this.col('cms_current').countDocuments();
    if (cmsCount === 0) {
      const initialCms = {
        ...structuredClone(DEFAULT_CMS_CONFIG),
        version: 1,
        updatedAt: now,
      };
      await this.col('cms_current').insertOne({ _id: 'active', ...initialCms } as never);
      await this.col<CmsVersionRecord>('cms_versions').insertOne({
        version: 1,
        note: 'Versión inicial MICCI The Shop Empire',
        publishedBy: 'system',
        publishedAt: now,
        restoredFromVersion: null,
        config: structuredClone(initialCms),
      });
    }
  }

  private async loadLocalStore(): Promise<void> {
    try {
      const raw = await fs.readFile(this.localFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<LocalStoreData>;
      const base = this.createSeedState();
      this.localState = {
        ...base,
        ...parsed,
        emailOtpChallenges: Array.isArray(parsed.emailOtpChallenges) ? parsed.emailOtpChallenges : [],
        mediaAssets: Array.isArray(parsed.mediaAssets) ? parsed.mediaAssets : [],
      };
    } catch {
      this.localState = this.createSeedState();
      await this.persistLocalStore();
    }
  }

  private persistLocalStore(): Promise<void> {
    if (!this.localState) return Promise.resolve();
    const snapshot = JSON.stringify(this.localState, null, 2);
    this.writeQueue = this.writeQueue.then(async () => {
      const tmp = `${this.localFilePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      await fs.writeFile(tmp, snapshot, 'utf8');
      await fs.rename(tmp, this.localFilePath);
    });
    return this.writeQueue;
  }

  // ---------------------------------------------------------------------------
  // USERS
  // ---------------------------------------------------------------------------

  async countSuperAdmins(): Promise<number> {
    this.assertAvailable();
    if (this.db) {
      return this.col<UserRecord>('users').countDocuments({ role: 'super_admin', status: 'active' });
    }
    return this.localState!.users.filter((u) => u.role === 'super_admin' && u.status === 'active')
      .length;
  }

  async listUsers(): Promise<UserRecord[]> {
    this.assertAvailable();
    if (this.db) {
      return this.col<UserRecord>('users').find({}, { projection: { _id: 0 } }).limit(200).toArray();
    }
    return this.localState!.users.map((u) => ({ ...u }));
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    this.assertAvailable();
    const normalized = email.trim().toLowerCase();
    if (this.db) {
      return this.col<UserRecord>('users').findOne({ email: normalized }, { projection: { _id: 0 } });
    }
    const found = this.localState!.users.find((u) => u.email === normalized);
    return found ? { ...found } : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    this.assertAvailable();
    if (this.db) {
      return this.col<UserRecord>('users').findOne({ id }, { projection: { _id: 0 } });
    }
    const found = this.localState!.users.find((u) => u.id === id);
    return found ? { ...found } : null;
  }

  async createUser(user: UserRecord): Promise<UserRecord> {
    this.assertAvailable();
    if (this.db) {
      await this.col<UserRecord>('users').insertOne({ ...user });
      return user;
    }
    if (this.localState!.users.some((u) => u.email === user.email)) {
      throw new Error('DUPLICATE_EMAIL');
    }
    this.localState!.users.push({ ...user });
    await this.persistLocalStore();
    return user;
  }

  async updateUser(id: string, patch: Partial<UserRecord>): Promise<UserRecord | null> {
    this.assertAvailable();
    const updatedAt = new Date().toISOString();
    if (this.db) {
      const res = await this.col<UserRecord>('users').findOneAndUpdate(
        { id },
        { $set: { ...patch, updatedAt } },
        { returnDocument: 'after', projection: { _id: 0 } },
      );
      return res;
    }
    const idx = this.localState!.users.findIndex((u) => u.id === id);
    if (idx === -1) return null;
    this.localState!.users[idx] = { ...this.localState!.users[idx], ...patch, updatedAt };
    await this.persistLocalStore();
    return { ...this.localState!.users[idx] };
  }

  async deleteUserById(id: string): Promise<boolean> {
    this.assertAvailable();
    if (this.db) {
      const res = await this.col<UserRecord>('users').deleteOne({ id });
      return res.deletedCount > 0;
    }
    const before = this.localState!.users.length;
    this.localState!.users = this.localState!.users.filter((u) => u.id !== id);
    if (this.localState!.users.length === before) return false;
    await this.persistLocalStore();
    return true;
  }

  async deletePendingBootstrapSuperAdmins(): Promise<void> {
    this.assertAvailable();
    if (this.db) {
      await this.col<UserRecord>('users').deleteMany({
        role: 'super_admin',
        status: 'pending_verification',
      });
      return;
    }
    const before = this.localState!.users.length;
    this.localState!.users = this.localState!.users.filter(
      (u) => !(u.role === 'super_admin' && u.status === 'pending_verification'),
    );
    if (this.localState!.users.length !== before) {
      await this.persistLocalStore();
    }
  }

  // ---------------------------------------------------------------------------
  // ADMIN SESSIONS
  // ---------------------------------------------------------------------------

  async createSession(session: AdminSessionRecord): Promise<AdminSessionRecord> {
    this.assertAvailable();
    if (this.db) {
      await this.col('admin_sessions').insertOne({
        ...session,
        expiresAt: new Date(session.expiresAt),
      } as never);
      return session;
    }
    this.localState!.adminSessions.push({ ...session });
    await this.persistLocalStore();
    return session;
  }

  private normalizeSessionDoc(doc: Record<string, unknown>): AdminSessionRecord {
    return {
      ...(doc as unknown as AdminSessionRecord),
      expiresAt: toIsoDateString(doc.expiresAt as Date | string),
    };
  }

  async findSessionByTokenHash(tokenHash: string): Promise<AdminSessionRecord | null> {
    this.assertAvailable();
    if (this.db) {
      const doc = await this.col<Record<string, unknown>>('admin_sessions').findOne(
        { tokenHash },
        { projection: { _id: 0 } },
      );
      return doc ? this.normalizeSessionDoc(doc) : null;
    }
    const found = this.localState!.adminSessions.find((s) => s.tokenHash === tokenHash);
    return found ? { ...found } : null;
  }

  async updateSession(id: string, patch: Partial<AdminSessionRecord>): Promise<void> {
    this.assertAvailable();
    if (this.db) {
      const mongoPatch: Record<string, unknown> = { ...patch };
      if (patch.expiresAt) {
        mongoPatch.expiresAt = new Date(patch.expiresAt);
      }
      await this.col('admin_sessions').updateOne({ id }, { $set: mongoPatch });
      return;
    }
    const idx = this.localState!.adminSessions.findIndex((s) => s.id === id);
    if (idx !== -1) {
      this.localState!.adminSessions[idx] = { ...this.localState!.adminSessions[idx], ...patch };
      await this.persistLocalStore();
    }
  }

  async listSessions(userId?: string): Promise<AdminSessionRecord[]> {
    this.assertAvailable();
    if (this.db) {
      const query = userId ? { userId } : {};
      const docs = await this.col<Record<string, unknown>>('admin_sessions')
        .find(query, { projection: { _id: 0 } })
        .sort({ createdAt: -1 })
        .limit(100)
        .toArray();
      return docs.map((d) => this.normalizeSessionDoc(d));
    }
    return this.localState!.adminSessions
      .filter((s) => (!userId ? true : s.userId === userId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100)
      .map((s) => ({ ...s }));
  }

  async revokeSessionById(id: string): Promise<boolean> {
    this.assertAvailable();
    const revokedAt = new Date().toISOString();
    if (this.db) {
      const res = await this.col<AdminSessionRecord>('admin_sessions').updateOne(
        { id, revokedAt: null },
        { $set: { revokedAt } },
      );
      return res.modifiedCount > 0;
    }
    const idx = this.localState!.adminSessions.findIndex((s) => s.id === id && !s.revokedAt);
    if (idx === -1) return false;
    this.localState!.adminSessions[idx].revokedAt = revokedAt;
    await this.persistLocalStore();
    return true;
  }

  async revokeAllSessionsForUser(userId: string): Promise<void> {
    this.assertAvailable();
    const revokedAt = new Date().toISOString();
    if (this.db) {
      await this.col<AdminSessionRecord>('admin_sessions').updateMany(
        { userId, revokedAt: null },
        { $set: { revokedAt } },
      );
      return;
    }
    let changed = false;
    for (const s of this.localState!.adminSessions) {
      if (s.userId === userId && !s.revokedAt) {
        s.revokedAt = revokedAt;
        changed = true;
      }
    }
    if (changed) await this.persistLocalStore();
  }

  // ---------------------------------------------------------------------------
  // EMAIL OTP CHALLENGES (códigos de 6 dígitos guardados únicamente como hash)
  // ---------------------------------------------------------------------------

  private normalizeOtpDoc(doc: Record<string, unknown>): EmailOtpChallengeRecord {
    return {
      ...(doc as unknown as EmailOtpChallengeRecord),
      expiresAt: toIsoDateString(doc.expiresAt as Date | string),
    };
  }

  async createEmailOtpChallenge(rec: EmailOtpChallengeRecord): Promise<EmailOtpChallengeRecord> {
    this.assertAvailable();
    if (this.db) {
      await this.col('email_otp_challenges').insertOne({
        ...rec,
        expiresAt: new Date(rec.expiresAt),
      } as never);
      return rec;
    }
    this.localState!.emailOtpChallenges.unshift({ ...rec });
    if (this.localState!.emailOtpChallenges.length > 500) {
      this.localState!.emailOtpChallenges = this.localState!.emailOtpChallenges.slice(0, 500);
    }
    await this.persistLocalStore();
    return { ...rec };
  }

  async findEmailOtpChallengeById(id: string): Promise<EmailOtpChallengeRecord | null> {
    this.assertAvailable();
    if (this.db) {
      const doc = await this.col<Record<string, unknown>>('email_otp_challenges').findOne(
        { id },
        { projection: { _id: 0 } },
      );
      return doc ? this.normalizeOtpDoc(doc) : null;
    }
    const found = this.localState!.emailOtpChallenges.find((c) => c.id === id);
    return found ? { ...found } : null;
  }

  async updateEmailOtpChallenge(
    id: string,
    patch: Partial<EmailOtpChallengeRecord>,
  ): Promise<EmailOtpChallengeRecord | null> {
    this.assertAvailable();
    if (this.db) {
      const mongoPatch: Record<string, unknown> = { ...patch };
      if (patch.expiresAt) {
        mongoPatch.expiresAt = new Date(patch.expiresAt);
      }
      const doc = await this.col<Record<string, unknown>>('email_otp_challenges').findOneAndUpdate(
        { id },
        { $set: mongoPatch },
        { returnDocument: 'after', projection: { _id: 0 } },
      );
      return doc ? this.normalizeOtpDoc(doc) : null;
    }
    const idx = this.localState!.emailOtpChallenges.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    this.localState!.emailOtpChallenges[idx] = {
      ...this.localState!.emailOtpChallenges[idx],
      ...patch,
    };
    await this.persistLocalStore();
    return { ...this.localState!.emailOtpChallenges[idx] };
  }

  async findLatestActiveOtpForEmail(
    email: string,
    purpose: EmailOtpPurpose,
  ): Promise<EmailOtpChallengeRecord | null> {
    this.assertAvailable();
    const normalized = email.trim().toLowerCase();
    if (this.db) {
      const doc = await this.col<Record<string, unknown>>('email_otp_challenges').findOne(
        { email: normalized, purpose, usedAt: null },
        { sort: { createdAt: -1 }, projection: { _id: 0 } },
      );
      return doc ? this.normalizeOtpDoc(doc) : null;
    }
    const found = this.localState!.emailOtpChallenges.find(
      (c) => c.email === normalized && c.purpose === purpose && !c.usedAt,
    );
    return found ? { ...found } : null;
  }

  async invalidatePendingEmailOtpsForUser(
    userId: string,
    purpose?: EmailOtpPurpose,
  ): Promise<void> {
    this.assertAvailable();
    const now = new Date().toISOString();
    if (this.db) {
      const filter: Record<string, unknown> = { userId, usedAt: null };
      if (purpose) filter.purpose = purpose;
      await this.col<EmailOtpChallengeRecord>('email_otp_challenges').updateMany(filter, {
        $set: { usedAt: now },
      });
      return;
    }
    let changed = false;
    for (const c of this.localState!.emailOtpChallenges) {
      if (c.userId === userId && !c.usedAt && (!purpose || c.purpose === purpose)) {
        c.usedAt = now;
        changed = true;
      }
    }
    if (changed) await this.persistLocalStore();
  }

  // ---------------------------------------------------------------------------
  // MEDIA ASSETS (imágenes persistentes en MongoDB: colección media_assets)
  // ---------------------------------------------------------------------------

  async saveMediaAsset(asset: MediaAssetRecord): Promise<MediaAssetRecord> {
    this.assertAvailable();
    if (this.db) {
      const doc: MongoMediaAssetDoc = {
        filename: asset.filename,
        mimeType: asset.mimeType,
        data: new Binary(asset.data),
        sizeBytes: asset.sizeBytes,
        width: asset.width,
        height: asset.height,
        createdAt: new Date(asset.createdAt),
      };
      await this.col<MongoMediaAssetDoc>('media_assets').insertOne(doc);
      return asset;
    }
    this.localState!.mediaAssets.push({
      filename: asset.filename,
      mimeType: asset.mimeType,
      dataBase64: asset.data.toString('base64'),
      sizeBytes: asset.sizeBytes,
      width: asset.width,
      height: asset.height,
      createdAt: asset.createdAt,
    });
    await this.persistLocalStore();
    return asset;
  }

  async findMediaAssetByFilename(filename: string): Promise<MediaAssetRecord | null> {
    this.assertAvailable();
    if (this.db) {
      const doc = await this.col<MongoMediaAssetDoc>('media_assets').findOne(
        { filename },
        { projection: { _id: 0 } },
      );
      if (!doc) return null;
      const rawData =
        doc.data instanceof Binary
          ? Buffer.from(doc.data.buffer)
          : Buffer.isBuffer(doc.data)
            ? doc.data
            : typeof doc.data === 'string'
              ? Buffer.from(doc.data, 'base64')
              : Buffer.from((doc.data as unknown as { buffer: Uint8Array }).buffer);
      return {
        filename: doc.filename,
        mimeType: doc.mimeType,
        data: rawData,
        sizeBytes: doc.sizeBytes,
        width: doc.width,
        height: doc.height,
        createdAt: toIsoDateString(doc.createdAt),
      };
    }
    const found = this.localState!.mediaAssets.find((m) => m.filename === filename);
    if (!found) return null;
    return {
      filename: found.filename,
      mimeType: found.mimeType,
      data: Buffer.from(found.dataBase64, 'base64'),
      sizeBytes: found.sizeBytes,
      width: found.width,
      height: found.height,
      createdAt: found.createdAt,
    };
  }

  // ---------------------------------------------------------------------------
  // PRODUCTS
  // ---------------------------------------------------------------------------

  async listProducts(includeInactive = false): Promise<ProductRecord[]> {
    this.assertAvailable();
    if (this.db) {
      const query = includeInactive ? {} : { active: { $ne: false } };
      return this.col<ProductRecord>('products')
        .find(query, { projection: { _id: 0 } })
        .limit(500)
        .toArray();
    }
    return this.localState!.products
      .filter((p) => (includeInactive ? true : p.active !== false))
      .map((p) => ({ ...p }));
  }

  async findProductById(id: string): Promise<ProductRecord | null> {
    this.assertAvailable();
    if (this.db) {
      return this.col<ProductRecord>('products').findOne({ id }, { projection: { _id: 0 } });
    }
    const found = this.localState!.products.find((p) => p.id === id);
    return found ? { ...found } : null;
  }

  async createProduct(product: ProductRecord): Promise<ProductRecord> {
    this.assertAvailable();
    const now = new Date().toISOString();
    const record: ProductRecord = { ...product, createdAt: now, updatedAt: now };
    if (this.db) {
      await this.col<ProductRecord>('products').insertOne({ ...record });
      return record;
    }
    this.localState!.products.push(record);
    await this.persistLocalStore();
    return { ...record };
  }

  async updateProduct(id: string, patch: Partial<ProductRecord>): Promise<ProductRecord | null> {
    this.assertAvailable();
    const updatedAt = new Date().toISOString();
    if (this.db) {
      return this.col<ProductRecord>('products').findOneAndUpdate(
        { id },
        { $set: { ...patch, updatedAt } },
        { returnDocument: 'after', projection: { _id: 0 } },
      );
    }
    const idx = this.localState!.products.findIndex((p) => p.id === id);
    if (idx === -1) return null;
    this.localState!.products[idx] = { ...this.localState!.products[idx], ...patch, updatedAt };
    await this.persistLocalStore();
    return { ...this.localState!.products[idx] };
  }

  async deleteProduct(id: string): Promise<boolean> {
    this.assertAvailable();
    if (this.db) {
      const res = await this.col<ProductRecord>('products').deleteOne({ id });
      return res.deletedCount > 0;
    }
    const before = this.localState!.products.length;
    this.localState!.products = this.localState!.products.filter((p) => p.id !== id);
    if (this.localState!.products.length === before) return false;
    await this.persistLocalStore();
    return true;
  }

  // ---------------------------------------------------------------------------
  // ORDERS & IDEMPOTENCY
  // ---------------------------------------------------------------------------

  async findIdempotencyKey(key: string): Promise<IdempotencyRecord | null> {
    this.assertAvailable();
    if (this.db) {
      const doc = await this.col<Record<string, unknown>>('idempotency_keys').findOne(
        { key },
        { projection: { _id: 0 } },
      );
      if (!doc) return null;
      return {
        ...(doc as unknown as IdempotencyRecord),
        createdAt: toIsoDateString(doc.createdAt as Date | string),
      };
    }
    const found = this.localState!.idempotencyKeys.find((k) => k.key === key);
    return found ? { ...found } : null;
  }

  async saveIdempotencyKey(rec: IdempotencyRecord): Promise<void> {
    this.assertAvailable();
    if (this.db) {
      await this.col('idempotency_keys').insertOne({
        ...rec,
        createdAt: new Date(rec.createdAt),
      } as never);
      return;
    }
    this.localState!.idempotencyKeys.push({ ...rec });
    await this.persistLocalStore();
  }

  async generateUniqueOrderId(): Promise<string> {
    const now = new Date();
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    const prefix = `MICCI-${y}${m}${d}`;

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
      const candidate = `${prefix}-${suffix}`;
      const existing = await this.findOrderById(candidate);
      if (!existing) return candidate;
    }
    return `${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  }

  async createOrder(order: OrderRecord): Promise<OrderRecord> {
    this.assertAvailable();
    if (this.db) {
      await this.col<OrderRecord>('orders').insertOne({ ...order });
      return order;
    }
    if (this.localState!.orders.some((o) => o.id === order.id)) {
      throw new Error('DUPLICATE_ORDER_ID');
    }
    this.localState!.orders.unshift(structuredClone(order));
    await this.persistLocalStore();
    return structuredClone(order);
  }

  async findOrderById(id: string): Promise<OrderRecord | null> {
    this.assertAvailable();
    if (this.db) {
      return this.col<OrderRecord>('orders').findOne({ id }, { projection: { _id: 0 } });
    }
    const found = this.localState!.orders.find((o) => o.id === id);
    return found ? structuredClone(found) : null;
  }

  async listOrders(limit = 500): Promise<OrderRecord[]> {
    this.assertAvailable();
    const safeLimit = Math.min(1000, Math.max(1, limit));
    if (this.db) {
      return this.col<OrderRecord>('orders')
        .find({}, { projection: { _id: 0 } })
        .sort({ createdAt: -1 })
        .limit(safeLimit)
        .toArray();
    }
    return this.localState!.orders
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, safeLimit)
      .map((o) => structuredClone(o));
  }

  async listOrdersForCustomer(
    userId: string,
    verifiedEmail?: string,
    limit = 200,
  ): Promise<OrderRecord[]> {
    this.assertAvailable();
    const safeLimit = Math.min(500, Math.max(1, limit));
    const normalizedEmail = verifiedEmail ? verifiedEmail.trim().toLowerCase() : '';
    if (this.db) {
      const filter = normalizedEmail
        ? {
            $or: [
              { userId },
              {
                $and: [
                  { $or: [{ userId: { $exists: false } }, { userId: null }, { userId: '' }] },
                  { 'customer.email': normalizedEmail },
                ],
              },
            ],
          }
        : { userId };
      return this.col<OrderRecord>('orders')
        .find(filter as never, { projection: { _id: 0 } })
        .sort({ createdAt: -1 })
        .limit(safeLimit)
        .toArray();
    }
    return this.localState!.orders
      .filter((o) => {
        if (o.userId === userId) return true;
        if (!o.userId && normalizedEmail && o.customer?.email?.trim().toLowerCase() === normalizedEmail) {
          return true;
        }
        return false;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, safeLimit)
      .map((o) => structuredClone(o));
  }

  async linkOrdersByEmailToUser(email: string, userId: string): Promise<number> {
    this.assertAvailable();
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail || !userId) return 0;
    const updatedAt = new Date().toISOString();
    if (this.db) {
      const res = await this.col<OrderRecord>('orders').updateMany(
        {
          'customer.email': normalizedEmail,
          $or: [{ userId: { $exists: false } }, { userId: null }, { userId: '' }],
        } as never,
        { $set: { userId, updatedAt } },
      );
      return res.modifiedCount;
    }
    let linked = 0;
    for (const o of this.localState!.orders) {
      if (!o.userId && o.customer?.email?.trim().toLowerCase() === normalizedEmail) {
        o.userId = userId;
        o.updatedAt = updatedAt;
        linked += 1;
      }
    }
    if (linked > 0) {
      await this.persistLocalStore();
    }
    return linked;
  }

  async updateOrderStatus(
    id: string,
    status: string,
    paymentStatus: string,
  ): Promise<OrderRecord | null> {
    this.assertAvailable();
    const updatedAt = new Date().toISOString();
    if (this.db) {
      return this.col<OrderRecord>('orders').findOneAndUpdate(
        { id },
        { $set: { status, paymentStatus, updatedAt } },
        { returnDocument: 'after', projection: { _id: 0 } },
      );
    }
    const idx = this.localState!.orders.findIndex((o) => o.id === id);
    if (idx === -1) return null;
    this.localState!.orders[idx] = {
      ...this.localState!.orders[idx],
      status,
      paymentStatus,
      updatedAt,
    };
    await this.persistLocalStore();
    return structuredClone(this.localState!.orders[idx]);
  }

  // ---------------------------------------------------------------------------
  // CMS CURRENT & VERSIONED HISTORY (con control optimista de concurrencia)
  // ---------------------------------------------------------------------------

  async getCmsCurrent(): Promise<Record<string, unknown> & { version: number; updatedAt: string }> {
    this.assertAvailable();
    if (this.db) {
      const doc = await this.col('cms_current').findOne(
        { _id: 'active' } as never,
        { projection: { _id: 0 } },
      );
      if (doc) {
        const { doc: normalized, changed } = normalizeCmsDocument(
          doc as unknown as Record<string, unknown> & { version: number; updatedAt: string },
        );
        if (changed) {
          await this.col('cms_current').replaceOne(
            { _id: 'active' } as never,
            { _id: 'active', ...normalized } as never,
          );
        }
        return normalized;
      }
      return { ...structuredClone(DEFAULT_CMS_CONFIG), version: 1, updatedAt: new Date().toISOString() };
    }
    const { doc: normalizedLocal, changed } = normalizeCmsDocument(this.localState!.cmsCurrent);
    if (changed) {
      this.localState!.cmsCurrent = normalizedLocal;
      await this.persistLocalStore();
    }
    return structuredClone(this.localState!.cmsCurrent);
  }

  async listCmsVersions(limit = 50): Promise<CmsVersionRecord[]> {
    this.assertAvailable();
    const safeLimit = Math.min(100, Math.max(1, limit));
    if (this.db) {
      return this.col<CmsVersionRecord>('cms_versions')
        .find({}, { projection: { _id: 0 } })
        .sort({ version: -1 })
        .limit(safeLimit)
        .toArray();
    }
    return this.localState!.cmsVersions
      .slice()
      .sort((a, b) => b.version - a.version)
      .slice(0, safeLimit)
      .map((v) => structuredClone(v));
  }

  async publishCms(params: {
    expectedVersion: number;
    config: Record<string, unknown>;
    note: string;
    publishedBy: string;
    restoredFromVersion?: number | null;
  }): Promise<{ conflict?: boolean; currentVersion?: number; saved?: CmsVersionRecord }> {
    this.assertAvailable();
    const current = await this.getCmsCurrent();
    if (params.expectedVersion > 0 && current.version !== params.expectedVersion) {
      return { conflict: true, currentVersion: current.version };
    }

    const nextVersion = current.version + 1;
    const now = new Date().toISOString();
    const nextConfig = {
      ...structuredClone(params.config),
      version: nextVersion,
      updatedAt: now,
    };
    const versionEntry: CmsVersionRecord = {
      version: nextVersion,
      note: params.note,
      publishedBy: params.publishedBy,
      publishedAt: now,
      restoredFromVersion: params.restoredFromVersion ?? null,
      config: structuredClone(nextConfig),
    };

    if (this.db) {
      const updateRes = await this.col('cms_current').updateOne(
        { _id: 'active', version: current.version } as never,
        { $set: nextConfig },
      );
      if (updateRes.modifiedCount === 0) {
        const latest = await this.getCmsCurrent();
        return { conflict: true, currentVersion: latest.version };
      }
      await this.col<CmsVersionRecord>('cms_versions').insertOne(versionEntry);
      return { saved: versionEntry };
    }

    this.localState!.cmsCurrent = nextConfig;
    this.localState!.cmsVersions.unshift(versionEntry);
    await this.persistLocalStore();
    return { saved: structuredClone(versionEntry) };
  }

  async findCmsVersion(version: number): Promise<CmsVersionRecord | null> {
    this.assertAvailable();
    if (this.db) {
      return this.col<CmsVersionRecord>('cms_versions').findOne(
        { version },
        { projection: { _id: 0 } },
      );
    }
    const found = this.localState!.cmsVersions.find((v) => v.version === version);
    return found ? structuredClone(found) : null;
  }

  // ---------------------------------------------------------------------------
  // AUDIT LOGS (Append-only)
  // ---------------------------------------------------------------------------

  async appendAuditLog(entry: AuditEntry): Promise<void> {
    if (this.engine === 'unavailable') return;
    if (this.db) {
      await this.col<AuditEntry>('audit_logs').insertOne({ ...entry });
      return;
    }
    if (this.localState) {
      this.localState.auditLogs.unshift({ ...entry });
      if (this.localState.auditLogs.length > 1000) {
        this.localState.auditLogs = this.localState.auditLogs.slice(0, 1000);
      }
      await this.persistLocalStore();
    }
  }

  async listAuditLogs(limit = 100): Promise<AuditEntry[]> {
    this.assertAvailable();
    const safeLimit = Math.min(300, Math.max(1, limit));
    if (this.db) {
      return this.col<AuditEntry>('audit_logs')
        .find({}, { projection: { _id: 0 } })
        .sort({ timestamp: -1 })
        .limit(safeLimit)
        .toArray();
    }
    return this.localState!.auditLogs.slice(0, safeLimit).map((a) => ({ ...a }));
  }
}
