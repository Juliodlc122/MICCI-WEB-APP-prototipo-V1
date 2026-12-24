// =============================================================================
// js/admin.js — Controlador del Panel Administrativo MICCI The Shop Empire
// Auth HttpOnly + Email OTP + RBAC + KPIs + Gráficas SVG + CRUD + Export + CMS
// =============================================================================

import {
  BRAND_LOGO_PATH,
  FONT_PRESETS,
  ORDER_STATUSES,
  formatCurrency,
  formatTelUrl,
  formatWhatsappUrl,
  getCategories,
  normalizeCommerceSettings,
  reorderSections,
} from './core.js';
import { broadcastCatalogCmsSync, setCsrfToken } from './data.js';
import { adminApi } from './admin-api.js';

const adminState = {
  user: null,
  permissions: new Set(),
  activePanel: 'overview',
  products: [],
  orders: [],
  ordersPagination: { page: 1, pageSize: 15, totalFiltered: 0, totalAll: 0, totalPages: 1 },
  orderFilters: { search: '', status: 'Todos', dateFrom: '', dateTo: '', page: 1 },
  overviewDays: 7,
  analytics: null,
  cmsPublished: null,
  cmsDraft: null,
  cmsVersions: [],
  auditLogs: [],
  sessions: [],
  users: [],
  integrations: null,
  pendingOtp: {
    challengeId: '',
    maskedEmail: '',
    returnView: 'view-bootstrap',
  },
  resetOtp: {
    challengeId: '',
    email: '',
  },
  passwordChangeOtp: {
    challengeId: '',
  },
  newUserOtp: {
    challengeId: '',
  },
  cooldownTimers: {},
};

const toastRegion = document.getElementById('toast-region');

function showToast(message, variant = 'default') {
  if (!toastRegion) return;
  const el = document.createElement('div');
  el.className = `toast-item${variant === 'error' ? ' toast-item--error' : variant === 'success' ? ' toast-item--success' : ''}`;
  el.textContent = message;
  toastRegion.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function can(perm) {
  return adminState.permissions.has(perm);
}

function fmtMoney(amountDop) {
  return formatCurrency(amountDop);
}

// -----------------------------------------------------------------------------
// Redimensionamiento y Compresión de Imágenes en Navegador antes de Subir
// -----------------------------------------------------------------------------

function readAndCompressImageFile(file) {
  return new Promise((resolve, reject) => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      reject(new Error('Solo se permiten imágenes PNG, JPG o WEBP.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer el archivo seleccionado.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Archivo de imagen inválido.'));
      img.onload = () => {
        const maxWidth = 1000;
        let width = img.width;
        let height = img.height;
        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(32, width);
        canvas.height = Math.max(32, height);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const targetMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        resolve(canvas.toDataURL(targetMime, 0.86));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

// -----------------------------------------------------------------------------
// Puerta de Autenticación: Bootstrap, Login, Email OTP (6 dígitos) y Recuperación
// -----------------------------------------------------------------------------

function setAuthAlert(message = '', type = 'error') {
  const box = document.getElementById('auth-alert');
  if (!box) return;
  if (!message) {
    box.hidden = true;
    box.textContent = '';
    return;
  }
  box.hidden = false;
  box.className = `status-banner status-banner--${type}`;
  box.textContent = message;
}

function clearCooldownTimer(key, btnId) {
  const existing = adminState.cooldownTimers[key];
  if (existing) {
    clearInterval(existing.timerId);
    delete adminState.cooldownTimers[key];
  }
  const btn = btnId ? document.getElementById(btnId) : null;
  if (btn) {
    btn.disabled = false;
    btn.textContent = 'Reenviar código';
  }
}

function startCooldownTimer(key, btnId, seconds = 60) {
  clearCooldownTimer(key, btnId);
  const btn = document.getElementById(btnId);
  if (!btn) return;

  let remaining = Math.max(1, Math.ceil(Number(seconds) || 60));
  const updateButton = () => {
    if (remaining <= 0) {
      clearCooldownTimer(key, btnId);
    } else {
      btn.disabled = true;
      btn.textContent = `Reenviar código (${remaining}s)`;
    }
  };

  updateButton();
  const timerId = setInterval(() => {
    remaining -= 1;
    updateButton();
  }, 1000);
  adminState.cooldownTimers[key] = { timerId };
}

function renderDevOtpBox(boxId, textId, codeId, devOtpPreview) {
  const devBox = document.getElementById(boxId);
  const devText = document.getElementById(textId);
  const devCode = document.getElementById(codeId);
  if (!devBox || !devText || !devCode) return;

  if (devOtpPreview && devOtpPreview.code) {
    devText.textContent =
      devOtpPreview.notice ||
      'Modo prueba local: Gmail/SMTP aún no está configurado en el servidor.';
    devCode.textContent = devOtpPreview.code;
    devBox.hidden = false;
  } else {
    devBox.hidden = true;
    devText.textContent = '';
    devCode.textContent = '';
  }
}

function showAuthView(viewId) {
  const ids = ['view-bootstrap', 'view-login', 'view-email-otp', 'view-reset'];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el) el.hidden = id !== viewId;
  }
  if (viewId !== 'view-email-otp') {
    clearCooldownTimer('bootstrapOtp', 'otp-resend-btn');
  }
  if (viewId !== 'view-reset') {
    clearCooldownTimer('resetOtp', 'reset-resend-btn');
  }
  document.getElementById('auth-gate').hidden = false;
  document.getElementById('admin-shell').hidden = true;
}

function openEmailOtpScreen(payload, returnView = 'view-bootstrap') {
  adminState.pendingOtp.challengeId = payload.challengeId || '';
  adminState.pendingOtp.maskedEmail = payload.maskedEmail || '';
  adminState.pendingOtp.returnView = returnView;

  const maskedEl = document.getElementById('otp-masked-email');
  if (maskedEl) maskedEl.textContent = payload.maskedEmail || 'tu correo';

  const codeInput = document.getElementById('otp-code-input');
  if (codeInput) codeInput.value = '';

  renderDevOtpBox('otp-dev-notice', 'otp-dev-notice-text', 'otp-dev-code', payload.devOtpPreview);

  showAuthView('view-email-otp');
  startCooldownTimer('bootstrapOtp', 'otp-resend-btn', payload.resendCooldownSeconds || 60);
  if (codeInput) codeInput.focus();
}

function applyAuthenticatedUser(user) {
  adminState.user = user;
  adminState.permissions = new Set(user.permissions || []);
  document.getElementById('sidebar-user-name').textContent = `${user.name} (${user.email})`;
  document.getElementById('sidebar-user-role').textContent = `Rol: ${user.role}`;

  // Ocultar secciones estrictamente reservadas (el backend siempre valida permisos)
  document.getElementById('nav-btn-audit').hidden = !can('audit:read');
  document.getElementById('users-management-card').hidden = !can('users:manage');
  document.getElementById('orders-export-actions').hidden = !can('orders:export');
  document.getElementById('product-form').hidden = !can('products:write');
  document.getElementById('cms-publish-btn').hidden = !can('cms:edit');
  document.getElementById('cms-discard-btn').hidden = !can('cms:edit');
}

async function enterAdminWorkspace() {
  clearCooldownTimer('bootstrapOtp', 'otp-resend-btn');
  clearCooldownTimer('resetOtp', 'reset-resend-btn');
  adminState.pendingOtp.challengeId = '';
  document.getElementById('auth-gate').hidden = true;
  document.getElementById('admin-shell').hidden = false;
  await refreshAllAdminData();
  switchPanel(adminState.activePanel);
}

async function checkInitialAuthState() {
  setAuthAlert('');
  try {
    const me = await adminApi.me();
    if (!me?.user || me.user.role === 'customer') {
      window.location.assign('/index.html?cuenta=login');
      return;
    }
    applyAuthenticatedUser(me.user);
    await enterAdminWorkspace();
    return;
  } catch {
    // Sin sesión activa: comprobar si requiere bootstrap inicial
  }

  try {
    const status = await adminApi.getBootstrapStatus();
    if (status.needsBootstrap) {
      showAuthView('view-bootstrap');
    } else {
      window.location.assign('/index.html?cuenta=login');
    }
  } catch (err) {
    showAuthView('view-login');
    setAuthAlert(err instanceof Error ? err.message : 'Servidor no disponible.');
  }
}

function wireAuthForms() {
  // 1. Bootstrap inicial único -> exige validar código de 6 dígitos al correo antes de activar cuenta
  document.getElementById('view-bootstrap')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    setAuthAlert('');
    try {
      const res = await adminApi.bootstrap({
        name: document.getElementById('boot-name').value,
        email: document.getElementById('boot-email').value,
        password: document.getElementById('boot-password').value,
      });
      openEmailOtpScreen(res, 'view-bootstrap');
    } catch (err) {
      setAuthAlert(err instanceof Error ? err.message : 'Error en configuración inicial.');
    }
  });

  // 2. Login normal -> acceso directo al panel con correo y contraseña válidos (SIN código OTP)
  document.getElementById('view-login')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    setAuthAlert('');
    try {
      const res = await adminApi.login({
        email: document.getElementById('login-email').value,
        password: document.getElementById('login-password').value,
      });
      applyAuthenticatedUser(res.user);
      await enterAdminWorkspace();
    } catch (err) {
      setAuthAlert(err instanceof Error ? err.message : 'Error al iniciar sesión.');
    }
  });

  // 3. Verificación de código de 6 dígitos para activar cuenta inicial (bootstrap)
  document.getElementById('view-email-otp')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    setAuthAlert('');
    try {
      const code = document.getElementById('otp-code-input').value.replace(/\s+/g, '');
      const res = await adminApi.verifyEmailOtp({
        challengeId: adminState.pendingOtp.challengeId,
        code,
      });
      applyAuthenticatedUser(res.user);
      await enterAdminWorkspace();
    } catch (err) {
      setAuthAlert(err instanceof Error ? err.message : 'Código de verificación inválido.');
    }
  });

  // Reenviar código de bootstrap con cooldown mínimo de 60 segundos
  document.getElementById('otp-resend-btn')?.addEventListener('click', async () => {
    setAuthAlert('');
    if (!adminState.pendingOtp.challengeId) return;
    try {
      const res = await adminApi.resendEmailOtp(adminState.pendingOtp.challengeId);
      openEmailOtpScreen(res, adminState.pendingOtp.returnView);
      setAuthAlert('Se envió un nuevo código de 6 dígitos a tu correo.', 'success');
    } catch (err) {
      if (err?.data?.retryAfterSeconds) {
        startCooldownTimer('bootstrapOtp', 'otp-resend-btn', err.data.retryAfterSeconds);
      }
      setAuthAlert(err instanceof Error ? err.message : 'No fue posible reenviar el código.');
    }
  });

  document.getElementById('otp-back-btn')?.addEventListener('click', () => {
    setAuthAlert('');
    adminState.pendingOtp.challengeId = '';
    showAuthView(adminState.pendingOtp.returnView || 'view-bootstrap');
  });

  // 4. Recuperación de contraseña con código de 6 dígitos al correo
  document.getElementById('show-reset-btn')?.addEventListener('click', () => {
    setAuthAlert('');
    adminState.resetOtp = { challengeId: '', email: '' };
    renderDevOtpBox('reset-dev-notice', 'reset-dev-notice-text', 'reset-dev-code', null);
    document.getElementById('reset-masked-hint').hidden = true;
    document.getElementById('reset-resend-btn').hidden = true;
    document.getElementById('reset-code').value = '';
    document.getElementById('reset-new-password').value = '';
    showAuthView('view-reset');
  });

  document.getElementById('back-to-login-btn')?.addEventListener('click', () => {
    setAuthAlert('');
    showAuthView('view-login');
  });

  document.getElementById('reset-request-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    setAuthAlert('');
    try {
      const email = document.getElementById('reset-email').value.trim();
      const res = await adminApi.requestPasswordReset(email);
      adminState.resetOtp.challengeId = res.challengeId || '';
      adminState.resetOtp.email = email;

      const maskedHint = document.getElementById('reset-masked-hint');
      const maskedEl = document.getElementById('reset-masked-email');
      if (maskedHint && maskedEl && res.maskedEmail) {
        maskedEl.textContent = res.maskedEmail;
        maskedHint.hidden = false;
      }

      renderDevOtpBox('reset-dev-notice', 'reset-dev-notice-text', 'reset-dev-code', res.devOtpPreview);

      const resendBtn = document.getElementById('reset-resend-btn');
      if (resendBtn && res.challengeId) {
        resendBtn.hidden = false;
        startCooldownTimer('resetOtp', 'reset-resend-btn', res.resendCooldownSeconds || 60);
      }

      setAuthAlert(res.message || 'Código enviado al correo.', 'success');
      document.getElementById('reset-code')?.focus();
    } catch (err) {
      setAuthAlert(err instanceof Error ? err.message : 'Error al enviar código de recuperación.');
    }
  });

  document.getElementById('reset-resend-btn')?.addEventListener('click', async () => {
    setAuthAlert('');
    if (!adminState.resetOtp.challengeId) return;
    try {
      const res = await adminApi.resendEmailOtp(adminState.resetOtp.challengeId);
      renderDevOtpBox('reset-dev-notice', 'reset-dev-notice-text', 'reset-dev-code', res.devOtpPreview);
      startCooldownTimer('resetOtp', 'reset-resend-btn', res.resendCooldownSeconds || 60);
      setAuthAlert('Se envió un nuevo código de 6 dígitos a tu correo.', 'success');
    } catch (err) {
      if (err?.data?.retryAfterSeconds) {
        startCooldownTimer('resetOtp', 'reset-resend-btn', err.data.retryAfterSeconds);
      }
      setAuthAlert(err instanceof Error ? err.message : 'No fue posible reenviar el código.');
    }
  });

  document.getElementById('reset-confirm-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    setAuthAlert('');
    try {
      const res = await adminApi.confirmPasswordReset({
        challengeId: adminState.resetOtp.challengeId,
        email: adminState.resetOtp.email || document.getElementById('reset-email').value.trim(),
        code: document.getElementById('reset-code').value.replace(/\s+/g, ''),
        newPassword: document.getElementById('reset-new-password').value,
      });
      adminState.resetOtp = { challengeId: '', email: '' };
      setAuthAlert(res.message, 'success');
      showAuthView('view-login');
    } catch (err) {
      setAuthAlert(err instanceof Error ? err.message : 'No fue posible actualizar la contraseña.');
    }
  });

  // Logout real con redirección al acceso unificado de la tienda
  document.getElementById('logout-btn')?.addEventListener('click', async () => {
    try {
      await adminApi.logout();
    } catch {
      // Continuar salida
    }
    setCsrfToken('');
    adminState.user = null;
    window.location.assign('/index.html?cuenta=login');
  });
}

// -----------------------------------------------------------------------------
// Carga de Datos del Panel
// -----------------------------------------------------------------------------

async function refreshAllAdminData() {
  const tasks = [
    adminApi.listProducts().then((r) => {
      adminState.products = r.products || [];
    }),
    adminApi
      .listOrders({
        ...adminState.orderFilters,
        days: adminState.overviewDays,
        pageSize: adminState.ordersPagination.pageSize,
      })
      .then((r) => {
        adminState.orders = r.orders || [];
        adminState.ordersPagination = r.pagination || adminState.ordersPagination;
        adminState.analytics = r.analytics || null;
      }),
    adminApi.getCms().then((r) => {
      adminState.cmsPublished = r.config;
      if (!adminState.cmsDraft) {
        adminState.cmsDraft = structuredClone(r.config);
      }
    }),
    adminApi.listCmsVersions().then((r) => {
      adminState.cmsVersions = r.versions || [];
    }),
    adminApi.listSessions().then((r) => {
      adminState.sessions = r.sessions || [];
    }),
    adminApi.getIntegrations().then((r) => {
      adminState.integrations = r.integrations || {};
    }),
  ];

  if (can('audit:read')) {
    tasks.push(
      adminApi.listAuditLogs().then((r) => {
        adminState.auditLogs = r.logs || [];
      }),
    );
  }
  if (can('users:manage')) {
    tasks.push(
      adminApi.listUsers().then((r) => {
        adminState.users = r.users || [];
      }),
    );
  }

  await Promise.allSettled(tasks);

  renderOverviewPanel();
  renderProductsPanel();
  renderOrdersPanel();
  renderCmsEditor();
  renderAuditPanel();
  renderSecurityPanel();
}

// -----------------------------------------------------------------------------
// Navegación entre Paneles
// -----------------------------------------------------------------------------

const PANEL_LABELS = {
  overview: 'Inicio y Gráficas',
  products: 'Productos',
  orders: 'Pedidos y Reportes',
  cms: 'Diseño CMS',
  audit: 'Actividad y Auditoría',
  security: 'Seguridad e Integraciones',
};

function switchPanel(panelName) {
  adminState.activePanel = panelName;
  document.querySelectorAll('.admin-panel[id^="panel-"]').forEach((sec) => {
    sec.hidden = sec.id !== `panel-${panelName}`;
  });
  document.querySelectorAll('.sidebar-btn[data-panel]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-panel') === panelName);
  });
  document.getElementById('admin-breadcrumb').textContent = `MICCI Admin / ${PANEL_LABELS[panelName] || ''}`;
  closeMobileSidebar();
}

function closeMobileSidebar() {
  document.getElementById('admin-sidebar')?.classList.remove('is-open');
  document.getElementById('sidebar-backdrop')?.classList.remove('is-open');
}

// -----------------------------------------------------------------------------
// Vista 1: Inicio, KPIs y Gráficas SVG Nativas
// -----------------------------------------------------------------------------

function renderOverviewPanel() {
  const a = adminState.analytics || {
    totalReceivedVolume: 0,
    totalCollectedRevenue: 0,
    averageTicket: 0,
    validOrderCount: 0,
    pendingOrdersCount: 0,
    activeProductsCount: adminState.products.filter((p) => p.active !== false).length,
    dailySeries: [],
    categorySeries: [],
  };

  document.getElementById('kpi-total-sales').textContent = fmtMoney(a.totalReceivedVolume);
  document.getElementById('kpi-collected-note').textContent = `Cobrado confirmado: ${fmtMoney(a.totalCollectedRevenue)}`;
  document.getElementById('kpi-avg-ticket').textContent = fmtMoney(a.averageTicket);
  document.getElementById('kpi-valid-orders-note').textContent = `${a.validOrderCount} pedidos activos`;
  document.getElementById('kpi-pending-orders').textContent = String(a.pendingOrdersCount);
  document.getElementById('kpi-active-products').textContent = String(a.activeProductsCount);

  // Gráfica 1: Ingresos por Día en SVG puro
  const dailyWrap = document.getElementById('daily-chart-container');
  dailyWrap.replaceChildren();
  if (!a.dailySeries || a.dailySeries.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'field-help';
    empty.textContent = 'Aún no hay pedidos registrados en la ventana seleccionada.';
    dailyWrap.appendChild(empty);
  } else {
    const svgNS = 'http://www.w3.org/2000/svg';
    const w = 520;
    const h = 210;
    const padX = 28;
    const padBottom = 30;
    const padTop = 26;
    const plotH = h - padTop - padBottom;
    const maxVal = Math.max(1, ...a.dailySeries.map((d) => d.received));
    const slotW = (w - padX * 2) / a.dailySeries.length;
    const barW = Math.min(44, Math.max(16, slotW * 0.54));

    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('class', 'chart-svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Gráfica de ingresos diarios');

    const axis = document.createElementNS(svgNS, 'line');
    axis.setAttribute('x1', String(padX));
    axis.setAttribute('x2', String(w - padX));
    axis.setAttribute('y1', String(h - padBottom));
    axis.setAttribute('y2', String(h - padBottom));
    axis.setAttribute('stroke', '#e8e1dc');
    svg.appendChild(axis);

    a.dailySeries.forEach((d, idx) => {
      const barH = Math.max(4, (d.received / maxVal) * plotH);
      const x = padX + idx * slotW + (slotW - barW) / 2;
      const y = h - padBottom - barH;

      const rect = document.createElementNS(svgNS, 'rect');
      rect.setAttribute('x', x.toFixed(1));
      rect.setAttribute('y', y.toFixed(1));
      rect.setAttribute('width', barW.toFixed(1));
      rect.setAttribute('height', barH.toFixed(1));
      rect.setAttribute('rx', '3');
      rect.setAttribute('fill', '#9e664d');

      const title = document.createElementNS(svgNS, 'title');
      title.textContent = `${d.date}: ${fmtMoney(d.received)} (${d.orders} pedidos · Cobrado: ${fmtMoney(d.collected)})`;
      rect.appendChild(title);

      const valText = document.createElementNS(svgNS, 'text');
      valText.setAttribute('x', (x + barW / 2).toFixed(1));
      valText.setAttribute('y', Math.max(14, y - 6).toFixed(1));
      valText.setAttribute('text-anchor', 'middle');
      valText.setAttribute('font-size', '10');
      valText.setAttribute('fill', '#4a4542');
      valText.textContent = `RD$ ${Math.round(d.received).toLocaleString('en-US')}`;

      const lbl = document.createElementNS(svgNS, 'text');
      lbl.setAttribute('x', (x + barW / 2).toFixed(1));
      lbl.setAttribute('y', String(h - 10));
      lbl.setAttribute('text-anchor', 'middle');
      lbl.setAttribute('font-size', '10.5');
      lbl.setAttribute('fill', '#6b645f');
      lbl.textContent = d.label;

      svg.append(rect, valText, lbl);
    });
    dailyWrap.appendChild(svg);
  }

  // Gráfica 2: Ventas por Categoría
  const catWrap = document.getElementById('category-chart-container');
  catWrap.replaceChildren();
  if (!a.categorySeries || a.categorySeries.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'field-help';
    empty.textContent = 'Las ventas por categoría aparecerán cuando se reciban pedidos.';
    catWrap.appendChild(empty);
  } else {
    const list = document.createElement('div');
    list.className = 'category-bars';
    const maxCat = Math.max(1, ...a.categorySeries.map((c) => c.revenue));
    for (const c of a.categorySeries) {
      const row = document.createElement('div');
      row.className = 'category-bar-row';
      const meta = document.createElement('div');
      meta.className = 'category-bar-meta';
      const name = document.createElement('span');
      name.textContent = `${c.category} (${c.units} u.)`;
      const val = document.createElement('strong');
      val.className = 'mono';
      val.textContent = fmtMoney(c.revenue);
      meta.append(name, val);

      const track = document.createElement('div');
      track.className = 'category-bar-track';
      const fill = document.createElement('div');
      fill.className = 'category-bar-fill';
      fill.style.width = `${Math.max(4, Math.round((c.revenue / maxCat) * 100))}%`;
      track.appendChild(fill);

      row.append(meta, track);
      list.appendChild(row);
    }
    catWrap.appendChild(list);
  }

  // Tabla de últimos 5 pedidos
  const tbody = document.getElementById('recent-orders-tbody');
  tbody.replaceChildren();
  const recent = adminState.orders.slice(0, 5);
  if (recent.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.className = 'field-help';
    td.textContent = 'No hay pedidos registrados todavía.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const ord of recent) {
    const tr = document.createElement('tr');
    const cells = [
      { text: ord.id, cls: 'mono' },
      { text: String(ord.createdAt || '').slice(0, 10), cls: 'mono' },
      { text: ord.customer?.name || '-' },
      { text: ord.status, cls: statusClass(ord.status) },
      { text: ord.paymentStatus || 'Pago pendiente' },
      { text: fmtMoney(ord.totals?.total ?? 0), cls: 'num-col' },
    ];
    for (const c of cells) {
      const td = document.createElement('td');
      if (c.cls) td.className = c.cls;
      td.textContent = c.text;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
}

function statusClass(status) {
  if (status === 'Completado' || status === 'Pago confirmado') return 'status-text status-text--success';
  if (status === 'Cancelado' || status === 'Reembolsado') return 'status-text status-text--danger';
  return 'status-text status-text--warning';
}

// -----------------------------------------------------------------------------
// Vista 2: Gestión de Productos (CRUD + Subida Validada)
// -----------------------------------------------------------------------------

function renderProductImagePreview(url) {
  const box = document.getElementById('prod-image-preview');
  box.replaceChildren();
  if (!url) {
    box.textContent = 'Sin fotografía cargada · Se mostrará marco referencial MICCI';
    return;
  }
  const img = document.createElement('img');
  img.src = url;
  img.alt = 'Vista previa de producto';
  img.referrerPolicy = 'no-referrer';
  box.appendChild(img);
}

function resetProductForm() {
  document.getElementById('prod-id').value = '';
  document.getElementById('prod-name').value = '';
  document.getElementById('prod-price').value = '';
  document.getElementById('prod-category').value = '';
  document.getElementById('prod-badge').value = '';
  document.getElementById('prod-code').value = '';
  document.getElementById('prod-description').value = '';
  document.getElementById('prod-image-url').value = '';
  document.getElementById('prod-image-file').value = '';
  document.getElementById('prod-upload-notice').textContent = '';
  document.getElementById('prod-customizable').checked = true;
  document.getElementById('prod-active').checked = true;
  document.getElementById('product-form-title').textContent = 'Nuevo Producto';
  document.getElementById('prod-submit-btn').textContent = 'Guardar Producto';
  document.getElementById('prod-cancel-btn').hidden = true;
  renderProductImagePreview('');
}

function populateProductForm(prod) {
  document.getElementById('prod-id').value = prod.id;
  document.getElementById('prod-name').value = prod.name;
  document.getElementById('prod-price').value = String(prod.price);
  document.getElementById('prod-category').value = prod.category;
  document.getElementById('prod-badge').value = prod.badge || '';
  document.getElementById('prod-code').value = prod.placeholderCode || '';
  document.getElementById('prod-description').value = prod.description || '';
  document.getElementById('prod-image-url').value = prod.image || '';
  document.getElementById('prod-image-file').value = '';
  document.getElementById('prod-upload-notice').textContent = prod.image
    ? 'Fotografía actual conservada. Puedes mantenerla, subir una nueva o quitarla.'
    : '';
  document.getElementById('prod-customizable').checked = Boolean(prod.customizable);
  document.getElementById('prod-active').checked = prod.active !== false;
  document.getElementById('product-form-title').textContent = `Editando: ${prod.name}`;
  document.getElementById('prod-submit-btn').textContent = 'Guardar cambios';
  document.getElementById('prod-cancel-btn').hidden = false;
  renderProductImagePreview(prod.image || '');
  const formEl = document.getElementById('product-form');
  formEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  document.getElementById('prod-name')?.focus();
}

function renderProductsPanel() {
  const datalist = document.getElementById('category-suggestions');
  datalist.replaceChildren();
  for (const cat of getCategories(adminState.products).filter((c) => c !== 'Todas')) {
    const opt = document.createElement('option');
    opt.value = cat;
    datalist.appendChild(opt);
  }

  const tbody = document.getElementById('products-tbody');
  tbody.replaceChildren();

  for (const prod of adminState.products) {
    const tr = document.createElement('tr');

    const tdPiece = document.createElement('td');
    const flex = document.createElement('div');
    flex.style.display = 'flex';
    flex.style.gap = '10px';
    flex.style.alignItems = 'center';

    if (prod.image) {
      const img = document.createElement('img');
      img.src = prod.image;
      img.alt = prod.name;
      img.className = 'thumb-sm';
      img.referrerPolicy = 'no-referrer';
      flex.appendChild(img);
    } else {
      const box = document.createElement('div');
      box.className = 'thumb-sm';
      box.textContent = prod.placeholderCode || 'MIC';
      flex.appendChild(box);
    }

    const meta = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = prod.name;
    const sub = document.createElement('div');
    sub.className = 'field-help';
    sub.textContent = `${prod.badge || 'Catálogo'} · ${prod.active !== false ? 'Activo' : 'Oculto'}`;
    meta.append(title, sub);
    flex.appendChild(meta);
    tdPiece.appendChild(flex);

    const tdCat = document.createElement('td');
    tdCat.textContent = prod.category;

    const tdPrice = document.createElement('td');
    tdPrice.className = 'num-col';
    tdPrice.textContent = fmtMoney(prod.price);

    const tdCustom = document.createElement('td');
    tdCustom.textContent = prod.customizable ? 'Sí' : 'No';

    const tdActions = document.createElement('td');
    const actionsWrap = document.createElement('div');
    actionsWrap.style.display = 'flex';
    actionsWrap.style.gap = '6px';

    if (can('products:write')) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-secondary btn-sm';
      editBtn.textContent = 'Editar';
      editBtn.addEventListener('click', () => populateProductForm(prod));
      actionsWrap.appendChild(editBtn);
    }

    if (can('products:delete')) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-danger btn-sm';
      delBtn.textContent = 'Eliminar';
      delBtn.addEventListener('click', async () => {
        try {
          await adminApi.deleteProduct(prod.id);
          broadcastCatalogCmsSync('products');
          showToast(`Producto "${prod.name}" eliminado.`, 'success');
          await refreshAllAdminData();
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Error al eliminar.', 'error');
        }
      });
      actionsWrap.appendChild(delBtn);
    }

    if (!can('products:write') && !can('products:delete')) {
      actionsWrap.textContent = 'Solo lectura';
      actionsWrap.className = 'field-help';
    }

    tdActions.appendChild(actionsWrap);
    tr.append(tdPiece, tdCat, tdPrice, tdCustom, tdActions);
    tbody.appendChild(tr);
  }
}

function wireProductForm() {
  document.getElementById('prod-image-file')?.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    const notice = document.getElementById('prod-upload-notice');
    notice.textContent = 'Validando y subiendo fotografía...';
    try {
      const compressed = await readAndCompressImageFile(file);
      const uploaded = await adminApi.uploadImage(compressed);
      document.getElementById('prod-image-url').value = uploaded.url;
      renderProductImagePreview(uploaded.url);
      notice.textContent = `${uploaded.width}×${uploaded.height}px · ${uploaded.storageNotice}`;
      showToast('Imagen subida y validada en servidor.', 'success');
    } catch (err) {
      notice.textContent = err instanceof Error ? err.message : 'Error al subir imagen.';
      showToast(notice.textContent, 'error');
    }
  });

  document.getElementById('prod-clear-image-btn')?.addEventListener('click', () => {
    document.getElementById('prod-image-url').value = '';
    document.getElementById('prod-image-file').value = '';
    renderProductImagePreview('');
  });

  document.getElementById('prod-cancel-btn')?.addEventListener('click', resetProductForm);

  document.getElementById('product-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const id = document.getElementById('prod-id').value.trim();
    const payload = {
      name: document.getElementById('prod-name').value.trim(),
      price: Number(document.getElementById('prod-price').value),
      category: document.getElementById('prod-category').value.trim(),
      badge: document.getElementById('prod-badge').value.trim(),
      placeholderCode: document.getElementById('prod-code').value.trim() || 'MICCI',
      description: document.getElementById('prod-description').value.trim(),
      image: document.getElementById('prod-image-url').value.trim(),
      customizable: document.getElementById('prod-customizable').checked,
      active: document.getElementById('prod-active').checked,
    };

    try {
      if (id) {
        await adminApi.updateProduct(id, payload);
        showToast('Producto actualizado.', 'success');
      } else {
        await adminApi.createProduct(payload);
        showToast('Producto creado en el catálogo.', 'success');
      }
      broadcastCatalogCmsSync('products');
      resetProductForm();
      await refreshAllAdminData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error al guardar producto.', 'error');
    }
  });
}

// -----------------------------------------------------------------------------
// Vista 3: Pedidos, Filtros, Paginación y Exportación CSV / PDF
// -----------------------------------------------------------------------------

function renderOrdersPanel() {
  const statusSelect = document.getElementById('orders-status-filter');
  if (statusSelect.options.length <= 1) {
    for (const st of ORDER_STATUSES) {
      const opt = document.createElement('option');
      opt.value = st;
      opt.textContent = st;
      statusSelect.appendChild(opt);
    }
  }

  const p = adminState.ordersPagination;
  document.getElementById('orders-summary-count').textContent = `Mostrando ${adminState.orders.length} de ${p.totalFiltered} filtrados (${p.totalAll} totales)`;
  document.getElementById('orders-page-indicator').textContent = `${p.page} / ${p.totalPages}`;
  document.getElementById('orders-prev-page').disabled = p.page <= 1;
  document.getElementById('orders-next-page').disabled = p.page >= p.totalPages;

  const tbody = document.getElementById('orders-tbody');
  tbody.replaceChildren();

  if (adminState.orders.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.className = 'field-help';
    td.textContent = 'No se encontraron pedidos con los criterios actuales.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const ord of adminState.orders) {
    const tr = document.createElement('tr');

    const tdId = document.createElement('td');
    const idStrong = document.createElement('strong');
    idStrong.className = 'mono';
    idStrong.textContent = ord.id;
    const dateLine = document.createElement('div');
    dateLine.className = 'field-help mono';
    dateLine.textContent = String(ord.createdAt || '').replace('T', ' ').slice(0, 16);
    tdId.append(idStrong, dateLine);

    const tdCustomer = document.createElement('td');
    const cName = document.createElement('strong');
    cName.textContent = ord.customer?.name || '—';
    const cMail = document.createElement('div');
    cMail.className = 'field-help';
    cMail.textContent = `${ord.customer?.email || '—'} · ${ord.paymentMethod || '—'}`;
    const cPhone = document.createElement('div');
    cPhone.className = 'admin-order-phone';
    cPhone.textContent = `Tel: ${ord.customer?.phone || '—'}`;
    const cAddr = document.createElement('div');
    cAddr.className = 'field-help';
    cAddr.textContent = ord.customer?.address || '—';

    tdCustomer.append(cName, cMail, cPhone, cAddr);

    if (ord.customer?.reference) {
      const cRef = document.createElement('div');
      cRef.className = 'field-help';
      cRef.textContent = `Ref: ${ord.customer.reference}`;
      tdCustomer.appendChild(cRef);
    }

    const actionsWrap = document.createElement('div');
    actionsWrap.className = 'admin-order-contact-actions';
    const telHref = formatTelUrl(ord.customer?.phone);
    if (telHref) {
      const callLink = document.createElement('a');
      callLink.href = telHref;
      callLink.className = 'admin-action-link';
      callLink.textContent = 'Llamar';
      actionsWrap.appendChild(callLink);
    }
    const waHref = formatWhatsappUrl(ord.customer?.phone);
    if (waHref) {
      const waLink = document.createElement('a');
      waLink.href = waHref;
      waLink.target = '_blank';
      waLink.rel = 'noopener noreferrer';
      waLink.className = 'admin-action-link admin-action-link--wa';
      waLink.textContent = 'WhatsApp';
      actionsWrap.appendChild(waLink);
    }
    if (
      typeof ord.customer?.mapUrl === 'string' &&
      ord.customer.mapUrl.startsWith('https://')
    ) {
      const mapLink = document.createElement('a');
      mapLink.href = ord.customer.mapUrl;
      mapLink.target = '_blank';
      mapLink.rel = 'noopener noreferrer';
      mapLink.className = 'admin-action-link';
      mapLink.textContent = 'Ver en mapa';
      actionsWrap.appendChild(mapLink);
    }
    if (actionsWrap.childElementCount > 0) {
      tdCustomer.appendChild(actionsWrap);
    }

    const tdItems = document.createElement('td');
    for (const item of ord.items || []) {
      const line = document.createElement('div');
      line.style.marginBottom = '4px';
      line.textContent = `${item.quantity}× ${item.name}${item.customization ? ` — Grabado: "${item.customization}"` : ''}`;
      tdItems.appendChild(line);
    }

    const tdStatus = document.createElement('td');
    if (can('orders:update')) {
      const sel = document.createElement('select');
      sel.className = 'field-select';
      sel.style.minHeight = '36px';
      sel.setAttribute('aria-label', `Estado del pedido ${ord.id}`);
      for (const st of ORDER_STATUSES) {
        const opt = document.createElement('option');
        opt.value = st;
        opt.textContent = st;
        if (st === ord.status) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', async () => {
        try {
          await adminApi.updateOrderStatus(ord.id, sel.value);
          showToast(`Pedido ${ord.id} actualizado a "${sel.value}".`, 'success');
          await refreshAllAdminData();
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Error al actualizar estado.', 'error');
        }
      });
      tdStatus.appendChild(sel);
    } else {
      const span = document.createElement('span');
      span.className = statusClass(ord.status);
      span.textContent = ord.status;
      tdStatus.appendChild(span);
    }
    const paySpan = document.createElement('div');
    paySpan.className = 'field-help';
    paySpan.style.marginTop = '4px';
    paySpan.textContent = ord.paymentStatus || 'Pago pendiente';
    tdStatus.appendChild(paySpan);

    const tdTotals = document.createElement('td');
    tdTotals.className = 'num-col';
    const totStrong = document.createElement('strong');
    totStrong.textContent = fmtMoney(ord.totals?.total ?? 0);
    const subNote = document.createElement('div');
    subNote.className = 'field-help';
    subNote.textContent = `Sub ${fmtMoney(ord.totals?.subtotal ?? 0)} · ITBIS ${fmtMoney(ord.totals?.tax ?? 0)} · Envío ${fmtMoney(ord.totals?.shipping ?? 0)}`;
    tdTotals.append(totStrong, subNote);

    tr.append(tdId, tdCustomer, tdItems, tdStatus, tdTotals);
    tbody.appendChild(tr);
  }
}

function buildExportUrl(type) {
  const qs = new URLSearchParams();
  if (adminState.orderFilters.search) qs.set('search', adminState.orderFilters.search);
  if (adminState.orderFilters.status && adminState.orderFilters.status !== 'Todos') {
    qs.set('status', adminState.orderFilters.status);
  }
  if (adminState.orderFilters.dateFrom) qs.set('dateFrom', adminState.orderFilters.dateFrom);
  if (adminState.orderFilters.dateTo) qs.set('dateTo', adminState.orderFilters.dateTo);
  return `/api/orders/export/${type}?${qs.toString()}`;
}

async function triggerAuthenticatedDownload(url, fallbackName) {
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'No tienes permisos para exportar este reporte.');
    }
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = fallbackName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(blobUrl);
    showToast('Reporte descargado y registrado en auditoría.', 'success');
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Error al exportar.', 'error');
  }
}

function wireOrdersControls() {
  const reloadOrders = async () => {
    const res = await adminApi.listOrders({
      ...adminState.orderFilters,
      days: adminState.overviewDays,
      pageSize: adminState.ordersPagination.pageSize,
    });
    adminState.orders = res.orders || [];
    adminState.ordersPagination = res.pagination || adminState.ordersPagination;
    adminState.analytics = res.analytics || adminState.analytics;
    renderOrdersPanel();
    renderOverviewPanel();
  };

  let timer = null;
  document.getElementById('orders-search')?.addEventListener('input', (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      adminState.orderFilters.search = e.target.value;
      adminState.orderFilters.page = 1;
      reloadOrders();
    }, 180);
  });

  document.getElementById('orders-status-filter')?.addEventListener('change', (e) => {
    adminState.orderFilters.status = e.target.value;
    adminState.orderFilters.page = 1;
    reloadOrders();
  });

  document.getElementById('orders-date-from')?.addEventListener('change', (e) => {
    adminState.orderFilters.dateFrom = e.target.value;
    adminState.orderFilters.page = 1;
    reloadOrders();
  });

  document.getElementById('orders-date-to')?.addEventListener('change', (e) => {
    adminState.orderFilters.dateTo = e.target.value;
    adminState.orderFilters.page = 1;
    reloadOrders();
  });

  document.getElementById('orders-clear-filters')?.addEventListener('click', () => {
    adminState.orderFilters = { search: '', status: 'Todos', dateFrom: '', dateTo: '', page: 1 };
    document.getElementById('orders-search').value = '';
    document.getElementById('orders-status-filter').value = 'Todos';
    document.getElementById('orders-date-from').value = '';
    document.getElementById('orders-date-to').value = '';
    reloadOrders();
  });

  document.getElementById('orders-prev-page')?.addEventListener('click', () => {
    if (adminState.orderFilters.page > 1) {
      adminState.orderFilters.page -= 1;
      reloadOrders();
    }
  });
  document.getElementById('orders-next-page')?.addEventListener('click', () => {
    if (adminState.orderFilters.page < adminState.ordersPagination.totalPages) {
      adminState.orderFilters.page += 1;
      reloadOrders();
    }
  });

  document.getElementById('export-csv-btn')?.addEventListener('click', () => {
    triggerAuthenticatedDownload(buildExportUrl('csv'), 'micci-pedidos.csv');
  });
  document.getElementById('export-pdf-btn')?.addEventListener('click', () => {
    triggerAuthenticatedDownload(buildExportUrl('pdf'), 'micci-pedidos.pdf');
  });
}

// -----------------------------------------------------------------------------
// Vista 4: Editor Visual CMS, Vista Previa en Vivo y Versionado / Rollback
// -----------------------------------------------------------------------------

const SECTION_TITLES = {
  hero: 'Portada Principal (Hero)',
  catalog: 'Catálogo de Productos',
  atelier: 'Nuestra Historia (Productos)',
};

function renderCmsImageBox(id, url, emptyText) {
  const el = document.getElementById(id);
  if (!el) return;
  el.replaceChildren();
  if (!url) {
    el.textContent = emptyText;
    return;
  }
  const img = document.createElement('img');
  img.src = url;
  img.alt = emptyText;
  img.referrerPolicy = 'no-referrer';
  el.appendChild(img);
}

function renderCmsLivePreview() {
  const d = adminState.cmsDraft;
  const preview = document.getElementById('cms-live-preview');
  const badge = document.getElementById('cms-draft-badge');
  if (!d || !preview) return;

  const isDirty = JSON.stringify(d) !== JSON.stringify(adminState.cmsPublished);
  badge.textContent = isDirty
    ? `Borrador modificado (base v${adminState.cmsPublished?.version || 1})`
    : `Sincronizado con tienda (v${adminState.cmsPublished?.version || 1})`;

  const preset = FONT_PRESETS[d.fontPreset] || FONT_PRESETS.editorial;
  preview.style.fontFamily = preset.body;
  preview.replaceChildren();

  const headerBar = document.createElement('div');
  headerBar.style.display = 'flex';
  headerBar.style.justifyContent = 'space-between';
  headerBar.style.alignItems = 'center';
  headerBar.style.paddingBottom = '10px';
  headerBar.style.borderBottom = '1px solid var(--border-hairline)';

  const logo = document.createElement('img');
  logo.src = d.branding?.logoUrl || BRAND_LOGO_PATH;
  logo.alt = 'Logo';
  logo.style.height = '28px';
  logo.style.mixBlendMode = 'multiply';
  logo.referrerPolicy = 'no-referrer';

  const cur = document.createElement('span');
  cur.className = 'mono field-help';
  cur.textContent = `DOP (RD$) · ${preset.label.split(' ')[0]}`;
  headerBar.append(logo, cur);
  preview.appendChild(headerBar);

  const commerce = normalizeCommerceSettings(d.commerce);
  const commerceBar = document.createElement('div');
  commerceBar.className = 'field-help mono';
  commerceBar.style.padding = '8px 10px';
  commerceBar.style.background = '#faf6f3';
  commerceBar.style.border = '1px solid var(--border-hairline)';
  commerceBar.style.borderRadius = '6px';
  const shipText =
    commerce.shippingFeeDop === 0
      ? 'Envío: Cortesía / Por acordar'
      : `Envío: ${fmtMoney(commerce.shippingFeeDop)}`;
  const freeText =
    commerce.shippingFeeDop === 0
      ? ''
      : commerce.freeShippingThresholdDop > 0
        ? ` · Gratis desde ${fmtMoney(commerce.freeShippingThresholdDop)}`
        : ' · Envío gratis auto: desactivado';
  commerceBar.textContent = `${shipText}${freeText} · ITBIS: ${commerce.taxRatePercent}%`;
  preview.appendChild(commerceBar);

  for (const secKey of d.sectionOrder || ['hero', 'catalog', 'atelier']) {
    if (d.sectionVisibility?.[secKey] === false) continue;
    const block = document.createElement('div');
    block.style.padding = '12px';
    block.style.background = '#ffffff';
    block.style.border = '1px solid var(--border-hairline)';
    block.style.borderRadius = '6px';

    if (secKey === 'hero') {
      const ey = document.createElement('div');
      ey.className = 'editorial-eyebrow';
      ey.textContent = d.hero?.eyebrow || '';
      const h = document.createElement('h3');
      h.style.fontFamily = preset.display;
      h.style.margin = '6px 0';
      h.style.fontSize = '22px';
      h.textContent = d.hero?.title || '';
      const p = document.createElement('p');
      p.className = 'field-help';
      p.textContent = d.hero?.description || '';
      block.append(ey, h, p);
    } else if (secKey === 'catalog') {
      const h = document.createElement('h3');
      h.style.fontFamily = preset.display;
      h.style.margin = '0 0 4px';
      h.style.fontSize = '19px';
      h.textContent = d.catalog?.title || 'Colección';
      const p = document.createElement('p');
      p.className = 'field-help';
      p.textContent = d.catalog?.description || '';
      block.append(h, p);
    } else if (secKey === 'atelier') {
      const h = document.createElement('h3');
      h.style.fontFamily = preset.display;
      h.style.margin = '0 0 4px';
      h.style.fontSize = '19px';
      h.textContent = d.atelier?.title || 'Productos';
      const p = document.createElement('p');
      p.className = 'field-help';
      p.textContent = d.atelier?.body || '';
      block.append(h, p);
    }
    preview.appendChild(block);
  }
}

function renderCmsSectionsManager() {
  const wrap = document.getElementById('cms-sections-manager');
  const d = adminState.cmsDraft;
  if (!wrap || !d) return;
  wrap.replaceChildren();

  d.sectionOrder.forEach((secKey, idx) => {
    const row = document.createElement('div');
    row.className = 'cms-section-row';

    const left = document.createElement('label');
    left.className = 'checkbox-row';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = d.sectionVisibility?.[secKey] !== false;
    chk.disabled = !can('cms:edit');
    chk.addEventListener('change', () => {
      d.sectionVisibility[secKey] = chk.checked;
      renderCmsLivePreview();
    });
    left.append(chk, document.createTextNode(SECTION_TITLES[secKey] || secKey));

    const right = document.createElement('div');
    right.style.display = 'flex';
    right.style.gap = '6px';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'btn btn-secondary btn-sm';
    upBtn.textContent = '↑';
    upBtn.disabled = idx === 0 || !can('cms:edit');
    upBtn.setAttribute('aria-label', `Subir ${SECTION_TITLES[secKey]}`);
    upBtn.addEventListener('click', () => {
      d.sectionOrder = reorderSections(d.sectionOrder, idx, -1);
      renderCmsSectionsManager();
      renderCmsLivePreview();
    });

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'btn btn-secondary btn-sm';
    downBtn.textContent = '↓';
    downBtn.disabled = idx === d.sectionOrder.length - 1 || !can('cms:edit');
    downBtn.setAttribute('aria-label', `Bajar ${SECTION_TITLES[secKey]}`);
    downBtn.addEventListener('click', () => {
      d.sectionOrder = reorderSections(d.sectionOrder, idx, 1);
      renderCmsSectionsManager();
      renderCmsLivePreview();
    });

    right.append(upBtn, downBtn);
    row.append(left, right);
    wrap.appendChild(row);
  });
}

function renderCmsVersions() {
  const list = document.getElementById('cms-versions-list');
  if (!list) return;
  list.replaceChildren();
  const activeVersion = adminState.cmsPublished?.version;

  for (const v of adminState.cmsVersions) {
    const row = document.createElement('div');
    row.className = 'version-item';

    const info = document.createElement('div');
    const title = document.createElement('strong');
    title.className = 'mono';
    title.textContent = `v${v.version}${v.version === activeVersion ? ' · ACTIVA' : ''}`;
    if (v.version === activeVersion) title.style.color = 'var(--status-success)';
    const note = document.createElement('div');
    note.style.fontSize = '13px';
    note.textContent = v.note || 'Publicación CMS';
    const meta = document.createElement('div');
    meta.className = 'field-help';
    meta.textContent = `${String(v.publishedAt || '').replace('T', ' ').slice(0, 16)} UTC · ${v.publishedBy || 'admin'}`;
    info.append(title, note, meta);

    row.appendChild(info);

    if (can('cms:rollback') && v.version !== activeVersion) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-secondary btn-sm';
      btn.textContent = 'Restaurar';
      btn.addEventListener('click', async () => {
        try {
          const res = await adminApi.rollbackCms(v.version, activeVersion);
          adminState.cmsPublished = res.config;
          adminState.cmsDraft = structuredClone(res.config);
          broadcastCatalogCmsSync('cms');
          showToast(`Tienda restaurada desde v${v.version} (nueva v${res.config.version}).`, 'success');
          await refreshAllAdminData();
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Error al restaurar versión.', 'error');
        }
      });
      row.appendChild(btn);
    }

    list.appendChild(row);
  }
}

function renderCmsEditor() {
  const d = adminState.cmsDraft;
  if (!d) return;

  const fontSel = document.getElementById('cms-font-preset');
  if (fontSel.options.length === 0) {
    for (const preset of Object.values(FONT_PRESETS)) {
      const opt = document.createElement('option');
      opt.value = preset.id;
      opt.textContent = preset.label;
      fontSel.appendChild(opt);
    }
  }

  document.getElementById('cms-hero-eyebrow').value = d.hero?.eyebrow || '';
  document.getElementById('cms-hero-cta').value = d.hero?.ctaLabel || '';
  document.getElementById('cms-hero-title').value = d.hero?.title || '';
  document.getElementById('cms-hero-description').value = d.hero?.description || '';
  document.getElementById('cms-hero-note').value = d.hero?.commercialNote || '';
  document.getElementById('cms-catalog-title').value = d.catalog?.title || '';
  document.getElementById('cms-catalog-description').value = d.catalog?.description || '';
  document.getElementById('cms-atelier-eyebrow').value = d.atelier?.eyebrow || '';
  document.getElementById('cms-atelier-cta').value = d.atelier?.ctaLabel || '';
  document.getElementById('cms-atelier-title').value = d.atelier?.title || '';
  document.getElementById('cms-atelier-body').value = d.atelier?.body || '';
  document.getElementById('cms-footer-tagline').value = d.footer?.tagline || '';
  document.getElementById('cms-footer-copyright').value = d.footer?.copyright || '';
  document.getElementById('cms-footer-business').value = d.footer?.businessInfo || '';
  document.getElementById('cms-footer-contact').value = d.footer?.contactNote || '';
  const commerce = normalizeCommerceSettings(d.commerce);
  d.commerce = commerce;
  d.currency = 'DOP';

  document.getElementById('cms-font-preset').value = d.fontPreset || 'editorial';
  document.getElementById('cms-shipping-fee').value = String(commerce.shippingFeeDop);
  document.getElementById('cms-free-shipping-threshold').value = String(
    commerce.freeShippingThresholdDop,
  );
  document.getElementById('cms-tax-rate').value = String(commerce.taxRatePercent);

  renderCmsImageBox('cms-logo-preview', d.branding?.logoUrl || BRAND_LOGO_PATH, 'Logotipo MICCI');
  renderCmsImageBox('cms-hero-preview', d.hero?.imageUrl || '', 'Sin foto de portada · Se mostrará marco editorial');
  renderCmsImageBox('cms-atelier-preview', d.atelier?.imageUrl || '', 'Sin foto de producto · Se mostrará marco editorial');

  renderCmsSectionsManager();
  renderCmsLivePreview();
  renderCmsVersions();
}

function wireCmsEditor() {
  // Sub-tabs
  document.querySelectorAll('.segmented-tab[data-cms-tab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.getAttribute('data-cms-tab');
      document.querySelectorAll('.segmented-tab[data-cms-tab]').forEach((t) => {
        const active = t === tab;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', String(active));
      });
      ['texts', 'images', 'commerce', 'layout'].forEach((k) => {
        const panel = document.getElementById(`cms-tab-${k}`);
        if (panel) panel.hidden = k !== target;
      });
    });
  });

  const bindDraft = (id, setter) => {
    document.getElementById(id)?.addEventListener('input', (e) => {
      if (!adminState.cmsDraft) return;
      setter(adminState.cmsDraft, e.target.value);
      renderCmsLivePreview();
    });
  };

  bindDraft('cms-hero-eyebrow', (d, v) => (d.hero.eyebrow = v));
  bindDraft('cms-hero-cta', (d, v) => (d.hero.ctaLabel = v));
  bindDraft('cms-hero-title', (d, v) => (d.hero.title = v));
  bindDraft('cms-hero-description', (d, v) => (d.hero.description = v));
  bindDraft('cms-hero-note', (d, v) => (d.hero.commercialNote = v));
  bindDraft('cms-catalog-title', (d, v) => (d.catalog.title = v));
  bindDraft('cms-catalog-description', (d, v) => (d.catalog.description = v));
  bindDraft('cms-atelier-eyebrow', (d, v) => (d.atelier.eyebrow = v));
  bindDraft('cms-atelier-cta', (d, v) => (d.atelier.ctaLabel = v));
  bindDraft('cms-atelier-title', (d, v) => (d.atelier.title = v));
  bindDraft('cms-atelier-body', (d, v) => (d.atelier.body = v));
  bindDraft('cms-footer-tagline', (d, v) => (d.footer.tagline = v));
  bindDraft('cms-footer-copyright', (d, v) => (d.footer.copyright = v));
  bindDraft('cms-footer-business', (d, v) => (d.footer.businessInfo = v));
  bindDraft('cms-footer-contact', (d, v) => (d.footer.contactNote = v));
  bindDraft('cms-font-preset', (d, v) => (d.fontPreset = v));
  bindDraft('cms-shipping-fee', (d, v) => {
    d.commerce = normalizeCommerceSettings(d.commerce);
    const parsed = v === '' ? 0 : Number(v);
    if (Number.isFinite(parsed) && parsed >= 0) {
      d.commerce.shippingFeeDop = parsed;
    }
  });
  bindDraft('cms-free-shipping-threshold', (d, v) => {
    d.commerce = normalizeCommerceSettings(d.commerce);
    const parsed = v === '' ? 0 : Number(v);
    if (Number.isFinite(parsed) && parsed >= 0) {
      d.commerce.freeShippingThresholdDop = parsed;
    }
  });
  bindDraft('cms-tax-rate', (d, v) => {
    d.commerce = normalizeCommerceSettings(d.commerce);
    const parsed = v === '' ? 0 : Number(v);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100) {
      d.commerce.taxRatePercent = parsed;
    }
  });

  const bindImageUpload = (inputId, previewId, setter) => {
    document.getElementById(inputId)?.addEventListener('change', async (ev) => {
      const file = ev.target.files?.[0];
      if (!file || !adminState.cmsDraft) return;
      try {
        const dataUrl = await readAndCompressImageFile(file);
        const uploaded = await adminApi.uploadImage(dataUrl);
        setter(adminState.cmsDraft, uploaded.url);
        renderCmsImageBox(previewId, uploaded.url, 'Imagen cargada');
        renderCmsLivePreview();
        showToast('Imagen lista en borrador. Publica para reflejarla en tienda.', 'success');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Error al subir imagen.', 'error');
      }
    });
  };

  bindImageUpload('cms-logo-file', 'cms-logo-preview', (d, u) => (d.branding.logoUrl = u));
  bindImageUpload('cms-hero-file', 'cms-hero-preview', (d, u) => (d.hero.imageUrl = u));
  bindImageUpload('cms-atelier-file', 'cms-atelier-preview', (d, u) => (d.atelier.imageUrl = u));

  document.getElementById('cms-clear-hero-img')?.addEventListener('click', () => {
    if (!adminState.cmsDraft) return;
    adminState.cmsDraft.hero.imageUrl = '';
    renderCmsEditor();
  });
  document.getElementById('cms-clear-atelier-img')?.addEventListener('click', () => {
    if (!adminState.cmsDraft) return;
    adminState.cmsDraft.atelier.imageUrl = '';
    renderCmsEditor();
  });

  document.getElementById('cms-discard-btn')?.addEventListener('click', () => {
    if (!adminState.cmsPublished) return;
    adminState.cmsDraft = structuredClone(adminState.cmsPublished);
    renderCmsEditor();
    showToast('Borrador restaurado a la versión publicada.');
  });

  document.getElementById('cms-publish-btn')?.addEventListener('click', async () => {
    if (!adminState.cmsDraft || !adminState.cmsPublished) return;
    const note = document.getElementById('cms-publish-note').value.trim() || 'Actualización visual CMS';
    try {
      const res = await adminApi.publishCms({
        expectedVersion: adminState.cmsPublished.version,
        note,
        config: adminState.cmsDraft,
      });
      adminState.cmsPublished = res.config;
      adminState.cmsDraft = structuredClone(res.config);
      document.getElementById('cms-publish-note').value = '';
      broadcastCatalogCmsSync('cms');
      showToast(`Versión v${res.config.version} publicada en la tienda.`, 'success');
      await refreshAllAdminData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error al publicar CMS.', 'error');
    }
  });
}

// -----------------------------------------------------------------------------
// Vista 5 y 6: Auditoría, Sesiones, Usuarios e Integraciones
// -----------------------------------------------------------------------------

function renderAuditPanel() {
  const tbody = document.getElementById('audit-tbody');
  if (!tbody) return;
  tbody.replaceChildren();
  for (const log of adminState.auditLogs) {
    const tr = document.createElement('tr');
    const cells = [
      { text: String(log.timestamp || '').replace('T', ' ').slice(0, 19), cls: 'mono' },
      { text: `${log.actorEmail} (${log.actorRole})` },
      { text: log.action, cls: 'mono' },
      { text: log.resource },
      {
        text: log.outcome,
        cls:
          log.outcome === 'success'
            ? 'status-text status-text--success'
            : 'status-text status-text--danger',
      },
      { text: String(log.requestId || '').slice(0, 8), cls: 'mono' },
    ];
    for (const c of cells) {
      const td = document.createElement('td');
      if (c.cls) td.className = c.cls;
      td.textContent = c.text;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
}

function renderSecurityPanel() {
  // Integraciones reales
  const intGrid = document.getElementById('integrations-status-grid');
  if (intGrid && adminState.integrations) {
    intGrid.replaceChildren();
    const ints = adminState.integrations;
    const cards = [
      {
        label: 'Base de Datos (MongoDB)',
        val: ints.database?.engine === 'mongodb' ? 'MongoDB Activo' : 'Fallback Desarrollo',
        note: ints.database?.durable ? 'Fuente durable configurada' : 'Configura MONGO_URI para producción',
      },
      {
        label: 'Almacenamiento de Imágenes',
        val: ints.uploads?.driver === 'mongodb_media' ? 'MongoDB Media' : 'Local Desarrollo',
        note:
          ints.uploads?.driver === 'mongodb_media'
            ? 'Imágenes persistentes en MongoDB (media_assets)'
            : 'Respaldo local en .data/uploads (configura MONGO_URI para producción)',
      },
      {
        label: 'Pasarela de Tarjetas',
        val: ints.paymentsCard?.configured ? 'Activa' : 'Pendiente',
        note: ints.paymentsCard?.configured ? ints.paymentsCard.provider : 'Sin credenciales; solo métodos manuales activos',
      },
      {
        label: 'Correo Transaccional',
        val:
          ints.email?.mode === 'gmail_smtp'
            ? 'Gmail SMTP Activo'
            : ints.email?.configured
              ? 'SMTP Activo'
              : 'Modo prueba local',
        note:
          ints.email?.mode === 'gmail_smtp'
            ? 'Envío real vía Gmail (smtp.gmail.com · puerto 587)'
            : ints.email?.configured
              ? 'Envío real de códigos OTP por SMTP'
              : 'Configura GMAIL_USER y GMAIL_APP_PASSWORD en Secrets',
      },
    ];
    for (const c of cards) {
      const card = document.createElement('article');
      card.className = 'kpi-card';
      const lbl = document.createElement('span');
      lbl.className = 'kpi-label';
      lbl.textContent = c.label;
      const val = document.createElement('strong');
      val.className = 'kpi-value';
      val.style.fontSize = '18px';
      val.textContent = c.val;
      const note = document.createElement('span');
      note.className = 'kpi-note';
      note.textContent = c.note;
      card.append(lbl, val, note);
      intGrid.appendChild(card);
    }
  }

  // Usuarios (solo super_admin)
  if (can('users:manage')) {
    const utbody = document.getElementById('users-tbody');
    utbody.replaceChildren();
    for (const u of adminState.users) {
      const tr = document.createElement('tr');
      const tdUser = document.createElement('td');
      tdUser.textContent = `${u.name} (${u.email})`;
      const tdRole = document.createElement('td');
      tdRole.className = 'mono';
      tdRole.textContent = u.role;
      const tdVerify = document.createElement('td');
      tdVerify.textContent =
        u.status === 'pending_verification' ? 'Código pendiente' : 'Correo verificado';
      const tdStatus = document.createElement('td');
      tdStatus.textContent =
        u.status === 'pending_verification'
          ? 'Pendiente de activación'
          : u.status === 'active'
            ? 'Activo'
            : 'Desactivado';

      const tdAct = document.createElement('td');
      if (u.id === adminState.user?.id) {
        tdAct.textContent = 'Cuenta actual';
        tdAct.className = 'field-help';
      } else if (u.status === 'pending_verification') {
        tdAct.textContent = 'Requiere código al correo';
        tdAct.className = 'field-help';
      } else {
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'btn btn-secondary btn-sm';
        toggleBtn.textContent = u.status === 'active' ? 'Desactivar' : 'Activar';
        toggleBtn.addEventListener('click', async () => {
          try {
            await adminApi.updateUser(u.id, {
              status: u.status === 'active' ? 'disabled' : 'active',
            });
            showToast('Estado de usuario actualizado y sesiones sincronizadas.', 'success');
            await refreshAllAdminData();
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Error al actualizar usuario.', 'error');
          }
        });
        tdAct.appendChild(toggleBtn);
      }

      tr.append(tdUser, tdRole, tdVerify, tdStatus, tdAct);
      utbody.appendChild(tr);
    }
  }

  // Sesiones
  const stbody = document.getElementById('sessions-tbody');
  stbody.replaceChildren();
  for (const s of adminState.sessions) {
    const tr = document.createElement('tr');
    const tdId = document.createElement('td');
    tdId.className = 'mono';
    tdId.textContent = `${s.id}${s.isCurrent ? ' (actual)' : ''}`;
    const tdRole = document.createElement('td');
    tdRole.className = 'mono';
    tdRole.textContent = s.role;
    const tdVerify = document.createElement('td');
    tdVerify.textContent = s.emailVerified ? 'Sesión verificada' : 'Pendiente';
    const tdDates = document.createElement('td');
    tdDates.className = 'mono field-help';
    tdDates.textContent = `${String(s.createdAt).slice(0, 16)} → ${String(s.expiresAt).slice(0, 16)}`;
    const tdStatus = document.createElement('td');
    tdStatus.textContent = s.revokedAt ? 'Revocada' : 'Activa';
    const tdAction = document.createElement('td');
    if (!s.revokedAt) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-danger btn-sm';
      btn.textContent = 'Revocar';
      btn.addEventListener('click', async () => {
        try {
          await adminApi.revokeSession(s.id);
          showToast('Sesión revocada.', 'success');
          if (s.isCurrent) {
            showAuthView('view-login');
          } else {
            await refreshAllAdminData();
          }
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Error al revocar.', 'error');
        }
      });
      tdAction.appendChild(btn);
    }
    tr.append(tdId, tdRole, tdVerify, tdDates, tdStatus, tdAction);
    stbody.appendChild(tr);
  }
}

function resetPasswordChangeBox() {
  adminState.passwordChangeOtp.challengeId = '';
  clearCooldownTimer('passwordChangeOtp', 'change-resend-btn');
  const box = document.getElementById('password-change-confirm-box');
  if (box) box.hidden = true;
  renderDevOtpBox('change-dev-notice', 'change-dev-notice-text', 'change-dev-code', null);
  const codeEl = document.getElementById('change-otp-code');
  const newPassEl = document.getElementById('change-new-password');
  const curPassEl = document.getElementById('change-current-password');
  if (codeEl) codeEl.value = '';
  if (newPassEl) newPassEl.value = '';
  if (curPassEl) curPassEl.value = '';
}

function resetNewUserOtpBox() {
  adminState.newUserOtp.challengeId = '';
  clearCooldownTimer('newUserOtp', 'new-user-otp-resend');
  const box = document.getElementById('new-user-otp-box');
  if (box) box.hidden = true;
  renderDevOtpBox('new-user-dev-notice', 'new-user-dev-notice-text', 'new-user-dev-code', null);
  const codeEl = document.getElementById('new-user-otp-code');
  if (codeEl) codeEl.value = '';
}

function wireSecurityControls() {
  // Cambiar contraseña dentro del panel (CON código OTP de 6 dígitos al correo)
  document.getElementById('password-change-request-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const currentPassword = document.getElementById('change-current-password').value;
      const res = await adminApi.requestPasswordChange(currentPassword);
      adminState.passwordChangeOtp.challengeId = res.challengeId || '';
      document.getElementById('change-masked-email').textContent = res.maskedEmail || 'tu correo';
      renderDevOtpBox('change-dev-notice', 'change-dev-notice-text', 'change-dev-code', res.devOtpPreview);
      document.getElementById('password-change-confirm-box').hidden = false;
      startCooldownTimer('passwordChangeOtp', 'change-resend-btn', res.resendCooldownSeconds || 60);
      showToast('Código de 6 dígitos enviado a tu correo.', 'success');
      document.getElementById('change-otp-code')?.focus();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'No fue posible enviar el código.', 'error');
    }
  });

  document.getElementById('change-resend-btn')?.addEventListener('click', async () => {
    if (!adminState.passwordChangeOtp.challengeId) return;
    try {
      const res = await adminApi.resendPasswordChangeOtp(adminState.passwordChangeOtp.challengeId);
      renderDevOtpBox('change-dev-notice', 'change-dev-notice-text', 'change-dev-code', res.devOtpPreview);
      startCooldownTimer('passwordChangeOtp', 'change-resend-btn', res.resendCooldownSeconds || 60);
      showToast('Se envió un nuevo código de 6 dígitos a tu correo.', 'success');
    } catch (err) {
      if (err?.data?.retryAfterSeconds) {
        startCooldownTimer('passwordChangeOtp', 'change-resend-btn', err.data.retryAfterSeconds);
      }
      showToast(err instanceof Error ? err.message : 'No fue posible reenviar el código.', 'error');
    }
  });

  document.getElementById('change-cancel-btn')?.addEventListener('click', resetPasswordChangeBox);

  document.getElementById('password-change-confirm-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const res = await adminApi.confirmPasswordChange({
        challengeId: adminState.passwordChangeOtp.challengeId,
        code: document.getElementById('change-otp-code').value.replace(/\s+/g, ''),
        newPassword: document.getElementById('change-new-password').value,
      });
      resetPasswordChangeBox();
      showToast(res.message || 'Contraseña actualizada correctamente.', 'success');
      await refreshAllAdminData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'No fue posible cambiar la contraseña.', 'error');
    }
  });

  // Creación de usuario RBAC (CON código OTP de 6 dígitos obligatorio al correo)
  document.getElementById('create-user-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const res = await adminApi.createUser({
        name: document.getElementById('new-user-name').value.trim(),
        email: document.getElementById('new-user-email').value.trim(),
        password: document.getElementById('new-user-password').value,
        role: document.getElementById('new-user-role').value,
      });
      adminState.newUserOtp.challengeId = res.challengeId || '';
      document.getElementById('new-user-otp-email').textContent = res.maskedEmail || 'el correo del usuario';
      renderDevOtpBox('new-user-dev-notice', 'new-user-dev-notice-text', 'new-user-dev-code', res.devOtpPreview);
      document.getElementById('new-user-otp-code').value = '';
      document.getElementById('new-user-otp-box').hidden = false;
      startCooldownTimer('newUserOtp', 'new-user-otp-resend', res.resendCooldownSeconds || 60);
      showToast('Código de 6 dígitos enviado al correo del nuevo usuario para activar la cuenta.', 'success');
      await refreshAllAdminData();
      document.getElementById('new-user-otp-code')?.focus();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Error al crear usuario.', 'error');
    }
  });

  document.getElementById('new-user-otp-resend')?.addEventListener('click', async () => {
    if (!adminState.newUserOtp.challengeId) return;
    try {
      const res = await adminApi.resendNewUserOtp(adminState.newUserOtp.challengeId);
      renderDevOtpBox('new-user-dev-notice', 'new-user-dev-notice-text', 'new-user-dev-code', res.devOtpPreview);
      startCooldownTimer('newUserOtp', 'new-user-otp-resend', res.resendCooldownSeconds || 60);
      showToast('Se reenvió el código de activación al correo del usuario.', 'success');
    } catch (err) {
      if (err?.data?.retryAfterSeconds) {
        startCooldownTimer('newUserOtp', 'new-user-otp-resend', err.data.retryAfterSeconds);
      }
      showToast(err instanceof Error ? err.message : 'No fue posible reenviar el código.', 'error');
    }
  });

  document.getElementById('new-user-otp-cancel')?.addEventListener('click', resetNewUserOtpBox);

  document.getElementById('new-user-otp-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await adminApi.verifyNewUserOtp({
        challengeId: adminState.newUserOtp.challengeId,
        code: document.getElementById('new-user-otp-code').value.replace(/\s+/g, ''),
      });
      document.getElementById('new-user-name').value = '';
      document.getElementById('new-user-email').value = '';
      document.getElementById('new-user-password').value = '';
      resetNewUserOtpBox();
      showToast('Usuario verificado y activado correctamente.', 'success');
      await refreshAllAdminData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Código de activación inválido.', 'error');
    }
  });
}

// -----------------------------------------------------------------------------
// Inicialización General del Panel
// -----------------------------------------------------------------------------

function wireShellControls() {
  document.querySelectorAll('.sidebar-btn[data-panel]').forEach((btn) => {
    btn.addEventListener('click', () => switchPanel(btn.getAttribute('data-panel')));
  });
  document.getElementById('open-sidebar-btn')?.addEventListener('click', () => {
    document.getElementById('admin-sidebar').classList.add('is-open');
    document.getElementById('sidebar-backdrop').classList.add('is-open');
  });
  document.getElementById('close-sidebar-btn')?.addEventListener('click', closeMobileSidebar);
  document.getElementById('sidebar-backdrop')?.addEventListener('click', closeMobileSidebar);
  document.getElementById('refresh-admin-btn')?.addEventListener('click', async () => {
    await refreshAllAdminData();
    showToast('Datos actualizados.');
  });
  document.getElementById('overview-days-select')?.addEventListener('change', async (e) => {
    adminState.overviewDays = Number(e.target.value) || 7;
    await refreshAllAdminData();
  });
}

wireAuthForms();
wireShellControls();
wireProductForm();
wireOrdersControls();
wireCmsEditor();
wireSecurityControls();
checkInitialAuthState();
