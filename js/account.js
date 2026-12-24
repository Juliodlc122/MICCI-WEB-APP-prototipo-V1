// =============================================================================
// js/account.js — Acceso Unificado ("Iniciar sesión") y Área "Mi cuenta"
// Renderizado DOM seguro (textContent), Email OTP de 6 dígitos e historial propio.
// =============================================================================

import { formatCurrency } from './core.js';
import { accountApi, setCsrfToken } from './data.js';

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

function formatDateTime(iso) {
  try {
    return new Intl.DateTimeFormat('es-DO', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return String(iso || '');
  }
}

export function createAccountController(options) {
  const {
    overlayEl,
    titleEl,
    eyebrowEl,
    alertEl,
    bodyEl,
    closeBtnEl,
    headerBtnEl,
    headerLabelEl,
    mobileBtnEl,
    closeMobileMenu,
    onToast,
    onAuthChange,
  } = options;

  const state = {
    isOpen: false,
    user: null,
    workspaceUrl: null,
    workspaceLabel: null,
    view: 'login', // 'login' | 'register' | 'register_otp' | 'reset' | 'account'
    accountTab: 'orders', // 'orders' | 'profile'
    orders: [],
    ordersLoaded: false,
    ordersLoading: false,
    selectedReceipt: null,
    loadingReceipt: false,
    submitting: false,
    registerOtp: null,
    resetOtp: {
      requested: false,
      challengeId: '',
      email: '',
      maskedEmail: '',
      devOtpPreview: null,
    },
    pwdChangeOtp: {
      requested: false,
      challengeId: '',
      maskedEmail: '',
      devOtpPreview: null,
    },
    cooldowns: {
      register: { remaining: 0, timerId: null },
      reset: { remaining: 0, timerId: null },
      pwdChange: { remaining: 0, timerId: null },
    },
  };

  let lastTriggerEl = null;

  function setAlert(message = '', type = 'error') {
    if (!alertEl) return;
    if (!message) {
      alertEl.hidden = true;
      alertEl.textContent = '';
      return;
    }
    alertEl.hidden = false;
    alertEl.className = `status-banner status-banner--${type}`;
    alertEl.textContent = message;
  }

  function updateTriggerLabels() {
    const label = state.user ? 'Mi cuenta' : 'Iniciar sesión';
    if (headerLabelEl) headerLabelEl.textContent = label;
    if (headerBtnEl) headerBtnEl.classList.toggle('is-authenticated', Boolean(state.user));
    if (mobileBtnEl) mobileBtnEl.textContent = label;
  }

  function stopCooldown(key) {
    const slot = state.cooldowns[key];
    if (!slot) return;
    if (slot.timerId) {
      clearInterval(slot.timerId);
      slot.timerId = null;
    }
    slot.remaining = 0;
  }

  function startCooldown(key, seconds = 60) {
    stopCooldown(key);
    const slot = state.cooldowns[key];
    if (!slot) return;
    slot.remaining = Math.max(1, Math.ceil(Number(seconds) || 60));
    const syncBtn = () => {
      const btn = bodyEl?.querySelector(`[data-resend-btn="${key}"]`);
      if (!btn) return;
      if (slot.remaining > 0) {
        btn.disabled = true;
        btn.textContent = `Reenviar código (${slot.remaining}s)`;
      } else {
        btn.disabled = false;
        btn.textContent = 'Reenviar código';
      }
    };
    syncBtn();
    slot.timerId = setInterval(() => {
      slot.remaining = Math.max(0, slot.remaining - 1);
      syncBtn();
      if (slot.remaining <= 0) {
        stopCooldown(key);
      }
    }, 1000);
  }

  function fmtMoney(amountDop) {
    return formatCurrency(amountDop);
  }

  function openModal(preferredView = null, triggerEl = null) {
    lastTriggerEl = triggerEl || document.activeElement;
    setAlert('');
    if (state.user) {
      state.view = 'account';
      state.selectedReceipt = null;
      if (!state.ordersLoaded) {
        loadOrders();
      }
    } else {
      state.view = preferredView || 'login';
    }
    state.isOpen = true;
    if (overlayEl) overlayEl.hidden = false;
    document.body.classList.add('drawer-locked');
    renderModal();
    setTimeout(() => {
      const firstInput = bodyEl?.querySelector('input:not([type="hidden"])');
      if (firstInput) firstInput.focus();
      else closeBtnEl?.focus();
    }, 30);
  }

  function closeModal() {
    if (!state.isOpen) return;
    state.isOpen = false;
    if (overlayEl) overlayEl.hidden = true;
    document.body.classList.remove('drawer-locked');
    setAlert('');
    if (lastTriggerEl && typeof lastTriggerEl.focus === 'function') {
      lastTriggerEl.focus();
    }
  }

  async function loadOrders() {
    if (!state.user) return;
    state.ordersLoading = true;
    if (state.isOpen && state.view === 'account' && state.accountTab === 'orders') {
      renderModal();
    }
    try {
      const res = await accountApi.listMyOrders();
      state.orders = Array.isArray(res.orders) ? res.orders : [];
      state.ordersLoaded = true;
    } catch (err) {
      setAlert(err instanceof Error ? err.message : 'No fue posible cargar tus pedidos.');
    } finally {
      state.ordersLoading = false;
      if (state.isOpen && state.view === 'account') {
        renderModal();
      }
    }
  }

  async function openOrderReceipt(orderId) {
    state.loadingReceipt = true;
    setAlert('');
    renderModal();
    try {
      const res = await accountApi.getMyOrder(orderId);
      state.selectedReceipt = res.order || null;
    } catch (err) {
      setAlert(err instanceof Error ? err.message : 'No fue posible abrir el recibo oficial.');
      state.selectedReceipt = null;
    } finally {
      state.loadingReceipt = false;
      renderModal();
    }
  }

  function buildDevOtpBox(devOtpPreview) {
    if (!devOtpPreview || !devOtpPreview.code) return null;
    return el('div', { className: 'dev-otp-box', role: 'note' }, [
      el('p', {
        className: 'field-help',
        textContent:
          devOtpPreview.notice ||
          'Modo prueba local: correo SMTP aún no configurado en el servidor.',
      }),
      el('p', { className: 'dev-otp-code-line' }, [
        'Código de verificación temporal: ',
        el('strong', { className: 'mono', textContent: devOtpPreview.code }),
      ]),
    ]);
  }

  function buildAuthTabs(activeTab) {
    return el('div', { className: 'account-tabs', role: 'tablist' }, [
      el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(activeTab === 'login'),
        className: `account-tab-btn${activeTab === 'login' ? ' is-active' : ''}`,
        textContent: 'Iniciar sesión',
        onClick: () => {
          setAlert('');
          state.view = 'login';
          renderModal();
        },
      }),
      el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(activeTab === 'register'),
        className: `account-tab-btn${activeTab === 'register' ? ' is-active' : ''}`,
        textContent: 'Crear cuenta',
        onClick: () => {
          setAlert('');
          state.view = 'register';
          renderModal();
        },
      }),
    ]);
  }

  function renderLoginView() {
    if (eyebrowEl) eyebrowEl.textContent = 'Acceso MICCI';
    if (titleEl) titleEl.textContent = 'Iniciar sesión';

    const emailInput = el('input', {
      id: 'account-login-email',
      type: 'email',
      className: 'field-input',
      required: 'required',
      autocomplete: 'email',
      placeholder: 'tu-correo@ejemplo.com',
    });

    const passwordInput = el('input', {
      id: 'account-login-password',
      type: 'password',
      className: 'field-input',
      required: 'required',
      autocomplete: 'current-password',
      placeholder: 'Tu contraseña',
    });

    const submitBtn = el('button', {
      type: 'submit',
      className: 'btn btn-primary btn-full',
      disabled: state.submitting ? 'disabled' : undefined,
      textContent: state.submitting ? 'Verificando acceso...' : 'Iniciar sesión',
    });

    const form = el(
      'form',
      {
        className: 'account-form-stack',
        onSubmit: async (ev) => {
          ev.preventDefault();
          if (state.submitting) return;
          setAlert('');
          const email = emailInput.value.trim();
          const password = passwordInput.value;
          if (!email || !password) {
            setAlert('Ingresa tu correo electrónico y contraseña.');
            return;
          }
          state.submitting = true;
          submitBtn.disabled = true;
          submitBtn.textContent = 'Verificando acceso...';
          try {
            const res = await accountApi.login({ email, password });
            if (typeof res.redirectTo === 'string' && res.redirectTo.startsWith('/')) {
              window.location.assign(res.redirectTo);
              return;
            }
            state.user = res.user;
            state.workspaceUrl = null;
            state.workspaceLabel = null;
            state.ordersLoaded = false;
            state.selectedReceipt = null;
            state.accountTab = 'orders';
            state.view = 'account';
            updateTriggerLabels();
            onAuthChange?.(state.user);
            onToast?.(`Bienvenido de nuevo, ${res.user.name}.`, 'success');
            renderModal();
            loadOrders();
          } catch (err) {
            setAlert(err instanceof Error ? err.message : 'Correo o contraseña incorrectos.');
          } finally {
            state.submitting = false;
            if (state.view === 'login') {
              submitBtn.disabled = false;
              submitBtn.textContent = 'Iniciar sesión';
            }
          }
        },
      },
      [
        el('div', { className: 'field-group' }, [
          el('label', { className: 'field-label', for: 'account-login-email', textContent: 'Correo electrónico' }),
          emailInput,
        ]),
        el('div', { className: 'field-group' }, [
          el('label', { className: 'field-label', for: 'account-login-password', textContent: 'Contraseña' }),
          passwordInput,
        ]),
        submitBtn,
        el('div', { className: 'account-form-footer' }, [
          el('button', {
            type: 'button',
            className: 'account-link-btn',
            textContent: '¿Olvidaste tu contraseña?',
            onClick: () => {
              setAlert('');
              state.resetOtp = {
                requested: false,
                challengeId: '',
                email: emailInput.value.trim(),
                maskedEmail: '',
                devOtpPreview: null,
              };
              stopCooldown('reset');
              state.view = 'reset';
              renderModal();
            },
          }),
        ]),
      ],
    );

    bodyEl.append(buildAuthTabs('login'), form);
  }

  function renderRegisterView() {
    if (eyebrowEl) eyebrowEl.textContent = 'Nueva Cuenta';
    if (titleEl) titleEl.textContent = 'Crear cuenta';

    const nameInput = el('input', {
      id: 'account-reg-name',
      type: 'text',
      className: 'field-input',
      required: 'required',
      autocomplete: 'name',
      placeholder: 'Ej. María Camila Rodríguez',
    });

    const emailInput = el('input', {
      id: 'account-reg-email',
      type: 'email',
      className: 'field-input',
      required: 'required',
      autocomplete: 'email',
      placeholder: 'tu-correo@ejemplo.com',
    });

    const passwordInput = el('input', {
      id: 'account-reg-password',
      type: 'password',
      className: 'field-input',
      required: 'required',
      autocomplete: 'new-password',
      placeholder: 'Mín. 10 caracteres, mayúscula, minúscula y número',
    });

    const submitBtn = el('button', {
      type: 'submit',
      className: 'btn btn-primary btn-full',
      textContent: 'Enviar código de verificación',
    });

    const form = el(
      'form',
      {
        className: 'account-form-stack',
        onSubmit: async (ev) => {
          ev.preventDefault();
          if (state.submitting) return;
          setAlert('');
          state.submitting = true;
          submitBtn.disabled = true;
          submitBtn.textContent = 'Enviando código al correo...';
          try {
            const res = await accountApi.register({
              name: nameInput.value.trim(),
              email: emailInput.value.trim(),
              password: passwordInput.value,
            });
            state.registerOtp = {
              challengeId: res.challengeId,
              maskedEmail: res.maskedEmail,
              devOtpPreview: res.devOtpPreview || null,
            };
            state.view = 'register_otp';
            renderModal();
            startCooldown('register', res.resendCooldownSeconds || 60);
          } catch (err) {
            setAlert(err instanceof Error ? err.message : 'No fue posible crear la cuenta.');
          } finally {
            state.submitting = false;
            if (state.view === 'register') {
              submitBtn.disabled = false;
              submitBtn.textContent = 'Enviar código de verificación';
            }
          }
        },
      },
      [
        el('p', {
          className: 'field-help',
          textContent:
            'Crea tu cuenta para consultar tus pedidos, recibos oficiales y agilizar tus próximas compras. Enviaremos un código de 6 dígitos a tu correo para activarla.',
        }),
        el('div', { className: 'field-group' }, [
          el('label', { className: 'field-label', for: 'account-reg-name', textContent: 'Nombre completo' }),
          nameInput,
        ]),
        el('div', { className: 'field-group' }, [
          el('label', { className: 'field-label', for: 'account-reg-email', textContent: 'Correo electrónico' }),
          emailInput,
        ]),
        el('div', { className: 'field-group' }, [
          el('label', { className: 'field-label', for: 'account-reg-password', textContent: 'Contraseña' }),
          passwordInput,
        ]),
        submitBtn,
      ],
    );

    bodyEl.append(buildAuthTabs('register'), form);
  }

  function renderRegisterOtpView() {
    if (eyebrowEl) eyebrowEl.textContent = 'Verificación por Correo';
    if (titleEl) titleEl.textContent = 'Confirma tu cuenta';

    const otpInfo = state.registerOtp || {};
    const codeInput = el('input', {
      id: 'account-reg-otp-code',
      type: 'text',
      className: 'field-input mono',
      inputmode: 'numeric',
      pattern: '[0-9]{6}',
      maxlength: '6',
      autocomplete: 'one-time-code',
      required: 'required',
      placeholder: '000000',
    });

    const verifyBtn = el('button', {
      type: 'submit',
      className: 'btn btn-primary btn-full',
      textContent: 'Verificar y activar cuenta',
    });

    const cooldownRemaining = state.cooldowns.register.remaining;
    const resendBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      'data-resend-btn': 'register',
      disabled: cooldownRemaining > 0 ? 'disabled' : undefined,
      textContent:
        cooldownRemaining > 0 ? `Reenviar código (${cooldownRemaining}s)` : 'Reenviar código',
      onClick: async () => {
        if (!otpInfo.challengeId) return;
        setAlert('');
        try {
          const res = await accountApi.resendOtp(otpInfo.challengeId);
          state.registerOtp = {
            ...otpInfo,
            devOtpPreview: res.devOtpPreview || null,
          };
          renderModal();
          startCooldown('register', res.resendCooldownSeconds || 60);
          setAlert('Se envió un nuevo código de 6 dígitos a tu correo.', 'success');
        } catch (err) {
          if (err?.data?.retryAfterSeconds) {
            startCooldown('register', err.data.retryAfterSeconds);
          }
          setAlert(err instanceof Error ? err.message : 'No fue posible reenviar el código.');
        }
      },
    });

    const form = el(
      'form',
      {
        className: 'account-form-stack',
        onSubmit: async (ev) => {
          ev.preventDefault();
          if (state.submitting) return;
          setAlert('');
          state.submitting = true;
          verifyBtn.disabled = true;
          verifyBtn.textContent = 'Verificando código...';
          try {
            const res = await accountApi.verifyRegisterOtp({
              challengeId: otpInfo.challengeId,
              code: codeInput.value.replace(/\s+/g, ''),
            });
            stopCooldown('register');
            state.registerOtp = null;
            state.user = res.user;
            state.workspaceUrl = null;
            state.workspaceLabel = null;
            state.ordersLoaded = false;
            state.selectedReceipt = null;
            state.accountTab = 'orders';
            state.view = 'account';
            updateTriggerLabels();
            onAuthChange?.(state.user);
            const linkedNote =
              res.linkedOrdersCount > 0
                ? ` Se vincularon ${res.linkedOrdersCount} pedido(s) previos a tu cuenta.`
                : '';
            onToast?.(`Cuenta verificada correctamente.${linkedNote}`, 'success');
            renderModal();
            loadOrders();
          } catch (err) {
            setAlert(err instanceof Error ? err.message : 'Código de verificación incorrecto.');
          } finally {
            state.submitting = false;
            if (state.view === 'register_otp') {
              verifyBtn.disabled = false;
              verifyBtn.textContent = 'Verificar y activar cuenta';
            }
          }
        },
      },
      [
        el('p', { className: 'field-help' }, [
          'Hemos enviado un código de verificación de 6 dígitos a ',
          el('strong', { className: 'mono', textContent: otpInfo.maskedEmail || 'tu correo' }),
          '. Expira en 10 minutos.',
        ]),
        buildDevOtpBox(otpInfo.devOtpPreview),
        el('div', { className: 'field-group' }, [
          el('label', { className: 'field-label', for: 'account-reg-otp-code', textContent: 'Código de 6 dígitos' }),
          codeInput,
        ]),
        verifyBtn,
        el('div', { className: 'account-otp-actions' }, [
          resendBtn,
          el('button', {
            type: 'button',
            className: 'account-link-btn',
            textContent: 'Volver',
            onClick: () => {
              stopCooldown('register');
              setAlert('');
              state.view = 'register';
              renderModal();
            },
          }),
        ]),
      ],
    );

    bodyEl.appendChild(form);
  }

  function renderResetView() {
    if (eyebrowEl) eyebrowEl.textContent = 'Recuperación Segura';
    if (titleEl) titleEl.textContent = 'Recuperar contraseña';

    const reset = state.resetOtp;
    const emailInput = el('input', {
      id: 'account-reset-email',
      type: 'email',
      className: 'field-input',
      required: 'required',
      autocomplete: 'email',
      placeholder: 'tu-correo@ejemplo.com',
      value: reset.email || '',
    });

    const reqBtn = el('button', {
      type: 'submit',
      className: 'btn btn-secondary btn-full',
      textContent: reset.requested ? 'Solicitar otro código' : 'Enviar código de 6 dígitos',
    });

    const requestForm = el(
      'form',
      {
        className: 'account-form-stack',
        onSubmit: async (ev) => {
          ev.preventDefault();
          if (state.submitting) return;
          setAlert('');
          const email = emailInput.value.trim();
          if (!email) {
            setAlert('Ingresa un correo electrónico válido.');
            return;
          }
          state.submitting = true;
          reqBtn.disabled = true;
          try {
            const res = await accountApi.requestPasswordReset(email);
            state.resetOtp = {
              requested: true,
              challengeId: res.challengeId || '',
              email,
              maskedEmail: res.maskedEmail || '',
              devOtpPreview: res.devOtpPreview || null,
            };
            renderModal();
            if (res.challengeId) {
              startCooldown('reset', res.resendCooldownSeconds || 60);
            }
            setAlert(res.message || 'Revisa tu correo electrónico para obtener el código.', 'success');
          } catch (err) {
            setAlert(err instanceof Error ? err.message : 'No fue posible enviar el código.');
          } finally {
            state.submitting = false;
            if (state.view === 'reset') reqBtn.disabled = false;
          }
        },
      },
      [
        el('p', {
          className: 'field-help',
          textContent:
            'Ingresa tu correo electrónico para recibir un código de 6 dígitos y establecer una nueva contraseña.',
        }),
        el('div', { className: 'field-group' }, [
          el('label', { className: 'field-label', for: 'account-reset-email', textContent: 'Correo electrónico' }),
          emailInput,
        ]),
        reqBtn,
      ],
    );

    bodyEl.appendChild(requestForm);

    if (reset.requested) {
      const codeInput = el('input', {
        id: 'account-reset-code',
        type: 'text',
        className: 'field-input mono',
        inputmode: 'numeric',
        pattern: '[0-9]{6}',
        maxlength: '6',
        autocomplete: 'one-time-code',
        required: 'required',
        placeholder: '000000',
      });

      const newPassInput = el('input', {
        id: 'account-reset-new-pass',
        type: 'password',
        className: 'field-input',
        required: 'required',
        autocomplete: 'new-password',
        placeholder: 'Mín. 10 caracteres, mayúscula, minúscula y número',
      });

      const confirmBtn = el('button', {
        type: 'submit',
        className: 'btn btn-primary btn-full',
        textContent: 'Actualizar contraseña',
      });

      const cooldownRemaining = state.cooldowns.reset.remaining;
      const resendBtn = reset.challengeId
        ? el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            'data-resend-btn': 'reset',
            disabled: cooldownRemaining > 0 ? 'disabled' : undefined,
            textContent:
              cooldownRemaining > 0 ? `Reenviar código (${cooldownRemaining}s)` : 'Reenviar código',
            onClick: async () => {
              setAlert('');
              try {
                const res = await accountApi.resendOtp(reset.challengeId);
                state.resetOtp = { ...reset, devOtpPreview: res.devOtpPreview || null };
                renderModal();
                startCooldown('reset', res.resendCooldownSeconds || 60);
                setAlert('Se envió un nuevo código de 6 dígitos a tu correo.', 'success');
              } catch (err) {
                if (err?.data?.retryAfterSeconds) {
                  startCooldown('reset', err.data.retryAfterSeconds);
                }
                setAlert(err instanceof Error ? err.message : 'No fue posible reenviar el código.');
              }
            },
          })
        : null;

      const confirmForm = el(
        'form',
        {
          className: 'account-form-stack account-section-divider',
          onSubmit: async (ev) => {
            ev.preventDefault();
            if (state.submitting) return;
            setAlert('');
            state.submitting = true;
            confirmBtn.disabled = true;
            try {
              const res = await accountApi.confirmPasswordReset({
                challengeId: reset.challengeId,
                email: reset.email || emailInput.value.trim(),
                code: codeInput.value.replace(/\s+/g, ''),
                newPassword: newPassInput.value,
              });
              stopCooldown('reset');
              state.resetOtp = {
                requested: false,
                challengeId: '',
                email: '',
                maskedEmail: '',
                devOtpPreview: null,
              };
              state.view = 'login';
              renderModal();
              setAlert(res.message || 'Contraseña actualizada correctamente.', 'success');
            } catch (err) {
              setAlert(err instanceof Error ? err.message : 'No fue posible actualizar la contraseña.');
            } finally {
              state.submitting = false;
              if (state.view === 'reset') confirmBtn.disabled = false;
            }
          },
        },
        [
          reset.maskedEmail
            ? el('p', {
                className: 'field-help',
                textContent: `Ingresa el código enviado a ${reset.maskedEmail} y tu nueva contraseña.`,
              })
            : null,
          buildDevOtpBox(reset.devOtpPreview),
          el('div', { className: 'field-group' }, [
            el('label', { className: 'field-label', for: 'account-reset-code', textContent: 'Código de 6 dígitos' }),
            codeInput,
          ]),
          el('div', { className: 'field-group' }, [
            el('label', { className: 'field-label', for: 'account-reset-new-pass', textContent: 'Nueva contraseña' }),
            newPassInput,
          ]),
          confirmBtn,
          resendBtn ? el('div', { className: 'account-otp-actions' }, [resendBtn]) : null,
        ],
      );

      bodyEl.appendChild(confirmForm);
    }

    bodyEl.appendChild(
      el('div', { className: 'account-form-footer' }, [
        el('button', {
          type: 'button',
          className: 'account-link-btn',
          textContent: 'Volver a iniciar sesión',
          onClick: () => {
            stopCooldown('reset');
            setAlert('');
            state.view = 'login';
            renderModal();
          },
        }),
      ]),
    );
  }

  function renderOrderReceiptDetail(order) {
    const itemsBlock = el('div', { className: 'account-receipt-items' });
    for (const item of order.items || []) {
      itemsBlock.appendChild(
        el('div', { className: 'account-receipt-item-row' }, [
          el('div', {}, [
            el('strong', { textContent: `${item.quantity} × ${item.name}` }),
            item.customization
              ? el('p', { className: 'cart-item-custom', textContent: `Grabado: "${item.customization}"` })
              : null,
          ]),
          el('span', { className: 'mono', textContent: fmtMoney(item.lineSubtotal) }),
        ]),
      );
    }

    return el('div', { className: 'account-receipt-box' }, [
      el('div', { className: 'account-receipt-top' }, [
        el('div', {}, [
          el('p', { className: 'field-help', textContent: 'Recibo Oficial de Pedido' }),
          el('p', { className: 'receipt-id', textContent: order.id }),
        ]),
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          textContent: 'Volver a mis pedidos',
          onClick: () => {
            state.selectedReceipt = null;
            renderModal();
          },
        }),
      ]),
      el('div', { className: 'account-receipt-meta' }, [
        el('p', { textContent: `Fecha: ${formatDateTime(order.createdAt)}` }),
        el('p', { textContent: `Estado del pedido: ${order.status}` }),
        el('p', { textContent: `Estado de pago: ${order.paymentStatus} (${order.paymentMethod})` }),
        el('p', { textContent: `Titular: ${order.customer?.name || '—'}` }),
        el('p', { textContent: `Teléfono / WhatsApp: ${order.customer?.phone || '—'}` }),
        el('p', { textContent: `Dirección de entrega: ${order.customer?.address || '—'}` }),
        order.customer?.reference
          ? el('p', { textContent: `Referencia: ${order.customer.reference}` })
          : null,
        typeof order.customer?.mapUrl === 'string' &&
        order.customer.mapUrl.startsWith('https://')
          ? el('div', { className: 'receipt-map-action' }, [
              el('a', {
                href: order.customer.mapUrl,
                target: '_blank',
                rel: 'noopener noreferrer',
                className: 'btn btn-secondary btn-sm',
                textContent: 'Ver ubicación en mapa',
              }),
            ])
          : null,
      ]),
      itemsBlock,
      el('div', { className: 'cart-summary-box' }, [
        el('div', { className: 'summary-row' }, [
          el('span', { textContent: 'Subtotal' }),
          el('span', { className: 'mono', textContent: fmtMoney(order.totals?.subtotal ?? 0) }),
        ]),
        el('div', { className: 'summary-row' }, [
          el('span', { textContent: 'ITBIS' }),
          el('span', { className: 'mono', textContent: fmtMoney(order.totals?.tax ?? 0) }),
        ]),
        el('div', { className: 'summary-row' }, [
          el('span', { textContent: 'Envío' }),
          el('span', {
            className: 'mono',
            textContent:
              Number(order.totals?.shipping ?? 0) === 0
                ? 'Cortesía (RD$ 0.00)'
                : fmtMoney(order.totals?.shipping ?? 0),
          }),
        ]),
        el('div', { className: 'summary-row summary-row--total' }, [
          el('span', { textContent: 'Total oficial' }),
          el('span', { className: 'mono', textContent: fmtMoney(order.totals?.total ?? 0) }),
        ]),
      ]),
    ]);
  }

  function renderAccountOrdersTab() {
    if (state.loadingReceipt) {
      bodyEl.appendChild(
        el('div', { className: 'empty-state' }, [
          el('p', { textContent: 'Cargando recibo oficial...' }),
        ]),
      );
      return;
    }

    if (state.selectedReceipt) {
      bodyEl.appendChild(renderOrderReceiptDetail(state.selectedReceipt));
      return;
    }

    if (state.ordersLoading && !state.ordersLoaded) {
      bodyEl.appendChild(
        el('div', { className: 'empty-state' }, [
          el('p', { textContent: 'Cargando historial de pedidos...' }),
        ]),
      );
      return;
    }

    if (!state.orders || state.orders.length === 0) {
      bodyEl.appendChild(
        el('div', { className: 'empty-state' }, [
          el('h3', { textContent: 'Aún no tienes pedidos registrados' }),
          el('p', {
            textContent:
              'Cuando completes una compra en MICCI The Shop Empire, verás aquí cada orden, su estado y tu recibo oficial.',
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            textContent: 'Explorar colección',
            onClick: () => {
              closeModal();
              document.getElementById('section-catalog')?.scrollIntoView({ behavior: 'smooth' });
            },
          }),
        ]),
      );
      return;
    }

    const list = el('div', { className: 'account-order-list' });
    for (const order of state.orders) {
      const itemsText = (order.items || [])
        .map((i) => `${i.quantity}× ${i.name}${i.customization ? ` ("${i.customization}")` : ''}`)
        .join(' · ');

      list.appendChild(
        el('article', { className: 'account-order-card' }, [
          el('div', { className: 'account-order-header' }, [
            el('div', {}, [
              el('p', { className: 'receipt-id', textContent: order.id }),
              el('p', { className: 'field-help', textContent: formatDateTime(order.createdAt) }),
            ]),
            el('strong', { className: 'mono', textContent: fmtMoney(order.totals?.total ?? 0) }),
          ]),
          el('div', { className: 'account-order-status-row' }, [
            el('span', { textContent: `Pedido: ${order.status}` }),
            el('span', { 'aria-hidden': 'true', textContent: '·' }),
            el('span', { textContent: `Pago: ${order.paymentStatus}` }),
          ]),
          el('p', { className: 'account-order-items', textContent: itemsText }),
          el('div', { className: 'account-order-footer' }, [
            el('span', { className: 'field-help', textContent: order.paymentMethod || '' }),
            el('button', {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              textContent: 'Ver recibo oficial',
              onClick: () => openOrderReceipt(order.id),
            }),
          ]),
        ]),
      );
    }

    bodyEl.appendChild(list);
  }

  function renderAccountProfileTab() {
    const user = state.user;
    const pwdState = state.pwdChangeOtp;

    const infoCard = el('div', { className: 'account-info-card' }, [
      el('div', { className: 'account-info-row' }, [
        el('span', { className: 'field-label', textContent: 'Nombre' }),
        el('span', { textContent: user?.name || '' }),
      ]),
      el('div', { className: 'account-info-row' }, [
        el('span', { className: 'field-label', textContent: 'Correo electrónico' }),
        el('span', { className: 'mono', textContent: user?.email || '' }),
      ]),
    ]);

    const currentPwdInput = el('input', {
      id: 'account-pwd-current',
      type: 'password',
      className: 'field-input',
      required: 'required',
      autocomplete: 'current-password',
      placeholder: 'Tu contraseña actual',
    });

    const reqBtn = el('button', {
      type: 'submit',
      className: 'btn btn-secondary btn-sm',
      textContent: 'Enviar código de verificación al correo',
    });

    const requestForm = el(
      'form',
      {
        className: 'account-form-stack account-section-divider',
        onSubmit: async (ev) => {
          ev.preventDefault();
          if (state.submitting) return;
          setAlert('');
          state.submitting = true;
          reqBtn.disabled = true;
          try {
            const res = await accountApi.requestPasswordChange(currentPwdInput.value);
            state.pwdChangeOtp = {
              requested: true,
              challengeId: res.challengeId,
              maskedEmail: res.maskedEmail,
              devOtpPreview: res.devOtpPreview || null,
            };
            renderModal();
            startCooldown('pwdChange', res.resendCooldownSeconds || 60);
            setAlert('Código de 6 dígitos enviado a tu correo.', 'success');
          } catch (err) {
            setAlert(err instanceof Error ? err.message : 'No fue posible enviar el código.');
          } finally {
            state.submitting = false;
            if (state.view === 'account' && state.accountTab === 'profile') {
              reqBtn.disabled = false;
            }
          }
        },
      },
      [
        el('h3', { className: 'checkout-section-title', textContent: 'Cambiar contraseña' }),
        el('p', {
          className: 'field-help',
          textContent:
            'Por seguridad, enviaremos un código de 6 dígitos a tu correo antes de guardar la nueva contraseña.',
        }),
        el('div', { className: 'field-group' }, [
          el('label', { className: 'field-label', for: 'account-pwd-current', textContent: 'Contraseña actual' }),
          currentPwdInput,
        ]),
        reqBtn,
      ],
    );

    bodyEl.append(infoCard, requestForm);

    if (pwdState.requested) {
      const codeInput = el('input', {
        id: 'account-pwd-otp-code',
        type: 'text',
        className: 'field-input mono',
        inputmode: 'numeric',
        pattern: '[0-9]{6}',
        maxlength: '6',
        autocomplete: 'one-time-code',
        required: 'required',
        placeholder: '000000',
      });

      const newPwdInput = el('input', {
        id: 'account-pwd-new',
        type: 'password',
        className: 'field-input',
        required: 'required',
        autocomplete: 'new-password',
        placeholder: 'Mín. 10 caracteres, mayúscula, minúscula y número',
      });

      const confirmBtn = el('button', {
        type: 'submit',
        className: 'btn btn-primary btn-sm',
        textContent: 'Confirmar cambio de contraseña',
      });

      const cooldownRemaining = state.cooldowns.pwdChange.remaining;
      const resendBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        'data-resend-btn': 'pwdChange',
        disabled: cooldownRemaining > 0 ? 'disabled' : undefined,
        textContent:
          cooldownRemaining > 0 ? `Reenviar código (${cooldownRemaining}s)` : 'Reenviar código',
        onClick: async () => {
          setAlert('');
          try {
            const res = await accountApi.resendPasswordChangeOtp(pwdState.challengeId);
            state.pwdChangeOtp = { ...pwdState, devOtpPreview: res.devOtpPreview || null };
            renderModal();
            startCooldown('pwdChange', res.resendCooldownSeconds || 60);
            setAlert('Se envió un nuevo código de 6 dígitos a tu correo.', 'success');
          } catch (err) {
            if (err?.data?.retryAfterSeconds) {
              startCooldown('pwdChange', err.data.retryAfterSeconds);
            }
            setAlert(err instanceof Error ? err.message : 'No fue posible reenviar el código.');
          }
        },
      });

      const confirmForm = el(
        'form',
        {
          className: 'account-form-stack account-section-divider',
          onSubmit: async (ev) => {
            ev.preventDefault();
            if (state.submitting) return;
            setAlert('');
            state.submitting = true;
            confirmBtn.disabled = true;
            try {
              const res = await accountApi.confirmPasswordChange({
                challengeId: pwdState.challengeId,
                code: codeInput.value.replace(/\s+/g, ''),
                newPassword: newPwdInput.value,
              });
              stopCooldown('pwdChange');
              state.pwdChangeOtp = {
                requested: false,
                challengeId: '',
                maskedEmail: '',
                devOtpPreview: null,
              };
              renderModal();
              setAlert(res.message || 'Contraseña actualizada correctamente.', 'success');
              onToast?.('Contraseña actualizada correctamente.', 'success');
            } catch (err) {
              setAlert(err instanceof Error ? err.message : 'No fue posible actualizar la contraseña.');
            } finally {
              state.submitting = false;
              if (state.view === 'account' && state.accountTab === 'profile') {
                confirmBtn.disabled = false;
              }
            }
          },
        },
        [
          el('p', {
            className: 'field-help',
            textContent: `Ingresa el código enviado a ${pwdState.maskedEmail || 'tu correo'} y tu nueva contraseña.`,
          }),
          buildDevOtpBox(pwdState.devOtpPreview),
          el('div', { className: 'field-group' }, [
            el('label', { className: 'field-label', for: 'account-pwd-otp-code', textContent: 'Código de 6 dígitos' }),
            codeInput,
          ]),
          el('div', { className: 'field-group' }, [
            el('label', { className: 'field-label', for: 'account-pwd-new', textContent: 'Nueva contraseña' }),
            newPwdInput,
          ]),
          el('div', { className: 'account-otp-actions' }, [confirmBtn, resendBtn]),
        ],
      );

      bodyEl.appendChild(confirmForm);
    }
  }

  function renderAccountView() {
    if (eyebrowEl) eyebrowEl.textContent = 'Área Personal';
    if (titleEl) titleEl.textContent = 'Mi cuenta';

    const profileActions = [];
    if (typeof state.workspaceUrl === 'string' && state.workspaceUrl.startsWith('/')) {
      profileActions.push(
        el('a', {
          href: state.workspaceUrl,
          className: 'btn btn-primary btn-sm',
          textContent: state.workspaceLabel || 'Continuar',
        }),
      );
    }
    profileActions.push(
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        textContent: 'Cerrar sesión',
        onClick: async () => {
          try {
            await accountApi.logout();
          } catch {
            // Continuar cierre local
          }
          setCsrfToken('');
          state.user = null;
          state.workspaceUrl = null;
          state.workspaceLabel = null;
          state.orders = [];
          state.ordersLoaded = false;
          state.selectedReceipt = null;
          state.pwdChangeOtp = {
            requested: false,
            challengeId: '',
            maskedEmail: '',
            devOtpPreview: null,
          };
          stopCooldown('pwdChange');
          updateTriggerLabels();
          onAuthChange?.(null);
          onToast?.('Sesión cerrada correctamente.');
          closeModal();
        },
      }),
    );

    const profileBar = el('div', { className: 'account-profile-bar' }, [
      el('div', {}, [
        el('p', { className: 'account-profile-name', textContent: state.user?.name || '' }),
        el('p', { className: 'field-help mono', textContent: state.user?.email || '' }),
      ]),
      el('div', { className: 'account-profile-actions' }, profileActions),
    ]);

    const tabs = el('div', { className: 'account-tabs', role: 'tablist' }, [
      el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(state.accountTab === 'orders'),
        className: `account-tab-btn${state.accountTab === 'orders' ? ' is-active' : ''}`,
        textContent: 'Mis pedidos',
        onClick: () => {
          setAlert('');
          state.accountTab = 'orders';
          state.selectedReceipt = null;
          renderModal();
          loadOrders();
        },
      }),
      el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(state.accountTab === 'profile'),
        className: `account-tab-btn${state.accountTab === 'profile' ? ' is-active' : ''}`,
        textContent: 'Mis datos y contraseña',
        onClick: () => {
          setAlert('');
          state.accountTab = 'profile';
          renderModal();
        },
      }),
    ]);

    bodyEl.append(profileBar, tabs);
    if (state.accountTab === 'orders') {
      renderAccountOrdersTab();
    } else {
      renderAccountProfileTab();
    }
  }

  function renderModal() {
    if (!bodyEl) return;
    bodyEl.replaceChildren();
    if (state.view === 'account' && state.user) {
      renderAccountView();
    } else if (state.view === 'register') {
      renderRegisterView();
    } else if (state.view === 'register_otp') {
      renderRegisterOtpView();
    } else if (state.view === 'reset') {
      renderResetView();
    } else {
      renderLoginView();
    }
  }

  async function init() {
    updateTriggerLabels();
    try {
      const me = await accountApi.session();
      if (me && me.authenticated && me.user) {
        state.user = me.user;
        state.workspaceUrl = typeof me.workspaceUrl === 'string' ? me.workspaceUrl : null;
        state.workspaceLabel = typeof me.workspaceLabel === 'string' ? me.workspaceLabel : null;
        updateTriggerLabels();
        onAuthChange?.(state.user);
      }
    } catch {
      state.user = null;
      state.workspaceUrl = null;
      state.workspaceLabel = null;
      updateTriggerLabels();
    }

    // Si el servidor redirigió con ?cuenta=login, abrir directamente el acceso unificado
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('cuenta') === 'login') {
        params.delete('cuenta');
        const nextQs = params.toString();
        const cleanUrl = `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}${window.location.hash}`;
        window.history.replaceState({}, '', cleanUrl);
        openModal('login');
      }
    } catch {
      // Ignorar errores de history
    }
  }

  headerBtnEl?.addEventListener('click', () => openModal(null, headerBtnEl));
  mobileBtnEl?.addEventListener('click', () => {
    closeMobileMenu?.();
    openModal(null, mobileBtnEl);
  });
  closeBtnEl?.addEventListener('click', closeModal);
  overlayEl?.addEventListener('click', (ev) => {
    if (ev.target === overlayEl) closeModal();
  });
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && state.isOpen) {
      closeModal();
    }
  });

  return {
    init,
    openModal,
    closeModal,
    getUser: () => state.user,
    refreshOrdersIfSignedIn: () => {
      if (state.user) {
        state.ordersLoaded = false;
        loadOrders();
      }
    },
    refreshCurrencyView: () => {
      if (state.isOpen && state.view === 'account') {
        renderModal();
      }
    },
  };
}
