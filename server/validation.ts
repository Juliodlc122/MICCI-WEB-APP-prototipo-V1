// =============================================================================
// server/validation.ts — Validación centralizada de entradas (anti Mass Assignment)
// =============================================================================

import {
  FONT_PRESETS,
  MAX_CUSTOMIZATION_LENGTH,
  ORDER_STATUSES,
  normalizeCustomization,
  toCents,
  fromCents,
} from '../js/core.js';
import { containsNoSqlOperator, sanitizeText, sanitizeUrl, type UserRole } from './security.js';

export interface ValidationResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function validateEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned.length > 180 || !EMAIL_REGEX.test(cleaned)) return null;
  return cleaned;
}

export function validatePasswordStrength(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string') return { ok: false, error: 'Contraseña requerida.' };
  if (raw.length < 10 || raw.length > 128) {
    return { ok: false, error: 'La contraseña debe tener entre 10 y 128 caracteres.' };
  }
  const hasUpper = /[A-Z]/.test(raw);
  const hasLower = /[a-z]/.test(raw);
  const hasDigit = /\d/.test(raw);
  if (!hasUpper || !hasLower || !hasDigit) {
    return {
      ok: false,
      error: 'La contraseña debe incluir mayúsculas, minúsculas y al menos un número.',
    };
  }
  return { ok: true, data: raw };
}

export interface ProductInput {
  name: string;
  category: string;
  price: number;
  badge: string;
  description: string;
  customizable: boolean;
  active: boolean;
  image: string;
  placeholderCode: string;
}

export function validateProductInput(body: unknown): ValidationResult<ProductInput> {
  if (!body || typeof body !== 'object' || Array.isArray(body) || containsNoSqlOperator(body)) {
    return { ok: false, error: 'Formato de producto inválido.' };
  }
  const b = body as Record<string, unknown>;
  const name = sanitizeText(b.name, 120);
  const category = sanitizeText(b.category, 60);
  const description = sanitizeText(b.description, 600);
  const badge = sanitizeText(b.badge ?? '', 40);
  const image = sanitizeUrl(b.image ?? '');
  const placeholderCode = sanitizeText(b.placeholderCode ?? 'MICCI', 16) || 'MICCI';

  if (name.length < 2) {
    return { ok: false, error: 'El nombre del producto debe tener al menos 2 caracteres.' };
  }
  if (category.length < 2) {
    return { ok: false, error: 'La categoría es obligatoria.' };
  }
  const numericPrice = Number(b.price);
  if (!Number.isFinite(numericPrice) || numericPrice <= 0 || numericPrice > 10_000_000) {
    return { ok: false, error: 'El precio en RD$ debe ser un monto válido mayor a 0.' };
  }

  return {
    ok: true,
    data: {
      name,
      category,
      price: fromCents(toCents(numericPrice)),
      badge,
      description,
      customizable: Boolean(b.customizable),
      active: b.active === undefined ? true : Boolean(b.active),
      image,
      placeholderCode,
    },
  };
}

export interface CustomerLocationInput {
  lat: number;
  lng: number;
}

export interface CheckoutOrderInput {
  customer: {
    name: string;
    email: string;
    phone: string;
    address: string;
    reference?: string;
    location?: CustomerLocationInput;
  };
  paymentMethod: string;
  currency: 'DOP';
  items: Array<{
    productId: string;
    quantity: number;
    customization: string;
  }>;
}

const ALLOWED_PHONE_CHARS = /^[0-9+\-\s()]+$/;

export function validatePhone(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      error: 'Ingresa tu teléfono o WhatsApp para coordinar la entrega.',
    };
  }
  const cleaned = sanitizeText(raw, 40).replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return {
      ok: false,
      error: 'Ingresa tu teléfono o WhatsApp para coordinar la entrega.',
    };
  }
  if (!ALLOWED_PHONE_CHARS.test(cleaned)) {
    return {
      ok: false,
      error: 'El teléfono solo puede contener números, +, -, espacios y paréntesis.',
    };
  }
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) {
    return {
      ok: false,
      error: 'Ingresa un teléfono válido con entre 8 y 15 dígitos (ej. 809-000-0000).',
    };
  }
  return { ok: true, data: cleaned };
}

export function buildSafeMapUrl(location?: CustomerLocationInput | null): string | undefined {
  if (!location || typeof location !== 'object') return undefined;
  const { lat, lng } = location;
  if (
    typeof lat !== 'number' ||
    typeof lng !== 'number' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return undefined;
  }
  const safeLat = Number(lat.toFixed(6));
  const safeLng = Number(lng.toFixed(6));
  return `https://www.google.com/maps?q=${safeLat},${safeLng}`;
}

export function validateCheckoutInput(
  body: unknown,
  allowedPaymentMethods: string[],
): ValidationResult<CheckoutOrderInput> {
  if (!body || typeof body !== 'object' || Array.isArray(body) || containsNoSqlOperator(body)) {
    return { ok: false, error: 'Solicitud de pedido inválida.' };
  }
  const b = body as Record<string, unknown>;
  const customerRaw = b.customer as Record<string, unknown> | undefined;
  if (!customerRaw || typeof customerRaw !== 'object' || Array.isArray(customerRaw)) {
    return { ok: false, error: 'Los datos del cliente son obligatorios.' };
  }

  // Rechazar explícitamente cualquier mapUrl enviado por el cliente (solo se genera en el servidor)
  const rawLocationObj =
    customerRaw.location && typeof customerRaw.location === 'object' && !Array.isArray(customerRaw.location)
      ? (customerRaw.location as Record<string, unknown>)
      : null;
  if (
    'mapUrl' in b ||
    'mapUrl' in customerRaw ||
    (rawLocationObj && 'mapUrl' in rawLocationObj)
  ) {
    return {
      ok: false,
      error: 'El enlace de ubicación en mapa se genera únicamente en el servidor.',
    };
  }

  const name = sanitizeText(customerRaw.name, 120);
  const email = validateEmail(customerRaw.email);
  const phoneCheck = validatePhone(customerRaw.phone);
  const address = sanitizeText(customerRaw.address, 260);
  const paymentMethod = sanitizeText(b.paymentMethod, 60);
  const currency = 'DOP' as const;

  if (name.length < 2) return { ok: false, error: 'Ingresa tu nombre completo.' };
  if (!email) return { ok: false, error: 'Ingresa un correo electrónico válido.' };
  if (!phoneCheck.ok || !phoneCheck.data) {
    return { ok: false, error: phoneCheck.error || 'Ingresa un teléfono válido.' };
  }
  if (address.length < 8) return { ok: false, error: 'Ingresa una dirección de envío completa.' };
  if (!allowedPaymentMethods.includes(paymentMethod)) {
    return {
      ok: false,
      error: 'El método de pago seleccionado no está habilitado actualmente.',
    };
  }

  // Referencia opcional (máximo 160 caracteres)
  let reference: string | undefined;
  if (customerRaw.reference !== undefined && customerRaw.reference !== null) {
    if (typeof customerRaw.reference !== 'string') {
      return { ok: false, error: 'La referencia de entrega debe ser texto.' };
    }
    if (customerRaw.reference.trim().length > 160) {
      return { ok: false, error: 'La referencia de entrega no puede superar 160 caracteres.' };
    }
    const cleanRef = sanitizeText(customerRaw.reference, 160);
    if (cleanRef) reference = cleanRef;
  }

  // Ubicación opcional { lat, lng } con validación estricta de rango
  let location: CustomerLocationInput | undefined;
  if (customerRaw.location !== undefined && customerRaw.location !== null) {
    if (!rawLocationObj) {
      return { ok: false, error: 'Las coordenadas de ubicación en el mapa no son válidas.' };
    }
    const lat = rawLocationObj.lat;
    const lng = rawLocationObj.lng;
    if (
      typeof lat !== 'number' ||
      typeof lng !== 'number' ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return {
        ok: false,
        error: 'Las coordenadas del mapa están fuera de rango válido.',
      };
    }
    location = {
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
    };
  }

  // Rechazar explícitamente cualquier intento de enviar datos de tarjeta
  if ('cardNumber' in b || 'cvv' in b || 'cardExpiry' in b) {
    return {
      ok: false,
      error: 'Esta plataforma no procesa datos de tarjeta directamente.',
    };
  }

  if (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > 50) {
    return { ok: false, error: 'El carrito debe contener entre 1 y 50 líneas de producto.' };
  }

  const items: CheckoutOrderInput['items'] = [];
  for (const rawItem of b.items) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      return { ok: false, error: 'Artículo inválido en el pedido.' };
    }
    const itemObj = rawItem as Record<string, unknown>;
    const productId = sanitizeText(itemObj.productId, 80);
    const quantity = Math.floor(Number(itemObj.quantity));
    const rawCustom = typeof itemObj.customization === 'string' ? itemObj.customization : '';
    if (rawCustom.trim().length > MAX_CUSTOMIZATION_LENGTH) {
      return {
        ok: false,
        error: `El texto de personalización no puede superar ${MAX_CUSTOMIZATION_LENGTH} caracteres.`,
      };
    }
    const customization = normalizeCustomization(rawCustom);
    if (!productId || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      return { ok: false, error: 'Cantidad o identificador de producto inválido.' };
    }
    items.push({ productId, quantity, customization });
  }

  return {
    ok: true,
    data: {
      customer: {
        name,
        email,
        phone: phoneCheck.data,
        address,
        ...(reference ? { reference } : {}),
        ...(location ? { location } : {}),
      },
      paymentMethod,
      currency,
      items,
    },
  };
}

export function validateOrderStatus(rawStatus: unknown): ValidationResult<string> {
  const status = sanitizeText(rawStatus, 40);
  if (!ORDER_STATUSES.includes(status)) {
    return { ok: false, error: 'Estado de pedido no permitido.' };
  }
  return { ok: true, data: status };
}

export function validateCmsUpdate(body: unknown): ValidationResult<{
  expectedVersion: number;
  note: string;
  config: Record<string, unknown>;
}> {
  if (!body || typeof body !== 'object' || Array.isArray(body) || containsNoSqlOperator(body)) {
    return { ok: false, error: 'Datos de configuración CMS inválidos.' };
  }
  const b = body as Record<string, unknown>;
  const expectedVersion = Number(b.expectedVersion ?? 0);
  const note = sanitizeText(b.note ?? 'Actualización visual', 140) || 'Actualización visual';
  const rawCfg = (b.config || b) as Record<string, unknown>;

  const fontPreset = sanitizeText(rawCfg.fontPreset, 30);
  const validPreset = Object.prototype.hasOwnProperty.call(FONT_PRESETS, fontPreset)
    ? fontPreset
    : 'editorial';
  const currency = 'DOP';

  const commerceRaw = (rawCfg.commerce || {}) as Record<string, unknown>;
  const shippingFeeParsed =
    commerceRaw.shippingFeeDop !== undefined && commerceRaw.shippingFeeDop !== ''
      ? Number(commerceRaw.shippingFeeDop)
      : 350;
  const freeThresholdParsed =
    commerceRaw.freeShippingThresholdDop !== undefined && commerceRaw.freeShippingThresholdDop !== ''
      ? Number(commerceRaw.freeShippingThresholdDop)
      : 5000;
  const taxPercentParsed =
    commerceRaw.taxRatePercent !== undefined && commerceRaw.taxRatePercent !== ''
      ? Number(commerceRaw.taxRatePercent)
      : 18;

  if (!Number.isFinite(shippingFeeParsed) || shippingFeeParsed < 0 || shippingFeeParsed > 1_000_000) {
    return { ok: false, error: 'El costo de envío en RD$ debe ser un monto igual o mayor a 0.' };
  }
  if (
    !Number.isFinite(freeThresholdParsed) ||
    freeThresholdParsed < 0 ||
    freeThresholdParsed > 10_000_000
  ) {
    return {
      ok: false,
      error: 'El umbral mínimo para envío gratis en RD$ debe ser igual o mayor a 0.',
    };
  }
  if (!Number.isFinite(taxPercentParsed) || taxPercentParsed < 0 || taxPercentParsed > 100) {
    return { ok: false, error: 'El porcentaje de ITBIS debe estar entre 0% y 100%.' };
  }

  const commerce = {
    shippingFeeDop: fromCents(toCents(shippingFeeParsed)),
    freeShippingThresholdDop: fromCents(toCents(freeThresholdParsed)),
    taxRatePercent: Number(taxPercentParsed.toFixed(2)),
  };

  const allowedSections = ['hero', 'catalog', 'atelier'];
  const rawOrder = Array.isArray(rawCfg.sectionOrder) ? rawCfg.sectionOrder : allowedSections;
  const filteredOrder = rawOrder
    .map((s) => sanitizeText(s, 20))
    .filter((s, idx, arr) => allowedSections.includes(s) && arr.indexOf(s) === idx);
  for (const sec of allowedSections) {
    if (!filteredOrder.includes(sec)) filteredOrder.push(sec);
  }

  const visRaw = (rawCfg.sectionVisibility || {}) as Record<string, unknown>;
  const sectionVisibility = {
    hero: visRaw.hero !== false,
    catalog: visRaw.catalog !== false,
    atelier: visRaw.atelier !== false,
  };

  const brandingRaw = (rawCfg.branding || {}) as Record<string, unknown>;
  const heroRaw = (rawCfg.hero || {}) as Record<string, unknown>;
  const catalogRaw = (rawCfg.catalog || {}) as Record<string, unknown>;
  const atelierRaw = (rawCfg.atelier || {}) as Record<string, unknown>;
  const footerRaw = (rawCfg.footer || {}) as Record<string, unknown>;

  const highlightsRaw = Array.isArray(atelierRaw.highlights) ? atelierRaw.highlights : [];
  const highlights = highlightsRaw
    .map((h) => sanitizeText(h, 160))
    .filter(Boolean)
    .slice(0, 6);

  return {
    ok: true,
    data: {
      expectedVersion: Number.isFinite(expectedVersion) ? expectedVersion : 0,
      note,
      config: {
        fontPreset: validPreset,
        currency,
        commerce,
        sectionOrder: filteredOrder,
        sectionVisibility,
        branding: {
          logoUrl: sanitizeUrl(brandingRaw.logoUrl ?? ''),
          storeName: sanitizeText(brandingRaw.storeName ?? 'MICCI The Shop Empire', 80) || 'MICCI The Shop Empire',
        },
        hero: {
          eyebrow: sanitizeText(heroRaw.eyebrow ?? '', 90),
          title: sanitizeText(heroRaw.title ?? '', 140),
          description: sanitizeText(heroRaw.description ?? '', 400),
          commercialNote: sanitizeText(heroRaw.commercialNote ?? '', 160),
          ctaLabel: sanitizeText(heroRaw.ctaLabel ?? 'Explorar Colección', 50),
          imageUrl: sanitizeUrl(heroRaw.imageUrl ?? ''),
        },
        catalog: {
          title: sanitizeText(catalogRaw.title ?? 'Colección MICCI', 100),
          description: sanitizeText(catalogRaw.description ?? '', 320),
        },
        atelier: {
          eyebrow: sanitizeText(atelierRaw.eyebrow ?? '', 80),
          title: sanitizeText(atelierRaw.title ?? '', 140),
          body: sanitizeText(atelierRaw.body ?? '', 700),
          highlights:
            highlights.length > 0
              ? highlights
              : [
                  'Grabado térmico de iniciales con tipografía limpia',
                  'Grabado láser de precisión en artículos metálicos',
                  'Empaque de presentación diseñado para conservar cada pieza',
                ],
          ctaLabel: sanitizeText(atelierRaw.ctaLabel ?? 'Personalizar Ahora', 50),
          imageUrl: sanitizeUrl(atelierRaw.imageUrl ?? ''),
        },
        footer: {
          tagline: sanitizeText(footerRaw.tagline ?? '', 160),
          copyright: sanitizeText(footerRaw.copyright ?? '', 160),
          businessInfo: sanitizeText(footerRaw.businessInfo ?? '', 240),
          contactNote: sanitizeText(footerRaw.contactNote ?? '', 200),
        },
      },
    },
  };
}

export function validateCreateUserInput(body: unknown): ValidationResult<{
  email: string;
  password: string;
  role: UserRole;
  name: string;
}> {
  if (!body || typeof body !== 'object' || Array.isArray(body) || containsNoSqlOperator(body)) {
    return { ok: false, error: 'Solicitud inválida.' };
  }
  const b = body as Record<string, unknown>;
  const email = validateEmail(b.email);
  if (!email) return { ok: false, error: 'Correo electrónico inválido.' };
  const passCheck = validatePasswordStrength(b.password);
  if (!passCheck.ok || !passCheck.data) return { ok: false, error: passCheck.error };
  const roleRaw = sanitizeText(b.role, 30);
  if (roleRaw !== 'super_admin' && roleRaw !== 'editor' && roleRaw !== 'analyst') {
    return { ok: false, error: 'Rol no permitido.' };
  }
  const name = sanitizeText(b.name ?? email.split('@')[0], 80) || 'Equipo MICCI';
  return {
    ok: true,
    data: { email, password: passCheck.data, role: roleRaw, name },
  };
}
