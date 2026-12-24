// =============================================================================
// js/cart.js — Controlador del Carrito Off-Canvas y Checkout Simplificado
// Teléfono obligatorio, mapa interactivo gratuito (Leaflet/OSM/Nominatim) y
// renderizado DOM seguro (textContent) sin almacenar PII en localStorage.
// =============================================================================

import {
  addToCart,
  calculateCartSummary,
  formatCurrency,
  isValidPhoneNumber,
  removeCartItem,
  updateCartItemQuantity,
} from './core.js';
import { loadCartFromStorage, saveCartToStorage, submitCheckoutOrder } from './data.js';
import {
  createCheckoutMapPicker,
  requestBrowserLocation,
  searchNominatimDR,
} from './map-picker.js';

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    if (k === 'className') node.className = v;
    else if (k === 'textContent') node.textContent = v;
    else if (k === 'value') node.value = v;
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of children) {
    if (typeof child === 'string') node.appendChild(document.createTextNode(child));
    else if (child) node.appendChild(child);
  }
  return node;
}

function isSafeHttpsMapUrl(url) {
  return typeof url === 'string' && /^https:\/\/www\.google\.com\/maps\?q=-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(url);
}

export function createCartController(options) {
  const {
    drawerEl,
    backdropEl,
    bodyEl,
    openBtnEl,
    closeBtnEl,
    bagCountEl,
    getCommerce,
    getPaymentMethods,
    getCurrentUser,
    onOrderCreated,
    onToast,
  } = options;

  let cart = loadCartFromStorage();
  let isOpen = false;
  let lastTrigger = null;
  let submitting = false;
  let activeIdempotencyKey = '';
  let checkoutError = '';
  let lastReceipt = null;

  // IMPORTANTE: Nunca persistir teléfono, dirección, referencia ni coordenadas
  // en localStorage o sessionStorage (solo en memoria durante la sesión actual).
  let formDraft = {
    name: '',
    email: '',
    phone: '',
    address: '',
    reference: '',
    location: null,
    paymentMethod: 'Transferencia Bancaria',
  };

  let mapPicker = null;
  let searchDebounceTimer = null;
  let searchAbortController = null;
  let formErrorNode = null;
  let submitBtnNode = null;
  let addressInputNode = null;
  let mapStatusNode = null;
  let pinBarNode = null;
  let searchResultsNode = null;
  let geolocateBtnNode = null;

  function cleanupMapAndTimers() {
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    if (searchAbortController) {
      searchAbortController.abort();
      searchAbortController = null;
    }
    if (mapPicker) {
      mapPicker.destroy();
      mapPicker = null;
    }
    formErrorNode = null;
    submitBtnNode = null;
    addressInputNode = null;
    mapStatusNode = null;
    pinBarNode = null;
    searchResultsNode = null;
    geolocateBtnNode = null;
  }

  function generateIdempotencyKey() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return `ord-${window.crypto.randomUUID()}`;
    }
    return `ord-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function getActiveCommerce() {
    return getCommerce?.() || {};
  }

  function updateHeaderCount() {
    const summary = calculateCartSummary(cart, getActiveCommerce());
    if (bagCountEl) {
      bagCountEl.textContent = String(summary.itemCount);
    }
  }

  function setInlineCheckoutError(message) {
    checkoutError = message || '';
    if (!formErrorNode) return;
    if (checkoutError) {
      formErrorNode.hidden = false;
      formErrorNode.textContent = checkoutError;
      formErrorNode.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else {
      formErrorNode.hidden = true;
      formErrorNode.textContent = '';
    }
  }

  function setMapStatus(message) {
    if (!mapStatusNode) return;
    const text = String(message || '').trim();
    mapStatusNode.textContent = text;
    mapStatusNode.hidden = !text;
  }

  function syncPinBar() {
    if (!pinBarNode) return;
    pinBarNode.hidden = !formDraft.location;
  }

  function clearSearchResults() {
    if (!searchResultsNode) return;
    searchResultsNode.replaceChildren();
    searchResultsNode.hidden = true;
  }

  function syncCatalogPrices(products) {
    if (!Array.isArray(products) || products.length === 0 || cart.length === 0) return;
    const byId = new Map(products.map((p) => [p.id, p]));
    let changed = false;
    cart = cart.map((item) => {
      const latest = byId.get(item.productId);
      if (!latest) return item;
      const nextPrice = Number(latest.price);
      if (
        item.price !== nextPrice ||
        item.name !== latest.name ||
        item.category !== latest.category ||
        item.image !== (latest.image || '')
      ) {
        changed = true;
        return {
          ...item,
          name: latest.name,
          category: latest.category,
          price: nextPrice,
          image: latest.image || '',
          placeholderCode: latest.placeholderCode || item.placeholderCode,
          customizable: Boolean(latest.customizable),
        };
      }
      return item;
    });
    if (changed) {
      saveCartToStorage(cart);
      updateHeaderCount();
      if (isOpen) renderDrawer();
    }
  }

  function syncUserDefaultsIntoDraft() {
    const user = getCurrentUser?.();
    if (!user) return;
    if (!formDraft.name) formDraft.name = user.name || '';
    if (!formDraft.email) formDraft.email = user.email || '';
  }

  function openDrawer(triggerEl) {
    lastTrigger = triggerEl || document.activeElement;
    syncUserDefaultsIntoDraft();
    isOpen = true;
    drawerEl.classList.add('is-open');
    drawerEl.setAttribute('aria-hidden', 'false');
    backdropEl.classList.add('is-open');
    backdropEl.setAttribute('aria-hidden', 'false');
    document.body.classList.add('drawer-locked');
    renderDrawer();
    setTimeout(() => {
      closeBtnEl?.focus();
    }, 40);
  }

  function closeDrawer() {
    if (!isOpen) return;
    isOpen = false;
    drawerEl.classList.remove('is-open');
    drawerEl.setAttribute('aria-hidden', 'true');
    backdropEl.classList.remove('is-open');
    backdropEl.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('drawer-locked');
    cleanupMapAndTimers();
    if (lastTrigger && typeof lastTrigger.focus === 'function') {
      lastTrigger.focus();
    }
  }

  function addItem(product, quantity, customization) {
    lastReceipt = null;
    checkoutError = '';
    activeIdempotencyKey = '';
    cart = addToCart(cart, product, quantity, customization);
    saveCartToStorage(cart);
    updateHeaderCount();
    if (isOpen) renderDrawer();
  }

  function changeQty(lineKey, delta) {
    checkoutError = '';
    activeIdempotencyKey = '';
    cart = updateCartItemQuantity(cart, lineKey, delta);
    saveCartToStorage(cart);
    updateHeaderCount();
    renderDrawer();
  }

  function removeItem(lineKey) {
    checkoutError = '';
    activeIdempotencyKey = '';
    cart = removeCartItem(cart, lineKey);
    saveCartToStorage(cart);
    updateHeaderCount();
    renderDrawer();
  }

  async function handleCheckoutSubmit(ev) {
    ev.preventDefault();
    if (submitting || cart.length === 0) return;

    const name = formDraft.name.trim();
    const email = formDraft.email.trim();
    const phone = formDraft.phone.trim();
    const address = formDraft.address.trim();
    const reference = formDraft.reference.trim();
    const paymentMethod = formDraft.paymentMethod;

    if (name.length < 2) {
      setInlineCheckoutError('Por favor ingresa tu nombre completo.');
      document.getElementById('checkout-name')?.focus();
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      setInlineCheckoutError('Por favor ingresa un correo electrónico válido.');
      document.getElementById('checkout-email')?.focus();
      return;
    }
    if (!isValidPhoneNumber(phone)) {
      setInlineCheckoutError('Ingresa un teléfono o WhatsApp válido (8 a 15 dígitos, ej. 809-000-0000).');
      document.getElementById('checkout-phone')?.focus();
      return;
    }
    if (address.length < 8) {
      setInlineCheckoutError('Por favor marca tu ubicación o escribe tu dirección completa de envío.');
      document.getElementById('checkout-address')?.focus();
      return;
    }
    if (reference.length > 160) {
      setInlineCheckoutError('La referencia de entrega no puede superar los 160 caracteres.');
      document.getElementById('checkout-reference')?.focus();
      return;
    }

    submitting = true;
    setInlineCheckoutError('');
    if (submitBtnNode) {
      submitBtnNode.disabled = true;
      submitBtnNode.textContent = 'Registrando pedido...';
    }
    if (!activeIdempotencyKey) {
      activeIdempotencyKey = generateIdempotencyKey();
    }

    try {
      const customerPayload = {
        name,
        email,
        phone,
        address,
        ...(reference ? { reference } : {}),
        ...(formDraft.location ? { location: formDraft.location } : {}),
      };

      const response = await submitCheckoutOrder(
        {
          customer: customerPayload,
          paymentMethod,
          currency: 'DOP',
          items: cart.map((item) => ({
            productId: item.productId,
            quantity: item.quantity,
            customization: item.customization || '',
          })),
        },
        activeIdempotencyKey,
      );

      lastReceipt = response.order;
      cart = [];
      saveCartToStorage(cart);
      const user = getCurrentUser?.();
      formDraft = {
        name: user?.name || '',
        email: user?.email || '',
        phone: '',
        address: '',
        reference: '',
        location: null,
        paymentMethod: 'Transferencia Bancaria',
      };
      activeIdempotencyKey = '';
      updateHeaderCount();
      onOrderCreated?.(response.order);
      onToast?.(`Pedido ${response.order.id} registrado correctamente.`, 'success');
      submitting = false;
      renderDrawer();
    } catch (err) {
      submitting = false;
      if (submitBtnNode) {
        submitBtnNode.disabled = false;
        submitBtnNode.textContent = 'Confirmar Pedido';
      }
      setInlineCheckoutError(
        err instanceof Error ? err.message : 'No fue posible procesar el pedido.',
      );
    }
  }

  function renderReceiptView(fmt) {
    const c = lastReceipt.customer || {};
    const safeMapUrl = isSafeHttpsMapUrl(c.mapUrl) ? c.mapUrl : '';

    const receiptNodes = [
      el('div', { className: 'status-banner status-banner--success', textContent: 'Pedido recibido correctamente' }),
      el('p', { className: 'field-help', textContent: 'Número de orden' }),
      el('div', { className: 'receipt-id', textContent: lastReceipt.id }),
      el('p', {
        className: 'field-help',
        textContent: `Cliente: ${c.name || lastReceipt.customerName || '—'}`,
      }),
      el('p', {
        className: 'field-help',
        textContent: `Teléfono / WhatsApp: ${c.phone || '—'}`,
      }),
      el('p', {
        className: 'field-help',
        textContent: `Dirección: ${c.address || '—'}`,
      }),
      c.reference
        ? el('p', {
            className: 'field-help',
            textContent: `Referencia: ${c.reference}`,
          })
        : null,
      safeMapUrl
        ? el('div', { className: 'receipt-map-action' }, [
            el('a', {
              href: safeMapUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
              className: 'btn btn-secondary btn-sm',
              textContent: 'Ver ubicación en mapa',
            }),
          ])
        : null,
      el('p', {
        className: 'field-help',
        textContent: `Estado del pedido: ${lastReceipt.status} · ${lastReceipt.paymentStatus}`,
      }),
      el('p', {
        className: 'field-help',
        textContent: `Método seleccionado: ${lastReceipt.paymentMethod}`,
      }),
      el('div', { className: 'summary-row summary-row--total' }, [
        el('span', { textContent: 'Total calculado en servidor' }),
        el('span', {
          className: 'mono',
          textContent: fmt(lastReceipt.totals?.total ?? 0),
        }),
      ]),
      el('p', {
        className: 'field-help',
        textContent: getCurrentUser?.()
          ? 'Tu orden quedó guardada en "Mi cuenta → Mis pedidos" con estado de pago pendiente hasta confirmar el método seleccionado.'
          : 'Tu orden ha sido registrada con estado de pago pendiente hasta confirmar el método seleccionado. Conserva tu código de orden como comprobante.',
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-primary btn-full',
        textContent: 'Seguir explorando la colección',
        onClick: () => {
          lastReceipt = null;
          closeDrawer();
        },
      }),
    ];

    bodyEl.appendChild(el('div', { className: 'receipt-card', role: 'status' }, receiptNodes));
  }

  function renderDrawer() {
    if (!bodyEl) return;
    cleanupMapAndTimers();
    bodyEl.replaceChildren();

    const fmt = (amountDop) => formatCurrency(amountDop);

    if (lastReceipt) {
      renderReceiptView(fmt);
      return;
    }

    if (cart.length === 0) {
      bodyEl.appendChild(
        el('div', { className: 'empty-state' }, [
          el('h3', { textContent: 'Tu bolsa está vacía' }),
          el('p', { textContent: 'Explora nuestra colección de accesorios de viaje y personaliza tus piezas favoritas.' }),
          el('button', {
            type: 'button',
            className: 'btn btn-primary',
            textContent: 'Ver Colección',
            onClick: () => {
              closeDrawer();
              document.getElementById('section-catalog')?.scrollIntoView({ behavior: 'smooth' });
            },
          }),
        ]),
      );
      return;
    }

    // Lista de artículos
    const itemsList = el('div', { className: 'cart-item-list' });
    for (const item of cart) {
      const lineTotal = item.price * item.quantity;
      const row = el('article', { className: 'cart-item-row' }, [
        el('div', { className: 'cart-item-top' }, [
          el('div', {}, [
            el('p', { className: 'cart-item-name', textContent: item.name }),
            item.customization
              ? el('p', {
                  className: 'cart-item-custom',
                  textContent: `Grabado: "${item.customization}"`,
                })
              : el('p', { className: 'field-help', textContent: 'Sin grabado personalizado' }),
          ]),
          el('span', { className: 'mono', textContent: fmt(lineTotal) }),
        ]),
        el('div', { className: 'cart-item-bottom' }, [
          el('div', { className: 'qty-stepper', role: 'group', 'aria-label': `Cantidad de ${item.name}` }, [
            el('button', {
              type: 'button',
              className: 'qty-btn',
              'aria-label': `Disminuir cantidad de ${item.name}`,
              textContent: '−',
              onClick: () => changeQty(item.lineKey, -1),
            }),
            el('span', { className: 'qty-value tabular', textContent: String(item.quantity) }),
            el('button', {
              type: 'button',
              className: 'qty-btn',
              'aria-label': `Aumentar cantidad de ${item.name}`,
              textContent: '+',
              onClick: () => changeQty(item.lineKey, 1),
            }),
          ]),
          el('button', {
            type: 'button',
            className: 'cart-remove-btn',
            'aria-label': `Eliminar ${item.name} de la bolsa`,
            textContent: 'Eliminar',
            onClick: () => removeItem(item.lineKey),
          }),
        ]),
      ]);
      itemsList.appendChild(row);
    }
    bodyEl.appendChild(itemsList);

    // Resumen Financiero (leído dinámicamente de las tarifas editables del CMS)
    const summary = calculateCartSummary(cart, getActiveCommerce());
    const shippingLabel =
      summary.shippingFeeDop === 0
        ? 'Cortesía / Por acordar (RD$ 0.00)'
        : summary.isFreeShipping
          ? 'Cortesía (RD$ 0.00)'
          : fmt(summary.shipping);

    let shippingProgressNode = null;
    if (summary.freeShippingEnabled) {
      const fill = el('div', { className: 'shipping-progress-fill' });
      fill.style.width = `${summary.freeShippingProgress}%`;
      shippingProgressNode = el('div', { className: 'shipping-progress-wrap' }, [
        el('div', {
          className: 'shipping-progress-track',
          role: 'progressbar',
          'aria-valuemin': '0',
          'aria-valuemax': '100',
          'aria-valuenow': String(summary.freeShippingProgress),
        }, [fill]),
        summary.isFreeShipping
          ? el('p', {
              className: 'shipping-hint',
              textContent: 'Tu pedido califica para envío de cortesía.',
            })
          : el('p', {
              className: 'shipping-hint',
              textContent: `Añade ${fmt(summary.remainingForFreeShipping)} más para envío de cortesía.`,
            }),
      ]);
    } else if (summary.shippingFeeDop === 0) {
      shippingProgressNode = el('p', {
        className: 'shipping-hint',
        textContent: 'Envío de cortesía o por acordar aplicado a tu pedido.',
      });
    }

    const summaryBox = el('div', { className: 'cart-summary-box' }, [
      el('div', { className: 'summary-row' }, [
        el('span', { textContent: 'Subtotal' }),
        el('span', { className: 'mono', textContent: fmt(summary.subtotal) }),
      ]),
      el('div', { className: 'summary-row' }, [
        el('span', { textContent: `ITBIS (${summary.taxRatePercent}%)` }),
        el('span', { className: 'mono', textContent: fmt(summary.tax) }),
      ]),
      el('div', { className: 'summary-row' }, [
        el('span', { textContent: 'Envío asegurado' }),
        el('span', {
          className: 'mono',
          textContent: shippingLabel,
        }),
      ]),
      el('div', { className: 'summary-row summary-row--total' }, [
        el('span', { textContent: 'Total estimado' }),
        el('span', { className: 'mono', textContent: fmt(summary.total) }),
      ]),
      shippingProgressNode,
    ]);
    bodyEl.appendChild(summaryBox);

    // Métodos de pago: mostrar únicamente los habilitados actualmente
    const methods = getPaymentMethods();
    const enabledMethods = methods.filter((m) => m.enabled);
    const selectableMethods = enabledMethods.length > 0 ? enabledMethods : methods;
    if (
      selectableMethods.length > 0 &&
      !selectableMethods.some((m) => m.id === formDraft.paymentMethod)
    ) {
      formDraft.paymentMethod = selectableMethods[0].id;
    }

    const paymentNoteNode = el('p', {
      className: 'field-help',
      textContent:
        selectableMethods.find((m) => m.id === formDraft.paymentMethod)?.note || '',
    });
    if (!paymentNoteNode.textContent) paymentNoteNode.hidden = true;

    const paymentSelect = el('select', {
      id: 'checkout-payment',
      name: 'paymentMethod',
      className: 'field-select',
      onChange: (e) => {
        formDraft.paymentMethod = e.target.value;
        const chosen = selectableMethods.find((m) => m.id === formDraft.paymentMethod);
        paymentNoteNode.textContent = chosen?.note || '';
        paymentNoteNode.hidden = !chosen?.note;
      },
    });
    for (const method of selectableMethods) {
      const opt = el('option', {
        value: method.id,
        textContent: method.label,
      });
      if (method.id === formDraft.paymentMethod) opt.selected = true;
      paymentSelect.appendChild(opt);
    }

    // Banner de error inline (actualizable sin destruir el mapa)
    formErrorNode = el('div', {
      className: 'status-banner status-banner--error',
      role: 'alert',
      textContent: checkoutError,
    });
    formErrorNode.hidden = !checkoutError;

    // Controles del mapa interactivo gratuito (Leaflet + OSM + Nominatim)
    const mapSearchInput = el('input', {
      id: 'checkout-map-search',
      type: 'search',
      className: 'field-input',
      placeholder: 'Buscar calle, sector o lugar...',
      autocomplete: 'off',
      'aria-label': 'Buscar dirección en el mapa',
      onInput: (e) => {
        const query = e.target.value.trim();
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        if (searchAbortController) {
          searchAbortController.abort();
          searchAbortController = null;
        }
        if (query.length < 3) {
          clearSearchResults();
          return;
        }
        searchDebounceTimer = setTimeout(async () => {
          searchAbortController = new AbortController();
          setMapStatus('Buscando direcciones en República Dominicana...');
          const res = await searchNominatimDR(query, searchAbortController.signal);
          if (res.aborted) return;
          if (res.error) {
            clearSearchResults();
            setMapStatus(res.error);
            return;
          }
          if (!searchResultsNode) return;
          searchResultsNode.replaceChildren();
          if (res.results.length === 0) {
            searchResultsNode.hidden = true;
            setMapStatus('Sin coincidencias exactas. Toca un punto en el mapa o escribe tu dirección abajo.');
            return;
          }
          setMapStatus('');
          for (const item of res.results) {
            const btn = el('button', {
              type: 'button',
              className: 'checkout-map-result-btn',
              textContent: item.label,
              onClick: () => {
                clearSearchResults();
                mapSearchInput.value = item.label;
                mapPicker?.placeMarker(item.lat, item.lng, {
                  pan: true,
                  zoom: 16,
                  reverse: false,
                  resolvedAddress: item.label,
                });
              },
            });
            searchResultsNode.appendChild(btn);
          }
          searchResultsNode.hidden = false;
        }, 500);
      },
    });

    geolocateBtnNode = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm checkout-map-geo-btn',
      textContent: 'Usar mi ubicación actual',
      onClick: async () => {
        if (!geolocateBtnNode) return;
        geolocateBtnNode.disabled = true;
        geolocateBtnNode.textContent = 'Ubicando...';
        clearSearchResults();
        setMapStatus('Solicitando ubicación al navegador...');
        const res = await requestBrowserLocation();
        if (geolocateBtnNode) {
          geolocateBtnNode.disabled = false;
          geolocateBtnNode.textContent = 'Usar mi ubicación actual';
        }
        if (!res.ok) {
          setMapStatus(res.error);
          return;
        }
        mapPicker?.placeMarker(res.lat, res.lng, {
          pan: true,
          zoom: 16,
          reverse: true,
        });
      },
    });

    searchResultsNode = el('div', {
      className: 'checkout-map-results',
      role: 'listbox',
      'aria-label': 'Resultados de dirección',
    });
    searchResultsNode.hidden = true;

    const mapCanvasEl = el('div', {
      id: 'checkout-map-canvas',
      className: 'checkout-map-canvas',
      'data-testid': 'checkout-map-canvas',
      role: 'region',
      'aria-label': 'Mapa interactivo para elegir dirección de entrega',
    });

    pinBarNode = el('div', { className: 'checkout-map-pinbar' }, [
      el('span', {
        className: 'checkout-map-pin-indicator',
        textContent: 'Ubicación marcada en el mapa',
      }),
      el('button', {
        type: 'button',
        className: 'checkout-map-clear-btn',
        textContent: 'Quitar pin',
        onClick: () => {
          mapPicker?.clearPin();
          syncPinBar();
        },
      }),
    ]);
    pinBarNode.hidden = !formDraft.location;

    mapStatusNode = el('p', { className: 'field-help checkout-map-status' });
    mapStatusNode.hidden = true;

    addressInputNode = el('textarea', {
      id: 'checkout-address',
      className: 'field-textarea checkout-address-input',
      required: 'required',
      autocomplete: 'street-address',
      rows: '2',
      placeholder: 'Calle, número, sector y ciudad (puedes editarla libremente)',
      textContent: formDraft.address,
      onInput: (e) => {
        formDraft.address = e.target.value;
      },
    });
    addressInputNode.value = formDraft.address;

    submitBtnNode = el('button', {
      type: 'submit',
      className: 'btn btn-primary btn-full',
      disabled: submitting ? 'disabled' : undefined,
      textContent: submitting ? 'Registrando pedido...' : 'Confirmar Pedido',
    });

    const form = el(
      'form',
      { className: 'checkout-form', onSubmit: handleCheckoutSubmit, novalidate: 'novalidate' },
      [
        el('h3', { className: 'checkout-section-title', textContent: 'Datos de Entrega' }),
        formErrorNode,

        // 1) Nombre completo
        el('div', { className: 'field-group' }, [
          el('label', { className: 'field-label', for: 'checkout-name', textContent: 'Nombre completo' }),
          el('input', {
            id: 'checkout-name',
            type: 'text',
            className: 'field-input',
            required: 'required',
            autocomplete: 'name',
            placeholder: 'Ej. María Camila Rodríguez',
            value: formDraft.name,
            onInput: (e) => {
              formDraft.name = e.target.value;
            },
          }),
        ]),

        // 2) Correo electrónico
        el('div', { className: 'field-group' }, [
          el('label', { className: 'field-label', for: 'checkout-email', textContent: 'Correo electrónico' }),
          el('input', {
            id: 'checkout-email',
            type: 'email',
            className: 'field-input',
            required: 'required',
            autocomplete: 'email',
            placeholder: 'nombre@correo.com',
            value: formDraft.email,
            onInput: (e) => {
              formDraft.email = e.target.value;
            },
          }),
        ]),

        // 3) Teléfono / WhatsApp (OBLIGATORIO)
        el('div', { className: 'field-group' }, [
          el('label', { className: 'field-label', for: 'checkout-phone', textContent: 'Teléfono / WhatsApp *' }),
          el('input', {
            id: 'checkout-phone',
            type: 'tel',
            inputmode: 'tel',
            className: 'field-input',
            required: 'required',
            autocomplete: 'tel',
            placeholder: '809-000-0000',
            value: formDraft.phone,
            onInput: (e) => {
              formDraft.phone = e.target.value;
            },
          }),
          el('p', { className: 'field-help', textContent: 'Para coordinar tu entrega' }),
        ]),

        // 4) Dirección de envío con mapa interactivo
        el('div', { className: 'field-group checkout-map-block' }, [
          el('label', {
            className: 'field-label',
            for: 'checkout-map-search',
            textContent: 'Dirección de envío',
          }),
          el('div', { className: 'checkout-map-controls' }, [
            el('div', { className: 'checkout-map-search-wrap' }, [
              mapSearchInput,
              searchResultsNode,
            ]),
            geolocateBtnNode,
          ]),
          mapCanvasEl,
          el('p', {
            className: 'field-help',
            textContent: 'Toca el mapa o arrastra el pin para fijar el punto exacto de entrega.',
          }),
          pinBarNode,
          mapStatusNode,
          el('label', {
            className: 'field-label',
            for: 'checkout-address',
            textContent: 'Dirección escrita',
          }),
          addressInputNode,
        ]),

        // 5) Referencia / Sector / Apto (opcional)
        el('div', { className: 'field-group' }, [
          el('label', {
            className: 'field-label',
            for: 'checkout-reference',
            textContent: 'Referencia / Sector / Apto (opcional)',
          }),
          el('input', {
            id: 'checkout-reference',
            type: 'text',
            className: 'field-input',
            maxlength: '160',
            placeholder: 'Apto 4B, frente al parque',
            value: formDraft.reference,
            onInput: (e) => {
              formDraft.reference = e.target.value;
            },
          }),
        ]),

        // 6) Método de pago
        el('div', { className: 'field-group' }, [
          el('label', { className: 'field-label', for: 'checkout-payment', textContent: 'Método de pago' }),
          paymentSelect,
          paymentNoteNode,
        ]),

        submitBtnNode,
      ],
    );

    bodyEl.appendChild(form);

    // Inicialización diferida del mapa Leaflet solo cuando el drawer está abierto
    if (isOpen) {
      mapPicker = createCheckoutMapPicker({
        onLocationChange: (loc) => {
          formDraft.location = loc;
          syncPinBar();
        },
        onAddressResolved: (resolvedAddr) => {
          formDraft.address = resolvedAddr;
          if (addressInputNode) {
            addressInputNode.value = resolvedAddr;
          }
        },
        onStatusChange: (msg) => {
          setMapStatus(msg);
        },
      });
      mapPicker.mount(mapCanvasEl, formDraft.location);
    }
  }

  // Recalcular tamaño del mapa si el drawer termina su transición CSS
  drawerEl?.addEventListener('transitionend', () => {
    if (isOpen && mapPicker) {
      mapPicker.invalidate();
    }
  });

  // Enlaces de apertura, cierre, tecla Escape y clic en backdrop
  openBtnEl?.addEventListener('click', () => openDrawer(openBtnEl));
  closeBtnEl?.addEventListener('click', closeDrawer);
  backdropEl?.addEventListener('click', closeDrawer);
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && isOpen) {
      closeDrawer();
    }
  });

  updateHeaderCount();

  return {
    addItem,
    openDrawer,
    closeDrawer,
    syncCatalogPrices,
    refreshView: () => {
      updateHeaderCount();
      if (isOpen) renderDrawer();
    },
  };
}
