/**
 * NT Eleganz — Dynamic Checkout Controller
 * Chave de checkout: define o que a loja oferece para fechar o pedido, conforme o painel
 * (Configurações → Roteamento de Checkout Dinâmico):
 *   always_wpp  → só WhatsApp (o checkout online fica escondido e desligado)
 *   both        → os dois (o cliente escolhe)
 *   always_bank → só checkout online (Mercado Pago)
 *   schedule    → WhatsApp no expediente configurado; fora dele, checkout online
 * Respeita o Horário Oficial de Brasília. Enquanto a configuração do servidor não chega, vale o último
 * valor guardado no navegador e, na primeira visita, "só WhatsApp" (o mais restritivo).
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'nte_checkout_settings';
  const DEFAULT_SETTINGS = {
    mode: 'always_wpp', // 'always_wpp' | 'both' | 'always_bank' | 'schedule'
    wppStartTime: '09:00',
    wppEndTime: '19:00',
    wppActiveDays: [1, 2, 3, 4, 5, 6], // 1=Seg a 6=Sáb
    timezone: 'America/Sao_Paulo',
    wppButtonText: 'Finalizar pedido no WhatsApp',
    bankButtonText: 'Finalizar Pedido Seguro'
  };

  let currentSettings = { ...DEFAULT_SETTINGS };

  // Lê cache do localStorage para resposta imediata
  try {
    const cached = localStorage.getItem(STORAGE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed && typeof parsed === 'object') {
        currentSettings = { ...DEFAULT_SETTINGS, ...parsed };
      }
    }
  } catch (_) {}

  /**
   * Obtém as horas e minutos atuais no fuso de Brasília (America/Sao_Paulo)
   */
  function getBrasiliaTime(dateObj = new Date()) {
    try {
      const parts = new Intl.DateTimeFormat('pt-BR', {
        timeZone: currentSettings.timezone || 'America/Sao_Paulo',
        hour: '2-digit',
        minute: '2-digit',
        weekday: 'short',
        hour12: false
      }).formatToParts(dateObj);

      let hour = 0, minute = 0;
      for (const p of parts) {
        if (p.type === 'hour') hour = parseInt(p.value, 10);
        if (p.type === 'minute') minute = parseInt(p.value, 10);
      }

      // Dia da semana de Brasília (0=Dom, 1=Seg, ..., 6=Sáb)
      const dayMap = { dom: 0, seg: 1, ter: 2, qua: 3, qui: 4, sex: 5, sab: 6, 'sáb': 6 };
      const weekdayPart = parts.find(p => p.type === 'weekday')?.value?.toLowerCase()?.replace('.', '') || '';
      const dayOfWeek = dayMap[weekdayPart] !== undefined ? dayMap[weekdayPart] : dateObj.getDay();

      return {
        hour,
        minute,
        totalMinutes: (hour * 60) + minute,
        dayOfWeek
      };
    } catch (_) {
      // Fallback básico caso o navegador antigo falhe no Intl
      const d = new Date(dateObj.getTime() - (3 * 3600000));
      return {
        hour: d.getUTCHours(),
        minute: d.getUTCMinutes(),
        totalMinutes: (d.getUTCHours() * 60) + d.getUTCMinutes(),
        dayOfWeek: d.getUTCDay()
      };
    }
  }

  /**
   * Modo "schedule": o expediente do WhatsApp está aberto agora?
   */
  function isInsideWhatsAppSchedule() {
    const bsb = getBrasiliaTime();

    const activeDays = Array.isArray(currentSettings.wppActiveDays)
      ? currentSettings.wppActiveDays
      : [1, 2, 3, 4, 5, 6];

    if (!activeDays.includes(bsb.dayOfWeek)) {
      return false; // Dia desmarcado -> fora do expediente
    }

    const [startH, startM] = (currentSettings.wppStartTime || '09:00').split(':').map(Number);
    const startMinutes = (startH * 60) + (startM || 0);

    const [endH, endM] = (currentSettings.wppEndTime || '19:00').split(':').map(Number);
    const endMinutes = (endH * 60) + (endM || 0);

    if (startMinutes <= endMinutes) {
      return bsb.totalMinutes >= startMinutes && bsb.totalMinutes < endMinutes;
    }
    // Atravessa meia-noite (ex: 20:00 às 06:00)
    return bsb.totalMinutes >= startMinutes || bsb.totalMinutes < endMinutes;
  }

  /**
   * O que a loja oferece agora: 'whatsapp' | 'bank' | 'both'
   */
  function getActiveCheckout() {
    const mode = currentSettings.mode || 'always_wpp';
    if (mode === 'both') return 'both';
    if (mode === 'always_bank') return 'bank';
    if (mode === 'schedule') return isInsideWhatsAppSchedule() ? 'whatsapp' : 'bank';
    return 'whatsapp'; // always_wpp e qualquer valor desconhecido
  }

  /** O atendimento pelo WhatsApp está disponível para fechar pedido? */
  function isWhatsAppActive() {
    return getActiveCheckout() !== 'bank';
  }

  /** O pagamento online (Mercado Pago) está disponível para fechar pedido? */
  function isOnlineCheckoutAllowed() {
    return getActiveCheckout() !== 'whatsapp';
  }

  /**
   * SVG de ícones para troca dinâmica nos botões
   */
  const WPP_ICON_SVG = `
    <svg viewBox="0 0 24 24" fill="currentColor" style="width:18px;height:18px;vertical-align:-3px;margin-right:6px;">
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/>
    </svg>
  `;

  const BANK_ICON_SVG = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:18px;height:18px;vertical-align:-3px;margin-right:6px;">
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
      <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
    </svg>
  `;

  function setVisible(el, visible) {
    if (!el) return;
    el.style.display = visible ? '' : 'none';
    el.setAttribute('aria-hidden', visible ? 'false' : 'true');
  }

  /**
   * Atualiza a interface gráfica dos botões na página atual
   */
  function applyDynamicCheckoutUI() {
    const active = getActiveCheckout();
    const showWpp = active !== 'bank';
    const showOnline = active !== 'whatsapp';

    // Marca a página para quem quiser estilizar por modo
    document.documentElement.setAttribute('data-checkout-mode', active);

    // 1. Carrinho lateral
    const onlineBtn = document.getElementById('cart-checkout-online-btn');
    const cartBtn = document.getElementById('cart-checkout-btn');
    if (onlineBtn) {
      // Layout dual oficial: "Finalizar Compra no Site" + "OU" + WhatsApp. Cada peça aparece só se o modo permitir.
      setVisible(onlineBtn, showOnline);
      setVisible(document.querySelector('.cart-checkout-divider'), showOnline && showWpp);
      setVisible(cartBtn, showWpp);
      const cartNote = cartBtn && cartBtn.nextElementSibling;
      if (cartNote && cartNote.tagName === 'P') setVisible(cartNote, showWpp);
    } else if (cartBtn) {
      // Layout de botão único (um único botão que troca de função conforme o modo)
      if (showWpp) {
        cartBtn.className = 'btn btn-whatsapp';
        cartBtn.innerHTML = `${WPP_ICON_SVG}<span>${currentSettings.wppButtonText || 'Finalizar pedido no WhatsApp'}</span>`;
        const cartSub = cartBtn.nextElementSibling;
        if (cartSub && cartSub.tagName === 'P') {
          cartSub.textContent = 'Revise os itens e conclua o atendimento com nossa equipe.';
        }
      } else {
        cartBtn.className = 'btn btn-gold';
        cartBtn.innerHTML = `${BANK_ICON_SVG}<span>${currentSettings.bankButtonText || 'Finalizar Pedido Seguro'}</span>`;
        const cartSub = cartBtn.nextElementSibling;
        if (cartSub && cartSub.tagName === 'P') {
          cartSub.textContent = 'Ambiente 100% seguro • Pix ou Cartão em até 12x via Mercado Pago';
        }
      }
    }

    // 2. Botão de ação direta na página do produto: só muda de cara quando a loja é só checkout online
    const buyBtn = document.getElementById('buy-whatsapp-btn');
    if (buyBtn) {
      if (active === 'bank') {
        buyBtn.className = 'btn btn-gold btn-lg';
        buyBtn.innerHTML = `${BANK_ICON_SVG}<span>Comprar Agora (Checkout Seguro)</span>`;
      } else {
        buyBtn.className = 'btn btn-whatsapp btn-lg';
        buyBtn.innerHTML = `${WPP_ICON_SVG}<span>Pedir pelo WhatsApp</span>`;
      }
    }
  }

  /**
   * Roteamento oficial de finalização de pedido
   */
  function routeCheckout(items, totalFormatted) {
    if (!items || items.length === 0) return;

    if (getActiveCheckout() === 'whatsapp') {
      // ── WHATSAPP: atendimento direto com a equipe ──
      if (window.ntWpp?.checkout) {
        window.ntWpp.checkout(items, totalFormatted);
      } else {
        window.location.href = `https://wa.me/5575999283496?text=${encodeURIComponent('Olá! Vim pelo site da NT Eleganz e gostaria de finalizar meu pedido.')}`;
      }
    } else {
      // ── CHECKOUT ONLINE (Mercado Pago): página dedicada ──
      window.location.href = '/checkout/';
    }
  }

  /**
   * Compra imediata na página do produto. Só vai para o checkout online quando a loja é só checkout
   * online; em "só WhatsApp" e em "os dois" o botão de comprar da página do produto pede pelo WhatsApp.
   */
  function routeDirectBuy(product, size, color, qty) {
    if (!product) return;

    if (getActiveCheckout() === 'bank') {
      const itemToAdd = { ...product, size: size || '', color: color || '', qty: qty || 1 };
      window.ntCart?.add(itemToAdd);
      window.location.href = '/checkout/';
    } else {
      window.ntWpp?.orderProduct(product, size, color, qty);
    }
  }

  /**
   * Atualiza as configurações em segundo plano a partir da API
   */
  async function fetchSettings() {
    try {
      const res = await fetch('/api/checkout_settings.php', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data && data.settings) {
          currentSettings = { ...DEFAULT_SETTINGS, ...data.settings };
          localStorage.setItem(STORAGE_KEY, JSON.stringify(currentSettings));
          applyDynamicCheckoutUI();
        }
      }
    } catch (_) {}
  }

  // Layout de botão único (sem o botão "Finalizar Compra no Site"): intercepta o checkout do carrinho
  function hookCart() {
    if (document.getElementById('cart-checkout-online-btn')) {
      // Layout dual: #cart-checkout-btn chama checkoutWhatsApp e #cart-checkout-online-btn chama
      // checkoutOnline (que, em "só WhatsApp", cai no WhatsApp: ver js/cart.js). Nada a interceptar.
      return;
    }

    if (window.ntCart && !window.ntCart.__dynamicHooked) {
      window.ntCart.checkout = function () {
        const items = window.ntCart.items() || [];
        if (items.length === 0) return;
        const total = typeof window.ntCart.getTotal === 'function'
          ? (new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(window.ntCart.getTotal() || 0))
          : 'R$ 0,00';
        routeCheckout(items, total);
        window.ntCart.close();
      };
      window.ntCart.__dynamicHooked = true;
    }

    const cartBtn = document.getElementById('cart-checkout-btn');
    if (cartBtn && !cartBtn.__dynamicClickHooked) {
      cartBtn.addEventListener('click', function (e) {
        if (!isWhatsAppActive()) {
          e.preventDefault();
          e.stopImmediatePropagation();
          const items = (typeof window.ntCart?.items === 'function') ? window.ntCart.items() : [];
          if (items.length > 0) {
            window.location.href = '/checkout/';
          }
        }
      }, true);
      cartBtn.__dynamicClickHooked = true;
    }
  }

  function init() {
    applyDynamicCheckoutUI();
    hookCart();
    fetchSettings();

    // Revalidação a cada 60 segundos (para virada exata de horário)
    setInterval(() => {
      applyDynamicCheckoutUI();
    }, 60000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Observa aberturas de carrinho ou re-renderizações da PDP
  window.addEventListener('load', () => {
    applyDynamicCheckoutUI();
    hookCart();
  });

  // Exportação global
  window.NTDynamicCheckout = {
    isWhatsAppActive,
    isOnlineCheckoutAllowed,
    getActiveCheckout,
    getSettings: () => ({ ...currentSettings }),
    getStatus: () => ({
      isWhatsAppActive: isWhatsAppActive(),
      isOnlineCheckoutAllowed: isOnlineCheckoutAllowed(),
      activeCheckout: getActiveCheckout(),
      bsbTime: getBrasiliaTime(),
      mode: currentSettings.mode
    }),
    apply: applyDynamicCheckoutUI,
    checkout: routeCheckout,
    buyDirect: routeDirectBuy,
    refresh: fetchSettings
  };

})();
