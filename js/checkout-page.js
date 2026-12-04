/**
 * NT Eleganz — Luxury Dedicated Checkout Controller (Checkout Transparente)
 * Processamento Direto no Checkout (Mercado Pago: Pix com QR Code na tela & Cartão em até 12x)
 * Sem redirecionamento para fora do site.
 */

(function () {
  'use strict';

  // ── Constantes & Estado ──
  const CART_STORAGE_KEY = 'ntCartItems';
  const CUSTOMER_STORAGE_KEY = 'nte_saved_customer';
  const WHATSAPP_NUMBER = '5575999283496';
  const MP_PUBLIC_KEY = 'APP_USR-c8d843d2-e8c4-4509-93a5-6c7a38be819e';

  let cartItems = [];
  let subtotal = 0;
  let shippingMethods = [];
  let selectedShipping = null;
  let selectedPaymentMethod = 'infinitepay'; // 'infinitepay'

  let mpInstance = null;
  let pollingInterval = null;
  let countdownInterval = null;
  let currentPaymentId = null;
  let currentOrderCode = null;

  const DEFAULT_CHECKOUT_BUILDER = {
    steps: {
      identificacao: true,
      endereco: true,
      frete: true,
      resumo: true,
    },
    fields: {
      name: true,
      email: true,
      phone: true,
      cpf: true,
      cep: true,
      street: true,
      number: true,
      complement: true,
      neighborhood: true,
      city: true,
      state: true,
    },
  };

  let checkoutBuilderConfig = {
    steps: { ...DEFAULT_CHECKOUT_BUILDER.steps },
    fields: { ...DEFAULT_CHECKOUT_BUILDER.fields },
  };

  function normalizeCheckoutBuilderConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const rawSteps = src.steps && typeof src.steps === 'object' ? src.steps : {};
    const rawFields = src.fields && typeof src.fields === 'object' ? src.fields : {};
    const steps = {};
    const fields = {};
    Object.keys(DEFAULT_CHECKOUT_BUILDER.steps).forEach((k) => {
      steps[k] = Object.prototype.hasOwnProperty.call(rawSteps, k)
        ? Boolean(rawSteps[k])
        : DEFAULT_CHECKOUT_BUILDER.steps[k];
    });
    Object.keys(DEFAULT_CHECKOUT_BUILDER.fields).forEach((k) => {
      fields[k] = Object.prototype.hasOwnProperty.call(rawFields, k)
        ? Boolean(rawFields[k])
        : DEFAULT_CHECKOUT_BUILDER.fields[k];
    });
    return { steps, fields };
  }

  function isStepEnabled(stepNum) {
    if (stepNum === 1) return Boolean(checkoutBuilderConfig.steps.identificacao);
    if (stepNum === 2) return Boolean(checkoutBuilderConfig.steps.endereco || checkoutBuilderConfig.steps.frete);
    if (stepNum === 3) {
      return Boolean(checkoutBuilderConfig.steps.resumo) ||
        (!checkoutBuilderConfig.steps.identificacao && !checkoutBuilderConfig.steps.endereco && !checkoutBuilderConfig.steps.frete);
    }
    return true;
  }

  function getEnabledSteps() {
    return [1, 2, 3].filter(isStepEnabled);
  }

  function getFirstEnabledStep() {
    const list = getEnabledSteps();
    return list.length ? list[0] : 3;
  }

  function getLastEnabledStep() {
    const list = getEnabledSteps();
    return list.length ? list[list.length - 1] : 3;
  }

  function getNextEnabledStep(fromStep) {
    const list = getEnabledSteps();
    const next = list.find((s) => s > fromStep);
    return next || getLastEnabledStep();
  }

  function getPrevEnabledStep(fromStep) {
    const list = getEnabledSteps();
    const prev = [...list].reverse().find((s) => s < fromStep);
    return prev || getFirstEnabledStep();
  }

  function toggleFieldVisibility(inputId, visible, defaultRequired) {
    const inputEl = document.getElementById(inputId);
    if (!inputEl) return;
    if (visible) {
      if (defaultRequired) inputEl.setAttribute('required', 'required');
      else inputEl.removeAttribute('required');
    } else {
      inputEl.removeAttribute('required');
    }
    const groupEl = inputId === 'chk-cep'
      ? inputEl.closest('.chk-cep-row')
      : inputEl.closest('.chk-input-group');
    if (groupEl) {
      groupEl.style.display = visible ? '' : 'none';
    }
  }

  function applyCheckoutBuilderConfig(rawBuilder) {
    checkoutBuilderConfig = normalizeCheckoutBuilderConfig(rawBuilder);
    const { steps, fields } = checkoutBuilderConfig;

    // 1. Campos individuais da Etapa 1 (Identificação)
    toggleFieldVisibility('chk-name', fields.name, true);
    toggleFieldVisibility('chk-email', fields.email, true);
    toggleFieldVisibility('chk-phone', fields.phone, true);
    toggleFieldVisibility('chk-cpf', fields.cpf, true);

    // 2. Campos individuais da Etapa 2 (Endereço)
    toggleFieldVisibility('chk-cep', fields.cep, true);
    if (!fields.cep) {
      const cepSearchBox = document.getElementById('chk-cep-search-box');
      if (cepSearchBox) cepSearchBox.style.display = 'none';
    }
    toggleFieldVisibility('chk-street', fields.street, true);
    toggleFieldVisibility('chk-number', fields.number, true);
    toggleFieldVisibility('chk-complement', fields.complement, false);
    toggleFieldVisibility('chk-neighborhood', fields.neighborhood, true);
    toggleFieldVisibility('chk-city', fields.city, true);
    toggleFieldVisibility('chk-state', fields.state, true);

    // 3. Subcards da Etapa 2 (Endereço e Frete)
    const stageFreteGrid = document.querySelector('#stage-frete .chk-stage-grid-frete');
    const cardEnd = document.getElementById('card-endereco');
    const cardFrete = document.getElementById('card-frete');
    if (cardEnd) cardEnd.style.display = steps.endereco ? 'block' : 'none';
    if (cardFrete) cardFrete.style.display = steps.frete ? 'block' : 'none';
    if (stageFreteGrid) {
      stageFreteGrid.style.gridTemplateColumns = (steps.endereco && steps.frete) ? '' : '1fr';
    }

    if (!steps.frete && !selectedShipping) {
      selectedShipping = { id: 'free_default', name: 'Frete Padrão', deadline: 'A combinar', price: 0 };
    }

    // 4. Etapa 3: Resumo & Revisão
    const cardRev = document.getElementById('card-revisao');
    if (cardRev) cardRev.style.display = steps.resumo ? 'block' : 'none';

    // 5. Stepper superior: oculta passos desabilitados e renumera os visíveis
    const step1Node = document.getElementById('step-node-1');
    const step2Node = document.getElementById('step-node-2');
    const step3Node = document.getElementById('step-node-3');
    const dividers = document.querySelectorAll('.chk-steps-tracker .chk-step-divider');

    const step1On = isStepEnabled(1);
    const step2On = isStepEnabled(2);
    const step3On = isStepEnabled(3);
    const lastStep = getLastEnabledStep();

    if (step1Node) step1Node.style.display = step1On ? '' : 'none';
    if (step2Node) step2Node.style.display = step2On ? '' : 'none';
    if (step3Node) step3Node.style.display = step3On ? '' : 'none';
    if (dividers[0]) dividers[0].style.display = (step1On && (step2On || step3On)) ? '' : 'none';
    if (dividers[1]) dividers[1].style.display = (step2On && step3On) ? '' : 'none';

    if (step2Node) {
      const lbl2 = step2Node.querySelector('.chk-step-label');
      if (lbl2) {
        if (steps.endereco && steps.frete) lbl2.textContent = 'Endereço e Frete';
        else if (steps.endereco) lbl2.textContent = 'Endereço';
        else lbl2.textContent = 'Frete';
      }
    }
    if (step3Node) {
      const lbl3 = step3Node.querySelector('.chk-step-label');
      if (lbl3) lbl3.textContent = steps.resumo ? 'Resumo do Pedido' : 'Finalizar Pedido';
    }

    let badgeIdx = 1;
    [
      { step: 1, node: step1Node, on: step1On },
      { step: 2, node: step2Node, on: step2On },
      { step: 3, node: step3Node, on: step3On },
    ].forEach((entry) => {
      if (entry.node && entry.on) {
        const badge = entry.node.querySelector('.chk-step-badge');
        if (badge) badge.textContent = String(badgeIdx++);
      }
    });

    // 6. Botões de Voltar, Avançar e posicionamento dinâmico do botão Finalizar Pedido
    const btnStep1 = document.getElementById('chk-btn-step-1');
    const btnStep1Footer = btnStep1 ? btnStep1.closest('.chk-card-footer') : null;
    const btnStep2 = document.getElementById('chk-btn-step-2');
    const stage2Footer = btnStep2 ? btnStep2.closest('.chk-card-footer-between') : null;
    const btnBack1 = document.getElementById('chk-btn-back-1');
    const btnBack2 = document.getElementById('chk-btn-back-2');
    const actionBlock = document.getElementById('chk-review-action-block');

    if (btnBack1) btnBack1.style.display = step1On ? '' : 'none';
    if (btnBack2) btnBack2.style.display = (step1On || step2On) ? '' : 'none';

    if (btnStep1Footer) btnStep1Footer.style.display = (lastStep === 1) ? 'none' : '';
    if (btnStep1) btnStep1.style.display = (lastStep === 1) ? 'none' : '';

    if (btnStep2) btnStep2.style.display = (lastStep === 2) ? 'none' : '';
    if (stage2Footer) {
      stage2Footer.style.display = (lastStep === 2 && !step1On) ? 'none' : '';
    }

    if (actionBlock) {
      actionBlock.style.display = '';
      if (lastStep === 1) {
        const card1Body = document.querySelector('#card-identificacao .chk-card-body');
        if (card1Body) {
          actionBlock.style.marginTop = '20px';
          card1Body.appendChild(actionBlock);
        }
      } else if (lastStep === 2) {
        const stage2 = document.getElementById('stage-frete');
        if (stage2) {
          actionBlock.style.marginTop = '18px';
          stage2.appendChild(actionBlock);
        }
      } else {
        const stage3 = document.getElementById('stage-pagamento');
        if (stage3) {
          actionBlock.style.marginTop = '18px';
          stage3.appendChild(actionBlock);
        }
      }
    }
  }

  async function loadCheckoutBuilderConfig() {
    try {
      const res = await fetch('/api/checkout_settings.php?_=' + Date.now());
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (data && data.settings && data.settings.builder) {
        applyCheckoutBuilderConfig(data.settings.builder);
        return;
      }
    } catch (_) {}
    applyCheckoutBuilderConfig(DEFAULT_CHECKOUT_BUILDER);
  }

  // ── Utilitários Monetários ──
  function fmtMoney(val) {
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(val || 0);
  }

  function parsePrice(val) {
    if (typeof val === 'number') return val;
    if (!val) return 0;
    const clean = String(val).replace(/[^\d,.]/g, '');
    if (clean.includes(',')) {
      return parseFloat(clean.replace(/\./g, '').replace(',', '.')) || 0;
    }
    return parseFloat(clean) || 0;
  }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[c]);
  }

  // ── Sanitizador Global Anti-Emoji (Checkout 100% Livre de Emojis) ──
  function stripEmojis(str) {
    if (!str || typeof str !== 'string') return '';
    return str
      .replace(/[\u{10000}-\u{10ffff}\u{2600}-\u{27bf}\u{fe00}-\u{fe0f}]/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ── Sanitização e Máscaras de Telefone e Documentos BR ──
  function cleanPhoneDigitsBR(value) {
    let digits = String(value || '').replace(/\D/g, '');
    if (!digits) return '';

    // Se tem 12 ou 13 dígitos e começa com 55 (DDI do Brasil):
    if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
      digits = digits.slice(2);
    }
    // Se tem 11 dígitos, começa com 55 e os dígitos 2 e 3 são um DDD brasileiro válido (ex: 5575..., 5511..., 5521...):
    else if (digits.length === 11 && digits.startsWith('55') && digits[2] !== '9') {
      digits = digits.slice(2);
    }
    // Se o usuário digitou 55 seguido do DDD (4 dígitos ou mais, ex: 5575...):
    else if (digits.length >= 4 && digits.startsWith('55') && parseInt(digits.slice(2, 4), 10) >= 11) {
      digits = digits.slice(2);
    }
    // Se tem mais de 13 dígitos e começa com 55:
    else if (digits.length > 13 && digits.startsWith('55')) {
      digits = digits.slice(2);
    }

    return digits;
  }

  function maskPhone(v) {
    let digits = cleanPhoneDigitsBR(v);
    if (!digits) return '';
    if (digits.length > 11) digits = digits.slice(0, 11);

    if (digits.length === 11) {
      return digits.replace(/^(\d{2})(\d{5})(\d{4})$/, '($1) $2-$3');
    }
    if (digits.length === 10) {
      return digits.replace(/^(\d{2})(\d{4})(\d{4})$/, '($1) $2-$3');
    }
    if (digits.length > 6) {
      return digits.replace(/^(\d{2})(\d{4,5})(\d{0,4})$/, '($1) $2-$3');
    }
    if (digits.length > 2) {
      return digits.replace(/^(\d{2})(\d{0,5})$/, '($1) $2');
    }
    return digits;
  }

  function maskCPF(v) {
    v = v.replace(/\D/g, '');
    if (v.length > 11) v = v.substring(0, 11);
    return v.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4')
            .replace(/(\d{3})(\d{3})(\d{1,3})/, '$1.$2.$3')
            .replace(/(\d{3})(\d{1,3})/, '$1.$2');
  }

  function maskCEP(v) {
    v = v.replace(/\D/g, '');
    if (v.length > 8) v = v.substring(0, 8);
    return v.replace(/^(\d{5})(\d)/, '$1-$2');
  }

  function maskCardNumber(v) {
    v = v.replace(/\D/g, '');
    if (v.length > 16) v = v.substring(0, 16);
    return v.replace(/(\d{4})(?=\d)/g, '$1 ');
  }

  function maskExpiry(v) {
    v = v.replace(/\D/g, '');
    if (v.length > 4) v = v.substring(0, 4);
    if (v.length >= 3) return v.replace(/^(\d{2})(\d{1,2})$/, '$1/$2');
    return v;
  }

  const BRAND_BADGES_HTML = {
    visa: `<svg viewBox="0 0 32 20" width="22" height="14" style="vertical-align:middle;border-radius:2px;"><rect width="32" height="20" rx="2" fill="#fff"/><path d="M13 6l-2 8H9.3L7.7 8c-.1-.3-.2-.4-.4-.5-.6-.3-1.3-.5-1.9-.7l.1-.2h3c.4 0 .7.2.8.7l.7 4.1 1.9-4.8h2zm7.4 4.8c0-1.9-2.5-2-2.5-2.8 0-.2.2-.5.7-.6.3 0 1 .1 1.8.3l.3-1.5c-.4-.2-1-.3-1.7-.3-1.8 0-3 1-3 2.3 0 1 .8 1.6 1.5 1.9.7.3 1 .5 1 .9 0 .5-.6.7-1.1.7-.9 0-1.5-.2-1.9-.4l-.3 1.5c.4.2 1.2.3 2 .3 1.9 0 3.1-1 3.2-2.4zm4.7 2.3h1.9L25.6 6h-1.5c-.3 0-.6.2-.7.5L20.8 13h1.9l.4-1h2.3l.1 1.1zm-2-2.5l1-2.6.6 2.6h-1.6zm-7.6-4.6l-1.5 7.1H12.4L13.9 6h1.6z" fill="#1434cb"/></svg> <span>VISA</span>`,
    master: `<svg viewBox="0 0 32 20" width="22" height="14" style="vertical-align:middle;border-radius:2px;"><rect width="32" height="20" rx="2" fill="#1a1a1a"/><circle cx="12" cy="10" r="6" fill="#eb001b"/><circle cx="20" cy="10" r="6" fill="#f79e1b"/><path d="M16 6a5.9 5.9 0 0 0-2.2 4 5.9 5.9 0 0 0 2.2 4 5.9 5.9 0 0 0 2.2-4A5.9 5.9 0 0 0 16 6z" fill="#ff5f00"/></svg> <span>MASTERCARD</span>`,
    elo: `<svg viewBox="0 0 32 20" width="22" height="14" style="vertical-align:middle;border-radius:2px;"><rect width="32" height="20" rx="2" fill="#000"/><path d="M11 7c.4-.1.8-.2 1.2-.2 1.6 0 3 1.1 3.2 2.6l2.3-.4c-.5-2.5-2.8-4.4-5.5-4.4-.6 0-1.2.1-1.8.3l.6 2.1z" fill="#FFF100"/><path d="M8.3 14l1.5-1.7c-.7-.6-1.1-1.4-1.1-2.4s.4-1.8 1.1-2.4L8.3 5.8C7.1 6.8 6.4 8.3 6.4 10s.7 3.2 1.9 4z" fill="#00A3DF"/><path d="M15.4 10.5c-.3 1.5-1.6 2.6-3.2 2.6-.3 0-.7-.1-1-.2l-.7 2.1c.6.2 1.2.3 1.7.3 2.7 0 5-1.9 5.5-4.4l-2.3-.4z" fill="#EE4023"/><text x="21" y="12" fill="#fff" font-family="sans-serif" font-weight="900" font-size="6.5" text-anchor="middle">elo</text></svg> <span>ELO</span>`,
    amex: `<svg viewBox="0 0 32 20" width="22" height="14" style="vertical-align:middle;border-radius:2px;"><rect width="32" height="20" rx="2" fill="#006fcf"/><path d="M6 12h1.6l.3-.7h1.8l.3.7h1.7L9.9 6.5H7.8L6 12zm2.5-2.1l.6-1.4.6 1.4H8.5zm5.4 2.1h1.6V8.2l1.4 3.8h1.1l1.4-3.8v3.8h1.6V6.5h-2.3l-1.3 3.4-1.3-3.4H13.9V12zm8.2 0H26v-1.3h-2.6v-.9h2.3v-1.3h-2.3V7.8H26V6.5h-3.9v5.5z" fill="#fff"/></svg> <span>AMEX</span>`,
    hipercard: `<svg viewBox="0 0 32 20" width="22" height="14" style="vertical-align:middle;border-radius:2px;"><rect width="32" height="20" rx="2" fill="#b3131b"/><text x="16" y="13" fill="#fff" font-family="sans-serif" font-weight="800" font-style="italic" font-size="6" text-anchor="middle">HIPER</text></svg> <span>HIPERCARD</span>`,
    default: `<span>Cartão de Crédito</span>`
  };

  function detectCardBrand(num) {
    const clean = (num || '').replace(/\D/g, '');
    if (/^4/.test(clean)) return { id: 'visa', name: 'VISA', badgeHtml: BRAND_BADGES_HTML.visa };
    if (/^(5[1-5]|222[1-9]|22[3-9]|2[3-6]|27[01]|2720)/.test(clean)) return { id: 'master', name: 'MASTERCARD', badgeHtml: BRAND_BADGES_HTML.master };
    if (/^(4011|4389|4514|4576|5041|5066|5067|509|6277|6362|6363|650|6516|6550)/.test(clean)) return { id: 'elo', name: 'ELO', badgeHtml: BRAND_BADGES_HTML.elo };
    if (/^3[47]/.test(clean)) return { id: 'amex', name: 'AMEX', badgeHtml: BRAND_BADGES_HTML.amex };
    if (/^(606282|3841)/.test(clean)) return { id: 'hipercard', name: 'HIPERCARD', badgeHtml: BRAND_BADGES_HTML.hipercard };
    return { id: 'visa', name: 'CARTÃO', badgeHtml: BRAND_BADGES_HTML.default };
  }

  // ── Mercado Pago: device fingerprint confiável ──
  // O security.js preenche window.MP_DEVICE_SESSION_ID de forma assíncrona.
  // No celular/adblock ele pode demorar; sem ele o MP marca a compra como
  // alto risco e recusa. Esperamos até ~4s antes de enviar o pagamento.
  async function getMpDeviceId(maxWaitMs = 4000) {
    const read = () => window.MP_DEVICE_SESSION_ID || (document.getElementById('deviceId')?.value || '');
    const start = Date.now();
    let id = read();
    while (!id && (Date.now() - start) < maxWaitMs) {
      await new Promise(r => setTimeout(r, 200));
      id = read();
    }
    return id || '';
  }

  // ── Mercado Pago: bandeira e emissor a partir do BIN real do cartão ──
  // Não confiar só na detecção local (ela cai para "visa" quando não
  // reconhece, e um payment_method_id errado é recusado). O MP devolve o id
  // correto e o emissor pelos 6-8 primeiros dígitos.
  async function resolveCardPaymentMethod(cardNum) {
    const clean = (cardNum || '').replace(/\D/g, '');
    const bin = clean.substring(0, 8);
    const fallback = { paymentMethodId: detectCardBrand(clean).id, issuerId: null };
    if (!window.MercadoPago || bin.length < 6) return fallback;
    try {
      if (!mpInstance) mpInstance = new window.MercadoPago(MP_PUBLIC_KEY, { locale: 'pt-BR' });
      const res = await mpInstance.getPaymentMethods({ bin });
      const pm = res && res.results && res.results[0];
      if (!pm || !pm.id) return fallback;
      let issuerId = (pm.issuer && pm.issuer.id != null) ? String(pm.issuer.id) : null;
      const needsIssuer = Array.isArray(pm.additional_info_needed) && pm.additional_info_needed.includes('issuer_id');
      if (!issuerId && needsIssuer) {
        try {
          const issuers = await mpInstance.getIssuers({ paymentMethodId: pm.id, bin });
          if (issuers && issuers[0] && issuers[0].id != null) issuerId = String(issuers[0].id);
        } catch (_) {}
      }
      return { paymentMethodId: pm.id, issuerId };
    } catch (_) {
      return fallback;
    }
  }

  // ── Mercado Pago: desafio 3-D Secure (validação do banco) ──
  // Abre um iframe com o desafio do banco. Retorna um objeto com close(),
  // ou null se os dados vierem incompletos.
  function open3DSChallenge(info) {
    const url = info && info.external_resource_url;
    const creq = info && info.creq;
    if (!url || !creq) return null;
    const overlay = document.createElement('div');
    overlay.id = 'chk-3ds-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(10,10,12,.72);display:flex;align-items:center;justify-content:center;z-index:99999;padding:16px;';
    overlay.innerHTML =
      '<div style="background:#fff;border-radius:14px;max-width:460px;width:100%;overflow:hidden;box-shadow:0 24px 70px rgba(0,0,0,.45)">' +
        '<div style="padding:14px 18px;font:600 14px/1.3 system-ui,sans-serif;border-bottom:1px solid #eee;color:#111">Validação de segurança do seu banco</div>' +
        '<iframe name="chk3dsFrame" title="Autenticação do banco" style="width:100%;height:480px;border:0;display:block;background:#fff"></iframe>' +
      '</div>';
    document.body.appendChild(overlay);
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = url;
    form.target = 'chk3dsFrame';
    form.style.display = 'none';
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = 'creq';
    input.value = creq;
    form.appendChild(input);
    document.body.appendChild(form);
    form.submit();
    return { close() { try { overlay.remove(); form.remove(); } catch (_) {} } };
  }

  // Consulta o status do pagamento até aprovar/recusar (após o desafio 3DS).
  async function pollCardPaymentStatus(paymentId, orderCode = '', maxMs = 180000) {
    const start = Date.now();
    while ((Date.now() - start) < maxMs) {
      await new Promise(r => setTimeout(r, 3000));
      try {
        const r = await fetch('/api/mercadopago.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'check_payment', paymentId, orderCode })
        });
        const d = await r.json();
        if (d.stockConflict || d.stockUnavailable) {
          return {
            resolved: true,
            approved: false,
            stockConflict: !!d.stockConflict,
            stockUnavailable: !!d.stockUnavailable,
            error: d.error || d.stockMessage || 'Peça adquirida por outro cliente.',
            data: d
          };
        }
        if (d.isApproved || d.status === 'approved') return { resolved: true, approved: true, data: d };
        if (d.status === 'rejected' || d.status === 'cancelled' || d.status === 'refunded') {
          return { resolved: true, approved: false, data: d };
        }
      } catch (_) {}
    }
    return { resolved: false, approved: false };
  }

  // Quando o cartão é recusado por risco, não perder a venda: leva ao Pix.
  function offerPixFallback(reasonMsg) {
    const msg = (reasonMsg || 'Seu banco não autorizou a compra no cartão.') +
      '\n\nVamos finalizar pelo Pix, que é aprovado na hora — toque em "Entendi" para gerar o código.';
    nteAlert(msg, {
      title: 'Cartão não autorizado',
      tone: 'warning',
      onClose: () => {
        try { if (typeof selectMethod === 'function') selectMethod('pix'); } catch (_) {}
        try { submitPixPayment(); } catch (_) {}
      }
    });
  }

  // ── IndexedDB para Hidratação de Imagens Salvas no Carrinho ──
  async function loadIndexedDbImage(key) {
    if (!window.indexedDB || !key) return '';
    return new Promise(resolve => {
      try {
        const req = indexedDB.open('nte_cart_images', 1);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('images')) return resolve('');
          const tx = db.transaction('images', 'readonly');
          const getReq = tx.objectStore('images').get(key);
          getReq.onsuccess = () => resolve(getReq.result || '');
          getReq.onerror = () => resolve('');
        };
        req.onerror = () => resolve('');
      } catch (e) {
        resolve('');
      }
    });
  }

  /**
   * Preço VIP só vale para itens que entraram no carrinho pela Coleção VIP
   * (vipPricing) e só com sessão VIP ativa — a mesma regra do servidor, que
   * recalcula o valor cobrado. Itens normais ficam sempre com o preço normal.
   */
  /**
   * Sincroniza os preços de TODOS os itens do carrinho com o catálogo ao vivo
   * (/api/products.php), evitando preços antigos presos no localStorage quando
   * o lojista altera o valor de um produto. Aplica desconto VIP somente se
   * item.vipPricing === true e sessão VIP ativa.
   */
  async function syncLiveCartPrices() {
    if (!Array.isArray(cartItems) || !cartItems.length) return false;
    const hasVipSession = !!localStorage.getItem('nte_vip_token') && localStorage.getItem('nte_vip_active') === 'true';
    try {
      const res = await fetch('/api/products.php?_=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) return false;
      const payload = await res.json();
      const list = Array.isArray(payload) ? payload : (payload?.products || []);
      if (!Array.isArray(list) || !list.length) return false;

      const byId = new Map();
      const byName = new Map();
      list.forEach(p => {
        if (p?.id) byId.set(String(p.id), p);
        if (p?.name) byName.set(String(p.name).trim().toLowerCase(), p);
      });

      let changed = false;
      cartItems.forEach(item => {
        const rawId = String(item.id ?? item.productId ?? '').trim();
        const rawName = String(item.name || '').trim().toLowerCase();
        const product = (rawId && byId.get(rawId)) || (rawName && byName.get(rawName)) || null;
        if (!product) return;

        if (!item.id && product.id) {
          item.id = product.id;
          changed = true;
        }

        const base = parsePrice(product.price) || Number(product.priceNum) || 0;
        if (!base || base <= 0) return;

        const pct = Math.max(0, Math.min(90, Math.round(Number(product.vipDiscountPercent) || 0)));
        let nextPriceNum = base;
        if (item.vipPricing === true && hasVipSession && pct > 0) {
          item.vipDiscountPercent = pct;
          nextPriceNum = Math.round(base * (100 - pct)) / 100;
        } else if (item.vipPricing === true) {
          delete item.vipDiscountPercent;
        }

        const nextFormatted = fmtMoney(nextPriceNum);
        const currentNum = parsePrice(item.price);
        if (Math.abs(currentNum - nextPriceNum) > 0.009 || item.price !== nextFormatted || Number(item.priceNum) !== nextPriceNum) {
          item.priceNum = nextPriceNum;
          item.price = nextFormatted;
          changed = true;
        }
      });

      if (changed) {
        try {
          localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cartItems));
        } catch (_) {}
      }
      return changed;
    } catch (e) {
      return false;
    }
  }

  /**
   * Valida ao vivo contra o catálogo do servidor se todos os itens no carrinho
   * continuam disponíveis em estoque (proteção contra peça única vendida).
   */
  async function checkLiveCartStockAvailability() {
    if (!Array.isArray(cartItems) || cartItems.length === 0) {
      return { ok: true, unavailable: [], message: '' };
    }

    try {
      const res = await fetch('/api/products.php', { cache: 'no-store' });
      if (!res.ok) return { ok: true, unavailable: [], message: '' };
      const payload = await res.json();
      const list = Array.isArray(payload) ? payload : (payload?.products || []);
      if (!Array.isArray(list) || !list.length) return { ok: true, unavailable: [], message: '' };

      const byId = new Map();
      const byName = new Map();
      list.forEach(p => {
        if (p?.id) byId.set(String(p.id), p);
        if (p?.name) byName.set(String(p.name).trim().toLowerCase(), p);
      });

      const groupedQty = new Map();
      cartItems.forEach(item => {
        const pId = String(item.id ?? item.productId ?? '').trim();
        const pName = String(item.name || '').trim().toLowerCase();
        const cat = (pId && byId.get(pId)) || (pName && byName.get(pName)) || null;
        if (!cat) return;
        const key = String(cat.id || pId || pName);
        const curr = groupedQty.get(key) || { product: cat, qty: 0 };
        curr.qty += Math.max(1, Number(item.qty) || 1);
        groupedQty.set(key, curr);
      });

      const unavailable = [];
      groupedQty.forEach(({ product, qty }) => {
        const stk = Number(product.stock ?? 0);
        const avail = product.inStock !== false && product.available !== false && Number.isFinite(stk) && stk > 0;
        if (!avail || stk < qty) {
          unavailable.push({
            id: product.id,
            name: product.name,
            requestedQty: qty,
            availableStock: Math.max(0, Number.isFinite(stk) ? stk : 0)
          });
        }
      });

      const bannerId = 'chk-stock-alert-banner';
      let banner = document.getElementById(bannerId);
      const container = document.getElementById('chk-items-container');

      if (unavailable.length > 0) {
        const first = unavailable[0];
        const msg = first.availableStock <= 0
          ? `O produto "${first.name}" acabou de ser vendido e não está mais disponível em estoque.`
          : `O produto "${first.name}" possui apenas ${first.availableStock} unidade(s) disponível(is) em estoque.`;

        if (container && !banner) {
          banner = document.createElement('div');
          banner.id = bannerId;
          banner.style.cssText = 'background:#fef2f2;border:1px solid #fecaca;color:#991b1b;padding:12px 14px;border-radius:10px;font-size:13px;line-height:1.45;margin-bottom:14px;font-weight:500;';
          container.parentNode.insertBefore(banner, container);
        }
        if (banner) {
          banner.innerHTML = `<strong>Item indisponível no momento:</strong> ${escapeHtml(msg)} <a href="/collections/" style="color:#7f1d1d;text-decoration:underline;font-weight:700;margin-left:6px;">Voltar ao catálogo</a>`;
          banner.style.display = 'block';
        }
        return { ok: false, unavailable, message: msg };
      }

      if (banner) banner.style.display = 'none';
      return { ok: true, unavailable: [], message: '' };
    } catch (_) {
      return { ok: true, unavailable: [], message: '' };
    }
  }

  // ── Carregamento do Carrinho ──
  async function loadCart() {
    try {
      const raw = localStorage.getItem(CART_STORAGE_KEY);
      cartItems = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(cartItems)) cartItems = [];
    } catch (e) {
      cartItems = [];
    }

    if (cartItems.length === 0) {
      document.getElementById('chk-layout-grid').style.display = 'none';
      document.getElementById('chk-empty-card').style.display = 'block';
      return false;
    }

    // Hidrata imagens persistidas no IndexedDB se necessário
    await Promise.all(cartItems.map(async item => {
      if (!item.image && item.imageAssetKey) {
        const dbImg = await loadIndexedDbImage(item.imageAssetKey);
        if (dbImg) item.image = dbImg;
      }
    }));

    // Sincroniza preços ao vivo com o catálogo do servidor (/api/products.php)
    await syncLiveCartPrices();

    // Calcula subtotal
    subtotal = cartItems.reduce((acc, item) => {
      const p = parsePrice(item.price);
      const q = Math.max(1, Number(item.qty) || 1);
      return acc + (p * q);
    }, 0);

    renderCartSummary();
    await checkLiveCartStockAvailability();

    // Rastreamento: InitiateCheckout para Meta Ads / GA4
    if (window.nteTracking && typeof window.nteTracking.trackInitiateCheckout === 'function') {
      window.nteTracking.trackInitiateCheckout(cartItems, subtotal);
    }

    return true;
  }

  // ── Renderização do Resumo dos Itens ──
  function renderCartSummary() {
    const listEl = document.getElementById('chk-items-container');
    const countEl = document.getElementById('chk-items-count');
    const subtotalEl = document.getElementById('chk-val-subtotal');

    if (!listEl) return;

    const totalQty = cartItems.reduce((acc, item) => acc + (Math.max(1, Number(item.qty) || 1)), 0);
    if (countEl) countEl.textContent = `${totalQty} ${totalQty === 1 ? 'item' : 'itens'}`;
    if (subtotalEl) subtotalEl.textContent = fmtMoney(subtotal);

    listEl.innerHTML = cartItems.map(item => {
      const img = item.image || (Array.isArray(item.images) ? item.images[0] : '') || '/assets/images/placeholder-product.svg';
      const brand = escapeHtml(item.brand || 'NT ELEGANZ');
      const name = escapeHtml(item.name || 'Peça Exclusiva');
      const qty = Math.max(1, Number(item.qty) || 1);
      const priceUnit = parsePrice(item.price);
      const priceTotal = priceUnit * qty;

      const metaParts = [];
      if (item.size) metaParts.push(`Tam: ${escapeHtml(item.size)}`);
      if (item.color) metaParts.push(`Cor: ${escapeHtml(item.color)}`);
      metaParts.push(`Qtd: ${qty}`);

      return `
        <div class="chk-item-row">
          <img src="${escapeHtml(img)}" alt="${name}" class="chk-item-thumb" onerror="this.src='/assets/images/placeholder-product.svg'" />
          <div class="chk-item-details">
            <div class="chk-item-brand">${brand}</div>
            <div class="chk-item-name" title="${name}">${name}</div>
            <div class="chk-item-meta">${metaParts.join(' • ')}</div>
          </div>
          <div class="chk-item-price">${fmtMoney(priceTotal)}</div>
        </div>
      `;
    }).join('');

    updateTotals();
  }

  // ── Carregamento Dinâmico das Formas de Entrega ──
  async function loadShippingMethods() {
    const listEl = document.getElementById('chk-shipping-list');
    const totalQty = cartItems.reduce((acc, item) => acc + (Math.max(1, Number(item.qty) || 1)), 0);
    try {
      const res = await fetch('/api/shipping_methods.php', { cache: 'no-store' });
      const data = await res.json();
      if (data && Array.isArray(data.methods) && data.methods.length > 0) {
        shippingMethods = data.methods.filter(m => {
          if (m.active === false) return false;
          if (m.singleItemOnly && totalQty > 1) return false;
          return true;
        }).map(m => ({
          ...m,
          name: stripEmojis(m.name),
          deadline: stripEmojis(m.deadline)
        }));
      } else {
        // Fallback padrão
        shippingMethods = [
          { id: 'minipac', name: 'Mini Pac', deadline: '10 a 15 dias úteis', price: 30, freeAbove: null, singleItemOnly: true },
          { id: 'pac', name: 'PAC', deadline: '8 a 12 dias úteis', price: 60, freeAbove: null },
          { id: 'sedex', name: 'Sedex Express', deadline: '2 a 6 dias úteis', price: 85, freeAbove: null }
        ];
      }
    } catch (e) {
      shippingMethods = [
        { id: 'minipac', name: 'Mini Pac', deadline: '10 a 15 dias úteis', price: 30, freeAbove: null, singleItemOnly: true },
        { id: 'pac', name: 'PAC', deadline: '8 a 12 dias úteis', price: 60, freeAbove: null },
        { id: 'sedex', name: 'Sedex Express', deadline: '2 a 6 dias úteis', price: 85, freeAbove: null }
      ];
    }
    renderShippingMethods();
  }

  function renderShippingMethods() {
    const listEl = document.getElementById('chk-shipping-list');
    if (!listEl) return;

    if ((!selectedShipping || !shippingMethods.some(m => m.id === selectedShipping.id)) && shippingMethods.length > 0) {
      selectedShipping = shippingMethods[0];
    }

    listEl.innerHTML = shippingMethods.map(m => {
      const cleanName = stripEmojis(m.name);
      const cleanDeadline = stripEmojis(m.deadline || 'Prazo rápido');
      const isFree = m.freeAbove && subtotal >= m.freeAbove;
      const effectivePrice = isFree ? 0 : Number(m.price || 0);
      const isSelected = selectedShipping && selectedShipping.id === m.id;
      const priceDisplay = isFree
        ? '<span class="chk-shipping-free-tag">Cortesia</span>'
        : fmtMoney(effectivePrice);
      const singleItemTag = m.singleItemOnly
        ? '<span class="chk-shipping-badge-single" style="display:inline-block;margin-left:6px;font-size:10px;font-weight:700;color:#c9a84c;background:rgba(201,168,76,0.15);padding:1px 6px;border-radius:3px;border:1px solid rgba(201,168,76,0.3);letter-spacing:0.5px;text-transform:uppercase;">1 Peça</span>'
        : '';

      return `
        <div class="chk-shipping-item ${isSelected ? 'selected' : ''}" data-ship-id="${escapeHtml(m.id)}">
          <div class="chk-shipping-left">
            <div class="chk-radio-box">
              <span class="chk-radio-dot"></span>
            </div>
            <div class="chk-shipping-info">
              <h4>${escapeHtml(cleanName)}${singleItemTag}</h4>
              <p>${escapeHtml(cleanDeadline)}</p>
            </div>
          </div>
          <div class="chk-shipping-price">${priceDisplay}</div>
        </div>
      `;
    }).join('');

    // Listener de clique nas opções
    listEl.querySelectorAll('.chk-shipping-item').forEach(card => {
      card.addEventListener('click', () => {
        const id = card.dataset.shipId;
        const found = shippingMethods.find(m => m.id === id);
        if (found) {
          selectedShipping = found;
          renderShippingMethods();
          updateTotals();
          updateProgress();
        }
      });
    });

    updateTotals();
  }

  function getFinalTotalNumber() {
    let shipPrice = 0;
    if (selectedShipping) {
      const isFree = selectedShipping.freeAbove && subtotal >= selectedShipping.freeAbove;
      shipPrice = isFree ? 0 : Number(selectedShipping.price || 0);
    }
    return Math.max(1, subtotal + shipPrice);
  }

  // ── Atualização dos Totais Gerais ──
  function updateTotals() {
    const shipValEl = document.getElementById('chk-val-shipping');
    const totalEl = document.getElementById('chk-val-total');

    let shipPrice = 0;
    if (selectedShipping) {
      const isFree = selectedShipping.freeAbove && subtotal >= selectedShipping.freeAbove;
      shipPrice = isFree ? 0 : Number(selectedShipping.price || 0);
      if (shipValEl) {
        shipValEl.innerHTML = isFree ? '<span class="chk-shipping-free-tag">Cortesia</span>' : fmtMoney(shipPrice);
      }
    } else {
      if (shipValEl) shipValEl.textContent = 'A calcular';
    }

    const finalTotal = subtotal + shipPrice;
    if (totalEl) totalEl.textContent = fmtMoney(finalTotal);

    updatePaymentButtonText();
    updateInstallmentsSimulation();
  }

  // ── Atualiza o texto do botão principal conforme o método ──
  function updatePaymentButtonText() {
    const btn = document.getElementById('chk-submit-mercadopago');
    if (!btn) return;

    const totalStr = fmtMoney(getFinalTotalNumber());
    if (selectedPaymentMethod === 'pix') {
      btn.innerHTML = `
        <span class="chk-btn-main-text">GERAR PIX DIRETO NO CHECKOUT (${totalStr})</span>
        <span class="chk-btn-sub-text">QR Code e Copia e Cola na tela • Confirmação instantânea</span>
      `;
    } else {
      const instSelect = document.getElementById('chk-card-installments');
      const instVal = instSelect ? instSelect.value : '1';
      btn.innerHTML = `
        <span class="chk-btn-main-text">PAGAR COM CARTÃO EM ATÉ 12X (${totalStr})</span>
        <span class="chk-btn-sub-text">Processamento seguro 256-Bit SSL • Mercado Pago</span>
      `;
    }
  }

  // ── Simulação Dinâmica de Parcelamento (1x a 12x com Cálculo de Juros Detalhado) ──
  async function updateInstallmentsSimulation() {
    const select = document.getElementById('chk-card-installments');
    if (!select) return;

    const total = getFinalTotalNumber();
    const cardInput = document.getElementById('chk-card-number');
    const cleanNum = cardInput ? cardInput.value.replace(/\D/g, '') : '';
    const bin = cleanNum.length >= 6 ? cleanNum.substring(0, 6) : '';
    const brand = detectCardBrand(cleanNum).id;

    try {
      const url = `/api/mercadopago.php?action=installments&amount=${total.toFixed(2)}` +
                  (bin ? `&bin=${bin}` : '') + `&payment_method_id=${brand}`;
      const res = await fetch(url, { cache: 'no-store' });
      const data = await res.json();

      if (data && data.success && Array.isArray(data.payerCosts) && data.payerCosts.length > 0) {
        const curVal = select.value;
        select.innerHTML = data.payerCosts.slice(0, 12).map(c => {
          const totalParcelado = Number(c.total_amount) || (c.installment_amount * c.installments);
          const diffJuros = Math.max(0, totalParcelado - total);
          let msg;
          if (c.installments === 1 && diffJuros > 0.05) {
            msg = `1x de ${fmtMoney(c.installment_amount)} (+${fmtMoney(diffJuros)} de taxa • Total: ${fmtMoney(totalParcelado)} à vista)`;
          } else if (diffJuros <= 0.05) {
            msg = `${c.installments}x de ${fmtMoney(c.installment_amount)} sem juros (Total: ${fmtMoney(totalParcelado)})`;
          } else {
            msg = `${c.installments}x de ${fmtMoney(c.installment_amount)} (+${fmtMoney(diffJuros)} de juros • Total: ${fmtMoney(totalParcelado)})`;
          }
          return `<option value="${c.installments}" data-total="${totalParcelado.toFixed(2)}" data-installment-amount="${Number(c.installment_amount).toFixed(2)}" data-interest="${diffJuros.toFixed(2)}">${escapeHtml(msg)}</option>`;
        }).join('');
        if (curVal && select.querySelector(`option[value="${curVal}"]`)) {
          select.value = curVal;
        }
        populateReviewCard();
        updatePaymentButtonText();
        return;
      }
    } catch (_) {}

    // Fallback padrão com taxas oficiais do Mercado Pago (1x: 0%, 2x a 12x: 9.64% a 22.11%)
    const rates = [0, 0, 9.64, 11.23, 11.36, 14.31, 14.32, 16.72, 16.73, 19.69, 20.65, 20.66, 22.11];
    const opts = [];
    for (let i = 1; i <= 12; i++) {
      const rate = rates[i] || 0;
      const totalComTaxa = total * (1 + (rate / 100));
      const parcela = totalComTaxa / i;
      const diffJuros = Math.max(0, totalComTaxa - total);
      let msg;
      if (i === 1 && diffJuros > 0.05) {
        msg = `1x de ${fmtMoney(parcela)} (+${fmtMoney(diffJuros)} de taxa • Total: ${fmtMoney(totalComTaxa)} à vista)`;
      } else if (diffJuros <= 0.05) {
        msg = `${i}x de ${fmtMoney(parcela)} sem juros (Total: ${fmtMoney(totalComTaxa)})`;
      } else {
        msg = `${i}x de ${fmtMoney(parcela)} (+${fmtMoney(diffJuros)} de juros • Total: ${fmtMoney(totalComTaxa)})`;
      }
      opts.push(`<option value="${i}" data-total="${totalComTaxa.toFixed(2)}" data-installment-amount="${parcela.toFixed(2)}" data-interest="${diffJuros.toFixed(2)}">${msg}</option>`);
    }
    select.innerHTML = opts.join('');
    populateReviewCard();
    updatePaymentButtonText();
  }

  // ── Alternância de Método de Pagamento (Pix vs Cartão vs Apple Pay) ──
  function setupPaymentMethodTabs() {
    const tabPix = document.getElementById('tab-method-pix');
    const tabCard = document.getElementById('tab-method-card');
    const tabApplePay = document.getElementById('tab-method-applepay');
    const panelPix = document.getElementById('panel-pix');
    const panelCard = document.getElementById('panel-card');
    const panelApplePay = document.getElementById('panel-applepay');

    function selectMethod(method) {
      selectedPaymentMethod = method;
      [tabPix, tabCard, tabApplePay].forEach(t => t && t.classList.remove('active'));
      [panelPix, panelCard, panelApplePay].forEach(p => p && (p.style.display = 'none'));

      if (method === 'pix') {
        if (tabPix) tabPix.classList.add('active');
        if (panelPix) panelPix.style.display = 'block';
      } else if (method === 'apple_pay') {
        if (tabApplePay) tabApplePay.classList.add('active');
        if (panelApplePay) panelApplePay.style.display = 'block';
        initOrRenderApplePay();
      } else {
        if (tabCard) tabCard.classList.add('active');
        if (panelCard) panelCard.style.display = 'block';
        updateInstallmentsSimulation();
      }
      updatePaymentButtonText();
      updateProgress();
      populateReviewCard();
    }

    if (tabPix) {
      tabPix.addEventListener('click', (e) => {
        e.preventDefault();
        selectMethod('pix');
      });
    }
    if (tabCard) {
      tabCard.addEventListener('click', (e) => {
        e.preventDefault();
        selectMethod('card');
      });
    }
    if (tabApplePay) {
      tabApplePay.addEventListener('click', (e) => {
        e.preventDefault();
        selectMethod('apple_pay');
      });
    }

    const cardAppleBtn = document.getElementById('chk-card-btn-applepay');
    if (cardAppleBtn) {
      cardAppleBtn.addEventListener('click', (e) => {
        e.preventDefault();
        submitApplePayTrigger();
      });
    }

    const instSelect = document.getElementById('chk-card-installments');
    if (instSelect) {
      instSelect.addEventListener('change', () => {
        populateReviewCard();
      });
    }

    checkApplePaySupport();
  }

  let applePaySettings = null;
  let applePayRendered = false;

  async function checkApplePaySupport() {
    const tabApplePay = document.getElementById('tab-method-applepay');
    if (!tabApplePay) return;

    try {
      const res = await fetch('/api/mercadopago.php?action=settings', { cache: 'no-store' });
      const data = await res.json();
      if (data && data.applePay) {
        applePaySettings = data.applePay;
      }
    } catch (_) {}

    // O Apple Pay só é exibido aos compradores quando a conta da Apple estiver homologada e ativa no backend
    const isConfiguredAndEnabled = Boolean(applePaySettings && applePaySettings.enabled && applePaySettings.certificatePublicHash);
    const hasApplePay = window.ApplePaySession && (
      typeof ApplePaySession.canMakePayments === 'function' && ApplePaySession.canMakePayments()
    );

    if (isConfiguredAndEnabled && hasApplePay) {
      tabApplePay.style.display = 'inline-flex';
    } else {
      tabApplePay.style.display = 'none';
    }
  }

  async function initOrRenderApplePay() {
    const container = document.getElementById('payment-container-applepay');
    const notice = document.getElementById('applepay-pending-notice');
    const triggerWrap = document.getElementById('chk-applepay-trigger-wrap');
    if (!container) return;

    // Se o certificado da Apple ainda não foi vinculado ao Mercado Pago:
    if (!applePaySettings || !applePaySettings.certificatePublicHash || !applePaySettings.enabled) {
      if (notice) notice.style.display = 'block';
      if (container) container.style.display = 'none';
      if (triggerWrap) triggerWrap.style.display = 'none';
      return;
    }

    if (applePayRendered) return;

    if (notice) notice.style.display = 'none';
    if (container) container.style.display = 'block';

    const total = getFinalTotalNumber();

    try {
      if (!mpInstance && window.MercadoPago) {
        mpInstance = new window.MercadoPago(MP_PUBLIC_KEY, { locale: 'pt-BR' });
      }

      if (mpInstance && typeof mpInstance.quickCheckout === 'function') {
        const quickCheckoutBuilder = mpInstance.quickCheckout();
        const settings = {
          checkoutTypes: ['applePay'],
          applePay: {
            paymentRequest: {
              countryCode: 'BR',
              currencyCode: 'BRL',
              merchantCapabilities: ['supports3DS'],
              supportedNetworks: ['visa', 'masterCard'],
              total: {
                label: applePaySettings.displayName || 'NT Eleganz',
                amount: total.toFixed(2)
              }
            },
            sessionRequest: {
              id: applePaySettings.certificatePublicHash,
              merchantIdentifier: applePaySettings.merchantIdentifier || 'merchant.com.nteleganz',
              domainName: applePaySettings.domainName || window.location.hostname,
              displayName: applePaySettings.displayName || 'NT Eleganz',
              initiative: 'web',
              initiativeContext: applePaySettings.domainName || window.location.hostname
            },
            customization: {
              buttonStyle: 'black',
              buttonType: 'pay',
              locale: 'pt-BR'
            },
            callbacks: {
              onReady: () => {
                console.log('Apple Pay Brick pronto');
              },
              onTokenGenerated: async (token, bin, paymentMethodId) => {
                await processApplePayOrder(token, bin, paymentMethodId);
              },
              onCancel: () => {
                console.log('Pagamento cancelado pelo comprador no Apple Pay.');
              },
              onError: (error) => {
                console.error('Erro na tokenização Apple Pay:', error);
                showToast('Falha no Apple Pay. Selecione Pix ou Cartão para concluir.');
              }
            }
          }
        };

        window.applePayBrickController = await quickCheckoutBuilder.create('payment-container-applepay', settings);
        applePayRendered = true;
      }
    } catch (err) {
      console.warn('Erro ao inicializar Brick do Apple Pay:', err);
      if (notice) notice.style.display = 'block';
    }
  }

  async function submitApplePayTrigger() {
    if (!applePaySettings || !applePaySettings.certificatePublicHash || !applePaySettings.enabled) {
      showToast('Aguardando ativação do certificado Apple. Selecione Pix ou Cartão para pagar agora.');
      return;
    }
    const container = document.getElementById('payment-container-applepay');
    if (container && container.querySelector('button, iframe')) {
      container.scrollIntoView({ behavior: 'smooth', block: 'center' });
      showToast('Confirme o pagamento no botão do Apple Pay acima com Touch ID ou Face ID.');
    }
  }

  async function processApplePayOrder(token, bin, paymentMethodId) {
    const payload = buildOrderPayload();
    if (!payload) return;

    showLoading('Processando autorização Apple Pay...');
    try {
      const res = await fetch('/api/mercadopago.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'process_apple_pay',
          token: token,
          bin: bin,
          paymentMethodId: paymentMethodId || 'visa',
          customer: payload.customer,
          address: payload.address,
          shipping: payload.shipping,
          items: payload.items
        })
      });
      const data = await res.json();
      hideLoading();

      if (data && data.success) {
        clearCart();
        window.location.href = `/pedido/?code=${encodeURIComponent(data.orderCode)}&status=approved`;
      } else {
        showToast(data.message || data.error || 'Não foi possível aprovar a compra via Apple Pay.');
      }
    } catch (e) {
      hideLoading();
      showToast('Erro de comunicação ao processar o Apple Pay. Tente novamente.');
    }
  }

  // ── Consulta Instantânea de CEP via ViaCEP ──
  async function handleCepLookup(cepVal) {
    const clean = (cepVal || '').replace(/\D/g, '');
    if (clean.length !== 8) return;

    const spinner = document.getElementById('chk-cep-spinner');
    if (spinner) spinner.style.display = 'block';

    try {
      const res = await fetch(`https://viacep.com.br/ws/${clean}/json/`);
      const data = await res.json();
      if (!data.erro) {
        setVal('chk-street', data.logradouro || '');
        setVal('chk-neighborhood', data.bairro || '');
        setVal('chk-city', data.localidade || '');
        setVal('chk-state', data.uf || '');

        const numInput = document.getElementById('chk-number');
        if (numInput && !numInput.value) {
          numInput.focus();
        }
      }
    } catch (e) {
      console.warn('Erro ao consultar ViaCEP:', e);
    } finally {
      if (spinner) spinner.style.display = 'none';
      updateProgress();
    }
  }

  // ── Navegação & Validação Multi-Etapas (Step-by-Step Wizard) ──
  let currentStep = 1;
  let maxVisitedStep = 1;

  function validateStep1() {
    if (!checkoutBuilderConfig.steps.identificacao) return true;
    const f = checkoutBuilderConfig.fields;
    const name = getVal('chk-name');
    const email = getVal('chk-email');
    const phone = getVal('chk-phone').replace(/\D/g, '');
    const cpf = getVal('chk-cpf').replace(/\D/g, '');

    if (f.name && name.length < 3) {
      nteAlert('Por favor, informe seu Nome Completo.');
      document.getElementById('chk-name')?.focus();
      return false;
    }
    if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      nteAlert('Por favor, informe um endereço de E-mail válido.');
      document.getElementById('chk-email')?.focus();
      return false;
    }
    if (f.phone && phone.length < 10) {
      nteAlert('Por favor, informe seu WhatsApp / Celular completo com DDD.');
      document.getElementById('chk-phone')?.focus();
      return false;
    }
    if (f.cpf && cpf.length !== 11) {
      nteAlert('Por favor, informe um CPF válido (11 dígitos) para o seguro e envio do pedido.');
      document.getElementById('chk-cpf')?.focus();
      return false;
    }
    return true;
  }

  function validateStep2() {
    if (!checkoutBuilderConfig.steps.endereco) return true;
    const f = checkoutBuilderConfig.fields;
    const cep = getVal('chk-cep').replace(/\D/g, '');
    const street = getVal('chk-street');
    const number = getVal('chk-number');
    const neighborhood = getVal('chk-neighborhood');
    const city = getVal('chk-city');
    const state = getVal('chk-state');

    if (f.cep && cep.length !== 8) {
      nteAlert('Por favor, informe um CEP válido com 8 dígitos.');
      document.getElementById('chk-cep')?.focus();
      return false;
    }
    if ((f.street && !street) || (f.number && !number)) {
      nteAlert('Por favor, preencha os campos obrigatórios de endereço para a entrega.');
      (f.street && !street ? document.getElementById('chk-street') : document.getElementById('chk-number'))?.focus();
      return false;
    }
    if ((f.neighborhood && !neighborhood) || (f.city && !city) || (f.state && !state)) {
      nteAlert('Por favor, confirme Bairro, Cidade e Estado para a entrega.');
      return false;
    }
    return true;
  }

  function validateStep3() {
    if (!checkoutBuilderConfig.steps.frete) return true;
    if (!selectedShipping) {
      nteAlert('Por favor, selecione uma modalidade de frete.');
      return false;
    }
    return true;
  }

  function validateStep4() {
    if (selectedPaymentMethod === 'card') {
      const cardNum = getVal('chk-card-number').replace(/\D/g, '');
      const cardName = getVal('chk-card-name');
      const cardExp = getVal('chk-card-expiry');
      const cardCvv = getVal('chk-card-cvv');
      const cardCpf = (getVal('chk-card-cpf') || getVal('chk-cpf')).replace(/\D/g, '');

      if (cardNum.length < 13) {
        nteAlert('Por favor, informe o número completo do cartão de crédito.');
        document.getElementById('chk-card-number')?.focus();
        return false;
      }
      if (cardName.length < 3) {
        nteAlert('Por favor, informe o nome do titular como impresso no cartão.');
        document.getElementById('chk-card-name')?.focus();
        return false;
      }
      if (cardExp.length !== 5 || !cardExp.includes('/')) {
        nteAlert('Por favor, informe a validade no formato MM/AA.');
        document.getElementById('chk-card-expiry')?.focus();
        return false;
      }
      if (cardCvv.length < 3) {
        nteAlert('Por favor, informe o código de segurança (CVV) do cartão.');
        document.getElementById('chk-card-cvv')?.focus();
        return false;
      }
      if (cardCpf.length !== 11) {
        nteAlert('Por favor, informe o CPF do titular do cartão.');
        document.getElementById('chk-card-cpf')?.focus();
        return false;
      }
    }
    return true;
  }

  // ── Sincronização em Tempo Real com Meio Caminho (Carrinhos Abandonados) ──
  let meioCaminhoSessionId = null;
  try {
    meioCaminhoSessionId = sessionStorage.getItem('nte_meio_caminho_session');
    if (!meioCaminhoSessionId) {
      meioCaminhoSessionId = 'mc_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
      sessionStorage.setItem('nte_meio_caminho_session', meioCaminhoSessionId);
    }
  } catch (_) {
    meioCaminhoSessionId = 'mc_' + Date.now();
  }

  async function syncMeioCaminho(step, finalizado = false, orderCode = '', customStatus = '') {
    try {
      const name = getVal('chk-name');
      const email = getVal('chk-email');
      const phone = getVal('chk-phone');
      const cpf = getVal('chk-cpf');

      // Se não tiver pelo menos nome, telefone ou email, não há como recuperar
      if (!name && !phone && !email) return;

      const isFree = selectedShipping && selectedShipping.freeAbove && subtotal >= selectedShipping.freeAbove;
      const effectiveShippingPrice = isFree ? 0 : Number((selectedShipping && selectedShipping.price) || 0);
      const trackingData = window.nteTracking ? window.nteTracking.getTrackingData() : {};

      const currentStatus = finalizado ? 'recuperado' : (customStatus || 'pendente');

      const payload = {
        sessionId: meioCaminhoSessionId,
        name: name,
        email: email,
        phone: phone,
        cpf: cpf,
        step: step || currentStep,
        address: {
          cep: getVal('chk-cep'),
          street: getVal('chk-street'),
          number: getVal('chk-number'),
          complement: getVal('chk-complement'),
          neighborhood: getVal('chk-neighborhood'),
          city: getVal('chk-city'),
          state: getVal('chk-state')
        },
        shipping: selectedShipping ? {
          name: selectedShipping.name,
          price: effectiveShippingPrice,
          deadline: selectedShipping.deadline
        } : null,
        items: cartItems.map(it => ({
          id: it.id || '',
          name: it.name || '',
          brand: it.brand || '',
          price: it.price || '',
          qty: it.qty || 1,
          size: it.size || '',
          color: it.color || '',
          image: it.image || ''
        })),
        subtotal: fmtMoney(subtotal),
        total: fmtMoney(subtotal + effectiveShippingPrice),
        tracking: trackingData,
        status: currentStatus,
        paymentMethod: selectedPaymentMethod || 'pix',
        finalizado: !!finalizado,
        orderCode: orderCode || currentOrderCode || ''
      };

      await fetch('/api/abandoned_checkouts.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (finalizado) {
        // Rotaciona a sessão para que uma nova compra futura gere outro registro separado sem sobrescrever o histórico
        try {
          sessionStorage.removeItem('nte_meio_caminho_session');
          meioCaminhoSessionId = 'mc_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
          sessionStorage.setItem('nte_meio_caminho_session', meioCaminhoSessionId);
        } catch (_) {}
      }
    } catch (e) {
      // Ignora falhas para não interferir na experiência do usuário
    }
  }

  function goToStep(targetStep, skipValidation = false) {
    if (targetStep < 1 || targetStep > 3) return;
    if (!isStepEnabled(targetStep)) {
      targetStep = getNextEnabledStep(targetStep);
    }

    if (!skipValidation && targetStep > currentStep) {
      if (currentStep === 1 && !validateStep1()) return;
      if (currentStep === 2 && (!validateStep2() || !validateStep3())) return;

      if (targetStep >= 2 && isStepEnabled(1) && !validateStep1()) return;
      if (targetStep >= 3 && isStepEnabled(2) && (!validateStep2() || !validateStep3())) return;
    }

    currentStep = targetStep;
    if (currentStep > maxVisitedStep) {
      maxVisitedStep = currentStep;
    }

    // Registra imediatamente avanço no funil (Meio Caminho)
    syncMeioCaminho(currentStep);

    const stage1 = document.getElementById('stage-identificacao');
    const stage2 = document.getElementById('stage-frete');
    const stage3 = document.getElementById('stage-pagamento');

    if (stage1) stage1.style.display = (currentStep === 1) ? 'block' : 'none';
    if (stage2) stage2.style.display = (currentStep === 2) ? 'block' : 'none';
    if (stage3) stage3.style.display = (currentStep === 3) ? 'block' : 'none';

    // Garante que os cards internos respeitem a configuração ativa do Construtor
    const cardEnd = document.getElementById('card-endereco');
    const cardFrete = document.getElementById('card-frete');
    const cardRev = document.getElementById('card-revisao');
    const cardPag = document.getElementById('card-pagamento');

    if (cardEnd) cardEnd.style.display = checkoutBuilderConfig.steps.endereco ? 'block' : 'none';
    if (cardFrete) cardFrete.style.display = checkoutBuilderConfig.steps.frete ? 'block' : 'none';
    if (cardRev) cardRev.style.display = checkoutBuilderConfig.steps.resumo ? 'block' : 'none';
    if (cardPag) cardPag.style.display = 'block';

    // Gerenciamento da largura e centralização do layout
    const gridEl = document.getElementById('chk-layout-grid') || document.querySelector('.chk-layout-grid');
    if (gridEl) {
      gridEl.classList.remove('chk-step-1-active', 'chk-step-2-active', 'chk-step-3-active', 'chk-single-col', 'chk-review-col');
      gridEl.classList.add(`chk-step-${currentStep}-active`);
    }

    // Coluna lateral desabilitada: tudo fica centralizado e focado
    const summaryCol = document.querySelector('.chk-summary-column');
    if (summaryCol) summaryCol.style.setProperty('display', 'none', 'important');

    if (currentStep === 2) {
      const cepVal = getVal('chk-cep').replace(/\D/g, '');
      if (checkoutBuilderConfig.steps.endereco && checkoutBuilderConfig.fields.cep && cepVal.length === 8 && !getVal('chk-street')) {
        handleCepLookup(cepVal);
      }
      if (checkoutBuilderConfig.steps.frete && (!shippingMethods || shippingMethods.length === 0)) {
        if (cepVal.length === 8) {
          loadShippingMethods(cepVal);
        } else if (!checkoutBuilderConfig.steps.endereco || !checkoutBuilderConfig.fields.cep) {
          loadShippingMethods('01001000');
        }
      }
    }

    if (currentStep === 3) {
      populateReviewCard();
      updateInstallmentsSimulation();
    }

    updateStepTrackerUI();
    updatePaymentButtonText();

    const mainEl = document.querySelector('.chk-main-content') || document.getElementById('chk-layout-grid');
    if (mainEl) {
      const topOffset = mainEl.getBoundingClientRect().top + window.scrollY - 70;
      window.scrollTo({ top: Math.max(0, topOffset), behavior: 'smooth' });
    }
  }

  function updateStepTrackerUI() {
    const nodes = [
      document.getElementById('step-node-1'),
      document.getElementById('step-node-2'),
      document.getElementById('step-node-3')
    ];
    nodes.forEach((node, idx) => {
      if (!node) return;
      const stepNum = idx + 1;
      node.classList.toggle('active', stepNum === currentStep);
      node.classList.toggle('completed', stepNum < currentStep);
    });

    const fillEl = document.getElementById('chk-progress-fill');
    if (fillEl) {
      const enabled = getEnabledSteps();
      const idx = enabled.indexOf(currentStep);
      const pct = enabled.length > 0 && idx >= 0 ? ((idx + 1) / enabled.length) * 100 : 100;
      fillEl.style.width = `${pct.toFixed(1)}%`;
    }
  }

  function updatePaymentButtonText() {
    const total = getFinalTotalNumber();
    const formattedTotal = fmtMoney(total);

    document.querySelectorAll('.chk-action-total-val').forEach(el => {
      el.textContent = formattedTotal;
    });

    const cardBtnPix = document.getElementById('chk-card-pix-btn-text');
    const cardBtnCard = document.getElementById('chk-card-card-btn-text');
    const cardBtnApplePay = document.getElementById('chk-card-applepay-btn-text');
    if (cardBtnPix) cardBtnPix.textContent = 'Finalizar pedido';
    if (cardBtnCard) cardBtnCard.textContent = 'Finalizar pedido';
    if (cardBtnApplePay) cardBtnApplePay.textContent = 'Finalizar pedido';

    const finishBtn = document.getElementById('chk-btn-finish-order');
    const finishTxt = document.getElementById('chk-finish-btn-text');
    if (finishBtn && finishTxt) {
      finishTxt.textContent = 'Finalizar pedido';
      finishBtn.style.background = '';
      finishBtn.style.borderColor = '';
      finishBtn.style.color = '';
    }

    const btn = document.getElementById('chk-submit-mercadopago');
    const mainTxt = document.getElementById('chk-main-btn-text');
    const subTxt = document.getElementById('chk-main-btn-sub');

    if (!btn) return;

    if (currentStep === 1) {
      if (mainTxt) mainTxt.textContent = 'CONTINUAR PARA FRETE & ENDEREÇO →';
      if (subTxt) subTxt.textContent = 'Etapa 1 de 3 • Dados de identificação';
    } else if (currentStep === 2) {
      if (mainTxt) mainTxt.textContent = 'CONTINUAR PARA RESUMO & PAGAMENTO →';
      if (subTxt) subTxt.textContent = 'Etapa 2 de 3 • Endereço e opções de entrega';
    } else if (currentStep === 3) {
      if (mainTxt) mainTxt.textContent = `FINALIZAR PEDIDO (${formattedTotal})`;
      if (subTxt) subTxt.textContent = 'Etapa 3 de 3 • Revisão e pagamento';
    }
  }

  function updateProgress() {
    updateStepTrackerUI();
    updatePaymentButtonText();
  }

  function getVal(id) {
    const el = document.getElementById(id);
    return el ? el.value.trim() : '';
  }

  function setVal(id, val) {
    const el = document.getElementById(id);
    if (el) el.value = val;
  }

  function validateCheckoutForm() {
    if (!validateStep1()) return false;
    if (!validateStep2()) return false;
    if (!validateStep3()) return false;

    if (selectedPaymentMethod === 'card') {
      const cardNum = getVal('chk-card-number').replace(/\D/g, '');
      const cardName = getVal('chk-card-name');
      const cardExp = getVal('chk-card-expiry');
      const cardCvv = getVal('chk-card-cvv');
      const cardCpf = (getVal('chk-card-cpf') || getVal('chk-cpf')).replace(/\D/g, '');

      if (cardNum.length < 15) {
        nteAlert('Por favor, informe o número completo do cartão de crédito.');
        document.getElementById('chk-card-number')?.focus();
        return false;
      }
      if (cardName.length < 3) {
        nteAlert('Por favor, informe o nome do titular como impresso no cartão.');
        document.getElementById('chk-card-name')?.focus();
        return false;
      }
      if (cardExp.length !== 5 || !cardExp.includes('/')) {
        nteAlert('Por favor, informe a validade no formato MM/AA.');
        document.getElementById('chk-card-expiry')?.focus();
        return false;
      }
      if (cardCvv.length < 3) {
        nteAlert('Por favor, informe o código de segurança (CVV) do cartão.');
        document.getElementById('chk-card-cvv')?.focus();
        return false;
      }
      if (cardCpf.length !== 11) {
        nteAlert('Por favor, informe o CPF do titular do cartão.');
        document.getElementById('chk-card-cpf')?.focus();
        return false;
      }
    }

    return true;
  }

  function getCustomerPayload() {
    const vipToken = (typeof window.getVipToken === 'function' ? window.getVipToken() : (localStorage.getItem('nte_vip_token') || ''));
    const vipInsta = (typeof window.getVipInstagram === 'function' ? window.getVipInstagram() : (localStorage.getItem('nte_vip_instagram') || ''));
    const rawCpf = (getVal('chk-cpf') || getVal('chk-card-cpf')).replace(/\D/g, '');
    const rawCardCpf = (getVal('chk-card-cpf') || getVal('chk-cpf')).replace(/\D/g, '');
    const custName = getVal('chk-name') || getVal('chk-card-name');
    return {
      name: custName,
      email: getVal('chk-email'),
      phone: getVal('chk-phone'),
      cpf: rawCpf,
      cardholderCpf: rawCardCpf,
      vipToken: vipToken,
      instagram: vipInsta,
      address: {
        cep: getVal('chk-cep'),
        street: getVal('chk-street'),
        number: getVal('chk-number'),
        complement: getVal('chk-complement'),
        neighborhood: getVal('chk-neighborhood'),
        city: getVal('chk-city'),
        state: getVal('chk-state')
      }
    };
  }

  // ── Roteador de Pagamento (InfinitePay) ──
  async function submitTransparentPayment() {
    if (!validateCheckoutForm()) return;
    await submitInfinitePayPayment();
  }

  async function submitInfinitePayPayment() {
    if (!validateCheckoutForm()) {
      if (!validateStep1()) goToStep(1);
      else if (!validateStep2() || !validateStep3()) goToStep(2);
      return;
    }

    const preStock = await checkLiveCartStockAvailability();
    if (!preStock.ok) {
      nteAlert(preStock.message);
      return;
    }

    const btn = document.getElementById('chk-btn-finish-order') || document.getElementById('chk-submit-mercadopago');
    const originalContent = btn ? btn.innerHTML : '';

    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `
        <span class="chk-btn-main-text" style="display:flex;align-items:center;justify-content:center;gap:8px;">
          <div class="chk-spinner-sm" style="border-top-color:#fff;"></div>
          Redirecionando para InfinitePay...
        </span>
      `;
    }

    const activeShip = selectedShipping || { id: 'free_default', name: 'Frete Padrão', deadline: 'A combinar', price: 0 };
    const isFree = activeShip.freeAbove && subtotal >= activeShip.freeAbove;
    const effectiveShippingPrice = isFree ? 0 : Number(activeShip.price || 0);
    const trackingData = window.nteTracking ? window.nteTracking.getTrackingData() : {};
    const customerPayload = getCustomerPayload();

    currentOrderCode = 'NTE-' + Math.floor(1000 + Math.random() * 9000);

    const payload = {
      customer: customerPayload,
      items: cartItems,
      shipping: {
        ...activeShip,
        effectivePrice: effectiveShippingPrice
      },
      code: currentOrderCode,
      tracking: trackingData,
      vipToken: customerPayload.vipToken || ''
    };

    try {
      const res = await fetch('/api/infinitepay.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !data.checkoutUrl) {
        throw new Error(data.error || data.details || 'Falha ao iniciar pagamento na InfinitePay.');
      }

      try {
        saveAbandonedProgress(3, {
          status: 'pagamento_pendente',
          orderCode: data.displayCode || ('#' + currentOrderCode)
        });
      } catch (_) {}

      if (window.nteTracking && typeof window.nteTracking.trackInitiateCheckout === 'function') {
        try { window.nteTracking.trackInitiateCheckout(cartItems, getFinalTotalNumber()); } catch (_) {}
      }

      window.location.href = data.checkoutUrl;
    } catch (err) {
      console.error('Erro InfinitePay:', err);
      nteAlert(err.message || 'Não foi possível conectar com a InfinitePay. Tente novamente.');
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = originalContent;
      }
    }
  }

  // ── 1. FLUXO PIX TRANSPARENTE NA TELA ──
  async function submitPixPayment() {
    if (!validateCheckoutForm()) {
      if (!validateStep1()) goToStep(1);
      else if (!validateStep2() || !validateStep3()) goToStep(2);
      return;
    }

    const preStock = await checkLiveCartStockAvailability();
    if (!preStock.ok) {
      nteAlert(preStock.message);
      return;
    }

    const btn = document.getElementById('chk-btn-finish-order') || document.getElementById('chk-card-btn-pix') || document.getElementById('chk-submit-mercadopago');
    const originalContent = btn ? btn.innerHTML : '';

    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `
        <span class="chk-btn-main-text" style="display:flex;align-items:center;justify-content:center;gap:8px;">
          <div class="chk-spinner-sm" style="border-top-color:#fff;"></div>
          Gerando Pix Mercado Pago...
        </span>
      `;
    }

    const isFree = selectedShipping.freeAbove && subtotal >= selectedShipping.freeAbove;
    const effectiveShippingPrice = isFree ? 0 : Number(selectedShipping.price || 0);
    const trackingData = window.nteTracking ? window.nteTracking.getTrackingData() : {};
    const deviceId = window.MP_DEVICE_SESSION_ID || (document.getElementById('deviceId')?.value) || '';

    currentOrderCode = 'NTE-' + Math.floor(1000 + Math.random() * 9000);

    const payload = {
      action: 'process_pix',
      customer: getCustomerPayload(),
      items: cartItems,
      shipping: {
        ...selectedShipping,
        effectivePrice: effectiveShippingPrice
      },
      code: currentOrderCode,
      tracking: trackingData,
      deviceId: deviceId
    };

    try {
      const res = await fetch('/api/mercadopago.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();

      if (!res.ok || !data.success) {
        if (data.outOfStock) {
          await checkLiveCartStockAvailability();
          nteAlert(data.error || 'Um dos produtos do carrinho acabou de ser vendido.');
          if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalContent;
          }
          return;
        }
        if (data.error_type === 'pix_key_required') {
          nteAlert('Atenção: ' + data.message);
          // Alterna para o cartão automaticamente para facilitar a compra
          const tabCard = document.getElementById('tab-method-card');
          if (tabCard) tabCard.click();
          if (btn) {
            btn.disabled = false;
            updatePaymentButtonText();
          }
          return;
        }
        throw new Error(data.error || 'Falha ao gerar o Pix com o Mercado Pago.');
      }

      currentPaymentId = data.paymentId;
      currentOrderCode = data.orderCode || currentOrderCode;

      // Salva dados do cliente no storage
      try {
        localStorage.setItem(CUSTOMER_STORAGE_KEY, JSON.stringify(payload.customer));
      } catch (e) {}

      // Registra como Pagamento Pendente no Meio Caminho (aguardando confirmação do banco)
      syncMeioCaminho(3, false, currentOrderCode, 'pagamento_pendente');

      // Disparo oficial para Meta Ads (indicando destino Checkout)
      if (window.nteTracking && typeof window.nteTracking.trackOrderDispatch === 'function') {
        window.nteTracking.trackOrderDispatch('checkout', {
          code: currentOrderCode,
          items: cartItems,
          value: getFinalTotalNumber()
        });
      }
      if (window.nteTracking && typeof window.nteTracking.trackPurchase === 'function') {
        window.nteTracking.trackPurchase({
          code: currentOrderCode,
          items: cartItems,
          value: getFinalTotalNumber(),
          channel: 'checkout'
        }, 'checkout');
      }

      // Garantia de gravação no backend de pedidos do site
      try {
        await fetch('/api/orders.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: currentOrderCode,
            channel: 'checkout',
            paymentMethod: 'pix',
            client: getVal('chk-name'),
            clientName: getVal('chk-name'),
            phone: getVal('chk-phone'),
            email: getVal('chk-email'),
            customer: getCustomerPayload(),
            value: fmtMoney(getFinalTotalNumber()),
            items: cartItems,
            shipping: {
              ...selectedShipping,
              effectivePrice: effectiveShippingPrice
            },
            status: 'novo',
            pixQrCode: data.qrCode,
            pixQrCodeBase64: data.qrCodeBase64,
            ticketUrl: data.ticketUrl,
            tracking: trackingData
          })
        });
      } catch (_) {}

      // Exibe container do Pix diretamente na tela
      displayPixScreen(data);

    } catch (err) {
      console.error('Erro ao gerar Pix:', err);
      nteAlert('Não foi possível gerar o Pix no momento: ' + err.message + '\n\nVocê pode pagar com Cartão de Crédito ou concluir com a equipe no WhatsApp.');
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = originalContent;
      }
    }
  }

  function displayPixScreen(data) {
    const layoutGrid = document.getElementById('chk-layout-grid');
    const pixCard = document.getElementById('chk-pix-active-card');
    const qrImg = document.getElementById('chk-pix-qr-img');
    const codeInput = document.getElementById('chk-pix-code-input');

    if (layoutGrid) layoutGrid.style.display = 'none';
    if (pixCard) pixCard.style.display = 'block';

    window.scrollTo({ top: 120, behavior: 'smooth' });

    if (qrImg && data.qrCodeBase64) {
      qrImg.src = `data:image/png;base64,${data.qrCodeBase64}`;
    }
    if (codeInput && data.qrCode) {
      codeInput.value = data.qrCode;
    }

    const amountDisplay = document.getElementById('chk-pix-amount-display');
    if (amountDisplay) {
      amountDisplay.textContent = data.total || fmtMoney(getFinalTotalNumber());
    }

    // Inicia cronômetro regressivo (15 minutos)
    startPixTimer(15 * 60);

    // Inicia polling de aprovação automática a cada 3 segundos
    startPaymentStatusPolling(data.paymentId, data.orderCode, data.total);
  }

  function startPixTimer(durationSeconds) {
    clearInterval(countdownInterval);
    let remaining = durationSeconds;
    const timerEl = document.getElementById('chk-pix-timer');

    countdownInterval = setInterval(() => {
      remaining--;
      if (remaining <= 0) {
        clearInterval(countdownInterval);
        if (timerEl) timerEl.textContent = 'Expirado';
        return;
      }
      const mins = Math.floor(remaining / 60);
      const secs = remaining % 60;
      if (timerEl) {
        timerEl.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
      }
    }, 1000);
  }

  // ── Polling de Verificação de Pagamento ──
  function startPaymentStatusPolling(paymentId, orderCode, totalFormatted) {
    clearInterval(pollingInterval);
    let attempts = 0;

    pollingInterval = setInterval(async () => {
      attempts++;
      if (attempts > 300) { // 15 minutos (300 x 3s)
        clearInterval(pollingInterval);
        return;
      }

      try {
        const res = await fetch(`/api/mercadopago.php?action=check_payment&id=${paymentId}&code=${orderCode}`, {
          cache: 'no-store'
        });
        const check = await res.json();

        if (check && (check.stockConflict || check.stockUnavailable)) {
          clearInterval(pollingInterval);
          clearInterval(countdownInterval);
          const layoutGrid = document.getElementById('chk-layout-grid');
          const pixCard = document.getElementById('chk-pix-active-card');
          if (pixCard) pixCard.style.display = 'none';
          if (layoutGrid) layoutGrid.style.display = '';
          await checkLiveCartStockAvailability();
          const msg = check.stockConflict
            ? (check.error || 'Esta peça única acabou de ser adquirida por outro cliente segundos antes. O pagamento foi estornado automaticamente no Mercado Pago.')
            : (check.stockMessage || 'Esta peça única acabou de ser adquirida por outro cliente enquanto aguardava pagamento.');
          nteAlert(msg);
          return;
        }

        if (check && check.isApproved) {
          clearInterval(pollingInterval);
          clearInterval(countdownInterval);
          // Marca definitivamente como Concluído / Recuperado no Meio Caminho
          syncMeioCaminho(3, true, orderCode, 'recuperado');
          showSuccessScreen(orderCode, {
            total: totalFormatted,
            subtotal: fmtMoney(subtotal),
            shipping: selectedShipping ? (selectedShipping.price > 0 ? fmtMoney(selectedShipping.price) : 'Grátis') : 'R$ 0,00',
            shippingName: selectedShipping?.name || 'Frete Padrão',
            interest: null,
            installments: 1,
            paymentMethod: 'pix'
          });
        }
      } catch (e) {
        console.warn('Erro ao verificar status do pagamento:', e);
      }
    }, 3000);
  }

  // ── 2. FLUXO CARTÃO DE CRÉDITO TRANSPARENTE ──
  async function submitCardPayment() {
    if (!validateCheckoutForm()) {
      if (!validateStep1()) goToStep(1);
      else if (!validateStep2() || !validateStep3()) goToStep(2);
      return;
    }

    const preStock = await checkLiveCartStockAvailability();
    if (!preStock.ok) {
      nteAlert(preStock.message);
      return;
    }

    const btn = document.getElementById('chk-btn-finish-order') || document.getElementById('chk-card-btn-card') || document.getElementById('chk-submit-mercadopago');
    const originalContent = btn ? btn.innerHTML : '';

    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `
        <span class="chk-btn-main-text" style="display:flex;align-items:center;justify-content:center;gap:8px;">
          <div class="chk-spinner-sm" style="border-top-color:#fff;"></div>
          Validando Cartão com Mercado Pago...
        </span>
      `;
    }

    const cardNum = getVal('chk-card-number').replace(/\D/g, '');
    const cardName = getVal('chk-card-name');
    const cardExp = getVal('chk-card-expiry');
    const [expMonth, expYearShort] = cardExp.split('/');
    const expYear = 2000 + parseInt(expYearShort, 10);
    const cardCvv = getVal('chk-card-cvv');
    const cardCpf = (getVal('chk-card-cpf') || getVal('chk-cpf')).replace(/\D/g, '');
    const installments = parseInt(document.getElementById('chk-card-installments')?.value || '1', 10);
    const methodInfo = await resolveCardPaymentMethod(cardNum);
    const brand = methodInfo.paymentMethodId;

    let cardToken = null;

    // Tentativa 1: SDK Oficial do Mercado Pago
    if (window.MercadoPago) {
      try {
        if (!mpInstance) mpInstance = new window.MercadoPago(MP_PUBLIC_KEY, { locale: 'pt-BR' });
        const tokenRes = await mpInstance.createCardToken({
          cardNumber: cardNum,
          cardholderName: cardName,
          cardExpirationMonth: expMonth,
          cardExpirationYear: String(expYear),
          securityCode: cardCvv,
          identificationType: 'CPF',
          identificationNumber: cardCpf,
          identification: {
            type: 'CPF',
            number: cardCpf
          }
        });
        if (tokenRes && tokenRes.id) {
          cardToken = tokenRes.id;
        }
      } catch (sdkErr) {
        console.warn('Tentando fallback via proxy de token:', sdkErr);
      }
    }

    // Tentativa 2: Fallback direto via API Proxy no servidor
    if (!cardToken) {
      try {
        const tokenFetch = await fetch('/api/mercadopago.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'create_card_token',
            cardNumber: cardNum,
            cardholderName: cardName,
            expirationMonth: parseInt(expMonth, 10),
            expirationYear: expYear,
            securityCode: cardCvv,
            cpf: cardCpf
          })
        });
        const tokenData = await tokenFetch.json();
        if (tokenData && tokenData.success && tokenData.token) {
          cardToken = tokenData.token;
        } else {
          throw new Error(tokenData.error || 'Cartão não autorizado pela operadora.');
        }
      } catch (tokenErr) {
        nteAlert('Atenção: Não foi possível validar os dados do cartão. Verifique o número, validade (MM/AA) e o código CVV.');
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = originalContent;
        }
        return;
      }
    }

    if (btn) {
      btn.innerHTML = `
        <span class="chk-btn-main-text" style="display:flex;align-items:center;justify-content:center;gap:8px;">
          <div class="chk-spinner-sm" style="border-top-color:#fff;"></div>
          Processando Pagamento Seguro...
        </span>
      `;
    }

    const isFree = selectedShipping.freeAbove && subtotal >= selectedShipping.freeAbove;
    const effectiveShippingPrice = isFree ? 0 : Number(selectedShipping.price || 0);
    const trackingData = window.nteTracking ? window.nteTracking.getTrackingData() : {};
    const deviceId = await getMpDeviceId();
    currentOrderCode = 'NTE-' + Math.floor(1000 + Math.random() * 9000);

    const payload = {
      action: 'process_card',
      token: cardToken,
      paymentMethodId: brand,
      issuerId: methodInfo.issuerId,
      installments: installments,
      customer: getCustomerPayload(),
      items: cartItems,
      shipping: {
        ...selectedShipping,
        effectivePrice: effectiveShippingPrice
      },
      code: currentOrderCode,
      tracking: trackingData,
      deviceId: deviceId
    };

    try {
      const res = await fetch('/api/mercadopago.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();

      // 3-D Secure: o banco pediu validação. Abre o desafio e aguarda o resultado.
      if (data.requiresChallenge && data.threeDSInfo) {
        if (btn) btn.innerHTML = '<span class="chk-btn-main-text">Aguardando validação do banco…</span>';
        const modal = open3DSChallenge(data.threeDSInfo);
        if (!modal) {
          offerPixFallback('Não foi possível abrir a validação do seu banco.');
          if (btn) { btn.disabled = false; btn.innerHTML = originalContent; }
          return;
        }
        const result = await pollCardPaymentStatus(data.paymentId, data.orderCode || currentOrderCode);
        modal.close();
        if (result.stockConflict || result.stockUnavailable) {
          await checkLiveCartStockAvailability();
          nteAlert(result.error || 'Esta peça única acabou de ser adquirida por outro cliente.');
          if (btn) { btn.disabled = false; btn.innerHTML = originalContent; }
          return;
        }
        if (!result.approved) {
          offerPixFallback('Seu banco não concluiu a validação do cartão.');
          if (btn) { btn.disabled = false; btn.innerHTML = originalContent; }
          return;
        }
        // Aprovado após o desafio: segue para o fluxo de sucesso abaixo.
        data.success = true;
        data.status = 'approved';
      }

      if (!res.ok || !data.success) {
        if (data.outOfStock || data.stockConflict) {
          await checkLiveCartStockAvailability();
          nteAlert(data.error || 'Esta peça única acabou de ser adquirida por outro cliente.');
          if (btn) { btn.disabled = false; btn.innerHTML = originalContent; }
          return;
        }
        // Recusa por risco/segurança do banco: não perder a venda, oferecer Pix.
        const detail = data.statusDetail || '';
        const riskDetails = ['cc_rejected_high_risk', 'cc_rejected_blacklist', 'cc_rejected_call_for_authorize', 'cc_rejected_card_disabled', 'cc_rejected_3ds_mandatory', 'cc_rejected_other_reason'];
        if (riskDetails.includes(detail)) {
          offerPixFallback(data.message || 'Seu banco não autorizou a compra no cartão.');
          if (btn) { btn.disabled = false; btn.innerHTML = originalContent; }
          return;
        }
        throw new Error(data.message || data.error || 'Pagamento com cartão recusado pela operadora.');
      }

      const finalCode = data.orderCode || currentOrderCode;

      // Marca o carrinho como recuperado/concluído no Meio Caminho
      syncMeioCaminho(3, true, finalCode);

      // Disparo oficial para Meta Ads (indicando destino Checkout)
      if (window.nteTracking && typeof window.nteTracking.trackOrderDispatch === 'function') {
        window.nteTracking.trackOrderDispatch('checkout', {
          code: finalCode,
          items: cartItems,
          value: getFinalTotalNumber()
        });
      }
      if (window.nteTracking && typeof window.nteTracking.trackPurchase === 'function') {
        window.nteTracking.trackPurchase({
          code: finalCode,
          items: cartItems,
          value: getFinalTotalNumber(),
          channel: 'checkout'
        }, 'checkout');
      }

      // Garantia de gravação no backend de pedidos do site
      try {
        await fetch('/api/orders.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: finalCode,
            channel: 'checkout',
            paymentMethod: 'credit_card',
            paymentMethodDetail: 'cartao_' + brand,
            client: getVal('chk-name'),
            clientName: getVal('chk-name'),
            phone: getVal('chk-phone'),
            email: getVal('chk-email'),
            customer: getCustomerPayload(),
            value: data.total || fmtMoney(getFinalTotalNumber()),
            baseValue: fmtMoney(subtotal + effectiveShippingPrice),
            subtotal: data.subtotal || fmtMoney(subtotal),
            shippingCost: data.shipping || (effectiveShippingPrice > 0 ? fmtMoney(effectiveShippingPrice) : 'Grátis'),
            interestAmount: data.interestNum || 0,
            formattedInterest: data.interest || 'R$ 0,00',
            totalPaidAmount: data.totalPaidNum || 0,
            formattedTotalPaid: data.total || fmtMoney(getFinalTotalNumber()),
            installments: data.installments || installments,
            installmentAmount: data.installmentAmount || '',
            formattedInstallment: data.installmentAmount || '',
            breakdown: data.breakdown || null,
            items: cartItems,
            shipping: {
              ...selectedShipping,
              effectivePrice: effectiveShippingPrice
            },
            status: 'pago',
            tracking: trackingData
          })
        });
      } catch (_) {}

      // Sucesso na hora com dados financeiros detalhados!
      showSuccessScreen(finalCode, {
        total: data.total || data.totalPaid || fmtMoney(getFinalTotalNumber()),
        subtotal: data.subtotal || fmtMoney(subtotal),
        shipping: data.shipping || (effectiveShippingPrice > 0 ? fmtMoney(effectiveShippingPrice) : 'Grátis'),
        shippingName: data.shippingName || selectedShipping?.name || 'Frete Padrão',
        interest: data.interest || (data.interestNum > 0 ? fmtMoney(data.interestNum) : null),
        installments: data.installments || installments,
        installmentAmount: data.installmentAmount || '',
        paymentMethod: 'credit_card'
      });

    } catch (err) {
      console.error('Erro ao processar cartão:', err);
      nteAlert('Não foi possível aprovar a transação: ' + err.message + '\n\nVerifique o limite disponível, os dados preenchidos ou tente pagar via Pix.');
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = originalContent;
      }
    }
  }

  // ── Exibição da Tela de Sucesso com Resumo Detalhado ──
  function showSuccessScreen(orderCode, details) {
    const layoutGrid = document.getElementById('chk-layout-grid');
    const pixCard = document.getElementById('chk-pix-active-card');
    const successScreen = document.getElementById('chk-success-screen');

    if (layoutGrid) layoutGrid.style.display = 'none';
    if (pixCard) pixCard.style.display = 'none';
    if (successScreen) successScreen.style.display = 'block';

    const cleanCode = '#' + String(orderCode).replace('#', '');
    const codeEl = document.getElementById('chk-success-order-code');
    if (codeEl) codeEl.textContent = cleanCode;

    let totalStr = '';
    let subtotalStr = '';
    let shippingStr = '';
    let shippingName = '';
    let interestStr = '';
    let instCount = 1;
    let instAmountStr = '';
    let method = selectedPaymentMethod;

    if (typeof details === 'object' && details !== null) {
      totalStr = details.total || details.totalPaid || '';
      subtotalStr = details.subtotal || '';
      shippingStr = details.shipping || '';
      shippingName = details.shippingName || '';
      interestStr = details.interest || '';
      instCount = parseInt(details.installments || 1, 10) || 1;
      instAmountStr = details.installmentAmount || '';
      method = details.paymentMethod || selectedPaymentMethod;
    } else if (typeof details === 'string') {
      totalStr = details;
    }

    if (!totalStr) totalStr = fmtMoney(getFinalTotalNumber());
    if (!subtotalStr) subtotalStr = fmtMoney(subtotal);
    if (!shippingStr) {
      const isFree = selectedShipping && selectedShipping.freeAbove && subtotal >= selectedShipping.freeAbove;
      const effectiveShippingPrice = isFree ? 0 : Number(selectedShipping?.price || 0);
      shippingStr = effectiveShippingPrice > 0 ? fmtMoney(effectiveShippingPrice) : 'Grátis';
      shippingName = selectedShipping?.name || 'Frete';
    }

    const subtotalEl = document.getElementById('chk-success-subtotal');
    if (subtotalEl) subtotalEl.textContent = subtotalStr;

    const shippingEl = document.getElementById('chk-success-shipping');
    if (shippingEl) shippingEl.textContent = shippingStr;

    const shipLabelEl = document.getElementById('chk-success-shipping-label');
    if (shipLabelEl) shipLabelEl.textContent = shippingName ? `Frete (${stripEmojis(shippingName)})` : 'Frete';

    const interestRow = document.getElementById('chk-success-interest-row');
    const interestEl = document.getElementById('chk-success-interest');
    const interestLabelEl = document.getElementById('chk-success-interest-label');

    const methodEl = document.getElementById('chk-success-method');
    if (method === 'pix') {
      if (methodEl) methodEl.textContent = 'Pix Instantâneo';
      if (interestRow) interestRow.style.display = 'none';
    } else {
      if (instCount > 1) {
        if (methodEl) methodEl.textContent = `Cartão de Crédito (${instCount}x${instAmountStr ? ` de ${instAmountStr}` : ''})`;
      } else {
        if (methodEl) methodEl.textContent = 'Cartão de Crédito à vista';
      }

      if (interestStr && interestStr !== 'R$ 0,00' && interestStr !== '0' && interestStr !== 'R$ 0') {
        if (interestRow) interestRow.style.display = 'flex';
        if (interestEl) interestEl.textContent = `+ ${interestStr}`;
        if (interestLabelEl) interestLabelEl.textContent = `Juros de Parcelamento (${instCount}x)`;
      } else {
        if (interestRow) interestRow.style.display = 'none';
      }
    }

    const totalEl = document.getElementById('chk-success-total');
    if (totalEl) totalEl.textContent = totalStr;

    const emailEl = document.getElementById('chk-success-email');
    const emailVal = getVal('chk-email');
    if (emailEl && emailVal) {
      emailEl.textContent = emailVal;
    }

    const wppLink = document.getElementById('chk-success-wpp-link');
    if (wppLink) {
      wppLink.href = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(`Olá! Acabei de finalizar meu pedido ${cleanCode} no site da NT Eleganz.`)}`;
    }

    window.scrollTo({ top: 80, behavior: 'smooth' });

    // Limpa carrinho
    try {
      localStorage.removeItem(CART_STORAGE_KEY);
    } catch (_) {}
  }

  // ── Finalização via Concierge no WhatsApp (Alternativa) ──
  async function submitWhatsApp() {
    if (!validateCheckoutForm()) return;

    const preStock = await checkLiveCartStockAvailability();
    if (!preStock.ok) {
      nteAlert(preStock.message);
      return;
    }

    const customer = getCustomerPayload();
    const isFree = selectedShipping.freeAbove && subtotal >= selectedShipping.freeAbove;
    const effectiveShippingPrice = isFree ? 0 : Number(selectedShipping.price || 0);
    const totalVal = fmtMoney(subtotal + effectiveShippingPrice);
    const trackingData = window.nteTracking ? window.nteTracking.getTrackingData() : {};

    const orderCode = 'NTE-' + Math.floor(1000 + Math.random() * 9000);
    const orderRecord = {
      code: '#' + orderCode,
      status: 'novo',
      channel: 'whatsapp',
      value: totalVal,
      client: customer.name,
      clientName: customer.name,
      phone: customer.phone,
      email: customer.email,
      customer: customer,
      items: cartItems,
      shipping: {
        ...selectedShipping,
        effectivePrice: effectiveShippingPrice
      },
      paymentMethod: 'whatsapp',
      paymentStatus: 'pending',
      tracking: trackingData
    };

    // Marca o carrinho como concluído/recuperado no Meio Caminho
    syncMeioCaminho(3, true, orderCode);

    // Disparo oficial para Meta Ads (indicando destino WhatsApp)
    if (window.nteTracking && typeof window.nteTracking.trackOrderDispatch === 'function') {
      window.nteTracking.trackOrderDispatch('whatsapp', {
        code: orderCode,
        items: cartItems,
        value: subtotal + effectiveShippingPrice
      });
    }
    if (window.nteTracking && typeof window.nteTracking.trackWhatsAppContact === 'function') {
      window.nteTracking.trackWhatsAppContact({
        items: cartItems,
        value: subtotal + effectiveShippingPrice,
        productName: 'Pedido Checkout WhatsApp'
      });
    }

    try {
      await fetch('/api/orders.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(orderRecord)
      });
    } catch (e) {}

    const lines = [
      `*NT ELEGANZ — NOVO PEDIDO #${orderCode}*`,
      ``,
      `*Cliente:* ${customer.name}`,
      `*WhatsApp:* ${customer.phone}`,
      `*E-mail:* ${customer.email}`,
      `*CPF:* ${customer.cpf}`,
      ``,
      `*Endereço de Entrega:*`,
      `${customer.address.street}, Nº ${customer.address.number}${customer.address.complement ? ' (' + customer.address.complement + ')' : ''}`,
      `${customer.address.neighborhood} — ${customer.address.city}/${customer.address.state}`,
      `CEP: ${customer.address.cep}`,
      ``,
      `*Itens Selecionados:*`
    ];

    cartItems.forEach(item => {
      const brand = item.brand ? `[${item.brand}] ` : '';
      const size = item.size ? ` (Tam: ${item.size})` : '';
      const color = item.color ? ` [Cor: ${item.color}]` : '';
      const qty = item.qty || 1;
      lines.push(`• ${brand}${item.name}${size}${color} — ${qty}x ${fmtMoney(parsePrice(item.price))}`);
    });

    lines.push(``);
    lines.push(`*Entrega:* ${selectedShipping.name} (${effectiveShippingPrice === 0 ? 'Cortesia' : fmtMoney(effectiveShippingPrice)})`);
    lines.push(`*Total a Pagar:* ${totalVal}`);
    lines.push(``);
    lines.push(`Gostaria de concluir meu pedido com o suporte da Concierge!`);

    try {
      localStorage.removeItem(CART_STORAGE_KEY);
    } catch (e) {}

    const textEncoded = encodeURIComponent(lines.join('\n'));
    window.location.href = `https://wa.me/${WHATSAPP_NUMBER}?text=${textEncoded}`;
  }

  // ── Preenchimento com Dados Salvos Anteriormente ──
  function restoreSavedCustomer() {
    try {
      const raw = localStorage.getItem(CUSTOMER_STORAGE_KEY);
      if (!raw) return;
      const c = JSON.parse(raw);
      if (c.name) setVal('chk-name', c.name);
      if (c.email) setVal('chk-email', c.email);
      if (c.phone) setVal('chk-phone', maskPhone(c.phone));
      if (c.cpf) {
        setVal('chk-cpf', maskCPF(c.cpf));
        setVal('chk-card-cpf', maskCPF(c.cpf));
      }
      if (c.address) {
        if (c.address.cep) setVal('chk-cep', maskCEP(c.address.cep));
        if (c.address.street) setVal('chk-street', c.address.street);
        if (c.address.number) setVal('chk-number', c.address.number);
        if (c.address.complement) setVal('chk-complement', c.address.complement);
        if (c.address.neighborhood) setVal('chk-neighborhood', c.address.neighborhood);
        if (c.address.city) setVal('chk-city', c.address.city);
        if (c.address.state) setVal('chk-state', c.address.state);
      }
    } catch (e) {}
  }

  // ── Busca de CEP Nativa Direto no Checkout (ViaCEP Rua/Cidade/UF) ──
  function setupInlineCepSearch() {
    const toggleBtn = document.getElementById('chk-btn-search-cep-toggle');
    const searchBox = document.getElementById('chk-cep-search-box');
    const closeBtn = document.getElementById('chk-btn-close-cep-search');
    const actionBtn = document.getElementById('chk-btn-search-cep-action');
    const resultsContainer = document.getElementById('chk-cep-search-results');

    if (toggleBtn && searchBox) {
      toggleBtn.addEventListener('click', () => {
        const isHidden = (searchBox.style.display === 'none' || !searchBox.style.display);
        searchBox.style.display = isHidden ? 'block' : 'none';
        if (isHidden) {
          const curUf = getVal('chk-state').toUpperCase();
          if (curUf) setVal('chk-search-uf', curUf);
          const curCity = getVal('chk-city');
          if (curCity) setVal('chk-search-cidade', curCity);
        }
      });
    }

    if (closeBtn && searchBox) {
      closeBtn.addEventListener('click', () => {
        searchBox.style.display = 'none';
      });
    }

    if (actionBtn && resultsContainer) {
      actionBtn.addEventListener('click', async () => {
        const uf = getVal('chk-search-uf');
        const cidade = getVal('chk-search-cidade');
        const rua = getVal('chk-search-rua');

        if (!uf) {
          nteAlert('Por favor, selecione o Estado (UF).');
          document.getElementById('chk-search-uf')?.focus();
          return;
        }
        if (cidade.length < 3) {
          nteAlert('Por favor, informe a Cidade (mínimo 3 letras).');
          document.getElementById('chk-search-cidade')?.focus();
          return;
        }
        if (rua.length < 3) {
          nteAlert('Por favor, informe a Rua / Logradouro (mínimo 3 letras).');
          document.getElementById('chk-search-rua')?.focus();
          return;
        }

        actionBtn.disabled = true;
        actionBtn.innerHTML = '<span>LOCALIZANDO...</span>';
        resultsContainer.style.display = 'block';
        resultsContainer.innerHTML = '<div style="padding:14px; text-align:center; color:#777; font-size:12px;">Consultando base dos Correios via ViaCEP...</div>';

        try {
          const url = `https://viacep.com.br/ws/${encodeURIComponent(uf)}/${encodeURIComponent(cidade)}/${encodeURIComponent(rua)}/json/`;
          const resp = await fetch(url);
          const data = await resp.json();

          if (!Array.isArray(data) || data.length === 0) {
            resultsContainer.innerHTML = `
              <div style="padding:14px; text-align:center; color:#888; font-size:12px;">
                Nenhum CEP encontrado para "<strong>${rua}</strong>" em ${cidade}/${uf}. Verifique o nome da rua ou tente um termo mais amplo.
              </div>
            `;
            return;
          }

          resultsContainer.innerHTML = data.slice(0, 15).map(item => {
            const cepFmt = item.cep || '';
            const logradouro = item.logradouro || '';
            const bairro = item.bairro || '';
            const loc = item.localidade || cidade;
            const ufItem = item.uf || uf;

            return `
              <div class="chk-cep-result-item" data-cep="${cepFmt}" data-logradouro="${logradouro}" data-bairro="${bairro}" data-cidade="${loc}" data-uf="${ufItem}">
                <div class="chk-cep-result-info">
                  <div class="chk-cep-result-street">${logradouro || 'Logradouro'}</div>
                  <div class="chk-cep-result-district">${bairro ? bairro + ' • ' : ''}${loc}/${ufItem}</div>
                </div>
                <span class="chk-cep-result-badge">${cepFmt}</span>
              </div>
            `;
          }).join('');

          // Evento de seleção de CEP
          resultsContainer.querySelectorAll('.chk-cep-result-item').forEach(el => {
            el.addEventListener('click', () => {
              const cep = el.getAttribute('data-cep');
              const logradouro = el.getAttribute('data-logradouro');
              const bairro = el.getAttribute('data-bairro');
              const cid = el.getAttribute('data-cidade');
              const ufVal = el.getAttribute('data-uf');

              if (cep) setVal('chk-cep', cep);
              if (logradouro) setVal('chk-street', logradouro);
              if (bairro) setVal('chk-neighborhood', bairro);
              if (cid) setVal('chk-city', cid);
              if (ufVal) setVal('chk-state', ufVal);

              searchBox.style.display = 'none';

              const cleanCep = (cep || '').replace(/\D/g, '');
              if (cleanCep.length === 8) {
                loadShippingMethods(cleanCep);
              }

              const numInput = document.getElementById('chk-number');
              if (numInput) {
                numInput.focus();
                numInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }
            });
          });

        } catch (err) {
          resultsContainer.innerHTML = '<div style="padding:14px; text-align:center; color:#c00; font-size:12px;">Falha ao consultar CEP. Tente novamente em instantes.</div>';
        } finally {
          actionBtn.disabled = false;
          actionBtn.innerHTML = '<span>LOCALIZAR CEP</span>';
        }
      });
    }
  }

  // ── Preenchimento Dinâmico da Etapa 5 (Revisão Completa do Pedido) ──
  function populateReviewCard() {
    const revIdentBlock = document.getElementById('chk-review-block-identificacao');
    if (revIdentBlock) revIdentBlock.style.display = checkoutBuilderConfig.steps.identificacao ? '' : 'none';
    const revEndBlock = document.getElementById('chk-review-block-endereco');
    if (revEndBlock) revEndBlock.style.display = checkoutBuilderConfig.steps.endereco ? '' : 'none';
    const revFreteBlock = document.getElementById('chk-review-block-frete');
    if (revFreteBlock) revFreteBlock.style.display = checkoutBuilderConfig.steps.frete ? '' : 'none';

    // 1. Identificação
    const nameEl = document.getElementById('chk-rev-name');
    const emailEl = document.getElementById('chk-rev-email');
    const phoneEl = document.getElementById('chk-rev-phone');
    const cpfEl = document.getElementById('chk-rev-cpf');

    if (nameEl) nameEl.textContent = getVal('chk-name') || 'Nome não informado';
    if (emailEl) emailEl.textContent = getVal('chk-email') || 'E-mail não informado';
    if (phoneEl) phoneEl.textContent = getVal('chk-phone') || 'WhatsApp não informado';
    if (cpfEl) cpfEl.textContent = getVal('chk-cpf') || 'CPF não informado';

    // 2. Endereço
    const streetEl = document.getElementById('chk-rev-street');
    const compEl = document.getElementById('chk-rev-complement');
    const cityEl = document.getElementById('chk-rev-district-city');
    const cepEl = document.getElementById('chk-rev-cep');

    const num = getVal('chk-number');
    const street = getVal('chk-street');
    const comp = getVal('chk-complement');
    const neigh = getVal('chk-neighborhood');
    const city = getVal('chk-city');
    const state = getVal('chk-state');

    if (streetEl) streetEl.textContent = street ? `${street}, nº ${num || 'S/N'}` : 'Endereço não informado';
    if (compEl) {
      if (comp) {
        compEl.textContent = `Complemento: ${comp}`;
        compEl.style.display = 'block';
      } else {
        compEl.style.display = 'none';
      }
    }
    if (cityEl) cityEl.textContent = `${neigh ? neigh + ' • ' : ''}${city || ''} - ${state || ''}`;
    if (cepEl) cepEl.textContent = getVal('chk-cep') || '—';

    // 3. Frete
    const shipNameEl = document.getElementById('chk-rev-shipping-name');
    const shipDeadEl = document.getElementById('chk-rev-shipping-deadline');
    const shipPriceEl = document.getElementById('chk-rev-shipping-price');

    if (selectedShipping) {
      if (shipNameEl) shipNameEl.textContent = stripEmojis(selectedShipping.name) || 'Frete Selecionado';
      if (shipDeadEl) shipDeadEl.textContent = stripEmojis(selectedShipping.deadline) || 'Prazo padrão dos Correios';
      if (shipPriceEl) shipPriceEl.textContent = selectedShipping.price > 0 ? fmtMoney(selectedShipping.price) : 'Grátis';
    } else {
      if (shipNameEl) shipNameEl.textContent = 'Frete Padrão';
      if (shipDeadEl) shipDeadEl.textContent = 'Calculado na entrega';
      if (shipPriceEl) shipPriceEl.textContent = 'R$ 0,00';
    }

    // 4. Pagamento
    const payTitleEl = document.getElementById('chk-rev-payment-title');
    const paySubEl = document.getElementById('chk-rev-payment-sub');

    if (selectedPaymentMethod === 'pix') {
      if (payTitleEl) {
        payTitleEl.innerHTML = '<span style="display:inline-flex; align-items:center; gap:6px;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path fill="#32BCAD" d="M5.283 18.36a3.505 3.505 0 0 0 2.493-1.032l3.6-3.6a.684.684 0 0 1 .946 0l3.613 3.613a3.504 3.504 0 0 0 2.493 1.032h.71l-4.56 4.56a3.647 3.647 0 0 1-5.156 0L4.85 18.36ZM18.428 5.627a3.505 3.505 0 0 0-2.493 1.032l-3.613 3.614a.67.67 0 0 1-.946 0l-3.6-3.6A3.505 3.505 0 0 0 5.283 5.64h-.434l4.573-4.572a3.646 3.646 0 0 1 5.156 0l4.559 4.559ZM1.068 9.422 3.79 6.699h1.492a2.483 2.483 0 0 1 1.744.722l3.6 3.6a1.73 1.73 0 0 0 2.443 0l3.614-3.613a2.482 2.482 0 0 1 1.744-.723h1.767l2.737 2.737a3.646 3.646 0 0 1 0 5.156l-2.736 2.736h-1.768a2.482 2.482 0 0 1-1.744-.722l-3.613-3.613a1.77 1.77 0 0 0-2.444 0l-3.6 3.6a2.483 2.483 0 0 1-1.744.722H3.791l-2.723-2.723a3.646 3.646 0 0 1 0-5.156"/></svg> Pix Instantâneo (Aprovação Imediata)</span>';
      }
      if (paySubEl) {
        paySubEl.textContent = 'O código Pix Copia e Cola e o QR Code serão exibidos ao clicar em Finalizar Pedido.';
      }
    } else if (selectedPaymentMethod === 'apple_pay') {
      if (payTitleEl) {
        payTitleEl.innerHTML = '<span style="display:inline-flex; align-items:center; gap:6px;"><svg width="16" height="16" viewBox="0 0 170 170" fill="currentColor"><path d="M150.37 130.25c-2.45 5.66-5.35 10.87-8.71 15.66-4.58 6.53-8.33 11.05-11.22 13.56-4.48 4.12-9.28 6.23-14.42 6.35-3.69 0-8.14-1.05-13.32-3.18-5.19-2.12-9.97-3.17-14.34-3.17-4.58 0-9.49 1.05-14.75 3.17-5.26 2.13-9.5 3.24-12.74 3.35-4.35.13-9.16-1.9-14.42-6.08-3.7-3.04-7.6-7.7-11.71-13.98-5.87-8.91-10.45-18.9-13.74-29.98-3.29-11.08-4.94-21.72-4.94-31.91 0-14.12 3.59-26.04 10.77-35.75 7.18-9.71 16.32-14.66 27.42-14.85 4.89 0 10.15 1.25 15.78 3.75 5.63 2.5 9.4 3.81 11.31 3.93 1.52-.12 5.51-1.5 11.97-4.14 6.46-2.64 12.01-3.85 16.65-3.64 12.61.65 22.75 5.14 30.43 13.48-11.08 6.74-16.52 16.03-16.33 27.87.19 9.35 3.79 17.27 10.8 23.76 7.01 6.49 15.35 10.18 25.02 11.07-2.18 6.52-4.8 12.83-7.86 18.93zM119.22 33.15c0-7.39 2.66-14.41 7.98-21.06 5.32-6.65 11.89-10.88 19.71-12.09.22 1.52.33 2.83.33 3.92 0 7.39-2.77 14.47-8.31 21.23-5.54 6.76-12.21 11-20.02 11.71-.22-1.3-.33-2.54-.33-3.71z"/></svg> Apple Pay Integrado</span>';
      }
      if (paySubEl) {
        paySubEl.textContent = 'Aprovação biométrica com 1 toque (Touch ID / Face ID).';
      }
    } else {
      const cardNum = getVal('chk-card-number').replace(/\D/g, '');
      const last4 = cardNum.length >= 4 ? cardNum.slice(-4) : '';
      const brandData = detectCardBrand(cardNum);
      const brandName = (brandData && brandData.brand && brandData.brand !== 'unknown') ? brandData.brand.toUpperCase() : 'CRÉDITO';
      const instSelect = document.getElementById('chk-card-installments');
      const selectedOption = instSelect && instSelect.selectedOptions ? instSelect.selectedOptions[0] : null;
      const instCount = selectedOption ? parseInt(selectedOption.value, 10) || 1 : 1;
      const instText = selectedOption ? selectedOption.textContent.trim() : `${instCount}x no cartão`;

      const cardIconSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2"></rect><line x1="2" y1="10" x2="22" y2="10"></line></svg>`;

      if (cardNum.length >= 4) {
        if (payTitleEl) payTitleEl.innerHTML = `<span style="display:inline-flex; align-items:center; gap:6px;">${cardIconSvg} Cartão ${brandName} final •••• ${last4}</span>`;
      } else {
        if (payTitleEl) payTitleEl.innerHTML = `<span style="display:inline-flex; align-items:center; gap:6px;">${cardIconSvg} Cartão de Crédito</span>`;
      }

      if (paySubEl) {
        paySubEl.textContent = instText;
      }
    }

    // 5. Itens do Pedido
    const itemsCountEl = document.getElementById('chk-rev-items-count');
    const itemsListEl = document.getElementById('chk-review-products-list');
    const items = cartItems || [];

    const totalItemsQty = items.reduce((acc, it) => acc + (Math.max(1, Number(it.qty) || Number(it.quantity) || 1)), 0);
    if (itemsCountEl) itemsCountEl.textContent = `${totalItemsQty} ${totalItemsQty === 1 ? 'item' : 'itens'}`;

    if (itemsListEl) {
      if (items.length === 0) {
        itemsListEl.innerHTML = '<div style="padding: 16px; text-align: center; color: #888; font-size: 13px;">Nenhum produto encontrado.</div>';
      } else {
        itemsListEl.innerHTML = items.map(it => {
          const title = escapeHtml(stripEmojis(it.name || it.title || 'Produto NT Eleganz'));
          const img = it.image || (Array.isArray(it.images) ? it.images[0] : '') || '/assets/images/placeholder-product.svg';
          const price = parsePrice(it.price);
          const qty = Math.max(1, Number(it.qty) || Number(it.quantity) || 1);
          const variantText = [it.size ? `Tam: ${escapeHtml(it.size)}` : '', it.color ? `Cor: ${escapeHtml(it.color)}` : ''].filter(Boolean).join(' • ');

          return `
            <div class="chk-review-product-item">
              <img src="${escapeHtml(img)}" alt="${title}" class="chk-review-prod-img" onerror="this.src='/assets/images/placeholder-product.svg'" />
              <div class="chk-review-prod-info">
                <div class="chk-review-prod-title">${title}</div>
                ${variantText ? `<div class="chk-review-prod-sub">${variantText}</div>` : ''}
                <div class="chk-review-prod-qty">Quantidade: <strong>${qty}</strong></div>
              </div>
              <div class="chk-review-prod-price">${fmtMoney(price * qty)}</div>
            </div>
          `;
        }).join('');
      }
    }

    // 6. Detalhamento Financeiro
    const baseSubtotal = subtotal;
    const shippingPrice = selectedShipping ? (selectedShipping.price || 0) : 0;
    let finalOrderTotal = baseSubtotal + shippingPrice;
    let interestAmount = 0;

    if (selectedPaymentMethod === 'card') {
      const instSelect = document.getElementById('chk-card-installments');
      const selectedOption = instSelect && instSelect.selectedOptions ? instSelect.selectedOptions[0] : null;
      if (selectedOption && selectedOption.dataset && selectedOption.dataset.total) {
        finalOrderTotal = Number(selectedOption.dataset.total);
        interestAmount = Math.max(0, Number(selectedOption.dataset.interest) || (finalOrderTotal - (baseSubtotal + shippingPrice)));
      } else {
        const instCount = instSelect ? parseInt(instSelect.value, 10) || 1 : 1;
        const ratesFallback = [0, 4.98, 4.25, 5.10, 5.95, 6.80, 7.65, 8.10, 8.95, 9.80, 10.65, 11.50, 12.35];
        const r = ratesFallback[instCount] || 0;
        finalOrderTotal = (baseSubtotal + shippingPrice) * (1 + (r / 100));
        interestAmount = Math.max(0, finalOrderTotal - (baseSubtotal + shippingPrice));
      }
    }

    const finSubtotalEl = document.getElementById('chk-rev-fin-subtotal');
    const finShippingLabel = document.getElementById('chk-rev-fin-shipping-name');
    const finShippingVal = document.getElementById('chk-rev-fin-shipping-val');
    const finInterestRow = document.getElementById('chk-rev-fin-interest-row');
    const finInterestVal = document.getElementById('chk-rev-fin-interest');
    const finTotalEl = document.getElementById('chk-rev-fin-total');
    const finPayCond = document.getElementById('chk-rev-fin-pay-condition');
    const btnFinishSub = document.getElementById('chk-btn-finish-subtitle');

    if (finSubtotalEl) finSubtotalEl.textContent = fmtMoney(baseSubtotal);
    if (finShippingLabel) finShippingLabel.textContent = `Frete (${selectedShipping ? selectedShipping.name : 'Padrão'})`;
    if (finShippingVal) finShippingVal.textContent = shippingPrice > 0 ? fmtMoney(shippingPrice) : 'Grátis';

    if (finInterestRow && finInterestVal) {
      if (interestAmount > 0) {
        finInterestRow.style.display = 'flex';
        finInterestVal.textContent = `+ ${fmtMoney(interestAmount)}`;
      } else {
        finInterestRow.style.display = 'none';
      }
    }

    if (finTotalEl) finTotalEl.textContent = fmtMoney(finalOrderTotal);
    document.querySelectorAll('.chk-action-total-val').forEach(el => {
      el.textContent = fmtMoney(finalOrderTotal);
    });

    if (finPayCond) {
      if (selectedPaymentMethod === 'pix') {
        finPayCond.textContent = 'Pagamento instantâneo via Pix • Liberação imediata';
      } else {
        const instSelect = document.getElementById('chk-card-installments');
        const instCount = instSelect ? parseInt(instSelect.value, 10) || 1 : 1;
        finPayCond.textContent = `Em ${instCount}x de ${fmtMoney(finalOrderTotal / instCount)} no Cartão de Crédito`;
      }
    }

    if (btnFinishSub) {
      btnFinishSub.textContent = `Pagar ${fmtMoney(finalOrderTotal)} com segurança Mercado Pago`;
    }
  }

  // ── Inicialização ──
  document.addEventListener('DOMContentLoaded', async () => {
    const hasCart = await loadCart();
    if (!hasCart) return;

    restoreSavedCustomer();
    await loadShippingMethods();
    setupPaymentMethodTabs();

    // Eventos de máscara e validação em tempo real
    const phoneInput = document.getElementById('chk-phone');
    if (phoneInput) {
      phoneInput.addEventListener('input', e => {
        e.target.value = maskPhone(e.target.value);
        updateProgress();
      });
    }

    // Captura inicial para o painel Meio Caminho caso o cliente preencha e hesite (com debounce)
    let mcBlurTimer = null;
    ['chk-name', 'chk-email', 'chk-phone', 'chk-cpf'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('blur', () => {
          clearTimeout(mcBlurTimer);
          mcBlurTimer = setTimeout(() => {
            const ph = getVal('chk-phone').replace(/\D/g, '');
            const nm = getVal('chk-name');
            if (nm.length >= 3 && ph.length >= 10) {
              syncMeioCaminho(1);
            }
          }, 400);
        });
      }
    });

    const cpfInput = document.getElementById('chk-cpf');
    if (cpfInput) {
      cpfInput.addEventListener('input', e => {
        e.target.value = maskCPF(e.target.value);
        // Auto preenche o CPF do cartão
        const cardCpfInput = document.getElementById('chk-card-cpf');
        if (cardCpfInput && !cardCpfInput.value) {
          cardCpfInput.value = e.target.value;
        }
        updateProgress();
      });
    }

    const cardCpfInput = document.getElementById('chk-card-cpf');
    if (cardCpfInput) {
      cardCpfInput.addEventListener('input', e => {
        e.target.value = maskCPF(e.target.value);
        updateProgress();
      });
    }

    const cepInput = document.getElementById('chk-cep');
    if (cepInput) {
      cepInput.addEventListener('input', e => {
        e.target.value = maskCEP(e.target.value);
        if (e.target.value.replace(/\D/g, '').length === 8) {
          handleCepLookup(e.target.value);
        }
        updateProgress();
      });
    }

    // Máscaras e Eventos do Cartão
    const cardNumInput = document.getElementById('chk-card-number');
    if (cardNumInput) {
      cardNumInput.addEventListener('input', e => {
        e.target.value = maskCardNumber(e.target.value);
        const brand = detectCardBrand(e.target.value);
        const badge = document.getElementById('chk-card-brand-badge');
        if (badge) badge.innerHTML = brand.badgeHtml;
        if (e.target.value.replace(/\D/g, '').length >= 6) {
          updateInstallmentsSimulation();
        }
        updateProgress();
        populateReviewCard();
      });
    }

    const cardExpInput = document.getElementById('chk-card-expiry');
    if (cardExpInput) {
      cardExpInput.addEventListener('input', e => {
        e.target.value = maskExpiry(e.target.value);
        updateProgress();
      });
    }

    const cardCvvInput = document.getElementById('chk-card-cvv');
    if (cardCvvInput) {
      cardCvvInput.addEventListener('input', e => {
        e.target.value = e.target.value.replace(/\D/g, '').substring(0, 4);
        updateProgress();
      });
    }

    const cardInstSelect = document.getElementById('chk-card-installments');
    if (cardInstSelect) {
      cardInstSelect.addEventListener('change', () => {
        populateReviewCard();
        updatePaymentButtonText();
      });
    }

    ['chk-name', 'chk-email', 'chk-street', 'chk-number', 'chk-neighborhood', 'chk-city', 'chk-state', 'chk-card-name'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', () => {
          updateProgress();
          populateReviewCard();
        });
      }
    });

    // ── Botões de Navegação dos Cards de Cada Etapa (Checkout em 3 Etapas) ──
    const btnStep1 = document.getElementById('chk-btn-step-1');
    if (btnStep1) btnStep1.addEventListener('click', () => goToStep(getNextEnabledStep(1)));

    const btnBack1 = document.getElementById('chk-btn-back-1');
    if (btnBack1) btnBack1.addEventListener('click', () => goToStep(getPrevEnabledStep(2), true));

    const btnStep2 = document.getElementById('chk-btn-step-2');
    if (btnStep2) btnStep2.addEventListener('click', () => goToStep(getNextEnabledStep(2)));

    const btnBack2 = document.getElementById('chk-btn-back-2');
    if (btnBack2) btnBack2.addEventListener('click', () => goToStep(getPrevEnabledStep(3), true));

    // Botões de Pagamento Direto na Etapa 3
    const btnCardPix = document.getElementById('chk-card-btn-pix');
    if (btnCardPix) {
      btnCardPix.addEventListener('click', () => {
        selectedPaymentMethod = 'pix';
        submitPixPayment();
      });
    }

    const btnCardCard = document.getElementById('chk-card-btn-card');
    if (btnCardCard) {
      btnCardCard.addEventListener('click', () => {
        selectedPaymentMethod = 'card';
        if (!validateCheckoutForm()) {
          if (!validateStep1()) {
            goToStep(1);
          } else if (!validateStep2() || !validateStep3()) {
            goToStep(2);
          }
          return;
        }
        submitCardPayment();
      });
    }

    const btnCardApplePay = document.getElementById('chk-card-btn-applepay');
    if (btnCardApplePay) {
      btnCardApplePay.addEventListener('click', () => {
        selectedPaymentMethod = 'apple_pay';
        submitTransparentPayment();
      });
    }

    // Botões de Alteração dentro da Revisão (Etapa 3)
    const editStep1 = document.getElementById('chk-edit-step-1');
    if (editStep1) editStep1.addEventListener('click', () => goToStep(1, true));

    const editStep2 = document.getElementById('chk-edit-step-2');
    if (editStep2) editStep2.addEventListener('click', () => goToStep(2, true));

    const editStep3 = document.getElementById('chk-edit-step-3');
    if (editStep3) editStep3.addEventListener('click', () => goToStep(2, true));

    // Botão Final de Finalizar Compra
    const btnFinishOrder = document.getElementById('chk-btn-finish-order');
    if (btnFinishOrder) {
      btnFinishOrder.addEventListener('click', () => {
        if (!validateCheckoutForm()) {
          if (!validateStep1()) {
            goToStep(1);
          } else if (!validateStep2() || !validateStep3()) {
            goToStep(2);
          } else {
            const cardEl = document.getElementById('card-pagamento');
            if (cardEl) cardEl.scrollIntoView({ behavior: 'smooth' });
          }
          return;
        }
        if (selectedPaymentMethod === 'pix') {
          submitPixPayment();
        } else if (selectedPaymentMethod === 'card') {
          submitCardPayment();
        } else {
          submitTransparentPayment();
        }
      });
    }

    // Inicializa a Busca Nativa de CEP
    setupInlineCepSearch();

    // Navegação por clique nos passos do topo (Steps Tracker - 3 Etapas)
    [1, 2, 3].forEach(stepNum => {
      const node = document.getElementById(`step-node-${stepNum}`);
      if (node) {
        node.addEventListener('click', () => {
          if (stepNum < currentStep || stepNum <= maxVisitedStep) {
            goToStep(stepNum, true);
          } else {
            goToStep(stepNum);
          }
        });
      }
    });

    // Botão de Copiar Código Pix
    const copyPixBtn = document.getElementById('chk-pix-copy-btn');
    if (copyPixBtn) {
      copyPixBtn.addEventListener('click', async () => {
        const input = document.getElementById('chk-pix-code-input');
        const textSpan = document.getElementById('chk-pix-copy-text');
        if (input && input.value) {
          try {
            await navigator.clipboard.writeText(input.value);
            copyPixBtn.classList.add('copied');
            if (textSpan) textSpan.textContent = 'Código Pix Copiado!';
            setTimeout(() => {
              copyPixBtn.classList.remove('copied');
              if (textSpan) textSpan.textContent = 'Copiar Código Pix';
            }, 3000);
          } catch (e) {
            input.select();
            document.execCommand('copy');
            if (textSpan) textSpan.textContent = 'Copiado com Sucesso!';
          }
        }
      });
    }

    // Botão de Cancelar Pix e Voltar para os Métodos
    const cancelPixBtn = document.getElementById('chk-pix-cancel-btn');
    if (cancelPixBtn) {
      cancelPixBtn.addEventListener('click', () => {
        clearInterval(pollingInterval);
        clearInterval(countdownInterval);
        const layoutGrid = document.getElementById('chk-layout-grid');
        const pixCard = document.getElementById('chk-pix-active-card');
        if (pixCard) pixCard.style.display = 'none';
        if (layoutGrid) layoutGrid.style.display = 'grid';
        goToStep(3, true);
        const submitBtn = document.getElementById('chk-submit-mercadopago');
        if (submitBtn) submitBtn.disabled = false;
        updatePaymentButtonText();
      });
    }

    // Botão unificado na coluna da direita (caso ainda referenciado)
    const btnSubmit = document.getElementById('chk-submit-mercadopago');
    if (btnSubmit) {
      btnSubmit.addEventListener('click', () => {
        if (currentStep < 3) {
          goToStep(getNextEnabledStep(currentStep));
        } else {
          submitTransparentPayment();
        }
      });
    }

    // Carrega configuração do Construtor do Checkout e inicia na primeira etapa habilitada
    loadCheckoutBuilderConfig().finally(() => {
      goToStep(getFirstEnabledStep(), true);
      updateInstallmentsSimulation();
    });
  });

  // Previne zoom por gesto em Safari iOS / Mobile para não quebrar a dimensão
  document.addEventListener('gesturestart', function (e) {
    e.preventDefault();
  });

})();
