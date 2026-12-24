// =============================================================================
// js/app.js — Controlador de la Tienda Pública MICCI The Shop Empire
// Renderizado DOM seguro, CMS en vivo, filtros dinámicos, JSON-LD y privacidad.
// =============================================================================

import {
  BRAND_LOGO_PATH,
  DEFAULT_CMS_CONFIG,
  FONT_PRESETS,
  MAX_CUSTOMIZATION_LENGTH,
  filterProducts,
  formatCurrency,
  getCategories,
  getLegalSections,
  normalizeCommerceSettings,
  normalizeCustomization,
} from './core.js';
import {
  fetchStoreBootstrap,
  loadCookiePreference,
  onCrossTabSync,
  saveCookiePreference,
} from './data.js';
import { createCartController } from './cart.js';
import { createAccountController } from './account.js';

const state = {
  products: [],
  cms: DEFAULT_CMS_CONFIG,
  integrations: { paymentMethods: [] },
  activeCategory: 'Todas',
  customizableOnly: false,
  searchQuery: '',
};

const toastRegion = document.getElementById('toast-region');

function showToast(message, variant = 'default') {
  if (!toastRegion) return;
  const toast = document.createElement('div');
  toast.className = `toast-item${variant === 'error' ? ' toast-item--error' : variant === 'success' ? ' toast-item--success' : ''}`;
  toast.textContent = message;
  toastRegion.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 3600);
}

let cartController = null;

const accountController = createAccountController({
  overlayEl: document.getElementById('account-modal-overlay'),
  titleEl: document.getElementById('account-modal-title'),
  eyebrowEl: document.getElementById('account-modal-eyebrow'),
  alertEl: document.getElementById('account-modal-alert'),
  bodyEl: document.getElementById('account-modal-body'),
  closeBtnEl: document.getElementById('close-account-modal-btn'),
  headerBtnEl: document.getElementById('open-account-btn'),
  headerLabelEl: document.getElementById('header-account-label'),
  mobileBtnEl: document.getElementById('mobile-account-btn'),
  closeMobileMenu: () => {
    const menuBtn = document.getElementById('mobile-menu-btn');
    const mobilePanel = document.getElementById('mobile-nav-panel');
    if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
    if (mobilePanel) mobilePanel.hidden = true;
  },
  onToast: showToast,
  onAuthChange: () => {
    cartController?.refreshView();
  },
});

cartController = createCartController({
  drawerEl: document.getElementById('cart-drawer'),
  backdropEl: document.getElementById('cart-backdrop'),
  bodyEl: document.getElementById('cart-drawer-body'),
  openBtnEl: document.getElementById('open-cart-btn'),
  closeBtnEl: document.getElementById('close-cart-btn'),
  bagCountEl: document.getElementById('header-bag-count'),
  getCommerce: () => normalizeCommerceSettings(state.cms?.commerce),
  getPaymentMethods: () => state.integrations?.paymentMethods || [],
  getCurrentUser: () => accountController.getUser(),
  onOrderCreated: () => accountController.refreshOrdersIfSignedIn(),
  onToast: showToast,
});

// -----------------------------------------------------------------------------
// Aplicación en Vivo de Configuración CMS (Tipografía, Textos, Imágenes y Orden)
// -----------------------------------------------------------------------------

function renderMediaOrPlaceholder(container, imageUrl, altText, opts = {}) {
  if (!container) return;
  container.replaceChildren();

  if (imageUrl) {
    const img = document.createElement('img');
    img.src = imageUrl;
    img.alt = altText;
    img.loading = opts.eager ? 'eager' : 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      renderMediaOrPlaceholder(container, '', altText, opts);
    });
    container.appendChild(img);
    return;
  }

  const wrap = document.createElement('div');
  wrap.className = `editorial-placeholder${opts.dark ? ' editorial-placeholder--dark' : ''}`;

  const top = document.createElement('div');
  top.className = 'placeholder-top';
  const topLeft = document.createElement('span');
  topLeft.textContent = opts.topLeft || 'MICCI';
  const topRight = document.createElement('span');
  topRight.textContent = opts.topRight || '4:3';
  top.append(topLeft, topRight);

  const center = document.createElement('div');
  center.className = 'placeholder-center';
  const mono = document.createElement('p');
  mono.className = 'placeholder-monogram';
  mono.textContent = opts.monogram || 'MICCI';
  const sub = document.createElement('p');
  sub.className = 'placeholder-subtitle';
  sub.textContent = opts.subtitle || 'Fotografía oficial MICCI pendiente';
  center.append(mono, sub);

  const footer = document.createElement('div');
  footer.className = 'placeholder-footer';
  const fLeft = document.createElement('span');
  fLeft.textContent = opts.footerLeft || 'Proporción 4:3 preparada';
  const fRight = document.createElement('span');
  fRight.textContent = opts.footerRight || 'Editable en CMS';
  footer.append(fLeft, fRight);

  wrap.append(top, center, footer);
  container.appendChild(wrap);
}

function applyCmsConfig(cms) {
  const safeCms = cms || DEFAULT_CMS_CONFIG;
  state.cms = safeCms;

  // Tipografía dinámica
  const preset = FONT_PRESETS[safeCms.fontPreset] || FONT_PRESETS.editorial;
  document.documentElement.style.setProperty('--font-display', preset.display);
  document.documentElement.style.setProperty('--font-body', preset.body);

  // Logotipo
  const logoSrc = safeCms.branding?.logoUrl || BRAND_LOGO_PATH;
  const headerLogo = document.getElementById('brand-logo-img');
  const footerLogo = document.getElementById('footer-logo-img');
  if (headerLogo) headerLogo.src = logoSrc;
  if (footerLogo) footerLogo.src = logoSrc;

  // Textos Hero
  const setText = (id, text) => {
    const node = document.getElementById(id);
    if (node && typeof text === 'string') node.textContent = text;
  };

  setText('hero-eyebrow', safeCms.hero?.eyebrow);
  setText('hero-title', safeCms.hero?.title);
  setText('hero-description', safeCms.hero?.description);
  setText('hero-commercial-note', safeCms.hero?.commercialNote);
  setText('hero-cta', safeCms.hero?.ctaLabel || 'Explorar Colección');

  renderMediaOrPlaceholder(
    document.getElementById('hero-media-frame'),
    safeCms.hero?.imageUrl || '',
    'Campaña principal MICCI The Shop Empire',
    {
      dark: true,
      eager: true,
      topLeft: 'MICCI PRODUCTOS',
      topRight: 'PORTADA 4:3',
      monogram: 'MICCI',
      subtitle: 'Espacio reservado para fotografía oficial de campaña',
      footerLeft: 'Carga disponible desde el Panel CMS',
      footerRight: 'Proporción 1600×1200 px',
    },
  );

  // Catálogo
  setText('catalog-title', safeCms.catalog?.title);
  setText('catalog-description', safeCms.catalog?.description);

  // Atelier
  setText('atelier-eyebrow', safeCms.atelier?.eyebrow);
  setText('atelier-title', safeCms.atelier?.title);
  setText('atelier-body', safeCms.atelier?.body);
  setText('atelier-cta-btn', safeCms.atelier?.ctaLabel || 'Personalizar Ahora');

  const highlightsEl = document.getElementById('atelier-highlights');
  if (highlightsEl && Array.isArray(safeCms.atelier?.highlights)) {
    highlightsEl.replaceChildren();
    for (const text of safeCms.atelier.highlights) {
      const li = document.createElement('li');
      li.textContent = text;
      highlightsEl.appendChild(li);
    }
  }

  renderMediaOrPlaceholder(
    document.getElementById('atelier-media-frame'),
    safeCms.atelier?.imageUrl || '',
    'Personalización de productos MICCI',
    {
      topLeft: 'PRODUCTO · GRABADO',
      topRight: '4:3 STUDIO',
      monogram: 'M · C',
      subtitle: 'Espacio reservado para fotografía oficial del producto',
      footerLeft: 'Grabado térmico y láser',
      footerRight: 'Editable desde el Panel CMS',
    },
  );

  // Footer
  setText('footer-tagline', safeCms.footer?.tagline);
  setText('footer-copyright', safeCms.footer?.copyright);
  setText('footer-business-info', safeCms.footer?.businessInfo);
  setText('footer-contact-note', safeCms.footer?.contactNote);
  setText('footer-currency-label', 'DOP (RD$)');

  // Orden y visibilidad de secciones
  const mainEl = document.getElementById('main-content');
  if (mainEl) {
    const order = Array.isArray(safeCms.sectionOrder)
      ? safeCms.sectionOrder
      : ['hero', 'catalog', 'atelier'];
    const visibility = safeCms.sectionVisibility || { hero: true, catalog: true, atelier: true };
    const sectionMap = {
      hero: document.getElementById('section-hero'),
      catalog: document.getElementById('section-catalog'),
      atelier: document.getElementById('section-atelier'),
    };
    for (const key of order) {
      const sec = sectionMap[key];
      if (!sec) continue;
      sec.hidden = visibility[key] === false;
      mainEl.appendChild(sec);
    }
  }

  cartController.refreshView();
  accountController.refreshCurrencyView();
}

// -----------------------------------------------------------------------------
// SEO: Datos Estructurados Reales JSON-LD (sin valoraciones ficticias)
// -----------------------------------------------------------------------------

function updateStructuredData(products) {
  const scriptEl = document.getElementById('micci-jsonld');
  if (!scriptEl) return;
  const payload = {
    '@context': 'https://schema.org',
    '@type': 'Store',
    name: state.cms?.branding?.storeName || 'MICCI The Shop Empire',
    description: state.cms?.hero?.description || 'Accesorios de viaje de lujo y personalización.',
    url: window.location.origin + window.location.pathname,
    hasOfferCatalog: {
      '@type': 'OfferCatalog',
      name: 'Colección MICCI',
      itemListElement: products.map((p, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        item: {
          '@type': 'Product',
          sku: p.id,
          name: p.name,
          category: p.category,
          description: p.description,
          brand: { '@type': 'Brand', name: 'MICCI The Shop Empire' },
          offers: {
            '@type': 'Offer',
            priceCurrency: 'DOP',
            price: String(Number(p.price).toFixed(2)),
            availability: 'https://schema.org/InStock',
          },
        },
      })),
    },
  };
  scriptEl.textContent = JSON.stringify(payload);
}

// -----------------------------------------------------------------------------
// Catálogo Dinámico y Filtros
// -----------------------------------------------------------------------------

function renderCategoryFilters() {
  const container = document.getElementById('category-filters');
  if (!container) return;
  container.replaceChildren();

  const categories = getCategories(state.products);
  for (const cat of categories) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `filter-btn${state.activeCategory === cat && !state.customizableOnly ? ' is-active' : ''}`;
    btn.textContent = cat;
    btn.setAttribute('aria-pressed', String(state.activeCategory === cat && !state.customizableOnly));
    btn.addEventListener('click', () => {
      state.activeCategory = cat;
      state.customizableOnly = false;
      renderCategoryFilters();
      renderCatalogGrid();
    });
    container.appendChild(btn);
  }
}

function renderCatalogGrid() {
  const grid = document.getElementById('catalog-grid');
  const countEl = document.getElementById('catalog-count');
  if (!grid) return;
  grid.replaceChildren();

  const filtered = filterProducts(state.products, {
    category: state.activeCategory,
    customizableOnly: state.customizableOnly,
    query: state.searchQuery,
  });

  if (countEl) {
    countEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'pieza' : 'piezas'}`;
  }

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.style.gridColumn = '1 / -1';
    const h3 = document.createElement('h3');
    h3.textContent = 'Sin coincidencias en la colección';
    const p = document.createElement('p');
    p.textContent = 'Prueba con otra categoría o limpia el término de búsqueda.';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btn btn-secondary';
    resetBtn.textContent = 'Ver toda la colección';
    resetBtn.addEventListener('click', () => {
      state.activeCategory = 'Todas';
      state.customizableOnly = false;
      state.searchQuery = '';
      const searchInput = document.getElementById('catalog-search');
      if (searchInput) searchInput.value = '';
      renderCategoryFilters();
      renderCatalogGrid();
    });
    empty.append(h3, p, resetBtn);
    grid.appendChild(empty);
    return;
  }

  for (const product of filtered) {
    let selectedQty = 1;
    let customText = '';

    const card = document.createElement('article');
    card.className = 'product-card';

    const media = document.createElement('div');
    media.className = 'product-media';
    renderMediaOrPlaceholder(media, product.image || '', product.name, {
      topLeft: product.placeholderCode || 'MICCI',
      topRight: '4:3',
      monogram: product.placeholderCode || 'MICCI',
      subtitle: product.name,
      footerLeft: 'Fotografía oficial pendiente',
      footerRight: product.category,
    });

    const body = document.createElement('div');
    body.className = 'product-body';

    // Metadatos limpios sin pills (Zero-Pill discipline)
    const metaLine = document.createElement('div');
    metaLine.className = 'product-meta-line';
    const catSpan = document.createElement('span');
    catSpan.textContent = product.category;
    metaLine.appendChild(catSpan);
    if (product.badge) {
      const sep = document.createElement('span');
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '·';
      const badgeSpan = document.createElement('span');
      badgeSpan.className = 'product-meta-accent';
      badgeSpan.textContent = product.badge;
      metaLine.append(sep, badgeSpan);
    }
    const sep2 = document.createElement('span');
    sep2.setAttribute('aria-hidden', 'true');
    sep2.textContent = '·';
    const customFlag = document.createElement('span');
    customFlag.textContent = product.customizable ? 'Personalizable' : 'Pieza estándar';
    metaLine.append(sep2, customFlag);

    const titleRow = document.createElement('div');
    titleRow.className = 'product-title-row';
    const title = document.createElement('h3');
    title.className = 'product-name';
    title.textContent = product.name;
    const price = document.createElement('span');
    price.className = 'product-price tabular';
    price.textContent = formatCurrency(product.price);
    titleRow.append(title, price);

    const desc = document.createElement('p');
    desc.className = 'product-desc';
    desc.textContent = product.description || '';

    body.append(metaLine, titleRow, desc);

    // Campo de personalización (hasta 24 caracteres)
    let customInput = null;
    if (product.customizable) {
      const customGroup = document.createElement('div');
      customGroup.className = 'product-custom-group';
      const inputId = `custom-${product.id}`;

      const labelRow = document.createElement('div');
      labelRow.className = 'product-custom-label';
      const label = document.createElement('label');
      label.setAttribute('for', inputId);
      label.textContent = 'Iniciales o grabado (opcional)';
      const counter = document.createElement('span');
      counter.className = 'product-custom-counter';
      counter.textContent = `0/${MAX_CUSTOMIZATION_LENGTH}`;
      labelRow.append(label, counter);

      customInput = document.createElement('input');
      customInput.id = inputId;
      customInput.type = 'text';
      customInput.className = 'product-custom-input';
      customInput.maxLength = MAX_CUSTOMIZATION_LENGTH;
      customInput.placeholder = 'Ej. M.C.R.';
      customInput.addEventListener('input', () => {
        customText = normalizeCustomization(customInput.value);
        counter.textContent = `${customInput.value.length}/${MAX_CUSTOMIZATION_LENGTH}`;
      });

      customGroup.append(labelRow, customInput);
      body.appendChild(customGroup);
    }

    // Selector de cantidad + botón Añadir al carrito
    const controls = document.createElement('div');
    controls.className = 'product-controls-row';

    const stepper = document.createElement('div');
    stepper.className = 'qty-stepper';
    stepper.setAttribute('role', 'group');
    stepper.setAttribute('aria-label', `Cantidad para ${product.name}`);

    const qtyDisplay = document.createElement('span');
    qtyDisplay.className = 'qty-value tabular';
    qtyDisplay.textContent = '1';

    const decBtn = document.createElement('button');
    decBtn.type = 'button';
    decBtn.className = 'qty-btn';
    decBtn.setAttribute('aria-label', `Disminuir cantidad de ${product.name}`);
    decBtn.textContent = '−';
    decBtn.addEventListener('click', () => {
      selectedQty = Math.max(1, selectedQty - 1);
      qtyDisplay.textContent = String(selectedQty);
    });

    const incBtn = document.createElement('button');
    incBtn.type = 'button';
    incBtn.className = 'qty-btn';
    incBtn.setAttribute('aria-label', `Aumentar cantidad de ${product.name}`);
    incBtn.textContent = '+';
    incBtn.addEventListener('click', () => {
      selectedQty = Math.min(99, selectedQty + 1);
      qtyDisplay.textContent = String(selectedQty);
    });

    stepper.append(decBtn, qtyDisplay, incBtn);

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-primary add-to-cart-btn';
    addBtn.textContent = 'Añadir al carrito';
    addBtn.addEventListener('click', () => {
      const engraving = customInput ? normalizeCustomization(customInput.value) : customText;
      cartController.addItem(product, selectedQty, engraving);
      addBtn.textContent = 'Añadido ✓';
      addBtn.classList.add('is-added');
      showToast(`${product.name} añadido a tu bolsa.`, 'success');
      setTimeout(() => {
        addBtn.textContent = 'Añadir al carrito';
        addBtn.classList.remove('is-added');
      }, 1300);
    });

    controls.append(stepper, addBtn);
    body.appendChild(controls);

    card.append(media, body);
    grid.appendChild(card);
  }
}

// -----------------------------------------------------------------------------
// Modales Legales, Preferencias de Cookies y Menú Móvil
// -----------------------------------------------------------------------------

function setupNavigationAndModals() {
  const menuBtn = document.getElementById('mobile-menu-btn');
  const mobilePanel = document.getElementById('mobile-nav-panel');
  if (menuBtn && mobilePanel) {
    menuBtn.addEventListener('click', () => {
      const expanded = menuBtn.getAttribute('aria-expanded') === 'true';
      menuBtn.setAttribute('aria-expanded', String(!expanded));
      mobilePanel.hidden = expanded;
    });
    mobilePanel.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => {
        menuBtn.setAttribute('aria-expanded', 'false');
        mobilePanel.hidden = true;
      });
    });
  }

  // Botón Atelier: filtra productos personalizables y lleva al catálogo
  const atelierCta = document.getElementById('atelier-cta-btn');
  atelierCta?.addEventListener('click', () => {
    const categories = getCategories(state.products);
    if (categories.includes('Personalizados')) {
      state.activeCategory = 'Personalizados';
      state.customizableOnly = false;
    } else {
      state.activeCategory = 'Todas';
      state.customizableOnly = true;
    }
    renderCategoryFilters();
    renderCatalogGrid();
    document.getElementById('section-catalog')?.scrollIntoView({ behavior: 'smooth' });
  });

  // Búsqueda con debounce ligero
  const searchInput = document.getElementById('catalog-search');
  let searchTimer = null;
  searchInput?.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.searchQuery = searchInput.value;
      renderCatalogGrid();
    }, 140);
  });

  // Modal Legal
  const overlay = document.getElementById('legal-modal-overlay');
  const modalTitle = document.getElementById('legal-modal-title');
  const modalBody = document.getElementById('legal-modal-body');
  const closeModalBtn = document.getElementById('close-legal-modal-btn');

  function openLegalModal(key) {
    const sections = getLegalSections(state.cms?.commerce);
    const info = sections[key];
    if (!info || !overlay || !modalTitle || !modalBody) return;
    modalTitle.textContent = info.title;
    modalBody.replaceChildren();
    for (const para of info.paragraphs) {
      const p = document.createElement('p');
      p.style.margin = '0 0 12px';
      p.style.fontSize = '14px';
      p.style.color = 'var(--ink-secondary)';
      p.textContent = para;
      modalBody.appendChild(p);
    }
    overlay.hidden = false;
    closeModalBtn?.focus();
  }

  function openCookiePreferencesModal() {
    if (!overlay || !modalTitle || !modalBody) return;
    const current = loadCookiePreference() || { essential: true, analytics: false };
    modalTitle.textContent = 'Preferencias de Cookies y Privacidad';
    modalBody.replaceChildren();

    const p = document.createElement('p');
    p.className = 'field-help';
    p.style.marginBottom = '14px';
    p.textContent =
      'Las cookies y almacenamiento esenciales mantienen tu bolsa de compras y la seguridad de sesión. Actualmente no hay rastreadores de analítica activos.';

    const essentialRow = document.createElement('label');
    essentialRow.className = 'checkbox-row';
    const essCheck = document.createElement('input');
    essCheck.type = 'checkbox';
    essCheck.checked = true;
    essCheck.disabled = true;
    essentialRow.append(essCheck, document.createTextNode('Almacenamiento técnico esencial (siempre activo)'));

    const optRow = document.createElement('label');
    optRow.className = 'checkbox-row';
    const optCheck = document.createElement('input');
    optCheck.type = 'checkbox';
    optCheck.checked = Boolean(current.analytics);
    optRow.append(
      optCheck,
      document.createTextNode('Cookies opcionales de analítica (inactivas hasta configurar proveedor)'),
    );

    const actions = document.createElement('div');
    actions.style.display = 'flex';
    actions.style.gap = '10px';
    actions.style.marginTop = '16px';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn btn-primary btn-sm';
    saveBtn.textContent = 'Guardar preferencias';
    saveBtn.addEventListener('click', () => {
      saveCookiePreference({ analytics: optCheck.checked });
      overlay.hidden = true;
      const bar = document.getElementById('cookie-bar');
      if (bar) bar.hidden = true;
      showToast('Preferencias de privacidad guardadas.', 'success');
    });

    const withdrawBtn = document.createElement('button');
    withdrawBtn.type = 'button';
    withdrawBtn.className = 'btn btn-secondary btn-sm';
    withdrawBtn.textContent = 'Retirar consentimiento opcional';
    withdrawBtn.addEventListener('click', () => {
      saveCookiePreference({ analytics: false });
      overlay.hidden = true;
      const bar = document.getElementById('cookie-bar');
      if (bar) bar.hidden = true;
      showToast('Solo se mantienen preferencias técnicas esenciales.');
    });

    actions.append(saveBtn, withdrawBtn);
    modalBody.append(p, essentialRow, optRow, actions);
    overlay.hidden = false;
    closeModalBtn?.focus();
  }

  document.querySelectorAll('[data-legal]').forEach((btn) => {
    btn.addEventListener('click', () => openLegalModal(btn.getAttribute('data-legal')));
  });

  document.getElementById('open-cookie-prefs-btn')?.addEventListener('click', openCookiePreferencesModal);
  document.getElementById('cookie-customize-btn')?.addEventListener('click', openCookiePreferencesModal);

  closeModalBtn?.addEventListener('click', () => {
    if (overlay) overlay.hidden = true;
  });
  overlay?.addEventListener('click', (ev) => {
    if (ev.target === overlay) overlay.hidden = true;
  });
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && overlay && !overlay.hidden) {
      overlay.hidden = true;
    }
  });

  // Barra de cookies: solo aparece si el usuario no eligió aún, sin bloquear navegación
  const cookieBar = document.getElementById('cookie-bar');
  if (cookieBar && !loadCookiePreference()) {
    document.getElementById('cookie-accept-essential')?.addEventListener('click', () => {
      saveCookiePreference({ analytics: false });
      cookieBar.hidden = true;
    });
    document.getElementById('cookie-reject-optional')?.addEventListener('click', () => {
      saveCookiePreference({ analytics: false });
      cookieBar.hidden = true;
    });
    // Mostrar tras breve permanencia sin interrumpir el primer pintado
    setTimeout(() => {
      if (!loadCookiePreference()) cookieBar.hidden = false;
    }, 12000);
  }
}

// -----------------------------------------------------------------------------
// Carga Inicial y Sincronización en Vivo entre Pestañas
// -----------------------------------------------------------------------------

async function loadStoreData() {
  const { products, cms, integrations, serverOnline } = await fetchStoreBootstrap();
  state.products = products;
  state.integrations = integrations;

  const offlineBanner = document.getElementById('offline-banner');
  if (offlineBanner) offlineBanner.hidden = serverOnline;

  cartController.syncCatalogPrices(products);
  applyCmsConfig(cms);
  renderCategoryFilters();
  renderCatalogGrid();
  updateStructuredData(products);
}

setupNavigationAndModals();
loadStoreData();
accountController.init();

onCrossTabSync(() => {
  loadStoreData();
});
