// =============================================================================
// js/admin-api.js — Cliente API REST Exclusivo del Panel Administrativo
// Separado de js/data.js para mantener las rutas administrativas fuera del bundle público.
// =============================================================================

import { apiRequest } from './data.js';

export const adminApi = {
  getBootstrapStatus: () => apiRequest('/api/auth/bootstrap/status', { clientTag: 'MICCI-Admin' }),
  bootstrap: (payload) =>
    apiRequest('/api/auth/bootstrap', { method: 'POST', body: payload, clientTag: 'MICCI-Admin' }),
  login: (payload) =>
    apiRequest('/api/auth/login', { method: 'POST', body: payload, clientTag: 'MICCI-Admin' }),
  verifyEmailOtp: (payload) =>
    apiRequest('/api/auth/otp/verify', { method: 'POST', body: payload, clientTag: 'MICCI-Admin' }),
  resendEmailOtp: (challengeId) =>
    apiRequest('/api/auth/otp/resend', {
      method: 'POST',
      body: { challengeId },
      clientTag: 'MICCI-Admin',
    }),
  me: () => apiRequest('/api/auth/me', { clientTag: 'MICCI-Admin' }),
  logout: () => apiRequest('/api/auth/logout', { method: 'POST', clientTag: 'MICCI-Admin' }),
  requestPasswordReset: (email) =>
    apiRequest('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email },
      clientTag: 'MICCI-Admin',
    }),
  confirmPasswordReset: (payload) =>
    apiRequest('/api/auth/password-reset/confirm', {
      method: 'POST',
      body: payload,
      clientTag: 'MICCI-Admin',
    }),
  requestPasswordChange: (currentPassword) =>
    apiRequest('/api/auth/password-change/request', {
      method: 'POST',
      body: { currentPassword },
      clientTag: 'MICCI-Admin',
    }),
  resendPasswordChangeOtp: (challengeId) =>
    apiRequest('/api/auth/password-change/resend', {
      method: 'POST',
      body: { challengeId },
      clientTag: 'MICCI-Admin',
    }),
  confirmPasswordChange: (payload) =>
    apiRequest('/api/auth/password-change/confirm', {
      method: 'POST',
      body: payload,
      clientTag: 'MICCI-Admin',
    }),
  listSessions: () => apiRequest('/api/auth/sessions', { clientTag: 'MICCI-Admin' }),
  revokeSession: (id) =>
    apiRequest(`/api/auth/sessions/${encodeURIComponent(id)}/revoke`, {
      method: 'POST',
      clientTag: 'MICCI-Admin',
    }),
  listUsers: () => apiRequest('/api/auth/users', { clientTag: 'MICCI-Admin' }),
  createUser: (payload) =>
    apiRequest('/api/auth/users', { method: 'POST', body: payload, clientTag: 'MICCI-Admin' }),
  verifyNewUserOtp: (payload) =>
    apiRequest('/api/auth/users/verify', { method: 'POST', body: payload, clientTag: 'MICCI-Admin' }),
  resendNewUserOtp: (challengeId) =>
    apiRequest('/api/auth/users/resend', {
      method: 'POST',
      body: { challengeId },
      clientTag: 'MICCI-Admin',
    }),
  updateUser: (id, payload) =>
    apiRequest(`/api/auth/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: payload,
      clientTag: 'MICCI-Admin',
    }),

  listProducts: () => apiRequest('/api/products?includeInactive=true', { clientTag: 'MICCI-Admin' }),
  createProduct: (payload) =>
    apiRequest('/api/products', { method: 'POST', body: payload, clientTag: 'MICCI-Admin' }),
  updateProduct: (id, payload) =>
    apiRequest(`/api/products/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: payload,
      clientTag: 'MICCI-Admin',
    }),
  deleteProduct: (id) =>
    apiRequest(`/api/products/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      clientTag: 'MICCI-Admin',
    }),
  uploadImage: (dataUrl) =>
    apiRequest('/api/upload', { method: 'POST', body: { dataUrl }, clientTag: 'MICCI-Admin' }),

  listOrders: (params = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && String(v) !== '') qs.set(k, String(v));
    });
    return apiRequest(`/api/orders?${qs.toString()}`, { clientTag: 'MICCI-Admin' });
  },
  updateOrderStatus: (id, status) =>
    apiRequest(`/api/orders/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: { status },
      clientTag: 'MICCI-Admin',
    }),

  getCms: () => apiRequest('/api/cms', { clientTag: 'MICCI-Admin' }),
  listCmsVersions: () => apiRequest('/api/cms/versions', { clientTag: 'MICCI-Admin' }),
  publishCms: (payload) =>
    apiRequest('/api/cms', { method: 'PUT', body: payload, clientTag: 'MICCI-Admin' }),
  rollbackCms: (version, expectedVersion) =>
    apiRequest('/api/cms/rollback', {
      method: 'POST',
      body: { version, expectedVersion },
      clientTag: 'MICCI-Admin',
    }),

  listAuditLogs: () => apiRequest('/api/audit?limit=100', { clientTag: 'MICCI-Admin' }),
  getIntegrations: () => apiRequest('/api/integrations/status', { clientTag: 'MICCI-Admin' }),
};
