// =============================================================================
// js/data.js — Cliente API REST Seguro y Almacenamiento Local Restringido
// Regla de privacidad: nunca guarda tokens, contraseñas ni PII en localStorage.
// =============================================================================

import { DEFAULT_CMS_CONFIG, INITIAL_PRODUCTS } from './core.js';

const CART_STORAGE_KEY = 'micci_cart';
const COOKIE_PREF_KEY = 'micci_cookie_pref';
const SYNC_SIGNAL_KEY = 'micci_sync_signal';
const SYNC_CHANNEL_NAME = 'micci_store_sync';

let syncChannel = null;
function getSyncChannel() {
  if (typeof window === 'undefined' || typeof window.BroadcastChannel !== 'function') {
    return null;
  }
  if (!syncChannel) {
    try {
      syncChannel = new window.BroadcastChannel(SYNC_CHANNEL_NAME);
    } catch {
      syncChannel = null;
    }
  }
  return syncChannel;
}

// Token CSRF mantenido exclusivamente en memoria de la pestaña activa
let activeCsrfToken = '';

export function setCsrfToken(token) {
  activeCsrfToken = typeof token === 'string' ? token : '';
}

export function getCsrfToken() {
  return activeCsrfToken;
}

export function broadcastCatalogCmsSync(kind = 'all') {
  const signal = `${kind}:${Date.now()}`;
  const ch = getSyncChannel();
  if (ch) {
    try {
      ch.postMessage(signal);
    } catch {
      // Ignorar si el canal fue cerrado
    }
  }
  try {
    window.localStorage.setItem(SYNC_SIGNAL_KEY, signal);
  } catch {
    // Ignorar si almacenamiento local está bloqueado
  }
}

export function onCrossTabSync(callback) {
  let lastSignal = '';
  let lastFiredAt = 0;

  const dispatch = (signal) => {
    const now = Date.now();
    if (!signal || (signal === lastSignal && now - lastFiredAt < 150)) {
      return;
    }
    lastSignal = signal;
    lastFiredAt = now;
    callback(signal);
  };

  const ch = getSyncChannel();
  if (ch) {
    ch.addEventListener('message', (ev) => {
      if (typeof ev.data === 'string') {
        dispatch(ev.data);
      }
    });
  }

  window.addEventListener('storage', (ev) => {
    if (ev.key === SYNC_SIGNAL_KEY && ev.newValue) {
      dispatch(ev.newValue);
    }
  });
}

// -----------------------------------------------------------------------------
// Carrito en localStorage (exclusivamente artículos, sin datos personales)
// -----------------------------------------------------------------------------

export function loadCartFromStorage() {
  try {
    const raw = window.localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.productId === 'string' && Number(item.quantity) > 0)
      .map((item) => ({
        lineKey: String(item.lineKey || `${item.productId}::${item.customization || ''}`),
        productId: String(item.productId),
        name: String(item.name || ''),
        category: String(item.category || ''),
        price: Number(item.price || 0),
        image: String(item.image || ''),
        placeholderCode: String(item.placeholderCode || 'MICCI'),
        customizable: Boolean(item.customizable),
        customization: String(item.customization || ''),
        quantity: Math.min(99, Math.max(1, Math.floor(Number(item.quantity) || 1))),
      }));
  } catch {
    return [];
  }
}

export function saveCartToStorage(cart) {
  try {
    const minimal = (Array.isArray(cart) ? cart : []).map((item) => ({
      lineKey: item.lineKey,
      productId: item.productId,
      name: item.name,
      category: item.category,
      price: item.price,
      image: item.image,
      placeholderCode: item.placeholderCode,
      customizable: item.customizable,
      customization: item.customization,
      quantity: item.quantity,
    }));
    window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(minimal));
  } catch {
    // Ignorar fallo de cuota
  }
}

// -----------------------------------------------------------------------------
// Preferencias de Cookies (solo preferencias técnicas no sensibles)
// -----------------------------------------------------------------------------

export function loadCookiePreference() {
  try {
    const raw = window.localStorage.getItem(COOKIE_PREF_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function saveCookiePreference(pref) {
  try {
    window.localStorage.setItem(
      COOKIE_PREF_KEY,
      JSON.stringify({
        essential: true,
        analytics: Boolean(pref?.analytics),
        updatedAt: new Date().toISOString(),
      }),
    );
  } catch {
    // Ignorar
  }
}

// -----------------------------------------------------------------------------
// Fetch Helper Seguro con Manejo Consistente de Errores
// -----------------------------------------------------------------------------

export async function apiRequest(url, options = {}) {
  const {
    method = 'GET',
    body,
    clientTag = 'MICCI-Client',
    headers: extraHeaders = {},
    idempotencyKey,
  } = options;

  const headers = {
    Accept: 'application/json',
    'X-Requested-With': clientTag,
    ...extraHeaders,
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (activeCsrfToken && method !== 'GET' && method !== 'HEAD') {
    headers['X-CSRF-Token'] = activeCsrfToken;
  }
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }

  let res;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    const err = new Error('Sin conexión con el servidor. Verifica tu red e intenta nuevamente.');
    err.status = 0;
    throw err;
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : {};

  if (!res.ok) {
    const err = new Error(data.error || `Error del servidor (${res.status}).`);
    err.status = res.status;
    err.code = data.code;
    err.data = data;
    throw err;
  }

  if (typeof data.csrfToken === 'string') {
    setCsrfToken(data.csrfToken);
  }

  return data;
}

// -----------------------------------------------------------------------------
// API Pública de Tienda
// -----------------------------------------------------------------------------

export async function fetchStoreBootstrap() {
  const [productsRes, cmsRes, integrationsRes] = await Promise.allSettled([
    apiRequest('/api/products'),
    apiRequest('/api/cms'),
    apiRequest('/api/integrations/status'),
  ]);

  const products =
    productsRes.status === 'fulfilled' && Array.isArray(productsRes.value.products)
      ? productsRes.value.products
      : INITIAL_PRODUCTS;

  const cms =
    cmsRes.status === 'fulfilled' && cmsRes.value.config
      ? cmsRes.value.config
      : DEFAULT_CMS_CONFIG;

  const integrations =
    integrationsRes.status === 'fulfilled'
      ? integrationsRes.value
      : {
          paymentMethods: [
            {
              id: 'Transferencia Bancaria',
              label: 'Transferencia Bancaria',
              enabled: true,
              note: 'Recibirás confirmación de orden con estado "Pago pendiente".',
            },
            {
              id: 'Pago Contra Entrega',
              label: 'Pago Contra Entrega',
              enabled: true,
              note: 'Sujeto a cobertura de entrega.',
            },
          ],
          integrations: {},
        };

  const serverOnline = productsRes.status === 'fulfilled' && cmsRes.status === 'fulfilled';
  return { products, cms, integrations, serverOnline };
}

export async function submitCheckoutOrder(payload, idempotencyKey) {
  return apiRequest('/api/orders', {
    method: 'POST',
    body: payload,
    clientTag: 'MICCI-Client',
    idempotencyKey,
  });
}

// -----------------------------------------------------------------------------
// API de Cuenta Unificada y Área "Mi cuenta" (Tienda Pública)
// -----------------------------------------------------------------------------

export const accountApi = {
  session: () => apiRequest('/api/auth/session', { clientTag: 'MICCI-Client' }),
  me: () => apiRequest('/api/auth/me', { clientTag: 'MICCI-Client' }),
  login: (payload) =>
    apiRequest('/api/auth/login', { method: 'POST', body: payload, clientTag: 'MICCI-Client' }),
  register: (payload) =>
    apiRequest('/api/auth/register', { method: 'POST', body: payload, clientTag: 'MICCI-Client' }),
  verifyRegisterOtp: (payload) =>
    apiRequest('/api/auth/register/verify', {
      method: 'POST',
      body: payload,
      clientTag: 'MICCI-Client',
    }),
  resendOtp: (challengeId) =>
    apiRequest('/api/auth/otp/resend', {
      method: 'POST',
      body: { challengeId },
      clientTag: 'MICCI-Client',
    }),
  logout: () => apiRequest('/api/auth/logout', { method: 'POST', clientTag: 'MICCI-Client' }),
  requestPasswordReset: (email) =>
    apiRequest('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email },
      clientTag: 'MICCI-Client',
    }),
  confirmPasswordReset: (payload) =>
    apiRequest('/api/auth/password-reset/confirm', {
      method: 'POST',
      body: payload,
      clientTag: 'MICCI-Client',
    }),
  requestPasswordChange: (currentPassword) =>
    apiRequest('/api/auth/password-change/request', {
      method: 'POST',
      body: { currentPassword },
      clientTag: 'MICCI-Client',
    }),
  resendPasswordChangeOtp: (challengeId) =>
    apiRequest('/api/auth/password-change/resend', {
      method: 'POST',
      body: { challengeId },
      clientTag: 'MICCI-Client',
    }),
  confirmPasswordChange: (payload) =>
    apiRequest('/api/auth/password-change/confirm', {
      method: 'POST',
      body: payload,
      clientTag: 'MICCI-Client',
    }),
  listMyOrders: () => apiRequest('/api/account/orders', { clientTag: 'MICCI-Client' }),
  getMyOrder: (id) =>
    apiRequest(`/api/account/orders/${encodeURIComponent(id)}`, { clientTag: 'MICCI-Client' }),
};
