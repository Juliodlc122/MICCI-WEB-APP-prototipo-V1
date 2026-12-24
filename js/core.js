// =============================================================================
// MICCI The Shop Empire — Lógica de Negocio Pura y Compartida (ES6+ Module)
// Sin dependencias del DOM ni del servidor; determinista y verificable por pruebas.
// =============================================================================

export const BRAND_LOGO_PATH = '/images/logo-micci.jpg';
export const SYSTEM_CURRENCY = 'DOP';
export const MAX_CUSTOMIZATION_LENGTH = 24;

// Valores semilla iniciales (mock de demostración editables por el administrador desde el CMS)
export const INITIAL_COMMERCE_SETTINGS = {
  shippingFeeDop: 350,
  freeShippingThresholdDop: 5000,
  taxRatePercent: 18,
};

export const ORDER_STATUSES = [
  'Pedido recibido',
  'Pago pendiente',
  'Pago confirmado',
  'Procesando',
  'Enviado',
  'Completado',
  'Cancelado',
  'Reembolsado',
];

export const COLLECTED_PAYMENT_STATUSES = new Set([
  'Pago confirmado',
  'Procesando',
  'Enviado',
  'Completado',
]);

export const PENDING_ORDER_STATUSES = new Set([
  'Pedido recibido',
  'Pago pendiente',
  'Procesando',
]);

export const FONT_PRESETS = {
  editorial: {
    id: 'editorial',
    label: 'Elegante Editorial (Clásica de Lujo)',
    display: "'Cormorant Garamond', Georgia, serif",
    body: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif",
  },
  boutique: {
    id: 'boutique',
    label: 'Boutique Tradicional',
    display: "'Playfair Display', Georgia, serif",
    body: "'DM Sans', -apple-system, BlinkMacSystemFont, sans-serif",
  },
  couture: {
    id: 'couture',
    label: 'Alta Costura',
    display: "'Bodoni Moda', Georgia, serif",
    body: "'Manrope', -apple-system, BlinkMacSystemFont, sans-serif",
  },
  minimal: {
    id: 'minimal',
    label: 'Moderna Minimalista',
    display: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif",
    body: "'Manrope', -apple-system, BlinkMacSystemFont, sans-serif",
  },
};

// Productos semilla iniciales (datos mock referenciales en DOP, 100% editables desde el panel)
export const INITIAL_PRODUCTS = [
  {
    id: 'prod-passport-01',
    name: 'Porta Pasaporte Bicolor Italiano',
    category: 'Personalizados',
    price: 4200,
    badge: 'Edición Producto',
    customizable: true,
    active: true,
    image: '',
    placeholderCode: 'MIC-01',
    placeholderNote: 'Proporción recomendada 4:3 · Fotografía oficial MICCI pendiente',
    description:
      'Estuche estructurado de viaje para pasaporte y documentos de embarque, con opción de grabado artesanal de iniciales.',
  },
  {
    id: 'prod-tag-02',
    name: 'Etiqueta de Equipaje Obsidian',
    category: 'Accesorios de Viaje',
    price: 2400,
    badge: 'Bestseller',
    customizable: true,
    active: true,
    image: '',
    placeholderCode: 'MIC-02',
    placeholderNote: 'Proporción recomendada 4:3 · Fotografía oficial MICCI pendiente',
    description:
      'Identificador de equipaje con solapa de privacidad y herraje metálico cepillado, preparado para monograma personalizado.',
  },
  {
    id: 'prod-organizer-03',
    name: 'Estuche Organizador Heritage',
    category: 'Accesorios de Viaje',
    price: 6800,
    badge: 'Nuevo',
    customizable: true,
    active: true,
    image: '',
    placeholderCode: 'MIC-03',
    placeholderNote: 'Proporción recomendada 4:3 · Fotografía oficial MICCI pendiente',
    description:
      'Organizador compacto de cabina diseñado para mantener cables, relojes y documentos esenciales en perfecto orden.',
  },
  {
    id: 'prod-duffel-04',
    name: 'Bolso Weekender Canvas & Piel',
    category: 'Equipaje de Cabina',
    price: 14500,
    badge: 'Pieza Firma',
    customizable: true,
    active: true,
    image: '',
    placeholderCode: 'MIC-04',
    placeholderNote: 'Proporción recomendada 4:3 · Fotografía oficial MICCI pendiente',
    description:
      'Bolso de fin de semana en formato de cabina con compartimentos internos dedicados y placa lista para personalización.',
  },
  {
    id: 'prod-tumbler-05',
    name: 'Termo de Viaje Monograma Aura',
    category: 'Personalizados',
    price: 2900,
    badge: 'Grabado Láser',
    customizable: true,
    active: true,
    image: '',
    placeholderCode: 'MIC-05',
    placeholderNote: 'Proporción recomendada 4:3 · Fotografía oficial MICCI pendiente',
    description:
      'Termo térmico de acabado mate pensado para trayectos largos, con grabado láser de precisión incluido bajo pedido.',
  },
  {
    id: 'prod-set-06',
    name: 'Set Ejecutivo Primera Clase',
    category: 'Personalizados',
    price: 9800,
    badge: 'Set Regalo',
    customizable: true,
    active: true,
    image: '',
    placeholderCode: 'MIC-06',
    placeholderNote: 'Proporción recomendada 4:3 · Fotografía oficial MICCI pendiente',
    description:
      'Conjunto coordinado de accesorios esenciales de viaje presentado en caja de regalo y disponible con monograma.',
  },
];

export const DEFAULT_CMS_CONFIG = {
  version: 1,
  updatedAt: '2026-01-01T00:00:00.000Z',
  fontPreset: 'editorial',
  currency: 'DOP',
  commerce: {
    ...INITIAL_COMMERCE_SETTINGS,
  },
  sectionOrder: ['hero', 'catalog', 'atelier'],
  sectionVisibility: {
    hero: true,
    catalog: true,
    atelier: true,
  },
  branding: {
    logoUrl: BRAND_LOGO_PATH,
    storeName: 'MICCI The Shop Empire',
  },
  hero: {
    eyebrow: 'Colección de Viaje & Personalización',
    title: 'El arte de viajar con piezas hechas a tu medida',
    description:
      'Accesorios de viaje concebidos con estética sobria, acabado minucioso y personalización por encargo para acompañarte en cada destino.',
    commercialNote: 'Envío de cortesía desde RD$ 5,000.00 · Grabado personalizado disponible',
    ctaLabel: 'Explorar Colección',
    imageUrl: '',
  },
  catalog: {
    title: 'Colección MICCI',
    description:
      'Selecciona cada pieza, añade tus iniciales de hasta 24 caracteres y arma tu pedido con transparencia total en cada detalle.',
  },
  atelier: {
    eyebrow: 'Nuestra Historia · Productos',
    title: 'Personalización con grabado térmico y láser',
    body:
      'Cada artículo personalizable de MICCI se prepara bajo pedido en nuestro taller. Ofrecemos grabado térmico sobre piezas de marroquinería, grabado láser de alta precisión sobre superficies metálicas y empaque de presentación listo para obsequio.',
    highlights: [
      'Grabado térmico de iniciales con tipografía limpia',
      'Grabado láser de precisión en artículos metálicos',
      'Empaque de presentación diseñado para conservar cada pieza',
    ],
    ctaLabel: 'Personalizar Ahora',
    imageUrl: '',
  },
  footer: {
    tagline: 'Accesorios de viaje y personalización artesanal.',
    copyright: '© 2026 MICCI The Shop Empire. Todos los derechos reservados.',
    businessInfo: 'Razón social, RNC y dirección comercial: PENDIENTE DE CONFIRMACIÓN',
    contactNote: 'Canal de atención oficial: PENDIENTE DE CONFIRMACIÓN',
  },
};

export function normalizeCommerceSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const rawFee =
    source.shippingFeeDop !== undefined ? source.shippingFeeDop : INITIAL_COMMERCE_SETTINGS.shippingFeeDop;
  const rawThreshold =
    source.freeShippingThresholdDop !== undefined
      ? source.freeShippingThresholdDop
      : INITIAL_COMMERCE_SETTINGS.freeShippingThresholdDop;
  const rawTax =
    source.taxRatePercent !== undefined ? source.taxRatePercent : INITIAL_COMMERCE_SETTINGS.taxRatePercent;

  const parsedFee = Number(rawFee);
  const parsedThreshold = Number(rawThreshold);
  const parsedTax = Number(rawTax);

  return {
    shippingFeeDop:
      Number.isFinite(parsedFee) && parsedFee >= 0 ? fromCents(toCents(parsedFee)) : 0,
    freeShippingThresholdDop:
      Number.isFinite(parsedThreshold) && parsedThreshold >= 0
        ? fromCents(toCents(parsedThreshold))
        : 0,
    taxRatePercent:
      Number.isFinite(parsedTax) && parsedTax >= 0 && parsedTax <= 100
        ? Number(parsedTax.toFixed(2))
        : INITIAL_COMMERCE_SETTINGS.taxRatePercent,
  };
}

export function getLegalSections(rawCommerce) {
  const commerce = normalizeCommerceSettings(rawCommerce);
  const shippingSummary =
    commerce.shippingFeeDop === 0
      ? 'El envío estándar configurado actualmente es de cortesía o por acordar (RD$ 0.00).'
      : commerce.freeShippingThresholdDop > 0
        ? `Tarifa de envío estándar vigente: ${formatCurrency(commerce.shippingFeeDop)}, con envío de cortesía en pedidos con subtotal igual o superior a ${formatCurrency(commerce.freeShippingThresholdDop)}.`
        : `Tarifa de envío estándar vigente: ${formatCurrency(commerce.shippingFeeDop)} (sin umbral automático de envío gratis activo).`;

  return {
    privacy: {
      title: 'Política de Privacidad',
      paragraphs: [
        'MICCI The Shop Empire recopila únicamente los datos estrictamente necesarios para procesar pedidos, coordinar entregas y atender solicitudes del cliente (nombre completo, correo electrónico, dirección de envío y texto de personalización).',
        'Responsable del tratamiento, razón social, RNC y domicilio legal en República Dominicana: PENDIENTE DE CONFIRMACIÓN por el propietario.',
        'No almacenamos números de tarjetas bancarias ni códigos CVV en esta plataforma. Las sesiones administrativas utilizan cookies técnicas protegidas y nunca se exponen datos personales en el almacenamiento local del navegador.',
        'Para ejercer derechos de acceso, rectificación o supresión de datos conforme a la Ley 172-13 de República Dominicana y normativas aplicables en mercados de destino, el canal oficial de privacidad es: PENDIENTE DE CONFIRMACIÓN.',
      ],
    },
    terms: {
      title: 'Términos y Condiciones',
      paragraphs: [
        `Todos los precios mostrados en la boutique están expresados exclusivamente en Pesos Dominicanos (DOP / RD$) e incluyen el desglose transparente de impuestos (ITBIS ${commerce.taxRatePercent}%) y envío antes de confirmar el pedido.`,
        'El envío de una orden genera un comprobante con estado inicial "Pedido recibido" y "Pago pendiente" hasta que el equipo valide el pago según el método seleccionado.',
        'Información mercantil oficial, jurisdicción aplicable y garantías comerciales específicas: PENDIENTE DE CONFIRMACIÓN por el propietario.',
      ],
    },
    shipping: {
      title: 'Política de Envíos',
      paragraphs: [
        shippingSummary,
        'Cobertura geográfica exacta, tiempos de preparación del producto y transportistas oficiales: PENDIENTE DE CONFIRMACIÓN por el propietario.',
      ],
    },
    returns: {
      title: 'Cambios y Devoluciones',
      paragraphs: [
        'Las piezas con grabado o monograma personalizado se preparan específicamente según las instrucciones del cliente.',
        'Plazos exactos de devolución, condiciones de piezas sin personalizar y procedimiento de reclamo por defectos de fabricación: PENDIENTE DE CONFIRMACIÓN por el propietario.',
      ],
    },
    payments: {
      title: 'Información de Pagos',
      paragraphs: [
        'Todos los cobros y transferencias se liquidan exclusivamente en Pesos Dominicanos (DOP / RD$). Métodos activos disponibles: Transferencia Bancaria (datos de cuenta bancaria oficial: PENDIENTE DE CONFIRMACIÓN) y Pago Contra Entrega según cobertura confirmada.',
        'Pagos con Tarjeta de Crédito / Débito: desactivados hasta conectar una pasarela de pagos real verificada desde el servidor. Esta plataforma nunca solicita ni procesa números de tarjeta directamente en el navegador.',
      ],
    },
  };
}

export const LEGAL_SECTIONS = getLegalSections(INITIAL_COMMERCE_SETTINGS);

// -----------------------------------------------------------------------------
// Utilidades Monetarias en DOP (aritmética entera en centavos exactos)
// -----------------------------------------------------------------------------

export function toCents(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
}

export function fromCents(cents) {
  const safe = Number.isFinite(Number(cents)) ? Math.round(Number(cents)) : 0;
  return Number((safe / 100).toFixed(2));
}

export function formatCurrency(amountDop) {
  const dopValue = fromCents(toCents(amountDop));
  const formatted = dopValue.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `RD$ ${formatted}`;
}

// -----------------------------------------------------------------------------
// Personalización y Carrito
// -----------------------------------------------------------------------------

export function normalizeCustomization(rawText) {
  if (typeof rawText !== 'string') return '';
  const cleaned = rawText
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[<>${}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, MAX_CUSTOMIZATION_LENGTH);
}

export function buildCartLineKey(productId, customization = '') {
  const id = String(productId || '').trim();
  const custom = normalizeCustomization(customization);
  return `${id}::${custom}`;
}

export function clampQuantity(value) {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(99, parsed);
}

export function addToCart(cart, product, quantity = 1, customization = '') {
  if (!product || !product.id) return Array.isArray(cart) ? [...cart] : [];
  const safeCart = Array.isArray(cart) ? cart.map((item) => ({ ...item })) : [];
  const qty = clampQuantity(quantity);
  const normalizedCustom = product.customizable ? normalizeCustomization(customization) : '';
  const lineKey = buildCartLineKey(product.id, normalizedCustom);
  const existing = safeCart.find((item) => item.lineKey === lineKey);

  if (existing) {
    existing.quantity = Math.min(99, existing.quantity + qty);
  } else {
    safeCart.push({
      lineKey,
      productId: String(product.id),
      name: String(product.name || ''),
      category: String(product.category || ''),
      price: fromCents(toCents(product.price)),
      image: String(product.image || ''),
      placeholderCode: String(product.placeholderCode || 'MICCI'),
      customizable: Boolean(product.customizable),
      customization: normalizedCustom,
      quantity: qty,
    });
  }

  return safeCart;
}

export function updateCartItemQuantity(cart, lineKey, delta) {
  if (!Array.isArray(cart)) return [];
  const next = [];
  for (const item of cart) {
    if (item.lineKey !== lineKey) {
      next.push({ ...item });
      continue;
    }
    const updatedQty = item.quantity + Number(delta || 0);
    if (updatedQty > 0) {
      next.push({ ...item, quantity: Math.min(99, Math.floor(updatedQty)) });
    }
  }
  return next;
}

export function removeCartItem(cart, lineKey) {
  if (!Array.isArray(cart)) return [];
  return cart.filter((item) => item.lineKey !== lineKey).map((item) => ({ ...item }));
}

export function calculateCartSummary(cart, options = {}) {
  const safeCart = Array.isArray(cart) ? cart : [];
  const normalized = normalizeCommerceSettings({
    shippingFeeDop:
      options.shippingFeeDop !== undefined
        ? options.shippingFeeDop
        : options.shippingFee !== undefined
          ? options.shippingFee
          : INITIAL_COMMERCE_SETTINGS.shippingFeeDop,
    freeShippingThresholdDop:
      options.freeShippingThresholdDop !== undefined
        ? options.freeShippingThresholdDop
        : options.freeShippingThreshold !== undefined
          ? options.freeShippingThreshold
          : INITIAL_COMMERCE_SETTINGS.freeShippingThresholdDop,
    taxRatePercent:
      options.taxRatePercent !== undefined
        ? options.taxRatePercent
        : options.taxRate !== undefined
          ? Number(options.taxRate) * 100
          : INITIAL_COMMERCE_SETTINGS.taxRatePercent,
  });

  const taxRate = Number((normalized.taxRatePercent / 100).toFixed(4));
  const shippingFeeCents = toCents(normalized.shippingFeeDop);
  const freeThresholdCents = toCents(normalized.freeShippingThresholdDop);
  const freeShippingEnabled = freeThresholdCents > 0 && shippingFeeCents > 0;

  let subtotalCents = 0;
  let itemCount = 0;

  for (const item of safeCart) {
    const unitCents = toCents(item.price);
    const qty = Math.max(0, Math.floor(Number(item.quantity) || 0));
    subtotalCents += unitCents * qty;
    itemCount += qty;
  }

  const taxCents = Math.round(subtotalCents * taxRate);
  const qualifiesFreeThreshold = freeShippingEnabled && subtotalCents >= freeThresholdCents;
  const shippingCents =
    subtotalCents === 0 || shippingFeeCents === 0 || qualifiesFreeThreshold ? 0 : shippingFeeCents;
  const totalCents = subtotalCents + taxCents + shippingCents;
  const remainingForFreeShippingCents = freeShippingEnabled
    ? Math.max(0, freeThresholdCents - subtotalCents)
    : 0;
  const freeShippingProgress = freeShippingEnabled
    ? Math.min(100, Math.round((subtotalCents / freeThresholdCents) * 100))
    : shippingFeeCents === 0 && subtotalCents > 0
      ? 100
      : 0;

  return {
    itemCount,
    subtotalCents,
    taxCents,
    shippingCents,
    totalCents,
    subtotal: fromCents(subtotalCents),
    tax: fromCents(taxCents),
    shipping: fromCents(shippingCents),
    total: fromCents(totalCents),
    taxRate,
    taxRatePercent: normalized.taxRatePercent,
    shippingFeeDop: normalized.shippingFeeDop,
    freeShippingThreshold: normalized.freeShippingThresholdDop,
    freeShippingThresholdDop: normalized.freeShippingThresholdDop,
    freeShippingEnabled,
    remainingForFreeShipping: fromCents(remainingForFreeShippingCents),
    freeShippingProgress,
    isFreeShipping:
      subtotalCents > 0 && (shippingFeeCents === 0 || qualifiesFreeThreshold),
  };
}

// -----------------------------------------------------------------------------
// Filtros Dinámicos de Productos y Pedidos
// -----------------------------------------------------------------------------

export function getCategories(products) {
  const safe = Array.isArray(products) ? products : [];
  const seen = new Set();
  const categories = ['Todas'];
  for (const prod of safe) {
    if (prod && prod.active !== false && prod.category) {
      const clean = String(prod.category).trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        categories.push(clean);
      }
    }
  }
  return categories;
}

export function filterProducts(products, { category = 'Todas', customizableOnly = false, query = '' } = {}) {
  const safe = Array.isArray(products) ? products : [];
  const needle = String(query || '').trim().toLowerCase();
  return safe.filter((product) => {
    if (!product || product.active === false) return false;
    if (category && category !== 'Todas' && product.category !== category) return false;
    if (customizableOnly && !product.customizable) return false;
    if (needle) {
      const hay = `${product.name || ''} ${product.description || ''} ${product.category || ''} ${product.badge || ''}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

export function filterOrders(orders, { search = '', dateFrom = '', dateTo = '', status = '' } = {}) {
  const safe = Array.isArray(orders) ? orders : [];
  const q = String(search || '').trim().toLowerCase();
  const fromTs = dateFrom ? Date.parse(`${dateFrom}T00:00:00.000Z`) : null;
  const toTs = dateTo ? Date.parse(`${dateTo}T23:59:59.999Z`) : null;

  return safe.filter((order) => {
    if (!order) return false;
    if (status && status !== 'Todos' && order.status !== status) return false;

    if (q) {
      const matchId = String(order.id || '').toLowerCase().includes(q);
      const matchName = String(order.customer?.name || '').toLowerCase().includes(q);
      const matchEmail = String(order.customer?.email || '').toLowerCase().includes(q);
      const rawPhone = String(order.customer?.phone || '').toLowerCase();
      const qDigits = q.replace(/\D/g, '');
      const matchPhone =
        rawPhone.includes(q) ||
        (qDigits.length >= 3 && rawPhone.replace(/\D/g, '').includes(qDigits));
      if (!matchId && !matchName && !matchEmail && !matchPhone) return false;
    }

    if (fromTs || toTs) {
      const orderTs = Date.parse(order.createdAt || '');
      if (!Number.isFinite(orderTs)) return false;
      if (fromTs && orderTs < fromTs) return false;
      if (toTs && orderTs > toTs) return false;
    }

    return true;
  });
}

// -----------------------------------------------------------------------------
// Utilidades Puras de Teléfono, Llamada y WhatsApp (RD 809/829/849 + Intl)
// -----------------------------------------------------------------------------

const PHONE_ALLOWED_REGEX = /^[0-9+\-\s()]+$/;
const RD_LOCAL_AREA_REGEX = /^(809|829|849)\d{7}$/;

export function isValidPhoneNumber(phone) {
  const cleaned = String(phone || '').replace(/\s+/g, ' ').trim();
  if (!cleaned || !PHONE_ALLOWED_REGEX.test(cleaned)) return false;
  const digits = cleaned.replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15;
}

export function formatTelUrl(phone) {
  if (!isValidPhoneNumber(phone)) return '';
  const raw = String(phone).trim();
  const hasPlus = raw.startsWith('+');
  const digits = raw.replace(/\D/g, '');
  return `tel:${hasPlus ? '+' : ''}${digits}`;
}

export function formatWhatsappUrl(phone) {
  if (!isValidPhoneNumber(phone)) return '';
  let digits = String(phone).replace(/\D/g, '');
  if (RD_LOCAL_AREA_REGEX.test(digits)) {
    digits = `1${digits}`;
  }
  return `https://wa.me/${digits}`;
}

// -----------------------------------------------------------------------------
// Analítica Real de Ventas (distingue volumen recibido vs ingresos cobrados)
// -----------------------------------------------------------------------------

export function computeSalesAnalytics(orders, products, { days = 7 } = {}) {
  const safeOrders = Array.isArray(orders) ? orders : [];
  const safeProducts = Array.isArray(products) ? products : [];
  const activeOrders = safeOrders.filter((o) => o && !o.isTestOrder);

  let receivedVolumeCents = 0;
  let collectedRevenueCents = 0;
  let validOrderCount = 0;
  let collectedOrderCount = 0;
  let pendingOrdersCount = 0;

  const dailyMap = new Map();
  const categoryMap = new Map();

  for (const order of activeOrders) {
    const totalCents = toCents(order.totals?.total ?? order.total ?? 0);
    const isCancelledOrRefunded = order.status === 'Cancelado' || order.status === 'Reembolsado';
    const isCollected = COLLECTED_PAYMENT_STATUSES.has(order.status) || order.paymentStatus === 'Pago confirmado';

    if (PENDING_ORDER_STATUSES.has(order.status)) {
      pendingOrdersCount += 1;
    }

    if (!isCancelledOrRefunded) {
      receivedVolumeCents += totalCents;
      validOrderCount += 1;

      const dayKey = String(order.createdAt || '').slice(0, 10) || 'Sin fecha';
      const entry = dailyMap.get(dayKey) || { date: dayKey, receivedCents: 0, collectedCents: 0, orders: 0 };
      entry.receivedCents += totalCents;
      if (isCollected) entry.collectedCents += totalCents;
      entry.orders += 1;
      dailyMap.set(dayKey, entry);

      for (const item of order.items || []) {
        const cat = String(item.category || 'Sin categoría');
        const lineCents = toCents(item.unitPrice ?? item.price ?? 0) * Math.max(1, Number(item.quantity || 1));
        const catEntry = categoryMap.get(cat) || { category: cat, revenueCents: 0, units: 0 };
        catEntry.revenueCents += lineCents;
        catEntry.units += Math.max(1, Number(item.quantity || 1));
        categoryMap.set(cat, catEntry);
      }
    }

    if (isCollected) {
      collectedRevenueCents += totalCents;
      collectedOrderCount += 1;
    }
  }

  const dailySeries = Array.from(dailyMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-Math.max(1, Number(days) || 7))
    .map((d) => ({
      date: d.date,
      label: d.date.length === 10 ? `${d.date.slice(5, 7)}/${d.date.slice(8, 10)}` : d.date,
      received: fromCents(d.receivedCents),
      collected: fromCents(d.collectedCents),
      orders: d.orders,
    }));

  const categorySeries = Array.from(categoryMap.values())
    .sort((a, b) => b.revenueCents - a.revenueCents)
    .map((c) => ({
      category: c.category,
      revenue: fromCents(c.revenueCents),
      units: c.units,
    }));

  const averageTicketCents = validOrderCount > 0 ? Math.round(receivedVolumeCents / validOrderCount) : 0;

  return {
    totalReceivedVolume: fromCents(receivedVolumeCents),
    totalCollectedRevenue: fromCents(collectedRevenueCents),
    averageTicket: fromCents(averageTicketCents),
    validOrderCount,
    collectedOrderCount,
    pendingOrdersCount,
    activeProductsCount: safeProducts.filter((p) => p && p.active !== false).length,
    dailySeries,
    categorySeries,
  };
}

// -----------------------------------------------------------------------------
// Reordenamiento Seguro de Secciones CMS
// -----------------------------------------------------------------------------

export function reorderSections(sectionOrder, index, direction) {
  if (!Array.isArray(sectionOrder)) return ['hero', 'catalog', 'atelier'];
  const copy = [...sectionOrder];
  const target = index + (direction < 0 ? -1 : 1);
  if (index < 0 || index >= copy.length || target < 0 || target >= copy.length) {
    return copy;
  }
  const [moved] = copy.splice(index, 1);
  copy.splice(target, 0, moved);
  return copy;
}

// -----------------------------------------------------------------------------
// Exportación CSV Segura (UTF-8 BOM + Protección contra CSV Injection)
// -----------------------------------------------------------------------------

const CSV_FORMULA_PREFIX = /^[\s]*[=+\-@\t\r]/;

export function escapeCsvCell(value) {
  let str = value === null || value === undefined ? '' : String(value);
  str = str.replace(/\r\n/g, ' ').replace(/[\r\n]/g, ' ');
  if (CSV_FORMULA_PREFIX.test(str)) {
    str = `'${str}`;
  }
  if (/[",]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function generateOrdersCsv(orders) {
  const headers = [
    'ID Pedido',
    'Fecha',
    'Cliente',
    'Correo',
    'Teléfono',
    'Dirección',
    'Referencia',
    'Enlace de Mapa',
    'Método de Pago',
    'Estado del Pedido',
    'Estado del Pago',
    'Moneda',
    'Artículos y Personalización',
    'Subtotal',
    'Impuestos',
    'Envío',
    'Total',
  ];

  const rows = (Array.isArray(orders) ? orders : []).map((order) => {
    const itemsText = (order.items || [])
      .map((item) => {
        const custom = item.customization ? ` [Grabado: ${item.customization}]` : '';
        return `${item.quantity}x ${item.name}${custom}`;
      })
      .join(' | ');

    return [
      order.id || '',
      order.createdAt || '',
      order.customer?.name || '',
      order.customer?.email || '',
      order.customer?.phone || '',
      order.customer?.address || '',
      order.customer?.reference || '',
      order.customer?.mapUrl || '',
      order.paymentMethod || '',
      order.status || '',
      order.paymentStatus || '',
      'DOP',
      itemsText,
      formatCurrency(order.totals?.subtotal ?? 0),
      formatCurrency(order.totals?.tax ?? 0),
      formatCurrency(order.totals?.shipping ?? 0),
      formatCurrency(order.totals?.total ?? 0),
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  return `\uFEFF${headers.map(escapeCsvCell).join(',')}\r\n${rows.join('\r\n')}\r\n`;
}

// -----------------------------------------------------------------------------
// Exportación PDF 1.4 Nativa Multi-Página (sin librerías externas)
// -----------------------------------------------------------------------------

function sanitizePdfText(input) {
  const map = {
    á: 'a',
    é: 'e',
    í: 'i',
    ó: 'o',
    ú: 'u',
    Á: 'A',
    É: 'E',
    Í: 'I',
    Ó: 'O',
    Ú: 'U',
    ñ: 'n',
    Ñ: 'N',
    ü: 'u',
    Ü: 'U',
    '·': '-',
    '—': '-',
    '–': '-',
    '©': '(c)',
  };
  return String(input ?? '')
    .replace(/[áéíóúÁÉÍÓÚñÑüÜ·—–©]/g, (ch) => map[ch] || ch)
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapPdfLine(text, maxChars = 92) {
  const clean = sanitizePdfText(text);
  if (clean.length <= maxChars) return [clean];
  const words = clean.split(' ');
  const lines = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function generateOrdersPdfBytes(orders, meta = {}) {
  const safeOrders = Array.isArray(orders) ? orders : [];
  const generatedAt = meta.generatedAt || new Date().toISOString();
  const totalVolume = safeOrders.reduce((acc, o) => acc + toCents(o.totals?.total ?? 0), 0);

  const reportLines = [];
  reportLines.push({ text: 'MICCI THE SHOP EMPIRE — REPORTE DE PEDIDOS', bold: true, size: 13 });
  reportLines.push({
    text: `Generado: ${generatedAt.slice(0, 19).replace('T', ' ')} UTC  |  Total pedidos: ${safeOrders.length}  |  Volumen: ${formatCurrency(fromCents(totalVolume))} DOP`,
    bold: false,
    size: 9,
  });
  reportLines.push({ text: '----------------------------------------------------------------------------------------------', bold: false, size: 8 });

  if (safeOrders.length === 0) {
    reportLines.push({ text: 'No existen pedidos que coincidan con los filtros seleccionados.', bold: false, size: 10 });
  } else {
    for (const order of safeOrders) {
      const headerLine = `${order.id}  |  ${String(order.createdAt || '').slice(0, 10)}  |  ${order.status} (${order.paymentStatus || 'Pago pendiente'})  |  ${formatCurrency(order.totals?.total ?? 0)} DOP`;
      for (const wrapped of wrapPdfLine(headerLine, 94)) {
        reportLines.push({ text: wrapped, bold: true, size: 9 });
      }
      const customerLine = `Cliente: ${order.customer?.name || '-'} <${order.customer?.email || '-'}>  |  Pago: ${order.paymentMethod || '-'}`;
      for (const wrapped of wrapPdfLine(customerLine, 96)) {
        reportLines.push({ text: wrapped, bold: false, size: 8.5 });
      }
      const phoneLine = `Telefono: ${order.customer?.phone || '-'}`;
      for (const wrapped of wrapPdfLine(phoneLine, 96)) {
        reportLines.push({ text: wrapped, bold: false, size: 8.5 });
      }
      const addrLine = `Direccion: ${order.customer?.address || '-'}`;
      for (const wrapped of wrapPdfLine(addrLine, 96)) {
        reportLines.push({ text: wrapped, bold: false, size: 8.5 });
      }
      if (order.customer?.reference) {
        const refLine = `Referencia: ${order.customer.reference}`;
        for (const wrapped of wrapPdfLine(refLine, 96)) {
          reportLines.push({ text: wrapped, bold: false, size: 8.5 });
        }
      }
      for (const item of order.items || []) {
        const customText = item.customization ? ` | Grabado: "${item.customization}"` : '';
        const itemLine = `  - ${item.quantity}x ${item.name} (${formatCurrency(item.unitPrice ?? item.price ?? 0)})${customText}`;
        for (const wrapped of wrapPdfLine(itemLine, 94)) {
          reportLines.push({ text: wrapped, bold: false, size: 8.5 });
        }
      }
      reportLines.push({ text: ' ', bold: false, size: 6 });
    }
  }

  // Paginar líneas (máx ~50 líneas por página A4/Letter)
  const pages = [];
  const pageHeight = 792;
  const topMargin = 748;
  const bottomMargin = 52;
  let currentOps = [];
  let y = topMargin;

  for (const line of reportLines) {
    const step = line.size + 5;
    if (y - step < bottomMargin) {
      pages.push(currentOps.join('\n'));
      currentOps = [];
      y = topMargin;
    }
    const fontKey = line.bold ? '/F2' : '/F1';
    currentOps.push(`BT ${fontKey} ${line.size} Tf 42 ${y.toFixed(1)} Td (${line.text}) Tj ET`);
    y -= step;
  }
  if (currentOps.length > 0 || pages.length === 0) {
    pages.push(currentOps.join('\n'));
  }

  // Construir objetos PDF 1.4 válidos con tabla xref precisa
  const objects = [];
  // 1: Catalog, 2: Pages, 3: Helvetica, 4: Helvetica-Bold
  const pageObjStart = 5;
  const pageIds = pages.map((_, i) => pageObjStart + i * 2);

  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>\nendobj\n`,
  );
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');
  objects.push('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n');

  pages.forEach((streamContent, idx) => {
    const pageObjId = pageObjStart + idx * 2;
    const contentObjId = pageObjId + 1;
    const footerOp = `\nBT /F1 8 Tf 42 28 Td (Pagina ${idx + 1} de ${pages.length} - MICCI The Shop Empire) Tj ET`;
    const fullStream = `${streamContent}${footerOp}`;
    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 ${pageHeight}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${fullStream.length} >>\nstream\n${fullStream}\nendstream\nendobj\n`,
    );
  });

  const encoder = new TextEncoder();
  const chunks = [];
  const offsets = [0];
  let cursor = 0;

  const pushStr = (str) => {
    const bytes = encoder.encode(str);
    chunks.push(bytes);
    cursor += bytes.length;
  };

  pushStr('%PDF-1.4\n');
  for (const obj of objects) {
    offsets.push(cursor);
    pushStr(obj);
  }

  const xrefOffset = cursor;
  pushStr(`xref\n0 ${objects.length + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i += 1) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  const result = new Uint8Array(cursor);
  let pos = 0;
  for (const chunk of chunks) {
    result.set(chunk, pos);
    pos += chunk.length;
  }
  return result;
}
