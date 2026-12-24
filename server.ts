// =============================================================================
// server.ts — Servidor Express 4 + API REST Segura + Vite MPA / Producción
// =============================================================================

import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import {
  BRAND_LOGO_PATH,
  COLLECTED_PAYMENT_STATUSES,
  calculateCartSummary,
  computeSalesAnalytics,
  filterOrders,
  fromCents,
  generateOrdersCsv,
  generateOrdersPdfBytes,
  normalizeCommerceSettings,
  toCents,
} from './js/core.js';
import { getPublicIntegrationsStatus, loadConfig, type AppConfig } from './server/config.js';
import { MicciRepository, type OrderItemSnapshot, type OrderRecord } from './server/db.js';
import {
  createRateLimiter,
  generateOpaqueToken,
  hashToken,
  isAdminRole,
  sanitizeText,
  securityHeadersMiddleware,
} from './server/security.js';
import {
  createAuthMiddleware,
  createAuthRouter,
  seedEnvInitialAdminIfConfigured,
  type AuthenticatedRequest,
} from './server/auth.js';
import {
  buildSafeMapUrl,
  validateCheckoutInput,
  validateCmsUpdate,
  validateOrderStatus,
  validateProductInput,
} from './server/validation.js';
import {
  createUploadStorageAdapter,
  isValidUploadFilename,
  validateBase64ImageUpload,
} from './server/uploads.js';
import { recordAudit } from './server/audit.js';
import type { MailerService } from './server/mailer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp(
  config: AppConfig,
  repo: MicciRepository,
  customMailer?: MailerService,
): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const storage = createUploadStorageAdapter(config, repo);
  const { loadSession, requireAuth, requireCsrf, requirePermission, requireAdminRole } =
    createAuthMiddleware(repo, config);

  // Identificador de solicitud para auditoría y trazabilidad sin PII
  app.use((req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    req.requestId = crypto.randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    next();
  });

  app.use(securityHeadersMiddleware(config.isProduction));

  // CORS restrictivo (nunca wildcard en endpoints autenticados)
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (origin) {
      try {
        const originHost = new URL(origin).host;
        const isSameHost = Boolean(hostHeader && originHost === hostHeader);
        const isAllowed = isSameHost || config.allowedOrigins.includes(origin);
        if (isAllowed) {
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Access-Control-Allow-Credentials', 'true');
          res.setHeader('Vary', 'Origin');
          res.setHeader(
            'Access-Control-Allow-Headers',
            'Content-Type, X-CSRF-Token, X-Requested-With, Idempotency-Key',
          );
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        }
      } catch {
        // Ignorar cabecera Origin malformada
      }
    }
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  app.use(cookieParser());
  app.use(express.json({ limit: '6mb' }));

  const checkoutLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: config.isTest ? 100 : 12,
    keyPrefix: 'checkout',
  });

  const uploadLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: config.isTest ? 100 : 20,
    keyPrefix: 'upload',
  });

  // ---------------------------------------------------------------------------
  // SEO: /robots.txt y /sitemap.xml
  // ---------------------------------------------------------------------------

  app.get('/robots.txt', (_req, res) => {
    res.type('text/plain');
    res.send(
      [
        'User-agent: *',
        'Allow: /',
        'Disallow: /admin.html',
        'Disallow: /admin',
        'Disallow: /api/',
        `Sitemap: ${config.appUrl}/sitemap.xml`,
      ].join('\n'),
    );
  });

  app.get('/sitemap.xml', (_req, res) => {
    const now = new Date().toISOString().slice(0, 10);
    res.type('application/xml');
    res.send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>${config.appUrl}/</loc>\n    <lastmod>${now}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>\n</urlset>`,
    );
  });

  // ---------------------------------------------------------------------------
  // Salud del servidor y estado público de integraciones
  // ---------------------------------------------------------------------------

  app.get('/api/health', (_req, res) => {
    const healthy = repo.engine === 'mongodb' || (!config.isProduction && repo.engine === 'local_dev_fallback');
    return res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      database: repo.engine,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/integrations/status', (_req, res) => {
    return res.json(getPublicIntegrationsStatus(config, repo.engine));
  });

  // ---------------------------------------------------------------------------
  // Protección estricta en servidor para /admin y /admin.html
  // - Solo usuarios con rol administrativo activo pueden acceder.
  // - Excepción única: primera inicialización (0 super_admin activos).
  // - Visitantes y clientes reciben redirección 302 a /index.html?cuenta=login.
  // ---------------------------------------------------------------------------

  app.get(['/admin', '/admin.html'], async (req: AuthenticatedRequest, res, next) => {
    try {
      const ctx = await loadSession(req);
      if (ctx && isAdminRole(ctx.user.role)) {
        if (req.path === '/admin') {
          return res.redirect(302, '/admin.html');
        }
        if (config.isTest) {
          return res.sendFile(path.resolve(__dirname, 'admin.html'));
        }
        return next();
      }

      const activeSuperAdmins = await repo.countSuperAdmins();
      const envAdminConfigured = Boolean(config.initialAdminEmail && config.initialAdminPassword);
      if (activeSuperAdmins === 0 && !envAdminConfigured) {
        if (req.path === '/admin') {
          return res.redirect(302, '/admin.html');
        }
        if (config.isTest) {
          return res.sendFile(path.resolve(__dirname, 'admin.html'));
        }
        return next();
      }

      return res.redirect(302, '/index.html?cuenta=login');
    } catch {
      return res.redirect(302, '/index.html?cuenta=login');
    }
  });

  // ---------------------------------------------------------------------------
  // Autenticación, Email OTP, Sesiones, Recuperación y Usuarios
  // ---------------------------------------------------------------------------

  app.use('/api/auth', createAuthRouter(repo, config, customMailer));

  // Protección estricta para cualquier endpoint bajo /api/admin/*
  app.use('/api/admin', requireAuth, requireAdminRole);
  app.get('/api/admin/status', (req: AuthenticatedRequest, res) => {
    return res.json({
      ok: true,
      role: req.auth!.user.role,
      permissions: req.auth!.permissions,
    });
  });

  // ---------------------------------------------------------------------------
  // Área de Cliente ("Mi cuenta") — Historial propio anti-IDOR
  // ---------------------------------------------------------------------------

  app.get('/api/account/orders', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { user } = req.auth!;
      const orders = await repo.listOrdersForCustomer(user.id, user.email, 200);
      return res.json({
        orders: orders.map((o) => ({
          id: o.id,
          createdAt: o.createdAt,
          updatedAt: o.updatedAt,
          status: o.status,
          paymentStatus: o.paymentStatus,
          paymentMethod: o.paymentMethod,
          currency: 'DOP',
          customer: o.customer,
          items: o.items,
          totals: o.totals,
        })),
      });
    } catch {
      return res.status(503).json({ error: 'No fue posible consultar tu historial de pedidos.' });
    }
  });

  app.get('/api/account/orders/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { user } = req.auth!;
      const id = sanitizeText(req.params.id, 60);
      const order = await repo.findOrderById(id);
      if (!order) {
        return res.status(404).json({ error: 'Pedido no encontrado.' });
      }
      const ownsById = Boolean(order.userId && order.userId === user.id);
      const ownsUnlinkedByEmail = Boolean(
        !order.userId &&
          order.customer?.email &&
          order.customer.email.trim().toLowerCase() === user.email.trim().toLowerCase(),
      );
      if (!ownsById && !ownsUnlinkedByEmail) {
        await recordAudit(repo, {
          req,
          actor: user,
          action: 'account.order_idor_blocked',
          resource: `order:${id}`,
          outcome: 'denied',
        });
        return res.status(403).json({ error: 'No tienes autorización para consultar este pedido.' });
      }
      return res.json({
        order: {
          id: order.id,
          createdAt: order.createdAt,
          updatedAt: order.updatedAt,
          status: order.status,
          paymentStatus: order.paymentStatus,
          paymentMethod: order.paymentMethod,
          currency: 'DOP',
          customer: order.customer,
          items: order.items,
          totals: order.totals,
        },
      });
    } catch {
      return res.status(503).json({ error: 'No fue posible consultar el recibo del pedido.' });
    }
  });

  // ---------------------------------------------------------------------------
  // Carga y Servicio Seguro de Imágenes
  // ---------------------------------------------------------------------------

  app.post(
    '/api/upload',
    uploadLimiter,
    requireAuth,
    requireCsrf,
    requirePermission('uploads:write'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const verified = validateBase64ImageUpload(req.body?.dataUrl);
        if (!verified.ok || !verified.image) {
          await recordAudit(repo, {
            req,
            actor: req.auth!.user,
            action: 'uploads.create',
            resource: 'upload',
            outcome: 'failure',
          });
          return res.status(400).json({ error: verified.error });
        }

        const saved = await storage.saveImage(verified.image);
        await recordAudit(repo, {
          req,
          actor: req.auth!.user,
          action: 'uploads.create',
          resource: saved.url,
          outcome: 'success',
          details: {
            mime: verified.image.mime,
            bytes: verified.image.sizeBytes,
            width: verified.image.width,
            height: verified.image.height,
          },
        });

        return res.status(201).json({
          url: saved.url,
          mime: verified.image.mime,
          width: verified.image.width,
          height: verified.image.height,
          durable: saved.durable,
          storageNotice: saved.durable
            ? 'Almacenamiento persistente activo en MongoDB (media_assets).'
            : 'Almacenamiento local de desarrollo (conecta MongoDB para persistencia en producción).',
        });
      } catch (err) {
        const msg =
          err instanceof Error && err.message.startsWith('MONGODB_MEDIA_UNAVAILABLE')
            ? err.message
            : 'No fue posible guardar la imagen.';
        return res.status(503).json({ error: msg });
      }
    },
  );

  app.get('/uploads/:filename', async (req, res) => {
    const filename = String(req.params.filename || '');
    if (!isValidUploadFilename(filename)) {
      return res.status(400).json({ error: 'Nombre de archivo inválido.' });
    }
    try {
      const media = await storage.loadImage(filename);
      if (!media) {
        return res.status(404).json({ error: 'Archivo no encontrado.' });
      }
      res.setHeader('Content-Type', media.mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return res.send(media.buffer);
    } catch {
      return res.status(503).json({ error: 'No fue posible recuperar el archivo de imagen.' });
    }
  });

  // ---------------------------------------------------------------------------
  // Productos (Catálogo Público + CRUD Protegido por RBAC)
  // ---------------------------------------------------------------------------

  app.get('/api/products', async (req: AuthenticatedRequest, res) => {
    try {
      const requestedInactive = req.query.includeInactive === 'true';
      let includeInactive = false;
      if (requestedInactive) {
        const authCtx = await loadSession(req);
        includeInactive = Boolean(authCtx && isAdminRole(authCtx.user.role));
      }
      const products = await repo.listProducts(includeInactive);
      return res.json({ products });
    } catch {
      return res.status(503).json({ error: 'Catálogo temporalmente no disponible.' });
    }
  });

  app.post(
    '/api/products',
    requireAuth,
    requireCsrf,
    requirePermission('products:write'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const check = validateProductInput(req.body);
        if (!check.ok || !check.data) {
          return res.status(400).json({ error: check.error });
        }
        const id = `prod-${crypto.randomBytes(4).toString('hex')}`;
        const created = await repo.createProduct({ id, ...check.data });
        await recordAudit(repo, {
          req,
          actor: req.auth!.user,
          action: 'products.create',
          resource: `product:${created.id}`,
          outcome: 'success',
          details: { price: created.price, category: created.category },
        });
        return res.status(201).json({ product: created });
      } catch {
        return res.status(503).json({ error: 'No fue posible crear el producto.' });
      }
    },
  );

  app.put(
    '/api/products/:id',
    requireAuth,
    requireCsrf,
    requirePermission('products:write'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const id = sanitizeText(req.params.id, 80);
        const existing = await repo.findProductById(id);
        if (!existing) return res.status(404).json({ error: 'Producto no encontrado.' });

        const check = validateProductInput(req.body);
        if (!check.ok || !check.data) {
          return res.status(400).json({ error: check.error });
        }
        const updated = await repo.updateProduct(id, check.data);
        await recordAudit(repo, {
          req,
          actor: req.auth!.user,
          action: existing.price !== check.data.price ? 'products.price_update' : 'products.update',
          resource: `product:${id}`,
          outcome: 'success',
          details: {
            name: check.data.name,
            category: check.data.category,
            previousPrice: existing.price,
            newPrice: check.data.price,
            active: check.data.active,
            imageChanged: existing.image !== check.data.image,
          },
        });
        return res.json({ product: updated });
      } catch {
        return res.status(503).json({ error: 'No fue posible actualizar el producto.' });
      }
    },
  );

  app.delete(
    '/api/products/:id',
    requireAuth,
    requireCsrf,
    requirePermission('products:delete'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const id = sanitizeText(req.params.id, 80);
        const deleted = await repo.deleteProduct(id);
        if (!deleted) return res.status(404).json({ error: 'Producto no encontrado.' });
        await recordAudit(repo, {
          req,
          actor: req.auth!.user,
          action: 'products.delete',
          resource: `product:${id}`,
          outcome: 'success',
        });
        return res.json({ ok: true });
      } catch {
        return res.status(503).json({ error: 'No fue posible eliminar el producto.' });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Pedidos: Checkout Seguro con Idempotencia y Recálculo en Servidor
  // ---------------------------------------------------------------------------

  app.post('/api/orders', checkoutLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const origin = req.headers.origin;
      const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '')
        .split(',')[0]
        .trim();
      if (origin) {
        try {
          const originHost = new URL(origin).host;
          const allowedByHost = Boolean(hostHeader && originHost === hostHeader);
          const allowedByConfig = config.allowedOrigins.includes(origin);
          if (!allowedByHost && !allowedByConfig) {
            return res.status(403).json({ error: 'Origen de solicitud no autorizado (CSRF).' });
          }
        } catch {
          return res.status(403).json({ error: 'Cabecera Origin inválida.' });
        }
      }

      const requestedWith = req.headers['x-requested-with'];
      if (requestedWith !== 'MICCI-Client' && requestedWith !== 'MICCI-Admin') {
        return res.status(403).json({ error: 'Cabecera de solicitud requerida.' });
      }

      const authCtx = await loadSession(req);
      if (authCtx) {
        const submittedToken = String(req.headers['x-csrf-token'] || '');
        const expectedToken = authCtx.session.csrfToken;
        const a = Buffer.from(submittedToken, 'utf8');
        const b = Buffer.from(expectedToken, 'utf8');
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          return res.status(403).json({ error: 'Token CSRF inválido.' });
        }
      }

      const idempotencyKey = sanitizeText(req.headers['idempotency-key'] || '', 100);
      if (idempotencyKey) {
        const prev = await repo.findIdempotencyKey(idempotencyKey);
        if (prev) {
          const existingOrder = await repo.findOrderById(prev.orderId);
          if (existingOrder) {
            return res.status(200).json({
              order: {
                id: existingOrder.id,
                createdAt: existingOrder.createdAt,
                status: existingOrder.status,
                paymentStatus: existingOrder.paymentStatus,
                paymentMethod: existingOrder.paymentMethod,
                currency: existingOrder.currency,
                customerName: existingOrder.customer.name,
                customer: existingOrder.customer,
                items: existingOrder.items,
                totals: existingOrder.totals,
              },
              receiptLookupToken: prev.lookupToken,
              idempotentReplay: true,
            });
          }
        }
      }

      const statusInfo = getPublicIntegrationsStatus(config, repo.engine);
      const allowedPayments = statusInfo.paymentMethods.filter((m) => m.enabled).map((m) => m.id);
      const check = validateCheckoutInput(req.body, allowedPayments);
      if (!check.ok || !check.data) {
        return res.status(400).json({ error: check.error });
      }

      const catalog = await repo.listProducts(false);
      const catalogMap = new Map(catalog.map((p) => [p.id, p]));
      const cms = await repo.getCmsCurrent();
      const commerce = normalizeCommerceSettings(cms.commerce);

      const snapshots: OrderItemSnapshot[] = [];
      for (const reqItem of check.data.items) {
        const official = catalogMap.get(reqItem.productId);
        if (!official) {
          return res.status(400).json({
            error: `El producto "${reqItem.productId}" ya no está disponible en el catálogo.`,
          });
        }
        const unitCents = toCents(official.price);
        const lineSubtotal = fromCents(unitCents * reqItem.quantity);
        snapshots.push({
          productId: official.id,
          name: official.name,
          category: official.category,
          unitPrice: fromCents(unitCents),
          quantity: reqItem.quantity,
          customization: official.customizable ? reqItem.customization : '',
          lineSubtotal,
        });
      }

      const summary = calculateCartSummary(
        snapshots.map((s) => ({ price: s.unitPrice, quantity: s.quantity })),
        commerce,
      );
      const orderId = await repo.generateUniqueOrderId();
      const lookupToken = generateOpaqueToken(24);
      const now = new Date().toISOString();

      const mapUrl = buildSafeMapUrl(check.data.customer.location);
      const customerRecord = {
        ...check.data.customer,
        ...(mapUrl ? { mapUrl } : {}),
      };

      const order: OrderRecord = {
        id: orderId,
        ...(authCtx ? { userId: authCtx.user.id } : {}),
        lookupTokenHash: hashToken(lookupToken),
        createdAt: now,
        updatedAt: now,
        status: 'Pedido recibido',
        paymentStatus: 'Pago pendiente',
        paymentMethod: check.data.paymentMethod,
        currency: 'DOP',
        customer: customerRecord,
        items: snapshots,
        totals: {
          subtotalCents: summary.subtotalCents,
          taxCents: summary.taxCents,
          shippingCents: summary.shippingCents,
          totalCents: summary.totalCents,
          subtotal: summary.subtotal,
          tax: summary.tax,
          shipping: summary.shipping,
          total: summary.total,
          taxRate: summary.taxRate,
        },
        isTestOrder: false,
      };

      await repo.createOrder(order);
      if (idempotencyKey) {
        await repo.saveIdempotencyKey({
          key: idempotencyKey,
          orderId: order.id,
          lookupToken,
          createdAt: now,
        });
      }

      return res.status(201).json({
        order: {
          id: order.id,
          createdAt: order.createdAt,
          status: order.status,
          paymentStatus: order.paymentStatus,
          paymentMethod: order.paymentMethod,
          currency: order.currency,
          customerName: order.customer.name,
          customer: order.customer,
          items: order.items,
          totals: order.totals,
        },
        receiptLookupToken: lookupToken,
      });
    } catch {
      return res.status(503).json({
        error: 'No fue posible registrar el pedido porque la base de datos no está disponible.',
      });
    }
  });

  // Consulta pública segura de recibo solo con token criptográfico (anti-IDOR)
  app.get('/api/orders/lookup/:id', async (req, res) => {
    const id = sanitizeText(req.params.id, 60);
    const token = String(req.query.token || '').trim();
    if (!id || !token) {
      return res.status(401).json({ error: 'Token de verificación requerido.' });
    }
    const order = await repo.findOrderById(id);
    if (!order) return res.status(404).json({ error: 'Pedido no encontrado.' });

    const candidateHash = hashToken(token);
    const a = Buffer.from(candidateHash, 'hex');
    const b = Buffer.from(order.lookupTokenHash || '', 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(403).json({ error: 'Token de verificación inválido.' });
    }
    return res.json({
      order: {
        id: order.id,
        createdAt: order.createdAt,
        status: order.status,
        paymentStatus: order.paymentStatus,
        paymentMethod: order.paymentMethod,
        currency: order.currency,
        items: order.items,
        totals: order.totals,
      },
    });
  });

  // Listado de pedidos con filtros, paginación y analítica real (RBAC: orders:read)
  app.get(
    '/api/orders',
    requireAuth,
    requirePermission('orders:read'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const allOrders = await repo.listOrders(1000);
        const products = await repo.listProducts(true);

        const search = sanitizeText(req.query.search ?? '', 120);
        const dateFrom = sanitizeText(req.query.dateFrom ?? '', 20);
        const dateTo = sanitizeText(req.query.dateTo ?? '', 20);
        const status = sanitizeText(req.query.status ?? '', 40);
        const days = Math.min(90, Math.max(1, Number(req.query.days || 7)));
        const page = Math.max(1, Math.floor(Number(req.query.page || 1)));
        const pageSize = Math.min(100, Math.max(1, Math.floor(Number(req.query.pageSize || 15))));

        const filtered = filterOrders(allOrders, { search, dateFrom, dateTo, status });
        const totalFiltered = filtered.length;
        const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
        const safePage = Math.min(page, totalPages);
        const start = (safePage - 1) * pageSize;
        const paginated = filtered.slice(start, start + pageSize);

        const analytics = computeSalesAnalytics(allOrders, products, { days });

        return res.json({
          orders: paginated.map((o) => ({ ...o, lookupTokenHash: undefined })),
          pagination: {
            page: safePage,
            pageSize,
            totalFiltered,
            totalAll: allOrders.length,
            totalPages,
          },
          analytics,
        });
      } catch {
        return res.status(503).json({ error: 'No fue posible consultar los pedidos.' });
      }
    },
  );

  // Actualización de estado de pedido (RBAC: orders:update — solo super_admin)
  app.patch(
    '/api/orders/:id/status',
    requireAuth,
    requireCsrf,
    requirePermission('orders:update'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const id = sanitizeText(req.params.id, 60);
        const check = validateOrderStatus(req.body?.status);
        if (!check.ok || !check.data) {
          return res.status(400).json({ error: check.error });
        }
        const existing = await repo.findOrderById(id);
        if (!existing) return res.status(404).json({ error: 'Pedido no encontrado.' });

        const nextStatus = check.data;
        let nextPaymentStatus = existing.paymentStatus;
        if (COLLECTED_PAYMENT_STATUSES.has(nextStatus)) {
          nextPaymentStatus = 'Pago confirmado';
        } else if (nextStatus === 'Reembolsado') {
          nextPaymentStatus = 'Reembolsado';
        } else if (nextStatus === 'Cancelado') {
          nextPaymentStatus = 'Cancelado';
        } else {
          nextPaymentStatus = 'Pago pendiente';
        }

        const updated = await repo.updateOrderStatus(id, nextStatus, nextPaymentStatus);
        await recordAudit(repo, {
          req,
          actor: req.auth!.user,
          action: 'orders.status_update',
          resource: `order:${id}`,
          outcome: 'success',
          details: { from: existing.status, to: nextStatus, paymentStatus: nextPaymentStatus },
        });
        return res.json({ order: updated ? { ...updated, lookupTokenHash: undefined } : null });
      } catch {
        return res.status(503).json({ error: 'No fue posible actualizar el estado del pedido.' });
      }
    },
  );

  // Exportación CSV y PDF protegida por RBAC (orders:export) y registrada en auditoría
  app.get(
    '/api/orders/export/csv',
    requireAuth,
    requirePermission('orders:export'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const allOrders = await repo.listOrders(1000);
        const filtered = filterOrders(allOrders, {
          search: sanitizeText(req.query.search ?? '', 120),
          dateFrom: sanitizeText(req.query.dateFrom ?? '', 20),
          dateTo: sanitizeText(req.query.dateTo ?? '', 20),
          status: sanitizeText(req.query.status ?? '', 40),
        });
        const csv = generateOrdersCsv(filtered);

        await recordAudit(repo, {
          req,
          actor: req.auth!.user,
          action: 'orders.export_csv',
          resource: 'orders',
          outcome: 'success',
          details: { exportedCount: filtered.length },
        });

        const dateTag = new Date().toISOString().slice(0, 10);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="micci-pedidos-${dateTag}.csv"`);
        return res.send(csv);
      } catch {
        return res.status(503).json({ error: 'Error al generar el reporte CSV.' });
      }
    },
  );

  app.get(
    '/api/orders/export/pdf',
    requireAuth,
    requirePermission('orders:export'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const allOrders = await repo.listOrders(1000);
        const filtered = filterOrders(allOrders, {
          search: sanitizeText(req.query.search ?? '', 120),
          dateFrom: sanitizeText(req.query.dateFrom ?? '', 20),
          dateTo: sanitizeText(req.query.dateTo ?? '', 20),
          status: sanitizeText(req.query.status ?? '', 40),
        });
        const pdfBytes = generateOrdersPdfBytes(filtered, { generatedAt: new Date().toISOString() });

        await recordAudit(repo, {
          req,
          actor: req.auth!.user,
          action: 'orders.export_pdf',
          resource: 'orders',
          outcome: 'success',
          details: { exportedCount: filtered.length },
        });

        const dateTag = new Date().toISOString().slice(0, 10);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="micci-pedidos-${dateTag}.pdf"`);
        return res.send(Buffer.from(pdfBytes));
      } catch {
        return res.status(503).json({ error: 'Error al generar el reporte PDF.' });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // CMS Visual: Lectura Pública, Publicación Versionada y Rollback
  // ---------------------------------------------------------------------------

  app.get('/api/cms', async (_req, res) => {
    try {
      const configData = await repo.getCmsCurrent();
      return res.json({ config: configData, brandLogoPath: BRAND_LOGO_PATH });
    } catch {
      return res.status(503).json({ error: 'Configuración CMS temporalmente no disponible.' });
    }
  });

  app.get(
    '/api/cms/versions',
    requireAuth,
    requirePermission('cms:read'),
    async (_req, res) => {
      try {
        const versions = await repo.listCmsVersions(50);
        return res.json({ versions });
      } catch {
        return res.status(503).json({ error: 'No fue posible consultar el historial.' });
      }
    },
  );

  app.put(
    '/api/cms',
    requireAuth,
    requireCsrf,
    requirePermission('cms:edit'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const check = validateCmsUpdate(req.body);
        if (!check.ok || !check.data) {
          return res.status(400).json({ error: check.error });
        }
        const result = await repo.publishCms({
          expectedVersion: check.data.expectedVersion,
          config: check.data.config,
          note: check.data.note,
          publishedBy: req.auth!.user.email,
        });
        if (result.conflict) {
          return res.status(409).json({
            error: `Conflicto de edición concurrente: existe una versión más reciente (v${result.currentVersion}). Recarga el borrador antes de publicar.`,
            currentVersion: result.currentVersion,
          });
        }
        await recordAudit(repo, {
          req,
          actor: req.auth!.user,
          action: 'cms.publish',
          resource: `cms:v${result.saved?.version}`,
          outcome: 'success',
          details: { note: check.data.note },
        });
        return res.json({ config: result.saved?.config, version: result.saved });
      } catch {
        return res.status(503).json({ error: 'No fue posible publicar los cambios del CMS.' });
      }
    },
  );

  app.post(
    '/api/cms/rollback',
    requireAuth,
    requireCsrf,
    requirePermission('cms:rollback'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const targetVersion = Math.floor(Number(req.body?.version));
        const expectedVersion = Math.floor(Number(req.body?.expectedVersion ?? 0));
        if (!Number.isInteger(targetVersion) || targetVersion < 1) {
          return res.status(400).json({ error: 'Número de versión inválido.' });
        }
        const target = await repo.findCmsVersion(targetVersion);
        if (!target) {
          return res.status(404).json({ error: 'Versión solicitada no encontrada.' });
        }
        const result = await repo.publishCms({
          expectedVersion,
          config: target.config,
          note: `Restauración de la versión v${targetVersion}`,
          publishedBy: req.auth!.user.email,
          restoredFromVersion: targetVersion,
        });
        if (result.conflict) {
          return res.status(409).json({
            error: `Conflicto de concurrencia (versión actual v${result.currentVersion}).`,
            currentVersion: result.currentVersion,
          });
        }
        await recordAudit(repo, {
          req,
          actor: req.auth!.user,
          action: 'cms.rollback',
          resource: `cms:v${result.saved?.version}`,
          outcome: 'success',
          details: { restoredFromVersion: targetVersion },
        });
        return res.json({ config: result.saved?.config, version: result.saved });
      } catch {
        return res.status(503).json({ error: 'No fue posible restaurar la versión.' });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Auditoría Administrativa (RBAC: audit:read — solo super_admin)
  // ---------------------------------------------------------------------------

  app.get(
    '/api/audit',
    requireAuth,
    requirePermission('audit:read'),
    async (req, res) => {
      try {
        const limit = Math.min(200, Math.max(1, Number(req.query.limit || 80)));
        const logs = await repo.listAuditLogs(limit);
        return res.json({ logs });
      } catch {
        return res.status(503).json({ error: 'No fue posible consultar el registro de auditoría.' });
      }
    },
  );

  // Manejador de errores JSON controlado (sin stack traces en producción)
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[SERVER_ERROR]', err.message);
    return res.status(500).json({
      error: config.isProduction ? 'Error interno del servidor.' : err.message,
    });
  });

  return app;
}

async function startServer() {
  const config = loadConfig();
  const repo = new MicciRepository(config);
  await repo.connect();
  await seedEnvInitialAdminIfConfigured(repo, config);

  const app = createApp(config, repo);

  if (config.isProduction) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { index: 'index.html' }));
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      root: __dirname,
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'mpa',
    });
    app.use(vite.middlewares);
  }

  app.listen(config.port, '0.0.0.0', () => {
    console.log(
      `[MICCI] Servidor escuchando en http://0.0.0.0:${config.port} (env=${config.nodeEnv}, db=${repo.engine})`,
    );
  });
}

// Solo iniciar servidor si se ejecuta directamente (no cuando se importa en pruebas)
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  startServer().catch((err) => {
    console.error('[MICCI_FATAL]', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
