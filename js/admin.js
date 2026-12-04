/* ============================================
   NT ELEGANZ — ADMIN DASHBOARD LOGIC
   ============================================ */

(function () {
  'use strict';

  // ── State ──
  let allProducts = [];
  let allOrders = [];
  let allLeads = [];
  let knownLeadIds = new Set();
  let leadsInitialized = false;
  let editingSizes = [];
  let editingColors = [];
  let pendingImages = [];
  let confirmCallback = null;
  let currentDBMode = 'local';
  let productCurrentPage = 1;
  let productPageSize = 500;

  try {
    Object.defineProperty(window, 'allProducts', {
      get() { return allProducts; },
      set(v) { allProducts = v; },
      configurable: true
    });
    Object.defineProperty(window, 'allOrders', {
      get() { return allOrders; },
      set(v) { allOrders = v; },
      configurable: true
    });
  } catch (_) {}

  // ── Loader ──
  let loaderTimer = null;
  const LOADER_DELAY_MS = 300;

  function showLoader() {
    const loader = document.getElementById('admin-loader');
    if (loader) loader.classList.remove('hidden');
  }

  function hideLoader() {
    const loader = document.getElementById('admin-loader');
    if (loader) loader.classList.add('hidden');
  }

  function scheduleLoader() {
    clearTimeout(loaderTimer);
    loaderTimer = setTimeout(showLoader, LOADER_DELAY_MS);
  }

  function cancelLoader() {
    clearTimeout(loaderTimer);
    hideLoader();
  }

  // ── Format helpers ──
  const fmt = {
    currency(val) {
      return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(val || 0);
    },
    parsePrice(str) {
      if (!str) return 0;
      return parseFloat(String(str).replace(/[^\d,]/g, '').replace(',', '.')) || 0;
    },
    date(iso) {
      if (!iso) return '—';
      return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
    },
  };

  function setupPriceInput(inputId) {
    const input = document.getElementById(inputId);
    if (!input || input.dataset.priceFormatted) return;
    input.dataset.priceFormatted = 'true';

    function rawOf(value) {
      const s = String(value || '').replace(/[^\d,]/g, '');
      const i = s.indexOf(',');
      if (i === -1) return s;
      return s.slice(0, i + 1) + s.slice(i + 1).replace(/,/g, '');
    }

    function toDisplay(raw) {
      if (!raw) return '';
      const i = raw.indexOf(',');
      const wholeRaw = i === -1 ? raw : raw.slice(0, i);
      const cents = i === -1 ? '' : raw.slice(i + 1);
      const wholeNum = parseInt(wholeRaw.replace(/\D/g, '') || '0', 10);
      const whole = (Number.isFinite(wholeNum) ? wholeNum : 0).toLocaleString('pt-BR');
      return 'R$ ' + whole + (i === -1 ? ',00' : ',' + cents);
    }

    let raw = rawOf(input.value);

    function render() {
      input.value = toDisplay(raw);
      const c = input.value.length;
      input.setSelectionRange(c, c);
    }

    input.addEventListener('beforeinput', function (e) {
      if (e.inputType === 'deleteContentBackward') {
        e.preventDefault();
        raw = raw.slice(0, -1);
        render();
        return;
      }
      const d = e.data;
      if (d === null || d === undefined) return;
      e.preventDefault();
      const i = raw.indexOf(',');
      const isComma = d === ',';
      if (isComma) {
        if (i !== -1) return;
        raw += ',';
      } else if (/^\d$/.test(d)) {
        if (i !== -1) {
          if (raw.slice(i + 1).length >= 2) return;
        } else if (raw.length >= 9) {
          return;
        }
        raw += d;
      } else {
        return;
      }
      render();
    });

    input.addEventListener('input', function () {
      const next = rawOf(this.value);
      if (next !== raw) { raw = next; }
      render();
    });

    input.addEventListener('blur', function () {
      if (raw && raw.includes(',')) {
        const i = raw.indexOf(',');
        let cents = raw.slice(i + 1);
        if (cents.length === 1) raw = raw + '0';
        else if (cents.length === 0) raw = raw + '00';
      }
      render();
    });

    input.addEventListener('focus', function () {
      raw = rawOf(this.value);
    });

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') this.blur();
    });

    render();
  }

  function productCategory(product) {
    const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const explicit = normalize(product?.category);
    if (explicit && explicit !== 'todos') return explicit;
    const text = normalize(`${product?.name || ''} ${product?.category || ''}`);
    if (/calcado|sandalia|tenis|sapato|sneaker|birkenstock/.test(text)) return 'calcados';
    if (/short|bermuda|swim|trunk/.test(text)) return 'shorts';
    if (/hood|moletom|puffer|jaqueta|jacket|biker|leather/.test(text)) return 'hoodies';
    return 'camisetas';
  }

  const categoryLabel = value => {
    if (typeof allCategories !== 'undefined' && Array.isArray(allCategories) && allCategories.length) {
      const match = allCategories.find(c => c.id === value);
      if (match && match.name) return match.name;
    }
    return ({ camisetas: 'Camisetas', shorts: 'Shorts', calcados: 'Calçados', hoodies: 'Hoodies' })[value] || value;
  };

  // ── Panel Navigation ──
  const PANEL_TITLES = {
    overview: 'Visão Geral',
    financeiro: 'Financeiro',
    produtos: 'Produtos',
    categorias: 'Categorias',
    feedbacks: 'Feedbacks de Clientes',
    faq: 'Perguntas frequentes',
    pedidos: 'Pedidos',
    'meio-caminho': 'Meio Caminho (Recuperação de Vendas)',
    clientes: 'Base de Clientes',
    leads: 'Leads do WhatsApp',
    marketing: 'Marketing, Pixels & Tráfego',
    vip: 'Gestão da Área VIP',
    checkout: 'Configuração do Checkout',
    configuracoes: 'Configurações',
  };

  window.showPanel = async function (panelId, navEl) {
    // Update panels
    document.querySelectorAll('.admin-panel').forEach(p => p.classList.remove('active'));
    document.getElementById('panel-' + panelId)?.classList.add('active');

    // Update nav
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    if (navEl) navEl.classList.add('active');

    // Update topbar title
    document.getElementById('topbar-title').textContent = PANEL_TITLES[panelId] || '';
    document.getElementById('sidebar')?.classList.remove('mobile-open');
    document.body.classList.remove('admin-menu-open');
    const mobileMenuButton = document.querySelector('.mobile-menu-button');
    mobileMenuButton?.setAttribute('aria-expanded', 'false');

    try {
      // Load panel data
      if (panelId === 'overview') await loadOverview();
      if (panelId === 'financeiro') await loadFinanceiro();
      if (panelId === 'produtos') syncProducts();
      if (panelId === 'categorias') loadCategories();
      if (panelId === 'feedbacks') loadFeedbacks();
      if (panelId === 'faq') loadFaq();

      if (panelId === 'pedidos') refreshOrders();
      if (panelId === 'meio-caminho') await loadMeioCaminho();
      if (panelId === 'clientes') renderCustomersTable();
      if (panelId === 'leads') {
        renderLeadsTable();
        markLeadsRead();
      }
      if (panelId === 'marketing') loadTrackingSettings();
      if (panelId === 'vip') await loadVipPanel();
      if (panelId === 'checkout') void loadCheckoutBuilderSettings();
      if (panelId === 'configuracoes') { loadSettings(); void initSettingsWhatsAppSection(); }
    } catch (err) {
      console.warn(`Erro ao carregar painel ${panelId}:`, err);
    }
  };

  // ── FAQ ──
  const FAQ_ID = 'faq-content';
  const DEFAULT_FAQ = [
    { question: 'Como funciona o processo de compra?', answer: 'É simples! Escolha o produto que deseja, adicione ao carrinho e clique em "Finalizar via WhatsApp". Você será redirecionado diretamente para uma conversa conosco com os detalhes do seu pedido já preenchidos. Nosso especialista confirma a disponibilidade e formas de pagamento.' },
    { question: 'As peças são originais e autenticadas?', answer: 'Sim, 100%. Trabalhamos apenas com peças originais de procedência comprovada. Todas as nossas grifes são autenticadas antes de chegar até você.' },
    { question: 'Quais são as formas de pagamento disponíveis?', answer: 'Aceitamos PIX e cartão de crédito. As condições de pagamento são confirmadas diretamente pelo WhatsApp após a seleção do produto.' },
    { question: 'Enviam para todo Brasil?', answer: 'Sim, o envio é realizado pelos correios para todo território nacional, consulte opções de envios disponíveis no fechamento da sua compra.' },
  ];
  let faqItems = [];

  function renderFaqEditor() {
    const list = document.getElementById('faq-admin-list');
    if (!list) return;
    if (!faqItems.length) {
      list.innerHTML = '<div class="empty-state"><p>Nenhuma pergunta cadastrada</p><small>Adicione a primeira pergunta para exibi-la no site.</small></div>';
      return;
    }
    list.innerHTML = faqItems.map((item, index) => `
      <article class="faq-admin-item">
        <div class="faq-admin-item__header">
          <span class="faq-admin-number">${String(index + 1).padStart(2, '0')}</span>
          <strong>${escHtml(item.question || 'Nova pergunta')}</strong>
          <div class="faq-admin-actions">
            <button class="btn btn-secondary btn-sm btn-icon-only" type="button" onclick="moveFaqItem(${index}, -1)" ${index === 0 ? 'disabled' : ''} title="Mover para cima" aria-label="Mover pergunta para cima">↑</button>
            <button class="btn btn-secondary btn-sm btn-icon-only" type="button" onclick="moveFaqItem(${index}, 1)" ${index === faqItems.length - 1 ? 'disabled' : ''} title="Mover para baixo" aria-label="Mover pergunta para baixo">↓</button>
            <button class="btn btn-danger btn-sm" type="button" onclick="removeFaqItem(${index})">Excluir</button>
          </div>
        </div>
        <div class="faq-admin-fields">
          <div class="form-group"><label for="faq-question-${index}">Pergunta</label><input class="form-control" id="faq-question-${index}" value="${escHtml(item.question)}" oninput="updateFaqItem(${index}, 'question', this.value)"></div>
          <div class="form-group"><label for="faq-answer-${index}">Resposta</label><textarea class="form-control" id="faq-answer-${index}" rows="4" oninput="updateFaqItem(${index}, 'answer', this.value)">${escHtml(item.answer)}</textarea></div>
        </div>
      </article>`).join('');
  }

  async function loadFaq() {
    try {
      const data = await window.ntDB?.settings.getById(FAQ_ID);
      faqItems = (Array.isArray(data?.items) ? data.items : DEFAULT_FAQ).map(item => ({ question: item.question || '', answer: item.answer || '' }));
      renderFaqEditor();
    } catch (error) {
      showToast('!', 'Não foi possível carregar o FAQ', error.message);
    }
  }

  window.updateFaqItem = (index, field, value) => { if (faqItems[index]) faqItems[index][field] = value; };
  window.addFaqItem = () => { faqItems.push({ question: '', answer: '' }); renderFaqEditor(); document.getElementById(`faq-question-${faqItems.length - 1}`)?.focus(); };
  window.removeFaqItem = index => { faqItems.splice(index, 1); renderFaqEditor(); };
  window.moveFaqItem = (index, direction) => {
    const target = index + direction;
    if (target < 0 || target >= faqItems.length) return;
    [faqItems[index], faqItems[target]] = [faqItems[target], faqItems[index]];
    renderFaqEditor();
  };
  window.saveFaq = async function () {
    const items = faqItems.map(item => ({ question: item.question.trim(), answer: item.answer.trim() }));
    if (!items.length || items.some(item => !item.question || !item.answer)) {
      showToast('!', 'Preencha todas as perguntas e respostas', 'Nenhum campo pode ficar vazio.');
      return;
    }
    const button = document.getElementById('faq-save-button');
    if (button) { button.disabled = true; button.textContent = 'Salvando…'; }
    try {
      const existing = await window.ntDB.settings.getById(FAQ_ID);
      if (existing) await window.ntDB.settings.update(FAQ_ID, { items });
      else await window.ntDB.settings.add({ id: FAQ_ID, items });
      faqItems = items;
      renderFaqEditor();
      showToast('check', 'FAQ atualizado', `${items.length} pergunta${items.length === 1 ? '' : 's'} publicada${items.length === 1 ? '' : 's'}.`);
    } catch (error) {
      showToast('!', 'Não foi possível salvar o FAQ', error.message);
    } finally {
      if (button) { button.disabled = false; button.textContent = 'Salvar alterações'; }
    }
  };

  // Completa em segundo plano a segunda cópia das fotos (Hostinger <-> VPS). Só copia, nunca apaga.
  function syncImagesInBackground() {
    try {
      const last = Number(localStorage.getItem('nte_img_sync_at') || 0);
      if (Date.now() - last < 30 * 60 * 1000) return;
      localStorage.setItem('nte_img_sync_at', String(Date.now()));
    } catch (e) { /* sem localStorage: sincroniza mesmo assim */ }
    fetch('/api/sync-images.php', { cache: 'no-store' }).catch(() => {});
  }

  // ── MAIS VENDIDOS: SEMPRE 4 PRODUTOS EM ESTOQUE ──
  const BESTSELLERS_SLOTS = 4;

  function isProductInStock(p) {
    if (!p || p.active === false || p.inStock === false || p.available === false) return false;
    return !(p.stock !== undefined && p.stock !== null && Number(p.stock) <= 0);
  }

  function featuredInStock() {
    return allProducts.filter(p => p.featured === true && isProductInStock(p));
  }

  let bestsellersPickerReason = '';

  /** Ao abrir o painel: se faltar produto em estoque nos Mais Vendidos (ex.: esgotou numa venda), pede o substituto. Uma vez por sessão. */
  function checkBestsellersSlots() {
    const missing = BESTSELLERS_SLOTS - featuredInStock().length;
    if (missing <= 0) return;
    if (!allProducts.some(p => p.featured !== true && isProductInStock(p))) return;
    try {
      if (sessionStorage.getItem('nte_bestsellers_prompted') === '1') return;
      sessionStorage.setItem('nte_bestsellers_prompted', '1');
    } catch (e) { /* sem sessionStorage: pergunta mesmo assim */ }
    openBestsellersPicker('Há vagas em Mais Vendidos sem produto em estoque.');
  }

  window.openBestsellersPicker = function (reason = '') {
    bestsellersPickerReason = reason;
    const search = document.getElementById('bestsellers-picker-search');
    if (search) search.value = '';
    renderBestsellersPicker();
    document.getElementById('bestsellers-picker-modal')?.classList.add('open');
  };

  window.closeBestsellersPicker = function () {
    document.getElementById('bestsellers-picker-modal')?.classList.remove('open');
  };

  window.renderBestsellersPicker = function () {
    const intro = document.getElementById('bestsellers-picker-intro');
    const list = document.getElementById('bestsellers-picker-list');
    if (!intro || !list) return;

    const filled = featuredInStock().length;
    const open = Math.max(0, BESTSELLERS_SLOTS - filled);
    intro.textContent = `${bestsellersPickerReason ? bestsellersPickerReason + ' ' : ''}`
      + (open > 0
        ? `${filled} de ${BESTSELLERS_SLOTS} vagas preenchidas com produtos em estoque. Escolha ${open === 1 ? 'o produto' : `${open} produtos`} para completar a seção.`
        : `As ${BESTSELLERS_SLOTS} vagas estão preenchidas.`);

    const q = (document.getElementById('bestsellers-picker-search')?.value || '').trim().toLowerCase();
    const candidates = allProducts
      .filter(p => p.featured !== true && isProductInStock(p))
      .filter(p => !q || `${p.brand || ''} ${p.name || ''}`.toLowerCase().includes(q))
      .slice(0, 80);

    if (!candidates.length) {
      list.innerHTML = '<div style="padding:20px; text-align:center; color:var(--text-muted); font-size:13px;">Nenhum produto em estoque disponível.</div>';
      return;
    }
    list.innerHTML = candidates.map(p => {
      const img = p.image ? resolveAdminProductImg(p.image) : '';
      const price = Number(p.priceNum) || fmt.parsePrice(p.price);
      return `
        <div style="display:flex; align-items:center; gap:12px; padding:8px; border:1px solid var(--border); border-radius:10px;">
          ${img ? `<img loading="lazy" decoding="async" src="${escHtml(img)}" alt="" style="width:44px; height:44px; border-radius:8px; object-fit:cover; flex-shrink:0;" />` : '<div style="width:44px; height:44px; border-radius:8px; background:var(--bg-surface); flex-shrink:0;"></div>'}
          <div style="flex:1; min-width:0;">
            <div style="font-weight:600; font-size:13px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escHtml([p.brand, p.name].filter(Boolean).join(' '))}</div>
            <div style="font-size:12px; color:var(--text-muted);">${price ? fmt.currency(price) : ''} · estoque ${escHtml(String(p.stock ?? '—'))}</div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-id="${escHtml(String(p.id))}" onclick="addToBestsellers(this.dataset.id, this)" style="flex-shrink:0;" ${open === 0 ? 'disabled' : ''}>Colocar</button>
        </div>`;
    }).join('');
  };

  window.addToBestsellers = async function (id, button) {
    const product = allProducts.find(p => String(p.id) === String(id));
    if (!product) return;
    if (button) { button.disabled = true; button.textContent = 'Salvando…'; }
    try {
      const saved = await window.ntDB.products.update(product.id, { featured: true });
      allProducts = allProducts.map(p => (p.id === product.id ? { ...p, ...(saved || {}), featured: true } : p));
      renderProductsTable();
      showToast('check', 'Mais Vendidos atualizado', product.name || '');
      if (featuredInStock().length >= BESTSELLERS_SLOTS) {
        closeBestsellersPicker();
        showToast('check', 'Mais Vendidos completo', `${BESTSELLERS_SLOTS} produtos em estoque na vitrine.`);
      } else {
        renderBestsellersPicker();
      }
    } catch (e) {
      alert('Não foi possível colocar o produto em Mais Vendidos: ' + e.message);
      if (button) { button.disabled = false; button.textContent = 'Colocar'; }
    }
  };

  // ── DESCONTO VIP DO PRODUTO ──
  function readVipDiscountInput() {
    const raw = Number(document.getElementById('p-vip-discount')?.value || 0);
    return Number.isFinite(raw) ? Math.max(0, Math.min(90, Math.round(raw))) : 0;
  }

  window.updateVipDiscountPreview = function () {
    const out = document.getElementById('p-vip-discount-preview');
    if (!out) return;
    const pct = readVipDiscountInput();
    const price = fmt.parsePrice(getVal('p-price'));
    out.textContent = (pct > 0 && price > 0)
      ? `Preço VIP: ${fmt.currency(Math.round(price * (100 - pct)) / 100)}`
      : '';
  };

  // ── MENSAGEM PARA O GRUPO VIP (WhatsApp) ──
  const productIsVipExclusive = p => !!(p && (p.isVipExclusive || p.vipExclusive || p.vipOnly));
  const productVipDiscount = p => Math.max(0, Math.min(90, Math.round(Number(p?.vipDiscountPercent) || 0)));

  /** Vale avisar o grupo? Só quando o produto tem benefício VIP e algo VIP mudou (ou é novo). */
  function vipChangeWorthAnnouncing(before, after) {
    const hasBenefit = productIsVipExclusive(after) || productVipDiscount(after) > 0;
    if (!hasBenefit) return false;
    if (!before) return true;
    return productIsVipExclusive(before) !== productIsVipExclusive(after)
      || productVipDiscount(before) !== productVipDiscount(after)
      || (productIsVipExclusive(after) && String(before.vipReleaseDuration || '48') !== String(after.vipReleaseDuration || '48'))
      || Number(before.priceNum || 0) !== Number(after.priceNum || 0);
  }

  function vipDurationLabel(duration) {
    const d = String(duration || '48');
    if (d === 'forever') return null;
    const hours = Number(d) || 48;
    return hours >= 168 && hours % 24 === 0 ? `${hours / 24} dias` : `${hours} horas`;
  }

  function buildProductVipMessage(product, isNew) {
    const origin = window.location.origin;
    const title = [product.brand, product.name].filter(Boolean).join(' ');
    const price = Number(product.priceNum) || fmt.parsePrice(product.price);
    const pct = productVipDiscount(product);
    const lines = [
      isNew ? '*NT ELEGANZ VIP | NOVIDADE EXCLUSIVA*' : '*NT ELEGANZ VIP | ATUALIZAÇÃO PARA ASSINANTES*',
      '',
      `*${title}*`,
    ];
    if (price > 0 && pct > 0) {
      lines.push(`De ${fmt.currency(price)} por *${fmt.currency(Math.round(price * (100 - pct)) / 100)}* para membros VIP (${pct}% OFF).`);
    } else if (price > 0) {
      lines.push(`Preço: ${fmt.currency(price)}`);
    }
    if (productIsVipExclusive(product)) {
      const label = vipDurationLabel(product.vipReleaseDuration);
      lines.push(label
        ? `Acesso antecipado: só assinantes VIP compram nas próximas ${label}. Depois abre para a loja toda.`
        : 'Peça exclusiva: só assinantes VIP podem comprar.');
    }
    const sizes = Array.isArray(product.sizes) ? product.sizes.filter(Boolean) : [];
    if (sizes.length) lines.push(`Tamanhos: ${sizes.join(', ')}`);
    const cleanSlug = typeof getProductCleanSlug === 'function' ? getProductCleanSlug(product, state.products || []) : (product.slug || product.id || '');
    const productUrl = cleanSlug ? `${origin}/products/?p=${encodeURIComponent(cleanSlug)}` : `${origin}/products/?id=${encodeURIComponent(product.id || '')}`;
    lines.push('', `Ver a peça: ${productUrl}`);
    lines.push(`Entre na Área VIP com seu @ e sua senha para garantir o benefício: ${origin}/vip/`);
    return lines.join('\n');
  }

  function buildVipSettingsMessage(settings) {
    const origin = window.location.origin;
    const money = v => fmt.currency(Number(v) || 0);
    return [
      `*${settings.title || 'NT ELEGANZ VIP'}*`,
      '',
      settings.subtitle || 'Novidades da Área VIP para os assinantes.',
      '',
      `Planos: Mensal ${money(settings.monthlyPrice)} | Vitalício ${money(settings.lifetimePrice)}`,
      'As peças com acesso antecipado e os descontos exclusivos chegam primeiro aqui no grupo.',
      '',
      `Área VIP: ${origin}/vip/`,
    ].join('\n');
  }

  function vipBroadcastFeedback(text, isError = false) {
    const el = document.getElementById('vip-broadcast-feedback');
    if (!el) return;
    el.textContent = text;
    el.style.color = isError ? '#b91c1c' : '#166534';
  }

  window.openVipBroadcast = function (text) {
    const modal = document.getElementById('vip-broadcast-modal');
    const area = document.getElementById('vip-broadcast-text');
    if (!modal || !area) return;
    area.value = typeof text === 'string' && text ? text : buildVipSettingsMessage({});
    vipBroadcastFeedback('');
    modal.classList.add('open');
  };

  window.closeVipBroadcast = function () {
    document.getElementById('vip-broadcast-modal')?.classList.remove('open');
  };

  async function copyBroadcastText() {
    const text = document.getElementById('vip-broadcast-text')?.value || '';
    if (!text.trim()) return { ok: false, text };
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true, text };
    } catch (e) {
      // Navegador sem permissão de área de transferência: seleciona para Ctrl+C manual.
      const area = document.getElementById('vip-broadcast-text');
      area?.focus();
      area?.select();
      return { ok: false, text };
    }
  }

  window.copyVipBroadcast = async function () {
    const { ok } = await copyBroadcastText();
    vipBroadcastFeedback(ok ? 'Mensagem copiada. Cole no grupo VIP do WhatsApp.' : 'Não foi possível copiar sozinho: o texto está selecionado, use Ctrl+C.', !ok);
  };

  window.sendVipBroadcast = async function () {
    const { ok, text } = await copyBroadcastText();
    if (!text.trim()) {
      vipBroadcastFeedback('Escreva a mensagem antes de enviar.', true);
      return;
    }
    // O WhatsApp não aceita postar direto num grupo por link: abre com o texto pronto e o
    // dono escolhe o grupo VIP. A cópia garante que o texto também possa ser colado.
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
    vipBroadcastFeedback(ok
      ? 'WhatsApp aberto com a mensagem. Escolha o grupo VIP e envie. (O texto também foi copiado.)'
      : 'WhatsApp aberto com a mensagem. Escolha o grupo VIP e envie.');
  };

  // ── REDEFINIR SENHA DE UM MEMBRO ──
  window.setVipMemberPassword = async function (id) {
    const password = window.prompt('Nova senha de acesso do membro (mínimo 6 caracteres).\nEnvie a senha para ele pelo WhatsApp depois de salvar.');
    if (password === null) return;
    if (password.length < 6) {
      alert('A senha precisa ter pelo menos 6 caracteres.');
      return;
    }
    try {
      const res = await fetch('../api/vip.php?action=set_password', {
        method: 'POST',
        headers: await adminApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ id, password })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        showToast('check', 'Senha atualizada', 'Envie a nova senha para o membro.');
        await window.loadVipPanel?.();
      } else {
        alert(data.error || 'Não foi possível atualizar a senha.');
      }
    } catch (e) {
      alert('Erro de conexão ao atualizar a senha.');
    }
  };

  // ── Init ──
  async function init() {
    scheduleLoader();

    try {
      // Force modal visibility via global CSS (last resort against CSS conflicts)
      if (!document.getElementById('admin-modal-force-css')) {
        const style = document.createElement('style');
        style.id = 'admin-modal-force-css';
        style.textContent = `
          .modal-overlay.open,
          .modal-overlay.active {
            opacity: 1 !important;
            visibility: visible !important;
            pointer-events: auto !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
          }
          .modal-overlay:not(.open):not(.active) {
            opacity: 0 !important;
            visibility: hidden !important;
            pointer-events: none !important;
          }
          .modal-overlay .modal {
            display: flex !important;
            flex-direction: column !important;
            max-height: 90vh !important;
            overflow: hidden !important;
            position: relative !important;
            background: var(--bg-surface) !important;
            border: 1px solid var(--border) !important;
            box-shadow: 0 10px 30px rgba(0,0,0,0.2) !important;
          }
          .modal-overlay .modal .modal-header,
          .modal-overlay .modal .modal-footer {
            flex-shrink: 0 !important;
          }
          .modal-overlay .modal .modal-body {
            flex: 1 1 auto !important;
            overflow-y: auto !important;
          }
          #product-modal { z-index: 200 !important; }
          #category-modal { z-index: 202 !important; }
          #order-modal { z-index: 205 !important; }
          #customer-modal { z-index: 210 !important; }
          #whatsapp-modal { z-index: 300 !important; }
          #confirm-modal { z-index: 400 !important; }
        `;
        document.head.appendChild(style);
      }
      // Init db
      const dbResult = await window.ntDB?.init();
      if (dbResult) {
        currentDBMode = dbResult.mode;
        const labels = { local: 'LocalStorage', firebase: 'Firebase', supabase: 'Supabase', hostinger: 'Hostinger (produtos)' };
        document.getElementById('db-mode-label').textContent = labels[dbResult.mode] || 'Local';
        if (dbResult.mode !== 'supabase' && window.ntDB.config?.().mode === 'supabase') {
          throw new Error(dbResult.error || 'Não foi possível conectar ao Supabase. O painel não será salvo no LocalStorage.');
        }
      }

      // Set username
      const username = window.ntAuth?.getUsername() || 'admin';
      const el = document.getElementById('sidebar-username');
      const avatar = document.getElementById('sidebar-avatar');
      if (el) el.textContent = username;
      if (avatar) avatar.textContent = username.charAt(0).toUpperCase();

      // Load data. Os produtos vêm com force para o painel abrir mostrando o
      // estado real do servidor, não o snapshot em cache do navegador.
      // Produtos, pedidos e leads em PARALELO: em fila, a tela esperava a soma dos
      // três (e a lista de pedidos pode levar segundos, ver api/orders_helper.php).
      // Falha nos pedidos não impede o painel de abrir: avisa e segue com a lista vazia.
      const [loadedProducts, loadedOrders] = await Promise.all([
        window.ntDB?.products.reload(),
        Promise.resolve(window.ntDB?.orders.getAll()).catch(error => {
          console.warn('Não foi possível carregar os pedidos:', error);
          showToast('!', 'Falha ao carregar pedidos', error?.message || 'Tente atualizar em instantes.');
          return [];
        }),
        refreshLeads(false),
      ]);
      allProducts = loadedProducts || [];
      allOrders = loadedOrders || [];
      loadMeioCaminho().catch(e => console.warn('Falha ao inicializar Meio Caminho:', e));
      loadCategories().catch(e => console.warn('Falha ao inicializar categorias:', e));
      syncImagesInBackground();

      // Load overview
      loadOverview();
      checkBestsellersSlots();

    // Mobile sidebar toggle
    const mobileMenuBtn = document.getElementById('mobile-menu-button');
    const sidebar = document.getElementById('sidebar');
    const backdrop = document.querySelector('.mobile-sidebar-backdrop');
    if (mobileMenuBtn && sidebar && backdrop) {
      mobileMenuBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = sidebar.classList.toggle('mobile-open');
        backdrop.classList.toggle('open', isOpen);
        mobileMenuBtn.setAttribute('aria-expanded', String(isOpen));
        document.body.classList.toggle('admin-menu-open', isOpen);
      });
      backdrop.addEventListener('click', () => {
        sidebar.classList.remove('mobile-open');
        backdrop.classList.remove('open');
        mobileMenuBtn.setAttribute('aria-expanded', 'false');
        document.body.classList.remove('admin-menu-open');
      });
    }

    // Desktop sidebar collapse/expand toggle
    const sidebarToggle = document.getElementById('sidebar-toggle');
    const adminMain = document.querySelector('.admin-main');
    if (sidebarToggle && sidebar && adminMain) {
      sidebarToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        const isCollapsed = sidebar.classList.toggle('collapsed');
        adminMain.classList.toggle('sidebar-collapsed', isCollapsed);
        sidebarToggle.setAttribute('aria-expanded', String(!isCollapsed));
      });
    }

    // Nav items - event delegation (works with inline onclick as fallback)
    const sidebarNav = document.querySelector('.sidebar-nav');
    if (sidebarNav) {
      sidebarNav.addEventListener('click', (e) => {
        const navItem = e.target.closest('.nav-item');
        if (navItem && !navItem.classList.contains('nav-section-label')) {
          const panelId = navItem.dataset.panel;
          if (panelId) showPanel(panelId, navItem);
        }
      });
    }

  } catch (error) {
    console.error('Erro ao inicializar admin:', error);
    showToast('!', 'Erro ao carregar painel', error.message);
  } finally {
    cancelLoader();
  }
  }

  // ══════════════════════════════════════════
  //  WHATSAPP LEADS
  // ══════════════════════════════════════════
  function unreadLeads() {
    return allLeads.filter(lead => !lead.readAt).length;
  }

  function updateLeadNotifications() {
    const count = unreadLeads();
    ['leads-nav-badge', 'leads-topbar-badge'].forEach(id => {
      const badge = document.getElementById(id);
      if (!badge) return;
      if (count > 0) {
        badge.hidden = false;
        badge.removeAttribute('hidden');
        badge.style.display = '';
        badge.textContent = count > 99 ? '99+' : String(count);
      } else {
        badge.hidden = true;
        badge.setAttribute('hidden', '');
        badge.style.display = 'none';
        badge.textContent = '';
      }
    });
    document.getElementById('leads-topbar-button')?.classList.toggle('has-notifications', count > 0);
  }

  function leadInterest(lead) {
    if (lead.productName) return lead.productBrand ? `${lead.productBrand} — ${lead.productName}` : lead.productName;
    if (lead.type === 'atendimento') return 'Atendimento geral';
    if (lead.type === 'carrinho') return `${lead.itemCount || ''} item(ns) no carrinho`;
    return 'Contato pelo site';
  }

  function renderLeadsTable() {
    const tbody = document.getElementById('leads-tbody');
    if (!tbody) return;
    const filter = document.getElementById('lead-filter-status')?.value || '';
    const leads = [...allLeads]
      .filter(lead => !filter || lead.status === filter)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    if (!leads.length) {
      tbody.innerHTML = '<tr><td colspan="5"><div class="empty-state"><p>Nenhum lead encontrado</p><small>Os contatos iniciados pelo WhatsApp aparecerão aqui.</small></div></td></tr>';
      return;
    }
    tbody.innerHTML = leads.map(lead => `
      <tr>
        <td><strong style="color:var(--text-primary); font-weight:500;">${escHtml(lead.client || 'Novo contato')}</strong><br><span style="font-size:11px;color:var(--text-muted);">${escHtml(lead.page || 'Site')}</span></td>
        <td>${escHtml(leadInterest(lead))}${lead.value ? `<br><span style="font-size:11px;color:var(--text-muted);">${escHtml(lead.value)}</span>` : ''}</td>
        <td><span class="badge badge-info">WhatsApp</span></td>
        <td><select class="admin-select" style="font-size:10px; padding:4px 24px 4px 6px;" onchange="updateLeadStatus('${escHtml(lead.id)}', this.value)">${['novo','em_atendimento','convertido','arquivado'].map(status => `<option value="${status}" ${lead.status === status ? 'selected' : ''}>${status === 'em_atendimento' ? 'Em atendimento' : status.charAt(0).toUpperCase() + status.slice(1)}</option>`).join('')}</select></td>
        <td style="font-size:11px;">${fmt.date(lead.createdAt)}</td>
      </tr>`).join('');
  }

  async function markLeadsRead() {
    const unread = allLeads.filter(lead => !lead.readAt);
    if (!unread.length) return;
    const readAt = new Date().toISOString();
    unread.forEach(lead => { lead.readAt = readAt; });
    updateLeadNotifications();
    try { await Promise.all(unread.map(lead => window.ntDB.leads.update(lead.id, { readAt }))); }
    catch (error) { console.warn('Não foi possível confirmar a leitura dos leads:', error); }
  }

  window.refreshLeads = async function (manual = false) {
    try {
      const leads = await window.ntDB?.leads?.getAll() || [];
      const ids = new Set(leads.map(lead => lead.id));
      const newLeads = leads.filter(lead => !knownLeadIds.has(lead.id));
      allLeads = leads;
      knownLeadIds = ids;
      updateLeadNotifications();
      renderLeadsTable();
      if (leadsInitialized && newLeads.length) showToast('bell', `${newLeads.length} novo${newLeads.length > 1 ? 's' : ''} lead${newLeads.length > 1 ? 's' : ''}`, leadInterest(newLeads[0]));
      if (manual) showToast('info', 'Leads atualizados', `${leads.length} contato(s) registrado(s)`);
      leadsInitialized = true;
    } catch (error) {
      console.warn('Não foi possível carregar os leads:', error);
      if (manual) showToast('error', 'Falha ao atualizar leads', 'Verifique a conexão do banco de dados.');
    }
  };

  window.filterLeads = renderLeadsTable;
  window.updateLeadStatus = async function (id, status) {
    const lead = allLeads.find(item => item.id === id);
    if (!lead) return;
    try {
      await window.ntDB.leads.update(id, { status });
      lead.status = status;
      renderLeadsTable();
      showToast('check', 'Lead atualizado', status === 'em_atendimento' ? 'Em atendimento' : status);
    } catch (error) { showToast('error', 'Não foi possível atualizar o lead', error.message); }
  };

  // ══════════════════════════════════════════
  //  OVERVIEW PANEL
  // ══════════════════════════════════════════

  async function loadOverview() {
    const totalRevenue = allOrders
      .filter(o => o.status !== 'cancelado')
      .reduce((sum, o) => sum + fmt.parsePrice(o.value), 0);

    const activeProducts = allProducts.length;
    const ticketMedio = allOrders.length > 0 ? totalRevenue / allOrders.filter(o => o.status !== 'cancelado').length : 0;

    // KPI Cards
    setText('kpi-revenue', fmt.currency(totalRevenue));
    setText('kpi-orders', allOrders.length);
    setText('kpi-products', activeProducts);
    setText('kpi-ticket', fmt.currency(ticketMedio));

    // Month orders trend
    const thisMonth = allOrders.filter(o => {
      const d = new Date(o.createdAt);
      const now = new Date();
      return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    }).length;
    setText('kpi-orders-trend', `${thisMonth} este mês`);

    // Revenue chart
    await drawRevenueChart('revenue-chart');

    // Recent orders
    renderRecentOrders();
  }

  function getOrderThumbnail(o) {
    if (!o) return '';
    let found = '';
    if (o.imageUrl && typeof o.imageUrl === 'string' && o.imageUrl.trim() !== '') {
      found = o.imageUrl;
    } else {
      let itemsList = Array.isArray(o.items) ? o.items : [];
      if (!itemsList.length && typeof o.items === 'string') {
        try { itemsList = JSON.parse(o.items); } catch (_) {}
      }
      if (!itemsList.length && o.raw_data && o.raw_data.items) {
        try {
          itemsList = Array.isArray(o.raw_data.items) ? o.raw_data.items : JSON.parse(o.raw_data.items);
        } catch (_) {}
      }
      if (itemsList.length > 0 && (itemsList[0]?.image || itemsList[0]?.imageUrl)) {
        found = itemsList[0].image || itemsList[0].imageUrl;
      } else if (o.productId && allProducts.length) {
        const p = allProducts.find(x => String(x.id) === String(o.productId));
        if (p) found = p.image || (Array.isArray(p.images) && p.images[0]) || '';
      } else if (o.productName && allProducts.length) {
        const p = allProducts.find(x => x.name && x.name.toLowerCase() === o.productName.toLowerCase());
        if (p) found = p.image || (Array.isArray(p.images) && p.images[0]) || '';
      }
    }
    return found ? (typeof resolveAdminProductImg === 'function' ? resolveAdminProductImg(found) : found) : '';
  }

  function renderRecentOrders() {
    const tbody = document.getElementById('recent-orders-body');
    if (!tbody) return;

    const recent = [...allOrders].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 5);

    if (recent.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7"><div class="empty-state"><p>Nenhum pedido registrado</p><small>Registre o primeiro pedido na seção Pedidos</small></div></td></tr>`;
      return;
    }

    tbody.innerHTML = recent.map(o => {
      const code = escHtml(o.code || ('#NTE-' + String(o.id).slice(-4).toUpperCase()));
      const thumb = getOrderThumbnail(o);
      const isWpp = (o.channel === 'whatsapp') || (o.paymentMethod === 'whatsapp') || (o.source === 'whatsapp') || (typeof o.notes === 'string' && o.notes.includes('WhatsApp'));
      const displayClient = (o.client && o.client !== 'Cliente do site' && o.client !== 'Cliente')
        ? o.client
        : (o.clientName || (o.customer && o.customer.name) || (isWpp ? 'Cliente via WhatsApp' : 'Cliente do Checkout'));
      const thumbHtml = thumb
        ? `<img loading="lazy" decoding="async" src="${escHtml(thumb)}" alt="" style="width:36px; height:36px; border-radius:6px; object-fit:cover; border:1px solid rgba(201,168,76,0.3); background:#111; cursor:pointer;" onclick="window.open('${escHtml(thumb)}', '_blank')" onerror="this.onerror=null; this.src='../assets/images/logo.png'; this.style.opacity='0.4';" />`
        : `<div style="width:36px; height:36px; border-radius:6px; border:1px solid rgba(255,255,255,0.08); background:rgba(255,255,255,0.03); display:flex; align-items:center; justify-content:center; color:var(--text-muted);"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg></div>`;
      const dtRecent = formatExactDateTime(o.createdAt || o.created_at);

      let recentItemsList = Array.isArray(o.items) ? o.items : [];
      if (!recentItemsList.length && typeof o.items === 'string') {
        try { recentItemsList = JSON.parse(o.items); } catch (_) {}
      }
      if (!recentItemsList.length && o.raw_data && o.raw_data.items) {
        try {
          recentItemsList = Array.isArray(o.raw_data.items) ? o.raw_data.items : JSON.parse(o.raw_data.items);
        } catch (_) {}
      }
      let recentProductText = o.productName || '';
      if ((!recentProductText || recentProductText === '—') && recentItemsList.length > 0) {
        if (recentItemsList.length > 1) {
          recentProductText = `${recentItemsList.length} itens no pedido`;
        } else {
          const it = recentItemsList[0];
          recentProductText = `${it.qty && it.qty > 1 ? it.qty + 'x ' : ''}${it.name || it.title || 'Produto'}`;
        }
      }

      const payStatusBadgeRecent = formatPaymentStatusBadge(o, true);

      return `
        <tr onclick="openOrderModal('${escHtml(o.id)}')" style="cursor:pointer;" title="Clique para ver os detalhes do pedido">
          <td><span class="badge badge-gold" style="font-family:monospace; font-size:11px; font-weight:700;">${code}</span></td>
          <td>${thumbHtml}</td>
          <td>
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <span style="color:var(--text-primary); font-weight:600;">${escHtml(displayClient)}</span>
              ${payStatusBadgeRecent}
            </div>
          </td>
          <td>${escHtml(recentProductText || '—')}</td>
          <td style="color:var(--gold); font-weight:600;">${escHtml(o.value || '—')}</td>
          <td>${statusBadge(o.status)}</td>
          <td style="font-size:12px; white-space:nowrap;">
            <span style="font-weight:600; color:var(--text-primary); font-variant-numeric:tabular-nums;">${dtRecent.time}</span>
            <div style="font-size:10px; color:var(--text-muted);">${dtRecent.date}</div>
          </td>
        </tr>
      `;
    }).join('');
  }

  // ══════════════════════════════════════════
  //  FINANCEIRO PANEL
  // ══════════════════════════════════════════

  async function loadFinanceiro() {
    const now = new Date();
    const confirmed = allOrders.filter(o => o.status === 'confirmado' || o.status === 'enviado' || o.status === 'entregue');

    // This month revenue
    const mesRevenue = confirmed.filter(o => {
      const d = new Date(o.createdAt);
      return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    }).reduce((sum, o) => sum + fmt.parsePrice(o.value), 0);

    setText('fin-mes', fmt.currency(mesRevenue));
    setText('fin-confirmados', confirmed.length);

    // Top product
    const productCounts = {};
    allOrders.forEach(o => {
      if (o.productName) productCounts[o.productName] = (productCounts[o.productName] || 0) + 1;
    });
    const topProduct = Object.entries(productCounts).sort((a, b) => b[1] - a[1])[0];
    setText('fin-top', topProduct ? topProduct[0] : '—');

    // Chart
    await drawRevenueChart('fin-chart');

    // Status breakdown
    const statusBreak = document.getElementById('status-breakdown');
    const statuses = ['novo', 'confirmado', 'enviado', 'entregue', 'cancelado'];
    statusBreak.innerHTML = statuses.map(s => {
      const count = allOrders.filter(o => o.status === s).length;
      const pct = allOrders.length > 0 ? Math.round((count / allOrders.length) * 100) : 0;
      return `
        <div style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
          <div style="display:flex; align-items:center; gap:8px;">
            ${statusBadge(s)}
          </div>
          <div style="display:flex; align-items:center; gap:8px; flex:1;">
            <div style="flex:1; height:4px; background:var(--border); border-radius:2px; overflow:hidden;">
              <div style="height:100%; width:${pct}%; background:var(--gold); transition:width 0.5s ease;"></div>
            </div>
            <span style="font-size:12px; color:var(--text-secondary); min-width:30px; text-align:right;">${count}</span>
          </div>
        </div>
      `;
    }).join('');

    // Brand breakdown
    const brandBreak = document.getElementById('brand-breakdown');
    const brandCounts = {};
    allOrders.forEach(o => {
      if (o.productBrand) brandCounts[o.productBrand] = (brandCounts[o.productBrand] || 0) + 1;
    });
    const sorted = Object.entries(brandCounts).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const maxCount = sorted[0]?.[1] || 1;
    brandBreak.innerHTML = sorted.length > 0
      ? sorted.map(([brand, count]) => `
          <div style="display:flex; align-items:center; gap:12px;">
            <span style="font-size:10px; text-transform:uppercase; letter-spacing:0.1em; color:var(--gold); min-width:120px;">${escHtml(brand)}</span>
            <div style="flex:1; height:4px; background:var(--border); border-radius:2px; overflow:hidden;">
              <div style="height:100%; width:${Math.round((count / maxCount) * 100)}%; background:linear-gradient(90deg, var(--gold-dark), var(--gold)); transition:width 0.5s ease;"></div>
            </div>
            <span style="font-size:12px; color:var(--text-secondary);">${count}</span>
          </div>
        `).join('')
      : '<div class="empty-state" style="padding:20px;"><small>Nenhum pedido ainda</small></div>';
  }

  // ── Revenue Chart ──
  let revenueChartInstance = null;
  let finChartInstance = null;
  let chartJsLoaded = false;
  let chartJsLoading = null;

  async function loadChartJs() {
    if (chartJsLoaded) return true;
    if (chartJsLoading) return chartJsLoading;

    chartJsLoading = (async () => {
      try {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.3/dist/chart.umd.min.js';
          script.onload = resolve;
          script.onerror = () => reject(new Error('Falha ao carregar Chart.js'));
          document.head.appendChild(script);
        });
        chartJsLoaded = true;
        return true;
      } catch (error) {
        console.warn('Chart.js não pôde ser carregado:', error);
        chartJsLoaded = false;
        return false;
      } finally {
        chartJsLoading = null;
      }
    })();

    return chartJsLoading;
  }

  async function drawRevenueChart(canvasId) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return;

    // Lazy-load Chart.js
    const loaded = await loadChartJs();
    if (!loaded) return;

    // Build last 6 months
    const months = [];
    const revenues = [];
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push(d.toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' }));
      const revenue = allOrders
        .filter(o => {
          const od = new Date(o.createdAt);
          return od.getMonth() === d.getMonth() && od.getFullYear() === d.getFullYear() && o.status !== 'cancelado';
        })
        .reduce((sum, o) => sum + fmt.parsePrice(o.value), 0);
      revenues.push(revenue);
    }

    // Destroy existing
    if (canvasId === 'revenue-chart' && revenueChartInstance) { revenueChartInstance.destroy(); }
    if (canvasId === 'fin-chart' && finChartInstance) { finChartInstance.destroy(); }

    const chart = new Chart(canvas, {
      type: 'line',
      data: {
        labels: months,
        datasets: [{
          label: 'Receita (R$)',
          data: revenues,
          borderColor: '#c9a84c',
          backgroundColor: 'rgba(201, 168, 76, 0.08)',
          pointBackgroundColor: '#c9a84c',
          pointBorderColor: '#080808',
          pointBorderWidth: 2,
          pointRadius: 5,
          fill: true,
          tension: 0.4,
          borderWidth: 2,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#141414',
            borderColor: 'rgba(201,168,76,0.3)',
            borderWidth: 1,
            titleColor: '#c9a84c',
            bodyColor: '#8a8784',
            callbacks: {
              label: ctx => `R$ ${ctx.parsed.y.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`,
            },
          },
        },
        scales: {
          x: {
            grid: { color: 'rgba(201,168,76,0.05)', borderColor: 'rgba(201,168,76,0.1)' },
            ticks: { color: '#4a4846', font: { size: 11 } },
          },
          y: {
            grid: { color: 'rgba(201,168,76,0.05)', borderColor: 'rgba(201,168,76,0.1)' },
            ticks: {
              color: '#4a4846',
              font: { size: 11 },
              callback: v => 'R$ ' + v.toLocaleString('pt-BR'),
            },
            beginAtZero: true,
          },
        },
      },
    });

    if (canvasId === 'revenue-chart') revenueChartInstance = chart;
    if (canvasId === 'fin-chart') finChartInstance = chart;
  }

  // ══════════════════════════════════════════
  //  PRODUCTS TABLE
  // ══════════════════════════════════════════

  function isProductSinglePiece(p) {
    if (!p) return false;
    const isOutOfStock = (p.stock !== undefined && Number(p.stock) <= 0) || p.inStock === false || p.available === false;
    const stock = Number(p.stock);
    return !isOutOfStock && Number.isFinite(stock) && stock === 1;
  }

  window.filterProducts = function () {
    const search = (document.getElementById('product-search')?.value || '').toLowerCase();
    const brand = document.getElementById('product-filter-brand')?.value || '';
    const cat = document.getElementById('product-filter-cat')?.value || '';
    const status = document.getElementById('product-filter-status')?.value || '';

    const filtered = allProducts.filter(p => {
      const matchSearch = !search || [p.name, p.brand, p.desc].filter(Boolean).join(' ').toLocaleLowerCase('pt-BR').includes(search);
      const matchBrand = !brand || p.brand === brand;
      const matchCat = !cat || productCategory(p) === cat;
      const isOutOfStock = (p.stock !== undefined && Number(p.stock) <= 0) || p.inStock === false || p.available === false;
      const isSingle = isProductSinglePiece(p);
      const matchStatus = !status
        || ((status === 'in_stock' || status === 'active') && !isOutOfStock)
        || ((status === 'out_of_stock' || status === 'inactive') && isOutOfStock)
        || (status === 'featured' && (p.featured || p.destaque))
        || (status === 'single_piece' && isSingle);
      return matchSearch && matchBrand && matchCat && matchStatus;
    });

    setText('products-result-count', `${filtered.length} ${filtered.length === 1 ? 'resultado' : 'resultados'}`);
    const clearButton = document.getElementById('product-clear-filters');
    if (clearButton) clearButton.hidden = !(search || brand || cat || status);

    // Reset to first page when filters change
    productCurrentPage = 1;
    renderProductsTableData(filtered);
    updatePaginationControls(filtered.length);
  };

  window.clearProductFilters = function () {
    ['product-search', 'product-filter-brand', 'product-filter-cat', 'product-filter-status'].forEach(id => {
      const field = document.getElementById(id);
      if (field) field.value = '';
    });
    filterProducts();
  };

  function renderProductsTable() {
    // Populate brand filter
    const brandFilter = document.getElementById('product-filter-brand');
    if (brandFilter) {
      const brands = [...new Set(allProducts.map(p => p.brand))].sort();
      brandFilter.innerHTML = `<option value="">Todas as marcas</option>` + brands.map(b => `<option value="${escHtml(b)}">${escHtml(b)}</option>`).join('');
    }
    const inStockCount = allProducts.filter(p => !((p.stock !== undefined && Number(p.stock) <= 0) || p.inStock === false || p.available === false)).length;
    const outOfStockCount = allProducts.filter(p => (p.stock !== undefined && Number(p.stock) <= 0) || p.inStock === false || p.available === false).length;
    setText('products-summary-total', allProducts.length);
    setText('products-summary-active', inStockCount); // Exibido como "Em estoque"
    setText('products-summary-featured', allProducts.filter(p => p.featured || p.destaque).length);
    setText('products-summary-inactive', outOfStockCount); // Exibido como "Esgotados"
    filterProducts();
  }

  async function syncProducts(showLoaderFlag = false, options = {}) {
    if (showLoaderFlag) scheduleLoader();
    try {
      // `force` desliga o cache: um produto salvo (ou alterado em outro
      // dispositivo) precisa aparecer na tabela, não o que está em memória.
      allProducts = options.force
        ? await window.ntDB?.products.reload() || []
        : await window.ntDB?.products.getAll() || [];
      renderProductsTable();
      setText('kpi-products', allProducts.length);
    } finally {
      if (showLoaderFlag) cancelLoader();
    }
  }

  async function refreshOrders() {
    try {
      allOrders = await window.ntDB?.orders.getAll() || [];
    } catch (error) {
      console.warn('Não foi possível carregar os pedidos:', error);
      showToast('!', 'Falha ao carregar pedidos', error.message);
      return;
    }
    renderOrdersTable();
    loadOverview();
    if (typeof aggregateCustomersFromOrders === 'function') {
      allCustomers = aggregateCustomersFromOrders(allOrders);
      updateCustomersKpis(allCustomers);
    }
  }

  // ── Resolução e Fallback Resiliente de Imagens do Catálogo ──
  const VPS_IMG_BASE = 'https://137-131-233-254.sslip.io/nteleganz/uploads/';
  const HOSTINGER_IMG_BASE = 'https://nteleganz.com.br/assets/images/products/';
  const PLACEHOLDER_IMG = '/assets/images/placeholder-product.svg';

  function resolveAdminProductImg(raw) {
    if (!raw || typeof raw !== 'string') return PLACEHOLDER_IMG;
    const trimmed = raw.trim();
    if (!trimmed) return PLACEHOLDER_IMG;
    if (trimmed.startsWith('data:image/')) return trimmed;
    // Normaliza qualquer URL da VPS ou de terceiros para o domínio oficial de 1º nível da NT Eleganz
    const match = trimmed.match(/([a-zA-Z0-9_\-\.]+\.webp)/i);
    if (match) {
      return HOSTINGER_IMG_BASE + match[1];
    }
    return trimmed;
  }

  window.handleAdminThumbError = function (img) {
    if (!img) return;
    const currentSrc = img.src || '';
    const match = currentSrc.match(/([a-zA-Z0-9_\-\.]+\.webp)/i);
    const filename = match ? match[1] : '';

    // Tentativa 1: se falhou no domínio principal (Hostinger), tenta a VPS
    if (filename && !img.dataset.triedVps) {
      img.dataset.triedVps = '1';
      img.src = VPS_IMG_BASE + filename;
      return;
    }

    // Tentativa 2: fallback visual com o placeholder oficial elegante da NT Eleganz
    img.onerror = null;
    img.src = PLACEHOLDER_IMG;
    img.style.objectFit = 'contain';
    img.style.background = '#18181b';
    img.title = 'Foto temporariamente indisponível - clique em Editar para atualizar';
  };

  // ── Dicas e Validação Inteligente de Estoque no Painel ──
  // REGRA DE NEGÓCIO: Produtos NUNCA são inativados, apenas esgotados via estoque (stock = 0).
  window.updateStockHint = function () {
    const stockInput = document.getElementById('p-stock');
    const hint = document.getElementById('p-stock-hint');
    const availSelect = document.getElementById('p-availability-status');
    if (!stockInput || !hint) return;

    const val = Number(stockInput.value);

    if (stockInput.value !== '' && val <= 0) {
      if (availSelect) availSelect.value = 'out_of_stock';
      hint.innerHTML = `<span style="color:#ef4444; font-weight:600;">⚠️ Produto ESGOTADO: Será exibido na loja com selo de ESGOTADO (não permite compras).</span>`;
    } else if (val === 1) {
      if (availSelect) availSelect.value = 'in_stock';
      hint.innerHTML = `<span style="color:#22c55e; font-weight:600;">✅ Em estoque (1 unidade) — Definido automaticamente como <strong>Peça Única</strong> na loja.</span>`;
    } else if (val > 1) {
      if (availSelect) availSelect.value = 'in_stock';
      hint.innerHTML = `<span style="color:#22c55e; font-weight:600;">✅ Em estoque (${val} unidades) — Disponível para compra imediata.</span>`;
    } else {
      hint.textContent = 'Estoque disponível para venda. Use 0 para marcar como esgotado.';
    }
  };

  window.handleAvailabilityStatusChange = function () {
    const availSelect = document.getElementById('p-availability-status');
    const stockInput = document.getElementById('p-stock');
    if (!availSelect || !stockInput) return;

    if (availSelect.value === 'in_stock') {
      const currentStock = Number(stockInput.value);
      if (!stockInput.value || currentStock <= 0) {
        stockInput.value = '1';
        stockInput.style.borderColor = '#22c55e';
        setTimeout(() => { if (stockInput) stockInput.style.borderColor = ''; }, 1200);
      }
    } else if (availSelect.value === 'out_of_stock') {
      stockInput.value = '0';
      stockInput.style.borderColor = '#ef4444';
      setTimeout(() => { if (stockInput) stockInput.style.borderColor = ''; }, 1200);
    }
    window.updateStockHint();
  };

  window.handleActiveStatusChange = window.handleAvailabilityStatusChange;

  function renderProductsTableData(products) {
    const tbody = document.getElementById('products-tbody');
    if (!tbody) return;

    if (products.length === 0) {
      const hasFilters = ['product-search', 'product-filter-brand', 'product-filter-cat', 'product-filter-status'].some(id => document.getElementById(id)?.value);
      tbody.innerHTML = `<tr><td colspan="7"><div class="empty-state"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/></svg><p>${hasFilters ? 'Nenhum produto corresponde aos filtros' : 'Seu catálogo está vazio'}</p><small>${hasFilters ? 'Ajuste ou limpe os filtros para ver outros itens.' : 'Crie o primeiro produto para publicá-lo na loja.'}</small>${hasFilters ? '<button class="btn btn-secondary btn-sm empty-state__action" onclick="clearProductFilters()">Limpar filtros</button>' : '<button class="btn btn-primary btn-sm empty-state__action" onclick="openProductModal()">Criar produto</button>'}</div></td></tr>`;
      updatePaginationControls(0);
      return;
    }

    // Pagination
    const start = (productCurrentPage - 1) * productPageSize;
    const end = start + productPageSize;
    const pageProducts = products.slice(start, end);

    tbody.innerHTML = pageProducts.map(p => {
      const isOutOfStock = (p.stock !== undefined && Number(p.stock) <= 0) || p.inStock === false || p.available === false;
      const isSingle = isProductSinglePiece(p);
      const imgSrc = resolveAdminProductImg(p.image);
      return `
      <tr data-id="${p.id}">
        <td>
          <div style="position:relative; display:inline-block;">
            <img loading="lazy" decoding="async" class="product-thumb ${isOutOfStock ? 'is-out-of-stock' : ''}" src="${escHtml(imgSrc)}" alt="${escHtml(p.name)}"
              style="${isOutOfStock ? 'filter: grayscale(100%); opacity: 0.55;' : ''}"
              onerror="window.handleAdminThumbError(this);" />
            ${isOutOfStock ? '<span style="position:absolute; bottom:2px; left:50%; transform:translateX(-50%); background:#dc2626; color:#fff; font-size:8px; font-weight:800; padding:1px 4px; border-radius:3px; letter-spacing:0.5px; white-space:nowrap; box-shadow:0 1px 3px rgba(0,0,0,0.4); text-transform:uppercase;">ESGOTADO</span>' : ''}
            ${isSingle ? `<span style="position:absolute; ${isOutOfStock ? 'top:2px;' : 'bottom:2px;'} left:50%; transform:translateX(-50%); background:#000000; color:#fff; font-size:7.5px; font-weight:800; padding:1px 4px; border-radius:2px; letter-spacing:0.4px; white-space:nowrap; box-shadow:0 1px 3px rgba(0,0,0,0.5); text-transform:uppercase;">ÚNICA</span>` : ''}
          </div>
        </td>
        <td>
          <div class="table-brand">${escHtml(p.brand || '—')}</div>
          <div class="table-name">${escHtml(p.name || '—')}</div>
        </td>
        <td>
          <span style="color:var(--text-primary); font-weight:600;">${escHtml(p.price || '—')}</span>
          ${p.oldPrice ? `<br><span style="font-size:11px; color:var(--text-muted); text-decoration:line-through;">${escHtml(p.oldPrice)}</span>` : ''}
        </td>
        <td>${escHtml(categoryLabel(productCategory(p)))}</td>
        <td>
          ${isSingle ? '<span class="badge" style="background:#0a0a0a; color:#fff; font-size:10px; font-weight:800; letter-spacing:0.04em; padding:2px 7px; border-radius:3px; margin-right:4px;">ÚNICA</span>' : ''}
          ${p.featured ? '<span class="badge badge-gold" title="Mais Vendidos"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="vertical-align:middle;margin-right:2px;"><circle cx="12" cy="8" r="7"/><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/></svg>Mais</span> ' : ''}
          ${p.destaque ? '<span class="badge badge-gold" title="Destaque"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="vertical-align:middle;margin-right:2px;"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>Dest.</span>' : ''}
          ${!p.featured && !p.destaque && !isSingle ? '<span style="color:var(--text-muted);font-size:11px;">—</span>' : ''}
        </td>
        <td>
          ${isOutOfStock
            ? '<span class="badge" style="background:#dc2626; color:#fff; font-weight:700; text-transform:uppercase; padding:4px 8px; border-radius:4px; font-size:11px;">ESGOTADO</span>'
            : `<span class="badge badge-success" style="padding:4px 8px; border-radius:4px; font-size:11px;">Em estoque (${Number.isFinite(Number(p.stock)) ? p.stock : 1})</span>`}
        </td>
        <td>
          <div style="display:flex; gap:6px; align-items:center;">
            <button class="btn btn-secondary btn-sm" type="button" onclick="window.quickToggleStock(this.dataset.productId, ${isOutOfStock ? 1 : 0})" data-product-id="${escHtml(p.id)}" title="${isOutOfStock ? 'Colocar 1 unidade em estoque' : 'Marcar como esgotado (estoque 0)'}" style="padding:4px 8px; font-size:11px; white-space:nowrap; border-color:${isOutOfStock ? '#16a34a' : '#dc2626'}; color:${isOutOfStock ? '#16a34a' : '#dc2626'}; font-weight:600;">
              ${isOutOfStock ? 'Repor' : 'Esgotar'}
            </button>
            <button class="btn btn-secondary btn-sm btn-icon-only" type="button" onclick="editProduct(this.dataset.productId)" data-product-id="${escHtml(p.id)}" title="Editar" aria-label="Editar ${escHtml(p.name || 'produto')}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
            </button>
            <button class="btn btn-danger btn-sm btn-icon-only" type="button" onclick="deleteProduct(this.dataset.productId)" data-product-id="${escHtml(p.id)}" title="Excluir definitivamente" aria-label="Excluir ${escHtml(p.name || 'produto')} definitivamente">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v5M14 11v5"/></svg>
            </button>
          </div>
        </td>
      </tr>
      `;
    }).join('');

    updatePaginationControls(products.length);
  }

  function updatePaginationControls(totalItems) {
    const totalPages = Math.ceil(totalItems / productPageSize) || 1;
    const prevBtn = document.getElementById('pagination-prev');
    const nextBtn = document.getElementById('pagination-next');
    const info = document.getElementById('pagination-info');

    if (prevBtn) {
      prevBtn.disabled = productCurrentPage <= 1;
      prevBtn.style.display = totalPages <= 1 ? 'none' : 'inline-flex';
    }
    if (nextBtn) {
      nextBtn.disabled = productCurrentPage >= totalPages;
      nextBtn.style.display = totalPages <= 1 ? 'none' : 'inline-flex';
    }
    if (info) {
      if (totalPages <= 1) {
        info.textContent = `Exibindo todos os ${totalItems} produtos em página única`;
      } else {
        info.textContent = `Página ${productCurrentPage} de ${totalPages} (${totalItems} itens)`;
      }
    }
  }

  window.changeProductPage = function (delta) {
    const totalItems = parseInt(document.getElementById('pagination-info')?.textContent?.match(/\((\d+) itens\)/)||[0,0])[1] || 0;
    const totalPages = Math.ceil(totalItems / productPageSize) || 1;
    const newPage = productCurrentPage + delta;
    if (newPage >= 1 && newPage <= totalPages) {
      productCurrentPage = newPage;
      filterProducts(); // Re-render with new page
    }
  };

  window.changeProductPageSize = function (size) {
    productPageSize = parseInt(size, 10);
    productCurrentPage = 1;
    filterProducts();
  };

  // Ação rápida de 1 clique: Esgotar / Repor estoque
  window.quickToggleStock = async function (productId, targetStock) {
    const product = allProducts.find(p => p.id === productId);
    if (!product) return;
    const isEsgotando = targetStock <= 0;
    const confirmMsg = isEsgotando
      ? `Deseja marcar "${product.name}" como ESGOTADO?\nO produto continuará visível no site com o selo vermelho de ESGOTADO.`
      : `Deseja repor estoque de "${product.name}"?\nSerá colocada 1 unidade em estoque disponível para compra imediata.`;
    if (!confirm(confirmMsg)) return;

    try {
      const updateData = {
        ...product,
        stock: targetStock,
        inStock: targetStock > 0,
        available: targetStock > 0,
        active: true
      };
      const updated = await window.ntDB.products.update(productId, updateData);
      allProducts = allProducts.map(p => (p.id === productId ? (updated || updateData) : p));
      renderProductsTable();
      showToast('check', isEsgotando ? 'Produto Esgotado' : 'Estoque Reposto', `"${product.name}" agora está ${isEsgotando ? 'marcado como ESGOTADO' : 'em estoque'}.`);
    } catch (err) {
      alert('Erro ao atualizar estoque do produto: ' + (err.message || err));
    }
  };

  // ── Diferenciação Automática de Nomes e Slugs de Produtos ──
  function adminSlugify(text) {
    return String(text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  function getDifferentiatedProductName(rawName, excludeId = null) {
    if (!rawName || typeof rawName !== 'string') return '';
    const trimmed = rawName.trim();
    if (!trimmed) return '';

    const others = (allProducts || []).filter(p => !excludeId || String(p.id) !== String(excludeId));

    // Se o nome não colide com nenhum outro produto, mantém como digitado
    const exactMatch = others.some(p => (p.name || '').trim().toLowerCase() === trimmed.toLowerCase());
    if (!exactMatch) {
      return trimmed;
    }

    // Se já existe colisão exata, extrai a raiz do nome sem o número final
    const match = trimmed.match(/^(.*?)(?:\s+(\d+))?$/);
    const baseName = (match && match[1]) ? match[1].trim() : trimmed;

    // Encontra o maior número já atribuído a essa base
    const escapedBase = baseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const baseRegex = new RegExp('^' + escapedBase + '(?:\\s+(\\d+))?$', 'i');

    let maxNum = 1;
    others.forEach(p => {
      const pName = (p.name || '').trim();
      const m = pName.match(baseRegex);
      if (m) {
        const num = m[1] ? parseInt(m[1], 10) : 1;
        if (num >= maxNum) {
          maxNum = num;
        }
      }
    });

    const nextNum = maxNum + 1;
    return `${baseName} ${nextNum}`;
  }

  function setupProductNameInput() {
    const input = document.getElementById('p-name');
    if (!input || input._differentiatedBound) return;
    input._differentiatedBound = true;

    input.addEventListener('blur', function () {
      const val = input.value;
      const editId = document.getElementById('product-edit-id')?.value || null;
      const diff = getDifferentiatedProductName(val, editId);
      if (diff && diff !== val.trim()) {
        input.value = diff;
        showToast('info', 'Nome ajustado', `Nome diferenciado para "${diff}" para evitar duplicidade no catálogo.`);
      }
    });
  }

  window.getDifferentiatedProductName = getDifferentiatedProductName;

  // ── Product Modal ──
  window.openProductModal = function (productId = null) {
    setupProductNameInput();
    syncCategoryDropdowns();
    editingSizes = [];
    editingColors = [];
    pendingImages = [];

    document.getElementById('product-edit-id').value = productId || '';
    document.getElementById('product-modal-title').textContent = productId ? 'Editar Produto' : 'Novo Produto';

    // Clear form
    ['p-brand', 'p-name', 'p-price', 'p-old-price', 'p-badge', 'p-desc', 'p-image-url'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    document.getElementById('p-category').value = allCategories[0]?.id || 'camisetas';
    document.getElementById('p-stock').value = '1'; // Padrão seguro de 1 unidade para produtos novos
    document.getElementById('p-active').value = 'true';
    const pAvail = document.getElementById('p-availability-status');
    if (pAvail) pAvail.value = 'in_stock';
    renderImagePreviews();
    updateSizeSuggestions();
    const pFeat = document.getElementById('p-featured');
    const pDest = document.getElementById('p-destaque');
    if (pFeat) pFeat.checked = false;
    if (pDest) pDest.checked = false;

    const pVip = document.getElementById('p-vip-exclusive');
    const pVipDur = document.getElementById('p-vip-duration');
    if (pVip) pVip.checked = false;
    if (pVipDur) pVipDur.value = '48';
    window.toggleVipFields(false);
    const pVipDiscount = document.getElementById('p-vip-discount');
    if (pVipDiscount) pVipDiscount.value = '';
    window.updateVipDiscountPreview?.();

    clearTagsInput('sizes');
    clearTagsInput('colors');

    setupPriceInput('p-price');
    setupPriceInput('p-old-price');

    if (productId) {
      const p = allProducts.find(p => p.id === productId);
      if (p) fillProductForm(p);
    } else {
      if (window.updateStockHint) window.updateStockHint();
    }

    // Apply modern minimalist styles (matching order modals)
    const modal = document.getElementById('product-modal');
    if (modal) {
      modal.classList.add('open');
      modal.style.cssText = `
        position: fixed !important;
        inset: 0 !important;
        z-index: 9999 !important;
        background: rgba(0, 0, 0, 0.55) !important;
        backdrop-filter: blur(8px) !important;
        -webkit-backdrop-filter: blur(8px) !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        padding: clamp(16px, 4vw, 24px) !important;
        font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif) !important;
        animation: fadeIn 0.2s ease-out !important;
      `;
      
      const modalChild = modal.querySelector('.modal');
      if (modalChild) {
        modalChild.style.cssText = `
          background: var(--bg-surface, #0f0f0f) !important;
          border: 1px solid var(--border, rgba(201, 168, 76, 0.3)) !important;
          border-radius: 16px !important;
          max-width: min(900px, 95vw) !important;
          width: 100% !important;
          max-height: min(90vh, 820px) !important;
          overflow: hidden !important;
          box-shadow: 
            0 4px 24px rgba(0, 0, 0, 0.4),
            0 0 0 1px rgba(201, 168, 76, 0.1),
            inset 0 1px 0 rgba(255, 255, 255, 0.05) !important;
          color: var(--text-primary, #f2efe9) !important;
          animation: slideUp 0.25s cubic-bezier(0.16, 1, 0.3, 1) !important;
          display: flex !important;
          flex-direction: column !important;
        `;
        
        // Style header
        const header = modalChild.querySelector('.modal-header');
        if (header) {
          header.style.cssText = `
            display: flex !important;
            align-items: center !important;
            justify-content: space-between !important;
            padding: 18px 24px !important;
            border-bottom: 1px solid var(--border, rgba(201, 168, 76, 0.2)) !important;
            background: rgba(201, 168, 76, 0.03) !important;
            flex-shrink: 0 !important;
          `;
          const title = header.querySelector('.modal-title');
          if (title) {
            title.style.cssText = `
              margin: 0 !important;
              font-size: 1.05rem !important;
              font-weight: 600 !important;
              color: var(--text-primary, #f2efe9) !important;
              letter-spacing: 0.01em !important;
            `;
          }
          const closeBtn = header.querySelector('.modal-close');
          if (closeBtn) {
            closeBtn.style.cssText = `
              width: 36px !important;
              height: 36px !important;
              border: none !important;
              border-radius: 10px !important;
              background: var(--bg-hover, rgba(255,255,255,0.04)) !important;
              color: var(--text-muted, #888) !important;
              font-size: 1.35rem !important;
              cursor: pointer !important;
              display: flex !important;
              align-items: center !important;
              justify-content: center !important;
              transition: all 0.15s ease !important;
            `;
            closeBtn.setAttribute('onmouseover', "this.style.background='var(--bg-hover,rgba(255,255,255,0.08))'");
            closeBtn.setAttribute('onmouseout', "this.style.background='var(--bg-hover,rgba(255,255,255,0.04))'");
          }
        }
        
        // Style body (make scrollable)
        const body = modalChild.querySelector('.modal-body');
        if (body) {
          body.style.cssText = `
            flex: 1 !important;
            overflow-y: auto !important;
            overflow-x: hidden !important;
            padding: 24px !important;
            min-height: 0 !important;
          `;
        }
        
        // Style footer
        const footer = modalChild.querySelector('.modal-footer');
        if (footer) {
          footer.style.cssText = `
            display: flex !important;
            justify-content: flex-end !important;
            gap: 12px !important;
            padding: 18px 24px !important;
            border-top: 1px solid var(--border, rgba(201, 168, 76, 0.2)) !important;
            background: rgba(201, 168, 76, 0.03) !important;
            flex-shrink: 0 !important;
          `;
          const cancelBtn = footer.querySelector('.btn-secondary');
          if (cancelBtn) {
            cancelBtn.style.cssText = `
              padding: 12px 24px !important;
              border: 1px solid rgba(201, 168, 76, 0.2) !important;
              border-radius: 10px !important;
              background: transparent !important;
              color: #bbb !important;
              cursor: pointer !important;
              font-size: .9rem !important;
              font-weight: 500 !important;
              transition: all 0.15s ease !important;
            `;
            cancelBtn.setAttribute('onmouseover', "this.style.borderColor='#c9a84c'; this.style.color='#c9a84c'");
            cancelBtn.setAttribute('onmouseout', "this.style.borderColor='rgba(201, 168, 76, 0.2)'; this.style.color='#bbb'");
          }
          const saveBtn = footer.querySelector('#product-save-button, .btn-primary');
          if (saveBtn) {
            saveBtn.style.cssText = `
              padding: 12px 24px !important;
              border: none !important;
              border-radius: 10px !important;
              background: #c9a84c !important;
              color: #0f0f0f !important;
              font-weight: 600 !important;
              cursor: pointer !important;
              font-size: .9rem !important;
              box-shadow: 0 2px 8px rgba(201, 168, 76, 0.3) !important;
              transition: background-color 0.15s ease, transform 0.1s ease, box-shadow 0.15s ease !important;
            `;
            saveBtn.setAttribute('onmouseover', "this.style.backgroundColor='#b8963e'; this.style.transform='translateY(-1px)'; this.style.boxShadow='0 4px 16px rgba(201,168,76,0.4)'");
            saveBtn.setAttribute('onmouseout', "this.style.backgroundColor='#c9a84c'; this.style.transform='translateY(0)'; this.style.boxShadow='0 2px 8px rgba(201,168,76,0.3)'");
          }
        }
      }
    }
  };

  function fillProductForm(p) {
    setValue('p-brand', p.brand);
    setValue('p-name', p.name);
    setValue('p-price', p.price && !String(p.price).startsWith('R$') ? 'R$ ' + String(p.price).replace(/^R\$\s*/, '') : p.price);
    setValue('p-old-price', p.oldPrice && !String(p.oldPrice).startsWith('R$') ? 'R$ ' + String(p.oldPrice).replace(/^R\$\s*/, '') : p.oldPrice || '');
    setValue('p-badge', p.badge || '');
    setValue('p-desc', p.desc || '');
    setValue('p-category', productCategory(p));
    const stk = Number.isFinite(Number(p.stock)) ? Number(p.stock) : 1;
    const isOut = stk <= 0 || p.inStock === false || p.available === false;
    setValue('p-stock', stk);
    setValue('p-active', 'true');
    const pAvail = document.getElementById('p-availability-status');
    if (pAvail) pAvail.value = isOut ? 'out_of_stock' : 'in_stock';

    // Images: Normaliza URLs legadas/VPS para a URL canônica oficial
    const rawImages = (Array.isArray(p.images) && p.images.length ? p.images : [p.image]).filter(Boolean);
    pendingImages = [...new Set(rawImages.map(resolveAdminProductImg))];
    setValue('p-image-url', pendingImages.filter(image => !image.startsWith('data:image/')).join('\n'));
    renderImagePreviews();

    // Sizes
    editingSizes = Array.isArray(p.sizes) ? [...p.sizes] : [];
    renderTags('sizes', editingSizes);
    updateSizeSuggestions();

    // Colors
    editingColors = Array.isArray(p.colors) ? [...p.colors] : [];
    renderTags('colors', editingColors);

    // Sections
    const pFeat = document.getElementById('p-featured');
    const pDest = document.getElementById('p-destaque');
    if (pFeat) pFeat.checked = !!p.featured;
    if (pDest) pDest.checked = !!p.destaque;

    const isVip = !!(p.isVipExclusive || p.vipExclusive || p.vipOnly);
    const pVip = document.getElementById('p-vip-exclusive');
    const pVipDur = document.getElementById('p-vip-duration');
    if (pVip) pVip.checked = isVip;
    if (pVipDur) pVipDur.value = p.vipReleaseDuration || '48';
    window.toggleVipFields(isVip);
    const pVipDiscount = document.getElementById('p-vip-discount');
    if (pVipDiscount) pVipDiscount.value = Number(p.vipDiscountPercent) > 0 ? String(p.vipDiscountPercent) : '';
    window.updateVipDiscountPreview?.();

    if (window.updateStockHint) window.updateStockHint();
  }

  window.closeProductModal = function () {
    const modal = document.getElementById('product-modal');
    if (modal) {
      modal.classList.remove('open');
      modal.style.cssText = '';
      const modalChild = modal.querySelector('.modal');
      if (modalChild) modalChild.style.cssText = '';
    }
  };

  window.saveProduct = async function () {
    const id = document.getElementById('product-edit-id').value;
    // Tamanho/cor digitado sem Enter também conta (ex.: "GG" no campo ao clicar em Salvar).
    commitPendingTag('sizes');
    commitPendingTag('colors');
    syncImageUrls();

    const productId = id || (Date.now().toString(36) + Math.random().toString(36).slice(2));
    const saveButton = document.getElementById('product-save-button');
    const storedImages = [];
    for (let i = 0; i < pendingImages.length; i++) {
      const image = pendingImages[i];
      if (typeof image === 'string' && image.startsWith('data:image/')) {
        try {
          if (saveButton) { saveButton.disabled = true; saveButton.textContent = `Enviando foto ${i + 1} de ${pendingImages.length}…`; }
          const uploadedUrl = await uploadProductImage(image, productId, i);
          storedImages.push(uploadedUrl);
        } catch (error) {
          console.error(`Erro ao subir foto ${i + 1}:`, error);
          alert(`Não foi possível enviar a foto ${i + 1}: ${error.message}\nVerifique sua conexão ou tente novamente. O produto não foi salvo para evitar imagens quebradas.`);
          if (saveButton) { saveButton.disabled = false; saveButton.textContent = 'Salvar Produto'; }
          return;
        }
      } else if (typeof image === 'string' && image.trim().length > 0) {
        if (!image.startsWith('data:image/')) {
          storedImages.push(image.trim());
        }
      }
    }

    const rawName = getVal('p-name');
    const finalName = getDifferentiatedProductName(rawName, id);
    const finalSlug = adminSlugify(finalName);
    if (finalName && finalName !== rawName.trim()) {
      setValue('p-name', finalName);
    }

    const rawStock = getVal('p-stock');
    let stockNum = Number(rawStock);
    const availStatus = getVal('p-availability-status');
    if (availStatus === 'out_of_stock' && stockNum > 0) {
      stockNum = 0;
      setValue('p-stock', 0);
    } else if (availStatus === 'in_stock' && stockNum <= 0) {
      stockNum = 1;
      setValue('p-stock', 1);
    }
    const isAvailable = stockNum > 0;

    const finalStock = Math.max(0, stockNum);
    const isSinglePiece = isAvailable && finalStock === 1;

    // Normaliza todas as imagens salvas para o domínio oficial de 1º nível (nteleganz.com.br)
    const normalizedImages = storedImages.map(resolveAdminProductImg);

    const productData = {
      id: productId,
      brand: getVal('p-brand'),
      name: finalName,
      price: getVal('p-price'),
      oldPrice: getVal('p-old-price') || null,
      badge: getVal('p-badge') || null,
      desc: getVal('p-desc'),
      category: getVal('p-category'),
      stock: finalStock,
      inStock: isAvailable,
      available: isAvailable,
      priceNum: fmt.parsePrice(getVal('p-price')),
      active: true, // Sempre ativo: produtos sem estoque exibem 'ESGOTADO' na vitrine e nunca somem
      sizes: [...editingSizes],
      colors: [...editingColors],
      image: normalizedImages[0] || '',
      images: [...normalizedImages],
      slug: finalSlug,
      featured: document.getElementById('p-featured')?.checked || false,
      destaque: document.getElementById('p-destaque')?.checked || false,
      singlePiece: isSinglePiece,
      pecaUnica: isSinglePiece,
      peca_unica: isSinglePiece,
      single_piece: isSinglePiece,
      isVipExclusive: document.getElementById('p-vip-exclusive')?.checked || false,
      vipExclusive: document.getElementById('p-vip-exclusive')?.checked || false,
      vipReleaseDuration: document.getElementById('p-vip-duration')?.value || '48',
      vipDiscountPercent: readVipDiscountInput(),
    };

    if (!productData.brand || !productData.name || !productData.price || getVal('p-stock') === '' || !Number.isInteger(productData.stock) || productData.stock < 0) {
      alert('Preencha Marca, Nome, Preço e um estoque válido (zero ou maior).');
      return;
    }

    const previousProduct = id ? allProducts.find(p => p.id === id) : null;

    // Produto esgotado não fica em Mais Vendidos: sai ao salvar e o painel abre a
    // escolha do substituto para a vitrine continuar com 4 produtos.
    const soldOutBestseller = productData.featured === true && Number(productData.stock) <= 0;
    if (soldOutBestseller) {
      productData.featured = false;
      const featuredBox = document.getElementById('p-featured');
      if (featuredBox) featuredBox.checked = false;
    }

    try {
      if (saveButton) { saveButton.disabled = true; saveButton.textContent = 'Salvando produto…'; }
      let savedProduct;
      if (id) {
        savedProduct = await window.ntDB.products.update(id, productData);
      } else {
        savedProduct = await window.ntDB.products.add(productData);
      }

      closeProductModal();
      // Aplica na hora o registro devolvido pela API, inclusive no update: sem
      // isso a linha antiga continuava na tela até o próximo sync.
      if (savedProduct) {
        if (id) {
          allProducts = allProducts.map(p => (p.id === id ? savedProduct : p));
        } else {
          allProducts = [savedProduct, ...allProducts.filter(p => p.id !== savedProduct.id)];
        }
      }
      if (!id) clearProductFilters();
      try {
        await syncProducts(true, { force: true });
      } catch (syncError) {
        renderProductsTable();
        console.warn('Produto salvo, mas a lista não pôde ser sincronizada:', syncError);
      }
      showToast('check', id ? 'Produto atualizado!' : 'Produto adicionado!', productData.name);
      const finalProduct = { ...productData, ...(savedProduct || {}) };
      if (soldOutBestseller) {
        openBestsellersPicker(`"${productData.name}" esgotou e saiu dos Mais Vendidos.`);
      }
      if (vipChangeWorthAnnouncing(previousProduct, finalProduct)) {
        openVipBroadcast(buildProductVipMessage(finalProduct, !id));
      }
    } catch (e) {
      alert('Erro ao salvar produto: ' + e.message);
    } finally {
      const saveButton = document.getElementById('product-save-button');
      if (saveButton) { saveButton.disabled = false; saveButton.textContent = 'Salvar Produto'; }
    }
  };

  window.editProduct = function (id) {
    openProductModal(id);
  };

  window.deleteProduct = function (id) {
    const p = allProducts.find(product => String(product.id) === String(id));
    if (!p) {
      showToast('error', 'Produto não encontrado', '');
      return;
    }
    showConfirm(`Excluir o produto "${p.name || ''}" definitivamente?`, async () => {
      const prevProducts = [...allProducts];
      // Atualizacao otimista imediata na interface (0ms)
      allProducts = allProducts.filter(product => String(product.id) !== String(id));
      renderProductsTable();
      setText('kpi-products', allProducts.filter(product => product.active !== false).length);
      loadOverview().catch(() => {});
      showToast('trash', 'Produto excluído', p.name || '');

      try {
        await window.ntDB.products.delete(id);
      } catch (e) {
        console.error('Falha ao excluir produto:', e);
        allProducts = prevProducts;
        renderProductsTable();
        setText('kpi-products', allProducts.filter(product => product.active !== false).length);
        loadOverview().catch(() => {});
        showToast('error', 'Não foi possível excluir', e.message);
        alert('Não foi possível excluir: ' + e.message);
      }
    });
  };

  // ── Tags Input ──
  window.addTag = function (e, type) {
    if (e.key !== 'Enter' && e.key !== ',') return;
    e.preventDefault();
    commitPendingTag(type);
  };

  /**
   * Passa para a lista o que ficou digitado no campo de tamanhos/cores.
   * Antes só entrava com Enter ou vírgula: quem digitava "GG" e clicava em
   * Salvar perdia o tamanho sem aviso (e alguns teclados de celular nem
   * mandam "Enter"). Aceita vários separados por vírgula e não duplica.
   */
  function commitPendingTag(type) {
    const input = document.getElementById(type + '-input');
    if (!input) return;
    const values = input.value.split(',').map(v => v.trim()).filter(Boolean);
    input.value = '';
    if (!values.length) return;

    const list = type === 'sizes' ? editingSizes : type === 'colors' ? editingColors : null;
    if (!list) return;
    values.forEach(val => {
      const exists = list.some(existing => String(existing).toLowerCase() === val.toLowerCase());
      if (!exists) list.push(val);
    });
    renderTags(type, list);
    // (Havia uma chamada a renderStockBySize(), função que nunca existiu: quebrava logo depois
    // de adicionar o tamanho e, dentro do Salvar, impediria o produto de ser salvo.)
  }
  window.commitPendingTag = commitPendingTag;

  function renderTags(type, tags) {
    const container = document.getElementById(type + '-tags');
    const input = document.getElementById(type + '-input');
    const tagEls = container.querySelectorAll('.tag');
    tagEls.forEach(t => t.remove());

    tags.forEach((tag, i) => {
      const el = document.createElement('div');
      el.className = 'tag';
      el.innerHTML = `${escHtml(tag)}<span class="tag-remove" onclick="removeTag('${type}', ${i})">×</span>`;
      container.insertBefore(el, input);
    });

    // Update color preview
    if (type === 'colors') {
      const preview = document.getElementById('color-chips-preview');
      if (preview) {
        preview.innerHTML = tags.map((c, i) => `
          <div class="color-chip" style="background:${escHtml(c)}; border-color:${escHtml(c)};" title="${escHtml(c)}">
            <span class="remove-chip" onclick="removeTag('colors', ${i})">×</span>
          </div>
        `).join('');
      }
    }
  }

  window.removeTag = function (type, idx) {
    if (type === 'sizes') {
      editingSizes.splice(idx, 1);
      renderTags('sizes', editingSizes);
    } else {
      editingColors.splice(idx, 1);
      renderTags('colors', editingColors);
    }
  };

  const SIZE_PRESETS = {
    camisetas: { label: 'Tamanhos',  options: ['PP', 'P', 'M', 'G', 'GG', 'XG'] },
    shorts: { label: 'Tamanhos', options: ['PP', 'P', 'M', 'G', 'GG', 'XG'] },
    hoodies: { label: 'Tamanhos', options: ['PP', 'P', 'M', 'G', 'GG', 'XG'] },
    calcados: { label: 'Numeração', options: ['33', '34', '35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46'] },
  };

  function updateSizeSuggestions() {
    const container = document.getElementById('size-suggestions');
    if (!container) return;
    const category = document.getElementById('p-category')?.value || 'camisetas';
    const preset = SIZE_PRESETS[category] || SIZE_PRESETS.camisetas;
    const label = document.getElementById('sizes-label');
    if (label) label.textContent = `${preset.label} Disponíveis`;
    container.setAttribute('aria-label', `Sugestões de ${preset.label.toLowerCase()}`);
    container.innerHTML = preset.options.map(size => `<button type="button" class="size-suggestion" onclick="addSuggestedSize('${size}')">${size}</button>`).join('');
  }

  window.addSuggestedSize = function (size) {
    if (!editingSizes.includes(size)) editingSizes.push(size);
    renderTags('sizes', editingSizes);
  };

  function clearTagsInput(type) {
    const container = document.getElementById(type + '-tags');
    if (!container) return;
    container.querySelectorAll('.tag').forEach(t => t.remove());
    const input = document.getElementById(type + '-input');
    if (input) input.value = '';
    if (type === 'colors') {
      const prev = document.getElementById('color-chips-preview');
      if (prev) prev.innerHTML = '';
    }
  }

  // ── Image Upload ──
  function readImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = event => resolve(event.target.result);
      reader.onerror = () => reject(new Error(`Não foi possível ler ${file.name}.`));
      reader.readAsDataURL(file);
    });
  }

  function resizeImageToWebP(dataUrl, maxSide = 1200, quality = 0.8) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        try {
          if (dataUrl.startsWith('data:image/webp') && img.naturalWidth <= maxSide && img.naturalHeight <= maxSide) {
            return resolve(dataUrl);
          }
          const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
          const width = Math.max(1, Math.round(img.naturalWidth * scale));
          const height = Math.max(1, Math.round(img.naturalHeight * scale));
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/webp', quality));
        } catch (error) {
          reject(error);
        }
      };
      img.onerror = () => reject(new Error('Não foi possível decodificar a imagem para redimensionamento.'));
      img.src = dataUrl;
    });
  }

  function getAnyAdminToken() {
    try {
      const localToken = localStorage.getItem('nte_admin_token') || (window.ntAuth?.getToken && window.ntAuth.getToken());
      if (localToken) return localToken;
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('sb-') || key.includes('supabase')) && key.endsWith('-auth-token')) {
          try {
            const parsed = JSON.parse(localStorage.getItem(key));
            const tok = parsed?.access_token || parsed?.currentSession?.access_token;
            if (tok) return tok;
          } catch (_) {}
        }
      }
    } catch (_) {}
    return '';
  }

  async function getUploadAuthHeader() {
    try {
      let token = getAnyAdminToken();
      if (!token) {
        const client = window.ntAuth?.getClient && await window.ntAuth.getClient();
        const session = client?.auth?.getSession && await client.auth.getSession();
        token = session?.data?.session?.access_token || '';
      }
      return token ? {
        Authorization: `Bearer ${token}`,
        'X-Upload-Token': token
      } : {};
    } catch (error) {
      console.warn('Sem sessão para autenticar:', error);
      return {};
    }
  }

  // Headers para as APIs que exigem o admin logado (Meio Caminho, credenciais do Mercado Pago...)
  async function adminApiHeaders(extra = {}) {
    return { ...extra, ...((await getUploadAuthHeader()) || {}) };
  }

  async function uploadProductImage(dataUrl, productId, index) {
    const uploadEndpoint = '/upload.php';
    const authHeader = await getUploadAuthHeader();
    const token = localStorage.getItem('nte_admin_token') || (window.ntAuth?.getToken && window.ntAuth.getToken()) || '';
    
    const headers = { 'Content-Type': 'application/json' };
    if (authHeader) Object.assign(headers, authHeader);
    
    const response = await fetch(uploadEndpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ image: dataUrl, productId, index, token })
    });
    
    const result = await response.json();
    
    if (!response.ok || result.error) {
      throw new Error(result.error || `Erro no upload (HTTP ${response.status})`);
    }
    
    return result.url;
  }

  function imageUrlsFromField() {
    return (document.getElementById('p-image-url')?.value || '')
      .split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  }

  function syncImageUrls() {
    const existing = pendingImages.filter(image => typeof image === 'string' && image.trim().length > 0);
    const fromField = imageUrlsFromField();
    pendingImages = [...new Set([...existing, ...fromField])].slice(0, 8);
    renderImagePreviews();
  }

  function renderImagePreviews() {
    const grid = document.getElementById('img-preview-grid');
    if (!grid) return;
    grid.innerHTML = pendingImages.map((image, index) => {
      const displaySrc = resolveAdminProductImg(image);
      return `
      <div class="img-preview-item" style="position:relative;">
        <img loading="lazy" decoding="async" src="${escHtml(displaySrc)}" alt="Foto ${index + 1} do produto" style="width:100%; height:100%; object-fit:cover; border-radius:8px;" onerror="window.handleAdminThumbError(this);" />
        ${index === 0 
          ? '<span class="img-preview-primary" style="position:absolute; top:6px; left:6px; bottom:auto !important; right:auto !important; width:auto !important; height:auto !important; display:inline-block !important; background:#c9a84c; color:#000; font-size:9px; font-weight:800; padding:3px 7px; border-radius:4px; text-transform:uppercase; z-index:2; line-height:1.2 !important; box-shadow:0 2px 4px rgba(0,0,0,0.3);">Principal</span>' 
          : `<button type="button" class="btn btn-secondary btn-sm" onclick="setPrimaryProductImage(${index})" style="position:absolute; bottom:6px; left:6px; font-size:10px; padding:2px 6px; height:auto; background:rgba(0,0,0,0.8); color:#c9a84c; border:1px solid rgba(201,168,76,0.5); border-radius:4px; cursor:pointer; z-index:2;" title="Definir como foto principal na vitrine">Tornar Principal</button>`}
        <button type="button" class="img-preview-remove" onclick="removeProductImage(${index})" aria-label="Remover foto ${index + 1}" title="Excluir foto" style="z-index:3;">×</button>
      </div>
      `;
    }).join('');
  }

  window.setPrimaryProductImage = function (index) {
    if (index <= 0 || index >= pendingImages.length) return;
    const [selected] = pendingImages.splice(index, 1);
    pendingImages.unshift(selected);
    renderImagePreviews();
  };

  window.handleImageUpload = async function (e) {
    const files = [...(e.target.files || [])];
    if (!files.length) return;
    if (pendingImages.length + files.length > 8) {
      alert('Você pode cadastrar até 8 imagens por produto.');
      e.target.value = '';
      return;
    }
    const oversized = files.find(file => file.size > 20 * 1024 * 1024);
    if (oversized) {
      alert(`A imagem ${oversized.name} ultrapassa o limite de 20MB.`);
      e.target.value = '';
      return;
    }
    try {
      const processedImages = [];
      for (const file of files) {
        const dataUrl = await readImage(file);
        processedImages.push(await resizeImageToWebP(dataUrl));
      }
      pendingImages.push(...processedImages);
      pendingImages = [...new Set(pendingImages)].slice(0, 8);
      renderImagePreviews();
    } catch (error) { alert(error.message); }
    e.target.value = '';
  };

  window.previewImageUrl = function () { syncImageUrls(); };

  window.removeProductImage = function (index) {
    if (index >= 0 && index < pendingImages.length) {
      pendingImages.splice(index, 1);
      renderImagePreviews();
    }
  };

  // ══════════════════════════════════════════
  //  ORDERS & MEIO CAMINHO HELPERS
  // ══════════════════════════════════════════

  window.cleanPhoneDigitsBR = cleanPhoneDigitsBR;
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

  window.formatPhoneBR = formatPhoneBR;
  function formatPhoneBR(value) {
    const digits = cleanPhoneDigitsBR(value);
    if (!digits) return '';
    if (digits.length === 11) {
      return digits.replace(/^(\d{2})(\d{5})(\d{4})$/, '($1) $2-$3');
    }
    if (digits.length === 10) {
      return digits.replace(/^(\d{2})(\d{4})(\d{4})$/, '($1) $2-$3');
    }
    if (digits.length > 11) {
      const trimmed = digits.slice(0, 11);
      return trimmed.replace(/^(\d{2})(\d{5})(\d{4})$/, '($1) $2-$3');
    }
    if (digits.length > 6) {
      return digits.replace(/^(\d{2})(\d{4,5})(\d{0,4})$/, '($1) $2-$3');
    }
    if (digits.length > 2) {
      return digits.replace(/^(\d{2})(\d{0,5})$/, '($1) $2');
    }
    return digits;
  }

  window.formatCPF = formatCPF;
  function formatCPF(v) {
    const digits = String(v || '').replace(/\D/g, '');
    if (digits.length === 11) {
      return digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
    }
    return v || '—';
  }

  window.formatCEP = formatCEP;
  function formatCEP(v) {
    const digits = String(v || '').replace(/\D/g, '');
    if (digits.length === 8) {
      return digits.replace(/^(\d{5})(\d{3})$/, '$1-$2');
    }
    return v || '—';
  }

  window.isOrderPaidStrict = isOrderPaidStrict;
  function isOrderPaidStrict(o) {
    if (!o) return false;
    const s = String(o.status || '').toLowerCase().trim();
    const ps = String(o.paymentStatus || (o.raw_data && o.raw_data.paymentStatus) || '').toLowerCase().trim();

    // 1. Status que cancelam ou desqualificam pagamento (pendentes, novos, cancelados, reembolsados, recusados)
    const disqualifiedStatuses = [
      'refunded', 'reembolsado', 'estornado',
      'cancelado', 'cancelled', 'rejected', 'recusado', 'rejeitado',
      'pendente', 'pending', 'novo', 'aguardando', 'aguardando_pagamento',
      'chargeback', 'contestado'
    ];

    // Se o status do pedido for explicitamente pendente, novo, cancelado ou reembolsado, nao e considerado pago
    if (disqualifiedStatuses.includes(s)) {
      return false;
    }

    const paidOrderStatuses = ['pago', 'confirmado', 'em_separacao', 'enviado', 'entregue', 'concluido'];
    const paidPaymentStatuses = ['approved', 'paid'];

    // Se o status do gateway for desqualificado e o status do pedido nao tiver sido alterado para pago
    if (disqualifiedStatuses.includes(ps) && !paidOrderStatuses.includes(s)) {
      return false;
    }

    // Apenas pedidos com status pago ou pagamento aprovado no gateway
    return paidOrderStatuses.includes(s) || paidPaymentStatuses.includes(ps);
  }

  window.isOrderPaidOrConfirmed = isOrderPaidStrict;
  function isOrderPaidOrConfirmed(o) {
    return isOrderPaidStrict(o);
  }

  window.isOrderEligibleForShippingLabel = isOrderEligibleForShippingLabel;
  function isOrderEligibleForShippingLabel(o) {
    return isOrderPaidStrict(o);
  }

  window.getGatewayStatusInfo = getGatewayStatusInfo;
  function getGatewayStatusInfo(order) {
    if (!order) {
      return {
        label: 'Aguardando Pagamento',
        shortLabel: 'Pendente',
        badgeClass: 'badge-warning',
        color: '#d97706',
        meaning: 'Aguardando a conclusão do pagamento pelo cliente.'
      };
    }

    const s = String(order.status || '').toLowerCase().trim();
    const ps = String(order.paymentStatus || (order.raw_data && order.raw_data.paymentStatus) || '').toLowerCase().trim();
    const sd = String(order.statusDetail || order.paymentStatusDetail || (order.raw_data && (order.raw_data.statusDetail || order.raw_data.status_detail)) || '').toLowerCase().trim();
    const isPaid = (
      s === 'pago' || 
      s === 'confirmado' || 
      s === 'enviado' || 
      s === 'entregue' || 
      s === 'concluido' || 
      s === 'em_separacao' || 
      ps === 'approved' || 
      ps === 'paid'
    );

    // Motivos amigáveis de recusa no cartão de crédito do Mercado Pago
    const detailReasons = {
      'cc_rejected_bad_filled_card_number': 'Número do cartão digitado incorretamente',
      'cc_rejected_bad_filled_date': 'Data de validade do cartão incorreta ou vencida',
      'cc_rejected_bad_filled_other': 'Dados do cartão informados incorretamente',
      'cc_rejected_bad_filled_security_code': 'Código de segurança (CVV) inválido',
      'cc_rejected_blacklist': 'Cartão bloqueado pelo banco emissor',
      'cc_rejected_call_for_authorize': 'Não autorizado pelo banco emissor (o cliente precisa autorizar com o banco)',
      'cc_rejected_card_disabled': 'Cartão desabilitado ou bloqueado no banco',
      'cc_rejected_duplicated_payment': 'Pagamento duplicado recente detectado',
      'cc_rejected_high_risk': 'Recusado pela análise de risco e antifraude',
      'cc_rejected_insufficient_amount': 'Saldo ou limite insuficiente no cartão',
      'cc_rejected_invalid_installments': 'Número de parcelas não suportado para este cartão',
      'cc_rejected_max_attempts': 'Limite de tentativas no cartão excedido',
      'pending_contingency': 'Em análise de contingência pelo Mercado Pago',
      'pending_review_manual': 'Em análise manual de segurança pelo Mercado Pago',
      'pending_challenge': 'Aguardando autenticação bancária 3DS do cliente'
    };

    const friendlyReason = detailReasons[sd] || (sd && !sd.startsWith('cc_rejected') ? sd.replace(/_/g, ' ') : '');

    // 1. Reembolsado / Estorno total devolvido
    if (ps === 'refunded' || s === 'refunded' || s === 'reembolsado' || ps === 'reembolsado') {
      return {
        label: 'Reembolsado (Devolvido)',
        shortLabel: 'Reembolsado',
        badgeClass: 'badge-warning',
        color: '#ea580c',
        meaning: 'O valor deste pedido foi totalmente devolvido / reembolsado ao cliente.'
      };
    }

    // 2. Chargeback / Contestação bancária
    if (ps === 'charged_back' || s === 'charged_back' || s === 'estornado') {
      return {
        label: 'Estornado (Chargeback / Contestação)',
        shortLabel: 'Estornado',
        badgeClass: 'badge-danger',
        color: '#b91c1c',
        meaning: 'O titular do cartão contestou a compra junto ao banco emissor e o valor foi estornado.'
      };
    }

    // 3. Em Mediação / Disputa aberta
    if (ps === 'in_mediation' || s === 'in_mediation' || s === 'mediacao') {
      return {
        label: 'Em Mediação (Disputa Aberta)',
        shortLabel: 'Em Mediação',
        badgeClass: 'badge-warning',
        color: '#b45309',
        meaning: 'Existe uma disputa ou reclamação aberta no Mercado Pago aguardando resolução.'
      };
    }

    // 4. Recusado / Rejeitado pela operadora
    if (ps === 'rejected' || s === 'rejected' || s === 'recusado' || ps === 'recusado') {
      return {
        label: 'Recusado / Rejeitado',
        shortLabel: 'Recusado',
        badgeClass: 'badge-danger',
        color: '#dc2626',
        meaning: friendlyReason
          ? `Motivo do banco: ${friendlyReason}. O valor não foi debitado.`
          : 'O cartão ou pagamento não foi autorizado pelo banco emissor ou antifraude.'
      };
    }

    // 5. Cancelado / Expirado
    if (ps === 'cancelled' || s === 'cancelled' || s === 'cancelado') {
      return {
        label: 'Cancelado (Expirado)',
        shortLabel: 'Cancelado',
        badgeClass: 'badge-danger',
        color: '#6b7280',
        meaning: 'O pedido ou o código Pix expirou sem que o pagamento fosse concluído.'
      };
    }

    // 6. Em Análise de Segurança
    if (ps === 'in_process' || s === 'in_process' || s === 'analise' || s === 'em_analise') {
      return {
        label: 'Em Análise de Segurança',
        shortLabel: 'Em Análise',
        badgeClass: 'badge-info',
        color: '#2563eb',
        meaning: friendlyReason || 'O pagamento está em análise preventiva pela operadora ou antifraude do Mercado Pago.'
      };
    }

    // 7. Autorizado (aguardando captura)
    if (ps === 'authorized' || s === 'authorized') {
      return {
        label: 'Autorizado (Aguardando Captura)',
        shortLabel: 'Autorizado',
        badgeClass: 'badge-info',
        color: '#2563eb',
        meaning: 'O valor foi pré-autorizado no cartão do cliente e aguarda captura da transação.'
      };
    }

    // 8. Aprovado / Pago
    if (isPaid) {
      return {
        label: 'Aprovado (Confirmado)',
        shortLabel: 'Pago',
        badgeClass: 'badge-success',
        color: '#16a34a',
        meaning: 'Pagamento confirmado e creditado com sucesso na conta do Mercado Pago.'
      };
    }

    // 9. Pendente padrão
    return {
      label: 'Pendente (Aguardando Pagamento)',
      shortLabel: 'Pendente',
      badgeClass: 'badge-warning',
      color: '#d97706',
      meaning: 'Aguardando o cliente efetuar o pagamento via Pix ou Cartão.'
    };
  }

  window.formatPaymentStatusBadge = formatPaymentStatusBadge;
  function formatPaymentStatusBadge(order, isCompact) {
    const gw = getGatewayStatusInfo(order);
    const text = gw.shortLabel;
    const pad = isCompact ? '1px 6px' : '2px 7px';
    const fsize = '10px';
    let icon = '';
    if (gw.shortLabel === 'Pago') {
      icon = '<svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>';
    } else if (gw.shortLabel === 'Pendente') {
      icon = '<span style="width:5px; height:5px; border-radius:50%; background:' + gw.color + '; display:inline-block;"></span>';
    }

    return `<span class="badge" style="background:${gw.color}15; color:${gw.color}; border:1px solid ${gw.color}35; font-weight:700; font-size:${fsize}; padding:${pad}; border-radius:5px; display:inline-flex; align-items:center; gap:3px; vertical-align:middle; white-space:nowrap;" title="${escHtml(gw.meaning)}">${icon} ${escHtml(text)}</span>`;
  }

  // ══════════════════════════════════════════
  //  ORDERS TABLE
  // ══════════════════════════════════════════

  window.filterOrders = function () {
    const statusEl = document.getElementById('order-filter-status');
    const status = statusEl ? statusEl.value : 'pagos';
    const channel = document.getElementById('order-filter-channel')?.value || '';
    const list = window.allOrders || allOrders || [];

    const filtered = list.filter(o => {
      const isWpp = (o.channel === 'whatsapp') || (o.paymentMethod === 'whatsapp') || (o.source === 'whatsapp') || (typeof o.notes === 'string' && o.notes.includes('WhatsApp'));
      const oChannel = isWpp ? 'whatsapp' : 'checkout';
      const matchChannel = !channel || oChannel === channel;

      let matchStatus = true;
      if (!status || status === 'pagos') {
        // Exibir apenas pedidos efetivamente pagos / confirmados / em separacao / enviados / entregues
        matchStatus = isOrderPaidStrict(o);
      } else if (status === 'todos') {
        matchStatus = true;
      } else if (status === 'pendente') {
        // Apenas pedidos que ainda nao foram pagos e nao foram cancelados/reembolsados
        const sLower = String(o.status || '').toLowerCase();
        matchStatus = !isOrderPaidStrict(o) && !['refunded','reembolsado','estornado','cancelado','cancelled','rejected','recusado'].includes(sLower);
      } else {
        matchStatus = (String(o.status || '').toLowerCase() === String(status).toLowerCase());
      }

      return matchStatus && matchChannel;
    });
    renderOrdersTableData(filtered);
  };

  window.renderOrdersTable = renderOrdersTable;
  function renderOrdersTable() {
    filterOrders();
  }

  function renderOrdersTableData(orders) {
    const tbody = document.getElementById('orders-tbody');
    if (!tbody) return;

    if (orders.length === 0) {
      tbody.innerHTML = `<tr><td colspan="10"><div class="empty-state"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1"><path d="M14 2H6a2 2 0 0 0-2 2v16"/></svg><p>Nenhum pedido encontrado</p><small>Os pedidos com pagamento confirmado aparecerão aqui. Pedidos pendentes ficam na aba Meio Caminho.</small></div></td></tr>`;
      return;
    }

    tbody.innerHTML = orders.map((o) => {
      const code = escHtml(o.code || ('#NTE-' + String(o.id).slice(-4).toUpperCase()));
      const thumb = getOrderThumbnail(o);

      let itemsList = Array.isArray(o.items) ? o.items : [];
      if (!itemsList.length && typeof o.items === 'string') {
        try { itemsList = JSON.parse(o.items); } catch (_) {}
      }
      if (!itemsList.length && o.raw_data && o.raw_data.items) {
        try {
          itemsList = Array.isArray(o.raw_data.items) ? o.raw_data.items : JSON.parse(o.raw_data.items);
        } catch (_) {}
      }
      if (!Array.isArray(itemsList)) itemsList = [];

      const hasMultiple = itemsList.length > 1;
      const firstItem = itemsList.length > 0 ? itemsList[0] : null;

      const isWpp = (o.channel === 'whatsapp') || (o.paymentMethod === 'whatsapp') || (o.source === 'whatsapp') || (typeof o.notes === 'string' && o.notes.includes('WhatsApp'));
      const channelBadge = isWpp
        ? `<span class="badge" style="background:rgba(37,211,102,0.15); color:#22c55e; border:1px solid rgba(37,211,102,0.35); font-weight:700; font-size:10px; padding:3px 8px; border-radius:6px; display:inline-flex; align-items:center; gap:4px; white-space:nowrap;"><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg> WhatsApp</span>`
        : `<span class="badge" style="background:rgba(59,130,246,0.12); color:#60a5fa; border:1px solid rgba(59,130,246,0.3); font-weight:700; font-size:10px; padding:3px 8px; border-radius:6px; display:inline-flex; align-items:center; gap:4px; white-space:nowrap;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg> Checkout</span>`;

      const thumbHtml = thumb 
        ? `<div style="position:relative; width:44px; height:44px; flex-shrink:0;">
             <img loading="lazy" decoding="async" src="${escHtml(thumb)}" alt="" style="width:44px; height:44px; border-radius:8px; object-fit:cover; border:1px solid rgba(201,168,76,0.3); background:#111; cursor:pointer;" onclick="window.open('${escHtml(thumb)}', '_blank')" onerror="this.onerror=null; this.src='../assets/images/logo.png'; this.style.opacity='0.4';" />
             ${hasMultiple ? `<span style="position:absolute; bottom:-3px; right:-3px; background:var(--gold,#c9a84c); color:#000; font-size:9px; font-weight:800; border-radius:10px; padding:1px 5px; line-height:1.2;">+${itemsList.length}</span>` : ''}
           </div>`
        : `<div style="width:44px; height:44px; border-radius:8px; border:1px solid rgba(255,255,255,0.08); background:rgba(255,255,255,0.03); display:flex; align-items:center; justify-content:center; color:var(--text-muted);"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg></div>`;

      let productDetails = '';
      if (hasMultiple) {
        productDetails = `<span style="color:var(--gold,#c9a84c); font-size:11px; text-transform:uppercase; letter-spacing:0.08em; font-weight:700;">${itemsList.length} ITENS NO PEDIDO</span><br>`;
        productDetails += `<span style="font-size:12px; color:var(--text-secondary); line-height:1.4;">${escHtml(itemsList.map(it => `${it.qty || 1}x ${it.name || it.title || 'Produto'}`).join(', '))}</span>`;
      } else if (firstItem) {
        const itemBrand = firstItem.brand || o.productBrand || '';
        const itemName = firstItem.name || firstItem.title || o.productName || 'Produto';
        const itemQty = (firstItem.qty && Number(firstItem.qty) > 1) ? `${firstItem.qty}x ` : '';
        if (itemBrand) {
          productDetails += `<span style="color:var(--gold,#c9a84c); font-size:11px; text-transform:uppercase; letter-spacing:0.08em; font-weight:700;">${escHtml(itemBrand)}</span><br>`;
        }
        productDetails += `<span style="color:var(--text-primary); font-weight:600; font-size:12.5px;">${escHtml(itemQty + itemName)}</span>`;
      } else {
        if (o.productBrand) {
          productDetails += `<span style="color:var(--gold,#c9a84c); font-size:11px; text-transform:uppercase; letter-spacing:0.08em; font-weight:700;">${escHtml(o.productBrand)}</span><br>`;
        }
        productDetails += `<span style="color:var(--text-primary); font-weight:600; font-size:12.5px;">${escHtml(o.productName || '—')}</span>`;
      }

      let tamCorText = '—';
      if (hasMultiple) {
        const parts = itemsList.map(it => [it.size, it.color].filter(Boolean).join('/')).filter(Boolean);
        tamCorText = parts.length > 0 ? parts.join(', ') : ([o.size, o.color].filter(Boolean).join(' / ') || '—');
      } else if (firstItem) {
        const parts = [firstItem.size || o.size, firstItem.color || o.color].filter(Boolean);
        tamCorText = parts.length > 0 ? parts.join(' / ') : ([o.size, o.color].filter(Boolean).join(' / ') || '—');
      } else {
        tamCorText = [o.size, o.color].filter(Boolean).join(' / ') || '—';
      }

      const rawClient = (o.client && o.client !== 'Cliente do site' && o.client !== 'Cliente')
        ? o.client
        : (o.clientName || (o.customer && o.customer.name) || (o.raw_data && o.raw_data.client) || '');

      const isGenericClient = (!rawClient || rawClient === 'Cliente do site' || rawClient === 'Cliente');
      const displayClient = isGenericClient
        ? (isWpp ? 'Cliente via WhatsApp' : 'Cliente do Checkout')
        : rawClient;

      // Badge de Status de Pagamento ao lado do nome do cliente
      const payStatusBadge = formatPaymentStatusBadge(o, false);

      // Extrai origem de tráfego de forma unificada (UTMs do tracking ou texto das anotações)
      let originSrc = '';
      const trk = o.tracking || (o.raw_data && o.raw_data.tracking) || null;
      if (trk) {
        originSrc = trk.utm_campaign || trk.utm_source || (trk.fbclid ? 'Meta Ads' : (trk.gclid ? 'Google Ads' : (trk.ttclid ? 'TikTok Ads' : '')));
      }
      if (!originSrc) {
        const notesStr = String(o.notes || '');
        if (notesStr.includes('📍 origem:')) {
          const match = notesStr.match(/📍\s*origem:\s*([^\n\r]+)/i);
          if (match && match[1]) {
            const raw = match[1].trim();
            if (/facebook|meta/i.test(raw)) originSrc = 'Meta Ads';
            else if (/instagram|stories|reels|ig/i.test(raw)) originSrc = 'Instagram';
            else if (/google/i.test(raw)) originSrc = 'Google Ads';
            else if (/tiktok/i.test(raw)) originSrc = 'TikTok Ads';
            else originSrc = raw.split('·')[0].trim();
          }
        }
      }

      const originBadge = originSrc
        ? `<span class="badge" style="background:rgba(201,168,76,0.12); color:var(--gold,#c9a84c); border:1px solid rgba(201,168,76,0.25); font-size:10px; font-weight:600; padding:2px 7px; border-radius:4px; display:inline-flex; align-items:center; gap:4px; white-space:nowrap;" title="Origem: ${escHtml(originSrc)}"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg> ${escHtml(originSrc)}</span>`
        : '';

      const dt = formatExactDateTime(o.createdAt || o.created_at || (o.raw_data && o.raw_data.createdAt));

      const rawPhone = o.phone || (o.raw_data && o.raw_data.phone) || (o.customer && o.customer.phone) || '';
      const formattedPhone = formatPhoneBR(rawPhone);
      const cleanDigits = cleanPhoneDigitsBR(rawPhone);

      let phoneHtml = '';
      if (cleanDigits.length >= 8) {
        phoneHtml = `
          <button type="button" onclick="event.stopPropagation(); openWhatsAppModalForOrder('${escHtml(o.id)}')" style="background:rgba(37,211,102,0.12); color:#168a3f; border:1px solid rgba(37,211,102,0.3); font-size:11px; font-weight:600; display:inline-flex; align-items:center; gap:5px; padding:3px 8px; border-radius:6px; cursor:pointer;" title="Opções de mensagem no WhatsApp">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>
            <span>${escHtml(formattedPhone)}</span>
          </button>
        `;
      } else if (isWpp) {
        phoneHtml = `
          <span style="font-size:11px; color:#168a3f; font-weight:600; display:inline-flex; align-items:center; gap:4px;">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>
            Atendimento WhatsApp
          </span>
        `;
      } else {
        phoneHtml = '<span style="font-size:11px; color:var(--text-muted); opacity:0.6;">Sem telefone</span>';
      }

      return `
      <tr onclick="openOrderModal('${escHtml(o.id)}')" style="cursor:pointer;" title="Clique para ver os detalhes completos do pedido">
        <td>
          <div style="display:flex; flex-direction:column; gap:5px; align-items:flex-start;">
            <span class="badge badge-gold" style="font-family:monospace; font-size:11.5px; font-weight:700; letter-spacing:0.04em;">${code}</span>
            ${channelBadge}
          </div>
        </td>
        <td>
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <span style="font-weight:600; color:var(--text-primary); font-size:13px; line-height:1.2; max-width:130px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escHtml(displayClient)}">${escHtml(displayClient)}</span>
            ${payStatusBadge}
          </div>
          <div style="display:flex; align-items:center; gap:5px; margin-top:4px; flex-wrap:wrap;">
            ${phoneHtml}
            ${originBadge}
          </div>
        </td>
        <td>
          <div style="display:flex; align-items:center; gap:10px;">
            ${thumbHtml}
            <div style="flex:1; min-width:0; line-height:1.35;">
              ${productDetails}
              <div style="margin-top:2px; font-size:11px; color:var(--text-muted);">
                <span style="font-weight:600; color:var(--text-secondary);">Tam / Cor:</span> ${escHtml(tamCorText)}
              </div>
            </div>
          </div>
        </td>
        <td style="color:var(--gold, #c9a84c); font-weight:700; font-size:13px; white-space:nowrap;">
          ${escHtml(o.formattedTotalPaid || o.value || '—')}
          ${(o.formattedInterest && o.formattedInterest !== 'R$ 0,00' && o.formattedInterest !== '0')
            ? `<div style="font-size:10px; color:var(--text-muted); font-weight:400; line-height:1.2; margin-top:2px;">${o.installments ? `${o.installments}x • ` : ''}+ ${escHtml(o.formattedInterest)} juros</div>`
            : ''}
        </td>
        <td>
          <select class="admin-select" style="font-size:11px; font-weight:600; padding:4px 20px 4px 6px; border-radius:6px; width:100%; max-width:110px;" onclick="event.stopPropagation()" onchange="updateOrderStatus('${o.id}', this.value)">
            ${['novo','confirmado','pago','enviado','entregue','cancelado'].map(s =>
              `<option value="${s}" ${o.status === s ? 'selected' : ''}>${s.charAt(0).toUpperCase() + s.slice(1)}</option>`
            ).join('')}
          </select>
        </td>
        <td style="font-size:11.5px; white-space:nowrap;">
          <div style="display:flex; align-items:center; gap:5px;">
            <span style="font-weight:700; color:var(--text-primary); font-size:12px; font-variant-numeric:tabular-nums;">${dt.time}</span>
            ${dt.relative ? `<span class="badge" style="font-size:9.5px; padding:1px 5px; background:rgba(0,0,0,0.06); color:var(--text-muted); border-radius:4px; font-weight:500;">${dt.relative}</span>` : ''}
          </div>
          <div style="font-size:10.5px; color:var(--text-muted); margin-top:2px;">${dt.date}</div>
        </td>
        <td class="order-actions-td">
          <div class="order-actions-cell ${isOrderPaidStrict(o) ? 'has-4-actions' : 'has-2-actions'}">
            <button class="order-btn order-btn-view" onclick="event.stopPropagation(); editOrder('${o.id}')" title="Ver detalhes do pedido">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              <span>Ver</span>
            </button>
            ${isOrderEligibleForShippingLabel(o) ? `
              <button class="order-btn order-btn-label" onclick="event.stopPropagation(); openShippingLabelModal('${escHtml(o.id)}')" title="Gerar Etiqueta da Caixa para Envio">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
                <span>Etiqueta</span>
              </button>
            ` : ''}
            ${isOrderPaidStrict(o) ? (
              String(o.status || '').toLowerCase() === 'enviado' ? `
                <button class="order-btn order-btn-shipped" onclick="event.stopPropagation(); markOrderAsShipped('${escHtml(o.id)}')" title="Pedido ja marcado como Enviado (Clique para alternar)">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
                  <span>Enviado</span>
                </button>
              ` : `
                <button class="order-btn order-btn-send" onclick="event.stopPropagation(); markOrderAsShipped('${escHtml(o.id)}')" title="Marcar pedido como Enviado">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
                  <span>Enviar</span>
                </button>
              `
            ) : ''}
            <button class="order-btn order-btn-delete" onclick="event.stopPropagation(); confirmDeleteOrder('${o.id}')" title="Excluir pedido">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
              <span>Excluir</span>
            </button>
          </div>
        </td>
      </tr>
    `}).join('');
  }

  // ══════════════════════════════════════════
  //  MEIO CAMINHO (ABANDONO DE CHECKOUT & PAGAMENTO PENDENTE)
  // ══════════════════════════════════════════
  let allMeioCaminho = [];
  try {
    const _initialCached = JSON.parse(localStorage.getItem('nte_meio_caminho_cache') || '[]');
    if (Array.isArray(_initialCached) && _initialCached.length > 0) {
      allMeioCaminho = _initialCached;
    }
  } catch (_) {}
  window.allMeioCaminho = allMeioCaminho;

  window.loadMeioCaminho = async function (showToastFlag = false) {
    void loadWhatsAppApiStatus();
    try {
      const token = getAnyAdminToken();
      const url = token ? `/api/abandoned_checkouts.php?token=${encodeURIComponent(token)}` : '/api/abandoned_checkouts.php';
      const headers = await adminApiHeaders();
      const res = await fetch(url, { cache: 'no-store', headers });
      
      if (res.status === 401) {
        console.warn('Meio Caminho: sessão de admin ausente ou não autorizada pelo backend.');
        if (allMeioCaminho.length === 0) {
          try {
            const cached = JSON.parse(localStorage.getItem('nte_meio_caminho_cache') || '[]');
            if (Array.isArray(cached) && cached.length > 0) {
              allMeioCaminho = window.allMeioCaminho = cached;
            }
          } catch (_) {}
        }
      } else {
        const data = await res.json();
        if (Array.isArray(data?.checkouts)) {
          allMeioCaminho = window.allMeioCaminho = data.checkouts;
        }
      }

      // Sincroniza pedidos pagos para marcar como recuperados no Meio Caminho caso existam na lista
      const currentOrders = window.allOrders || allOrders || [];
      currentOrders.forEach(o => {
        if (!o) return;
        const oCode = o.code || ('#NTE-' + String(o.id).slice(-4).toUpperCase());
        const isPaid = isOrderPaidOrConfirmed(o);
        
        // Se o pedido de checkout já foi pago, marca como concluído no Meio Caminho caso exista
        if (isPaid) {
          const match = allMeioCaminho.find(c => (c.orderCode && (c.orderCode === oCode || c.orderCode === o.code)) || (c.id === o.id));
          if (match && !match.recovered) {
            match.recovered = true;
            match.finalizado = true;
            match.status = 'recuperado';
          }
        }
      });

      try { localStorage.setItem('nte_meio_caminho_cache', JSON.stringify(allMeioCaminho)); } catch (_) {}
      updateMeioCaminhoKPIs();
      renderMeioCaminhoTable();
      if (showToastFlag) {
        showToast('check', 'Meio Caminho atualizado', `${allMeioCaminho.length} registros sincronizados`);
      }
    } catch (e) {
      console.warn('Erro ao carregar Meio Caminho:', e);
      try {
        const cached = JSON.parse(localStorage.getItem('nte_meio_caminho_cache') || '[]');
        if (Array.isArray(cached) && cached.length > 0 && allMeioCaminho.length === 0) {
          allMeioCaminho = window.allMeioCaminho = cached;
          updateMeioCaminhoKPIs();
          renderMeioCaminhoTable();
        }
      } catch (_) {}
      if (showToastFlag) {
        showToast('!', 'Erro ao atualizar', e.message);
      }
    }
  };

  window.updateMeioCaminhoKPIs = updateMeioCaminhoKPIs;
  function updateMeioCaminhoKPIs() {
    const list = window.allMeioCaminho || allMeioCaminho || [];
    const pendentes = list.filter(c => !c.recovered && c.status !== 'recuperado' && c.status !== 'cancelado');
    const step1 = pendentes.filter(c => Number(c.step) === 1 && c.status !== 'pagamento_pendente');
    const step2 = pendentes.filter(c => Number(c.step) === 2 && c.status !== 'pagamento_pendente');

    const totalVal = pendentes.reduce((sum, c) => {
      const v = typeof c.total === 'number' ? c.total : parseFloat(String(c.total || 0).replace(/[^\d,.]/g, '').replace(',', '.')) || 0;
      return sum + v;
    }, 0);

    setText('kpi-meio-historico', list.length);
    setText('kpi-meio-total', pendentes.length);
    setText('kpi-meio-step1', step1.length);
    setText('kpi-meio-step2', step2.length);
    setText('kpi-meio-valor', fmt.currency(totalVal));

    // Atualiza badge de notificação no menu lateral
    const badge = document.getElementById('meio-caminho-nav-badge');
    if (badge) {
      if (pendentes.length > 0) {
        badge.textContent = pendentes.length;
        badge.hidden = false;
        badge.removeAttribute('hidden');
        badge.style.display = '';
      } else {
        badge.textContent = '';
        badge.hidden = true;
        badge.setAttribute('hidden', '');
        badge.style.display = 'none';
      }
    }
  }

  function formatExactDateTime(iso, fallbackTime = '', fallbackDate = '') {
    if (!iso && !fallbackTime) return { date: '—', time: '—', full: '—', relative: '' };
    let d = iso ? new Date(iso) : null;
    if (!d || isNaN(d.getTime())) {
      return {
        date: fallbackDate || '—',
        time: fallbackTime || '—',
        full: `${fallbackDate} ${fallbackTime}`.trim() || '—',
        relative: ''
      };
    }

    const date = d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const time = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    const diffMs = Date.now() - d.getTime();
    const diffSec = Math.max(0, Math.floor(diffMs / 1000));
    const diffMin = Math.floor(diffSec / 60);
    const diffHrs = Math.floor(diffMin / 60);
    const diffDays = Math.floor(diffHrs / 24);

    let relative = '';
    if (diffSec < 60) {
      relative = 'agora';
    } else if (diffMin < 60) {
      relative = `há ${diffMin} min`;
    } else if (diffHrs < 24) {
      relative = `há ${diffHrs}h`;
    } else if (diffDays === 1) {
      relative = 'ontem';
    } else {
      relative = `há ${diffDays}d`;
    }

    return { date, time, full: `${date} às ${time}`, relative };
  }

  window.filterMeioCaminho = function () {
    renderMeioCaminhoTable();
  };

  function parseMeioCaminhoCartItems(c) {
    let cartItems = Array.isArray(c?.items) ? c.items : [];
    if (!cartItems.length && typeof c?.items === 'string') {
      try { cartItems = JSON.parse(c.items); } catch (_) {}
    }
    if (!cartItems.length && c?.raw_data && c.raw_data.items) {
      try {
        cartItems = Array.isArray(c.raw_data.items) ? c.raw_data.items : JSON.parse(c.raw_data.items);
      } catch (_) {}
    }
    return Array.isArray(cartItems) ? cartItems : [];
  }

  function buildMeioCaminhoGreeting(c, cartItems) {
    const firstName = c?.name ? c.name.trim().split(' ')[0] : 'Cliente';
    const isRecovered = (c?.status === 'recuperado' || c?.recovered || c?.finalizado);
    const isPendingPayment = (c?.status === 'pagamento_pendente' || (c?.orderCode && !isRecovered));
    const prodSummary = cartItems.length > 0
      ? cartItems.map(it => it.name || it.title || 'item').join(', ')
      : 'seu pedido';

    if (isPendingPayment) {
      return `Olá ${firstName}! Tudo bem? Vi que seu pedido ${c.orderCode ? c.orderCode + ' ' : ''}na NT Eleganz no valor de ${c.total || ''} foi gerado com sucesso e está aguardando a compensação bancária via Pix/Cartão. Posso te enviar uma nova chave Pix Copia e Cola ou ajudar na aprovação imediata?`;
    }
    return `Olá ${firstName}! Tudo bem? Vi que você começou seu pedido da ${prodSummary} na NT Eleganz mas parou antes de concluir. Estou enviando a foto da peça para facilitar. Posso te ajudar com alguma dúvida sobre o tamanho, frete ou formas de pagamento?`;
  }

  window.renderMeioCaminhoTable = renderMeioCaminhoTable;
  function renderMeioCaminhoTable() {
    const tbody = document.getElementById('meio-caminho-tbody');
    if (!tbody) return;

    const list = window.allMeioCaminho || allMeioCaminho || [];
    const filterStatus = document.getElementById('meio-filter-status')?.value || '';
    
    let filtered = [...list];
    if (filterStatus === 'pagamento_pendente') {
      filtered = list.filter(c => (c.status === 'pagamento_pendente' || (c.orderCode && !c.recovered && c.status !== 'recuperado')));
    } else if (filterStatus === 'etapas') {
      filtered = list.filter(c => !c.recovered && c.status !== 'recuperado' && c.status !== 'pagamento_pendente' && (Number(c.step) === 1 || Number(c.step) === 2));
    } else if (filterStatus === 'pendente') {
      filtered = list.filter(c => !c.recovered && c.status !== 'recuperado');
    } else if (filterStatus === 'recuperado') {
      filtered = list.filter(c => c.status === 'recuperado' || c.recovered || c.finalizado);
    } else if (filterStatus === 'contatado') {
      filtered = list.filter(c => c.status === 'contatado');
    }

    // Ordena do mais recente para o mais antigo
    filtered.sort((a, b) => {
      const tA = new Date(a.createdAt || a.updatedAt || 0).getTime();
      const tB = new Date(b.createdAt || b.updatedAt || 0).getTime();
      return tB - tA;
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="9"><div class="empty-state"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg><p>Nenhum cliente no meio caminho</p><small>Clientes que iniciarem preenchimento no checkout aparecerão aqui com hora exata e permanecerão salvos</small></div></td></tr>`;
      return;
    }

    const isApiConnected = !!(window.__nteWppApiStatus && window.__nteWppApiStatus.connected);

    tbody.innerHTML = filtered.map(c => {
      const clientName = escHtml(c.name || 'Cliente sem nome');
      const cleanDigits = cleanPhoneDigitsBR(c.phone);
      const displayPhone = formatPhoneBR(c.phone) || '—';
      const email = escHtml(c.email || '—');
      const cpf = formatCPF(c.cpf);
      const dt = formatExactDateTime(c.createdAt || c.updatedAt, c.exactTime, c.exactDate);
      const stepNum = Number(c.step || 1);
      const isRecovered = (c.status === 'recuperado' || c.recovered || c.finalizado);
      const isContacted = (c.status === 'contatado');
      const isPendingPayment = (c.status === 'pagamento_pendente' || (c.orderCode && !isRecovered));

      // Badge da Etapa / Onde Parou
      let stepBadge = '';
      if (isPendingPayment) {
        stepBadge = `<span class="badge" style="background:rgba(234,179,8,0.14); color:#b45309; border:1px solid rgba(234,179,8,0.35); font-weight:700; font-size:11px; padding:3px 8px; border-radius:6px; display:inline-flex; align-items:center; gap:4px;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg> Pagamento Pendente (Pix/Cartão Gerado)</span>`;
      } else if (stepNum === 1) {
        stepBadge = `<span class="badge" style="background:rgba(107,114,128,0.12); color:#6b7280; border:1px solid rgba(107,114,128,0.25); font-weight:700; font-size:11px; padding:3px 8px; border-radius:6px;">Etapa 1: Identificação</span>`;
      } else if (stepNum === 2) {
        stepBadge = `<span class="badge" style="background:rgba(59,130,246,0.12); color:#2563eb; border:1px solid rgba(59,130,246,0.25); font-weight:700; font-size:11px; padding:3px 8px; border-radius:6px;">Etapa 2: Endereço & Frete</span>`;
      } else {
        stepBadge = `<span class="badge" style="background:rgba(168,85,247,0.12); color:#7c3aed; border:1px solid rgba(168,85,247,0.25); font-weight:700; font-size:11px; padding:3px 8px; border-radius:6px;">Etapa 3: Seleção de Pagamento</span>`;
      }

      // Detalhes dos Produtos
      const cartItems = parseMeioCaminhoCartItems(c);
      const resolvedImgs = resolveWhatsAppProductImages(cartItems);

      let productsHtml = '';
      if (cartItems.length > 0) {
        productsHtml = cartItems.map((it, idx) => {
          const itemImg = it.image || it.imageUrl || (resolvedImgs[idx] && resolvedImgs[idx].url) || '';
          const itemName = it.name || it.title || 'Produto';
          return `
            <div style="display:flex; align-items:center; gap:6px; margin-bottom:4px;">
              ${itemImg ? `<img loading="lazy" decoding="async" src="${escHtml(itemImg)}" style="width:24px; height:24px; border-radius:4px; object-fit:cover; border:1px solid var(--border);" onerror="this.style.display='none'">` : ''}
              <span style="font-size:12px; font-weight:500;">${escHtml(itemName)} (${it.qty || 1}x)</span>
              ${it.size ? `<span style="font-size:10px; color:var(--text-muted); background:var(--bg-hover); padding:1px 4px; border-radius:3px;">Tam: ${escHtml(it.size)}</span>` : ''}
              ${it.color ? `<span style="font-size:10px; color:var(--text-muted); background:var(--bg-hover); padding:1px 4px; border-radius:3px;">Cor: ${escHtml(it.color)}</span>` : ''}
            </div>
          `;
        }).join('');
      } else {
        productsHtml = '<span style="font-size:12px; color:var(--text-muted);">Itens não detalhados</span>';
      }

      // WhatsApp Action Buttons (1-clique Evolution API + Prévia estilo WhatsApp)
      let wppBtn = '';
      if (cleanDigits.length >= 10) {
        const quickLabel = isApiConnected
          ? (resolvedImgs.length > 0 ? 'Enviar API c/ Foto' : 'Enviar via API')
          : 'API Desconectada';

        wppBtn = `
          <div class="wpp-row-actions">
            <button type="button"
              class="wpp-api-quick-btn ${isApiConnected ? 'is-connected' : 'is-disconnected'}"
              data-has-images="${resolvedImgs.length > 0 ? '1' : '0'}"
              onclick="sendMeioCaminhoApiQuick('${escHtml(c.id)}', this)"
              title="${isApiConnected ? 'Enviar mensagem e fotos com 1 clique via Evolution API' : 'WhatsApp API desconectado — clique para conectar QR Code'}">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
              <span>${quickLabel}</span>
            </button>
            <button type="button"
              class="wpp-preview-trigger-btn"
              onclick="openWhatsAppModalForMeioCaminho('${escHtml(c.id)}')"
              title="Visualizar prévia no WhatsApp e editar mensagem antes de enviar">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="#16a34a"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>
              <span>${escHtml(displayPhone)} · Prévia</span>
            </button>
          </div>
        `;
      } else {
        wppBtn = `<span style="font-size:12px; color:var(--text-muted); opacity:0.6;">${escHtml(displayPhone)}</span>`;
      }

      // Status badge (White luxury, sem emojis)
      let statusBadge = '';
      if (isRecovered) {
        statusBadge = `<span class="badge badge-success" style="font-size:11px; font-weight:600; padding:3px 8px; border-radius:6px; display:inline-flex; align-items:center; gap:5px;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> Concluído ${c.orderCode ? `(${escHtml(c.orderCode)})` : ''}</span>`;
      } else if (isContacted) {
        statusBadge = `<span class="badge" style="background:rgba(59,130,246,0.1); color:#2563eb; border:1px solid rgba(59,130,246,0.25); font-size:11px; font-weight:600; padding:3px 8px; border-radius:6px; display:inline-flex; align-items:center; gap:6px;"><span style="width:6px; height:6px; border-radius:50%; background:#2563eb; display:inline-block;"></span> Contatado</span>`;
      } else if (isPendingPayment) {
        statusBadge = `<span class="badge" style="background:rgba(245,158,11,0.12); color:#d97706; border:1px solid rgba(245,158,11,0.25); font-size:11px; font-weight:600; padding:3px 8px; border-radius:6px; display:inline-flex; align-items:center; gap:6px;"><span style="width:6px; height:6px; border-radius:50%; background:#d97706; display:inline-block;"></span> Aguardando Banco</span>`;
      } else {
        statusBadge = `<span class="badge" style="background:rgba(239,68,68,0.1); color:#dc2626; border:1px solid rgba(239,68,68,0.25); font-size:11px; font-weight:600; padding:3px 8px; border-radius:6px; display:inline-flex; align-items:center; gap:6px;"><span style="width:6px; height:6px; border-radius:50%; background:#dc2626; display:inline-block;"></span> Abandono</span>`;
      }

      return `
        <tr>
          <td style="font-size:12px; white-space:nowrap;">
            <div style="display:flex; align-items:center; gap:6px;">
              <span style="font-weight:700; color:var(--text-primary); font-size:13px; font-variant-numeric:tabular-nums;">${dt.time}</span>
              ${dt.relative ? `<span class="badge" style="font-size:10px; padding:1px 6px; background:rgba(0,0,0,0.06); color:var(--text-muted); border-radius:4px; font-weight:500;">${dt.relative}</span>` : ''}
            </div>
            <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">${dt.date}</div>
          </td>
          <td>
            <div style="font-weight:600; color:var(--text-primary); font-size:13px;">${clientName}</div>
          </td>
          <td>${wppBtn}</td>
          <td style="font-size:12px;">
            <div>${email}</div>
            <small style="color:var(--text-muted); font-size:10px;">CPF: ${escHtml(cpf)}</small>
          </td>
          <td>${stepBadge}</td>
          <td>${productsHtml}</td>
          <td style="color:var(--gold,#c9a84c); font-weight:700; font-size:13px;">${escHtml(c.total || '—')}</td>
          <td>${statusBadge}</td>
          <td>
            <div style="display:flex; gap:6px; align-items:center;">
              ${!isRecovered ? `
                <button class="btn btn-secondary btn-sm" onclick="markMeioCaminhoRecovered('${escHtml(c.id)}')" title="Marcar como Venda Concluída / Recuperada" style="padding:4px 8px; font-size:11px; white-space:nowrap;">
                  ✓ Concluído
                </button>
              ` : ''}
              <button class="btn btn-danger btn-sm" onclick="deleteMeioCaminho('${escHtml(c.id)}')" title="Excluir do Histórico" style="padding:4px 8px; font-size:11px;">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  window.markMeioCaminhoContacted = async function (id) {
    try {
      const token = getAnyAdminToken();
      const url = token ? `/api/abandoned_checkouts.php?id=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}` : `/api/abandoned_checkouts.php?id=${encodeURIComponent(id)}`;
      const res = await fetch(url, {
        method: 'PUT',
        headers: await adminApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ status: 'contatado' })
      });
      if (!res.ok) return;
      const it = allMeioCaminho.find(x => x.id === id);
      if (it && it.status !== 'recuperado') it.status = 'contatado';
      try { localStorage.setItem('nte_meio_caminho_cache', JSON.stringify(allMeioCaminho)); } catch (_) {}
      renderMeioCaminhoTable();
    } catch (_) {}
  };

  window.markMeioCaminhoRecovered = async function (id) {
    try {
      const token = getAnyAdminToken();
      const url = token ? `/api/abandoned_checkouts.php?id=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}` : `/api/abandoned_checkouts.php?id=${encodeURIComponent(id)}`;
      const res = await fetch(url, {
        method: 'PUT',
        headers: await adminApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ status: 'recuperado', recovered: true })
      });
      if (!res.ok) throw new Error('Sessão expirada ou sem permissão. Faça login novamente.');
      const it = allMeioCaminho.find(x => x.id === id);
      if (it) {
        it.status = 'recuperado';
        it.recovered = true;
      }
      try { localStorage.setItem('nte_meio_caminho_cache', JSON.stringify(allMeioCaminho)); } catch (_) {}
      updateMeioCaminhoKPIs();
      renderMeioCaminhoTable();
      showToast('check', 'Venda Recuperada!', 'Registro atualizado com sucesso.');
    } catch (e) {
      showToast('!', 'Erro ao atualizar', e.message);
    }
  };

  window.deleteMeioCaminho = function (id) {
    showConfirm('Deseja realmente remover este registro de Meio Caminho?', async () => {
      const prevMeioCaminho = [...allMeioCaminho];
      // Atualizacao otimista imediata na interface (0ms) — remove apenas a linha sem reconstruir a tabela inteira
      allMeioCaminho = allMeioCaminho.filter(x => String(x.id) !== String(id));
      try { localStorage.setItem('nte_meio_caminho_cache', JSON.stringify(allMeioCaminho)); } catch (_) {}
      const btnEl = document.querySelector(`#meio-caminho-tbody button[onclick*="deleteMeioCaminho('${CSS.escape(String(id))}')"]`);
      const rowEl = btnEl ? btnEl.closest('tr') : null;
      if (rowEl && allMeioCaminho.length > 0) {
        rowEl.remove();
        updateMeioCaminhoKPIs();
      } else {
        updateMeioCaminhoKPIs();
        renderMeioCaminhoTable();
      }
      showToast('check', 'Removido', 'Registro excluído do Meio Caminho.');

      try {
        const token = getAnyAdminToken();
        const url = token ? `/api/abandoned_checkouts.php?id=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}` : `/api/abandoned_checkouts.php?id=${encodeURIComponent(id)}`;
        const res = await fetch(url, {
          method: 'DELETE',
          headers: await adminApiHeaders()
        });
        if (!res.ok) throw new Error('Sessão expirada ou sem permissão. Faça login novamente.');
      } catch (e) {
        console.error('Falha ao excluir Meio Caminho:', e);
        allMeioCaminho = prevMeioCaminho;
        try { localStorage.setItem('nte_meio_caminho_cache', JSON.stringify(allMeioCaminho)); } catch (_) {}
        updateMeioCaminhoKPIs();
        renderMeioCaminhoTable();
        showToast('!', 'Erro ao excluir', e.message);
      }
    });
  };

  window.updateOrderStatus = async function (id, status) {
    const updatedFields = { status };
    if (status === 'pago' || status === 'confirmado') {
      updatedFields.paymentStatus = 'approved';
    }
    if (status === 'enviado') {
      updatedFields.shippedAt = new Date().toISOString();
      const current = allOrders.find(o => String(o.id) === String(id));
      if (current && isOrderPaidOrConfirmed(current)) {
        updatedFields.paymentStatus = current.paymentStatus || 'approved';
      }
    }
    await window.ntDB.orders.update(id, updatedFields);
    const o = allOrders.find(o => String(o.id) === String(id));
    if (o) {
      o.status = status;
      if (updatedFields.paymentStatus) o.paymentStatus = updatedFields.paymentStatus;
      if (updatedFields.shippedAt) o.shippedAt = updatedFields.shippedAt;
      
      if (status === 'pago' || status === 'confirmado') {
        const mc = allMeioCaminho.find(c => c.orderCode === o.code || c.id === o.id);
        if (mc) {
          mc.status = 'recuperado';
          mc.recovered = true;
          mc.finalizado = true;
          try { localStorage.setItem('nte_meio_caminho_cache', JSON.stringify(allMeioCaminho)); } catch (_) {}
          updateMeioCaminhoKPIs();
          renderMeioCaminhoTable();
        }
      }
    }
    renderOrdersTable();
    showToast('check', 'Status atualizado', status.toUpperCase());
  };

  window.markOrderAsShipped = async function (id) {
    if (!id) return;
    const o = allOrders.find(ord => String(ord.id) === String(id) || String(ord.code) === String(id));
    if (!o) {
      alert('Pedido não encontrado.');
      return;
    }
    if (!isOrderPaidStrict(o)) {
      alert(`Atenção: Apenas pedidos com pagamento aprovado podem ser marcados como enviados.\n\nEste pedido está com status "${o.status || 'pendente'}". Confirme o pagamento antes de realizar o envio.`);
      return;
    }
    const code = o.code || ('#NTE-' + String(o.id).slice(-4).toUpperCase());
    const currentStatus = String(o.status || '').toLowerCase();

    if (currentStatus === 'enviado') {
      const confirmRevert = confirm(`O pedido ${code} já está marcado como ENVIADO.\n\nDeseja alterar o status dele de volta para Pago / Confirmado?`);
      if (confirmRevert) {
        await updateOrderStatus(o.id, 'pago');
        showToast('check', 'Status Atualizado', `O pedido ${code} voltou para Pago.`);
        const modal = document.getElementById('order-modal');
        if (modal && modal.classList.contains('active')) {
          openOrderModal(o.id);
        }
      }
      return;
    }

    const confirmSend = confirm(`Deseja marcar o pedido ${code} como ENVIADO?\n\nO cliente verá o status "Enviado / A Caminho" na tela de acompanhamento e terá o botão para solicitar o código/link de rastreio no WhatsApp.`);
    if (!confirmSend) return;

    try {
      await updateOrderStatus(o.id, 'enviado');
      showToast('check', 'Pedido Enviado!', `O pedido ${code} foi marcado como ENVIADO.`);
      const modal = document.getElementById('order-modal');
      if (modal && modal.classList.contains('active')) {
        openOrderModal(o.id);
      }
    } catch (e) {
      console.error('Erro ao marcar pedido como enviado:', e);
      alert('Erro ao marcar pedido como enviado: ' + (e.message || 'Falha na comunicação'));
    }
  };

  // ── Order Modal (Detalhes Completos com White Luxury) ──
  window.openOrderModal = function (orderId = null) {
    const modal = document.getElementById('order-modal');
    const title = document.getElementById('order-modal-title');
    const body = document.getElementById('order-modal-body');
    const footer = document.getElementById('order-modal-footer');
    if (!modal || !body) return;

    let orderData = null;
    if (orderId !== null && orderId !== undefined && orderId !== '') {
      const found = allOrders.find(o => String(o.id) === String(orderId) || String(o.code) === String(orderId));
      if (found) orderData = found;
    }

    if (!orderData) {
      // ── MODO CRIAÇÃO MANUAL DE PEDIDO (+ Registrar Pedido) ──
      if (title) title.textContent = 'Registrar Pedido';
      if (footer) {
        footer.innerHTML = `
          <button type="button" class="btn btn-secondary" onclick="closeOrderModal()">Cancelar</button>
          <button type="button" class="btn btn-primary" onclick="saveOrder()">Registrar Pedido</button>
        `;
      }

      const productsHtml = allProducts.filter(p => p.active !== false).map(p =>
        `<option value="${p.id}" data-brand="${escHtml(p.brand)}" data-name="${escHtml(p.name)}" data-price="${escHtml(p.price)}" data-image="${escHtml(p.image || (p.images && p.images[0]) || '')}">${escHtml(p.brand)} — ${escHtml(p.name)}</option>`
      ).join('');

      body.innerHTML = `
        <input type="hidden" id="order-edit-id" value="">
        <div class="form-grid">
          <div class="form-group form-col-full">
            <label>Nome do Cliente *</label>
            <input type="text" class="form-control" id="o-client" placeholder="Ex: João da Silva" required>
          </div>
          <div class="form-group">
            <label>WhatsApp / Telefone</label>
            <input type="text" class="form-control" id="o-phone" placeholder="(11) 99999-9999" oninput="this.value = formatPhoneBR(this.value)">
          </div>
          <div class="form-group">
            <label>E-mail</label>
            <input type="email" class="form-control" id="o-email" placeholder="cliente@email.com">
          </div>
          <div class="form-group form-col-full">
            <label>Produto *</label>
            <select class="form-control" id="o-product">${productsHtml}</select>
          </div>
          <div class="form-group">
            <label>Tamanho</label>
            <input type="text" class="form-control" id="o-size" placeholder="Ex: M">
          </div>
          <div class="form-group">
            <label>Cor</label>
            <input type="text" class="form-control" id="o-color" placeholder="Ex: Preto">
          </div>
          <div class="form-group">
            <label>Valor (R$) *</label>
            <input type="text" class="form-control" id="o-value" placeholder="649,00" required>
          </div>
          <div class="form-group">
            <label>Status</label>
            <select class="form-control" id="o-status">
              <option value="novo">Novo</option>
              <option value="pago" selected>Pago</option>
              <option value="confirmado">Confirmado</option>
              <option value="em_separacao">Em Separação</option>
              <option value="enviado">Enviado</option>
              <option value="entregue">Entregue</option>
              <option value="cancelado">Cancelado</option>
            </select>
          </div>
          <div class="form-group form-col-full">
            <label>Observações</label>
            <textarea class="form-control" id="o-notes" placeholder="Notas sobre o pedido..."></textarea>
          </div>
        </div>
      `;

      const sel = document.getElementById('o-product');
      if (sel) {
        sel.onchange = () => {
          const opt = sel.selectedOptions[0];
          if (opt && opt.dataset.price) {
            document.getElementById('o-value').value = opt.dataset.price.replace('R$ ', '');
          }
        };
        if (sel.options.length > 0) sel.onchange();
      }

      modal.classList.add('open');
      modal.classList.add('active');
      return;
    }

    // ── MODO VISUALIZAÇÃO DETALHADA E COMPLETA DO PEDIDO ──
    const code = orderData.code || ('#NTE-' + String(orderData.id).slice(-4).toUpperCase());
    const isPaid = isOrderPaidOrConfirmed(orderData);
    const canGenerateLabel = isOrderEligibleForShippingLabel(orderData);
    if (title) title.textContent = `Detalhes do Pedido ${code}`;
    if (footer) {
      footer.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; width:100%; gap:10px; flex-wrap:wrap;">
          <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
            ${canGenerateLabel ? `
              <button type="button" class="btn btn-primary" onclick="openShippingLabelModal('${escHtml(orderData.id)}')" style="display:inline-flex; align-items:center; gap:6px; font-weight:700; background:#0f172a; color:#fff;">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
                <span>Gerar Etiqueta da Caixa</span>
              </button>
            ` : ''}
            ${isPaid && !['refunded','reembolsado','estornado','cancelado','cancelled'].includes(String(orderData.status || '').toLowerCase()) ? (
              String(orderData.status || '').toLowerCase() === 'enviado' ? `
                <button type="button" class="btn btn-sm" onclick="markOrderAsShipped('${escHtml(orderData.id)}')" style="display:inline-flex; align-items:center; gap:6px; font-weight:700; background:rgba(124, 58, 237, 0.15); color:#7c3aed; border:1px solid rgba(124, 58, 237, 0.35); padding:8px 14px; border-radius:6px; cursor:pointer;" title="Pedido marcado como Enviado (Clique para alternar)">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
                  <span>Pedido Enviado</span>
                </button>
              ` : `
                <button type="button" class="btn btn-sm" onclick="markOrderAsShipped('${escHtml(orderData.id)}')" style="display:inline-flex; align-items:center; gap:6px; font-weight:700; background:#1b793f; color:#ffffff; border:1px solid #156232; padding:8px 14px; border-radius:6px; cursor:pointer;" title="Marcar este pedido como Enviado">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M5 12h14M12 5l7 7-7 7"/></svg>
                  <span>Marcar como Enviado</span>
                </button>
              `
            ) : ''}
          </div>
          <div style="display:flex; gap:8px;">
            <button type="button" class="btn btn-secondary" onclick="closeOrderModal()">Fechar</button>
            <button type="button" class="btn btn-primary" onclick="saveOrder()">Salvar Alterações</button>
          </div>
        </div>
      `;
    }

    const dtModal = formatExactDateTime(orderData.createdAt || orderData.created_at || (orderData.raw_data && orderData.raw_data.createdAt));
    const isWpp = (orderData.channel === 'whatsapp') || (orderData.paymentMethod === 'whatsapp') || (orderData.source === 'whatsapp') || (typeof orderData.notes === 'string' && orderData.notes.includes('WhatsApp'));
    
    // Dados do Cliente
    const customer = orderData.customer || (orderData.raw_data && orderData.raw_data.customer) || {};
    const clientName = (orderData.client && orderData.client !== 'Cliente do site' && orderData.client !== 'Cliente')
      ? orderData.client
      : (orderData.clientName || customer.name || (orderData.raw_data && orderData.raw_data.client) || 'Cliente não identificado');
    const rawPhone = orderData.phone || customer.phone || (orderData.raw_data && orderData.raw_data.phone) || '';
    const formattedPhone = formatPhoneBR(rawPhone) || 'Não informado';
    const cleanPhone = cleanPhoneDigitsBR(rawPhone);
    const clientEmail = orderData.email || customer.email || (orderData.raw_data && orderData.raw_data.email) || 'Não informado';
    const clientCpf = formatCPF(customer.cpf || orderData.cpf || (orderData.raw_data && orderData.raw_data.cpf) || '');
    const hasLgpd = Boolean(orderData.lgpdConsent || (orderData.raw_data && orderData.raw_data.lgpdConsent));

    // Endereço de Entrega
    const addr = customer.address || orderData.address || (orderData.raw_data && (orderData.raw_data.address || (orderData.raw_data.customer && orderData.raw_data.customer.address))) || {};
    const addrCep = formatCEP(addr.cep || '');
    const addrStreet = addr.street || addr.logradouro || addr.rua || '';
    const addrNumber = addr.number || addr.numero || '';
    const addrComp = addr.complement || addr.complemento || '';
    const addrNeigh = addr.neighborhood || addr.bairro || '';
    const addrCity = addr.city || addr.cidade || '';
    const addrState = addr.state || addr.estado || addr.uf || '';
    const hasFullAddr = Boolean(addrStreet || addrCep !== '—');

    // Frete
    const shipping = orderData.shipping || (orderData.raw_data && orderData.raw_data.shipping) || {};
    const shipName = shipping.name || shipping.title || (isWpp ? 'A combinar via WhatsApp' : 'Frete Padrão');
    const shipDeadline = shipping.deadline || shipping.prazo || '';
    const shipPriceNum = (typeof shipping.effectivePrice === 'number') ? shipping.effectivePrice : ((typeof shipping.price === 'number') ? shipping.price : parseFloat(String(shipping.price || 0).replace(/[^\d,.]/g, '').replace(',', '.')) || 0);

    // Itens Selecionados
    let itemsList = [];
    if (Array.isArray(orderData.items) && orderData.items.length > 0) {
      itemsList = orderData.items;
    } else if (typeof orderData.items === 'string') {
      try { itemsList = JSON.parse(orderData.items); } catch (_) {}
    }
    if ((!itemsList || !itemsList.length) && orderData.raw_data && orderData.raw_data.items) {
      try {
        itemsList = Array.isArray(orderData.raw_data.items) ? orderData.raw_data.items : JSON.parse(orderData.raw_data.items);
      } catch (_) {}
    }
    if (!Array.isArray(itemsList)) itemsList = [];

    if (itemsList.length === 0 && (orderData.productName || orderData.productBrand)) {
      itemsList = [{
        name: orderData.productName || 'Produto',
        brand: orderData.productBrand || '',
        size: orderData.size || '',
        color: orderData.color || '',
        qty: orderData.quantity || 1,
        price: orderData.value || '0,00',
        image: getOrderThumbnail(orderData)
      }];
    }

    // Pagamento
    const payMethodRaw = String(orderData.paymentMethod || (orderData.raw_data && orderData.raw_data.paymentMethod) || (isWpp ? 'whatsapp' : 'pix')).toLowerCase();
    const payDetailRaw = String(orderData.paymentMethodDetail || (orderData.raw_data && orderData.raw_data.paymentMethodDetail) || '').toLowerCase();
    // Reconhece cartão também em pedidos antigos, que ficavam como "mercadopago_visa".
    const cardTokens = ['card', 'cartao', 'credit', 'debit', 'visa', 'master', 'elo', 'amex', 'hipercard'];
    const isCardPay = cardTokens.some((t) => payMethodRaw.includes(t) || payDetailRaw.includes(t));
    let payMethodName = 'Pix Instantâneo';
    if (isCardPay) {
      const inst = parseInt(orderData.installments || (orderData.raw_data && orderData.raw_data.installments) || 1, 10) || 1;
      payMethodName = inst > 1 ? `Cartão de Crédito ${inst}x` : 'Cartão de Crédito à vista';
    }
    else if (payMethodRaw.includes('apple')) payMethodName = 'Apple Pay';
    else if (isWpp || payMethodRaw.includes('whatsapp')) payMethodName = 'WhatsApp Comercial';

    const gwInfo = getGatewayStatusInfo(orderData);
    const mpPaymentId = orderData.mercadoPagoPaymentId || orderData.paymentId || (orderData.raw_data && orderData.raw_data.mercadoPagoPaymentId) || '';

    // Origem & UTMs
    const trk = orderData.tracking || (orderData.raw_data && orderData.raw_data.tracking) || null;
    const utmSource = trk?.utm_source || (trk?.fbclid ? 'Meta / Instagram (fbclid)' : (trk?.gclid ? 'Google Ads (gclid)' : (trk?.ttclid ? 'TikTok Ads' : 'Direto / Orgânico')));
    const utmCampaign = trk?.utm_campaign || '—';
    const utmMedium = trk?.utm_medium || '—';
    const utmContent = trk?.utm_content || '—';
    const utmTerm = trk?.utm_term || '—';
    const clickId = trk?.fbclid ? `fbclid: ${trk.fbclid.slice(0, 18)}...` : (trk?.gclid ? `gclid: ${trk.gclid.slice(0, 18)}...` : (trk?.ttclid ? `ttclid: ${trk.ttclid.slice(0, 18)}...` : ''));

    // Resumo Financeiro Detalhado
    const itemsSubtotalNum = itemsList.reduce((acc, it) => acc + (fmt.parsePrice(it.price) * (it.qty || 1)), 0);
    const modalSubtotal = orderData.subtotal || orderData.breakdown?.subtotal || fmt.currency(itemsSubtotalNum);
    const modalShipping = orderData.shippingCost || orderData.breakdown?.shipping || (shipPriceNum > 0 ? fmt.currency(shipPriceNum) : 'Grátis');

    let modalInterest = orderData.formattedInterest || orderData.breakdown?.interest || null;
    let interestNum = orderData.interestAmount || orderData.breakdown?.interestNum || 0;
    if (!modalInterest && interestNum > 0) {
      modalInterest = fmt.currency(interestNum);
    }
    if (modalInterest === 'R$ 0,00' || modalInterest === '0') {
      modalInterest = null;
    }

    const instCount = parseInt(orderData.installments || orderData.breakdown?.installments || 1, 10) || 1;
    const instAmtStr = orderData.formattedInstallment || orderData.breakdown?.installmentAmount || '';
    const modalTotal = orderData.formattedTotalPaid || orderData.breakdown?.total || orderData.value || 'R$ 0,00';

    let modalInstallmentDetail = '';
    if (isCardPay && instCount > 1) {
      modalInstallmentDetail = `Em ${instCount}x${instAmtStr ? ` de ${instAmtStr}` : ''} no cartão`;
    }

    body.innerHTML = `
      <input type="hidden" id="order-edit-id" value="${escHtml(orderData.id)}">
      
      <!-- Topo: Código, Data, Canal e Status de Pagamento -->
      <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; padding:14px 18px; border-radius:12px; background:var(--bg-hover, #f8f8f8); border:1px solid var(--border); margin-bottom:18px;">
        <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
          <span class="badge badge-gold" style="font-family:monospace; font-size:14px; font-weight:800; padding:4px 10px;">${escHtml(code)}</span>
          <span style="font-size:12px; color:var(--text-primary); font-weight:600; display:inline-flex; align-items:center; gap:5px;">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
            ${dtModal.full} ${dtModal.relative ? `<span style="color:var(--text-muted); font-weight:400;">(${dtModal.relative})</span>` : ''}
          </span>
          ${isWpp
            ? '<span class="badge" style="background:rgba(37,211,102,0.15); color:#22c55e; border:1px solid rgba(37,211,102,0.35); font-weight:700; font-size:11px; padding:3px 8px; border-radius:6px;">Canal: WhatsApp</span>'
            : '<span class="badge" style="background:rgba(59,130,246,0.12); color:#60a5fa; border:1px solid rgba(59,130,246,0.3); font-weight:700; font-size:11px; padding:3px 8px; border-radius:6px;">Canal: Checkout (Site)</span>'}
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          <span class="badge" style="font-size:11px; font-weight:700; padding:4px 10px; border-radius:6px; display:inline-flex; align-items:center; gap:5px; color:${gwInfo.color}; background:${gwInfo.color}15; border:1px solid ${gwInfo.color}35;">
            ${escHtml(gwInfo.label)}
          </span>
          ${canGenerateLabel ? `
            <button type="button" class="btn btn-primary btn-sm" onclick="openShippingLabelModal('${escHtml(orderData.id)}')" style="font-size:11px; font-weight:700; padding:4px 10px; display:inline-flex; align-items:center; gap:5px; background:#0f172a; color:#fff; border:none;" title="Gerar etiqueta para colar na caixa">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
              <span>Gerar Etiqueta</span>
            </button>
          ` : ''}
          <a href="/order/${encodeURIComponent(code.replace('#',''))}" target="_blank" class="btn btn-secondary btn-sm" style="font-size:11px; padding:4px 10px; display:inline-flex; align-items:center; gap:4px; text-decoration:none;">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
            Ver no Site
          </a>
        </div>
      </div>

      <!-- Grid com 2 Colunas: Coluna 1 (Cliente & Endereço) e Coluna 2 (Pagamento & UTMs) -->
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:16px; margin-bottom:18px;">
        
        <!-- CARD 1: Dados do Cliente -->
        <div style="background:var(--bg-card, #fff); border:1px solid var(--border); border-radius:12px; padding:18px;">
          <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:14px; border-bottom:1px solid var(--border); padding-bottom:8px;">
            <div style="font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:var(--text-muted); display:flex; align-items:center; gap:6px;">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
              Dados do Cliente
            </div>
            ${hasLgpd ? '<span class="badge" style="background:rgba(37,211,102,0.12); color:#16a34a; font-size:10px; font-weight:600; padding:2px 6px; border-radius:4px;">LGPD Aceito</span>' : ''}
          </div>
          <div style="display:grid; gap:10px; font-size:13px;">
            <div>
              <span style="font-size:11px; text-transform:uppercase; color:var(--text-muted); display:block; margin-bottom:2px;">Nome Completo:</span>
              <strong style="color:var(--text-primary); font-size:14px;">${escHtml(clientName)}</strong>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
              <div>
                <span style="font-size:11px; text-transform:uppercase; color:var(--text-muted); display:block; margin-bottom:2px;">CPF:</span>
                <span style="color:var(--text-primary); font-weight:600; font-family:monospace;">${escHtml(clientCpf)}</span>
              </div>
              <div>
                <span style="font-size:11px; text-transform:uppercase; color:var(--text-muted); display:block; margin-bottom:2px;">WhatsApp / Tel:</span>
                <span style="color:var(--text-primary); font-weight:600;">${escHtml(formattedPhone)}</span>
              </div>
            </div>
            <div>
              <span style="font-size:11px; text-transform:uppercase; color:var(--text-muted); display:block; margin-bottom:2px;">E-mail:</span>
              <span style="color:var(--text-secondary); word-break:break-all;">${escHtml(clientEmail)}</span>
            </div>
            ${cleanPhone.length >= 8 ? `
              <div style="margin-top:6px; padding-top:10px; border-top:1px dashed var(--border);">
                <button type="button" class="btn btn-sm" onclick="openWhatsAppModalForOrder('${escHtml(orderData.id)}')" style="background:rgba(37,211,102,0.15); color:#168a3f; border:1px solid rgba(37,211,102,0.35); font-weight:700; width:100%; justify-content:center; padding:8px; border-radius:8px; display:inline-flex; align-items:center; gap:6px;">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>
                  <span>Chamar no WhatsApp (Modelos Prontos)</span>
                </button>
              </div>
            ` : ''}
          </div>
        </div>

        <!-- CARD 2: Endereço de Entrega & Frete -->
        <div style="background:var(--bg-card, #fff); border:1px solid var(--border); border-radius:12px; padding:18px;">
          <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:14px; border-bottom:1px solid var(--border); padding-bottom:8px;">
            <div style="font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:var(--text-muted); display:flex; align-items:center; gap:6px;">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
              Entrega & Endereço
            </div>
            <span class="badge" style="background:rgba(201,168,76,0.12); color:#c9a84c; font-weight:700; font-size:11px; padding:2px 8px; border-radius:4px;">${escHtml(shipName)}</span>
          </div>
          ${hasFullAddr ? `
            <div style="display:grid; gap:8px; font-size:13px;">
              <div>
                <span style="font-size:11px; text-transform:uppercase; color:var(--text-muted); display:block;">Logradouro & Número:</span>
                <strong style="color:var(--text-primary); font-size:13.5px;">${escHtml(addrStreet)}${addrNumber ? `, nº ${escHtml(addrNumber)}` : ''}</strong>
              </div>
              <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
                <div>
                  <span style="font-size:11px; text-transform:uppercase; color:var(--text-muted); display:block;">Complemento:</span>
                  <span style="color:var(--text-secondary);">${escHtml(addrComp || 'Sem complemento')}</span>
                </div>
                <div>
                  <span style="font-size:11px; text-transform:uppercase; color:var(--text-muted); display:block;">Bairro:</span>
                  <span style="color:var(--text-primary); font-weight:500;">${escHtml(addrNeigh || '—')}</span>
                </div>
              </div>
              <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
                <div>
                  <span style="font-size:11px; text-transform:uppercase; color:var(--text-muted); display:block;">Cidade / UF:</span>
                  <span style="color:var(--text-primary); font-weight:600;">${escHtml(addrCity)}${addrState ? ' / ' + escHtml(addrState) : ''}</span>
                </div>
                <div>
                  <span style="font-size:11px; text-transform:uppercase; color:var(--text-muted); display:block;">CEP:</span>
                  <span style="font-family:monospace; color:var(--text-primary); font-weight:700;">${escHtml(addrCep)}</span>
                </div>
              </div>
              <div style="margin-top:6px; padding-top:8px; border-top:1px dashed var(--border); display:flex; justify-content:space-between; align-items:center;">
                <span style="font-size:12px; color:var(--text-secondary);">${shipDeadline ? `Prazo estimado: <strong>${escHtml(shipDeadline)}</strong>` : 'Envio com rastreamento'}</span>
                <span style="font-size:12px; font-weight:700; color:var(--text-primary);">${shipPriceNum > 0 ? fmt.currency(shipPriceNum) : 'Frete Grátis'}</span>
              </div>
            </div>
          ` : `
            <div style="color:var(--text-muted); font-size:12px; padding:12px 0;">
              ${isWpp ? 'Endereço a ser acordado diretamente com o cliente via WhatsApp.' : 'Endereço não preenchido ou pendente de finalização.'}
            </div>
          `}
        </div>

      </div>

      <!-- CARD 3: Produtos Selecionados no Checkout -->
      <div style="background:var(--bg-card, #fff); border:1px solid var(--border); border-radius:12px; padding:18px; margin-bottom:18px;">
        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:14px; border-bottom:1px solid var(--border); padding-bottom:8px;">
          <div style="font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:var(--text-muted); display:flex; align-items:center; gap:6px;">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>
            Produtos Selecionados (${itemsList.length})
          </div>
        </div>
        <div style="display:grid; gap:12px;">
          ${itemsList.map((it, idx) => {
            const itemImg = it.image || it.imageUrl || getOrderThumbnail(orderData);
            return `
              <div style="display:flex; align-items:center; gap:14px; padding:10px 0; border-bottom:${idx < itemsList.length - 1 ? '1px solid var(--border)' : 'none'};">
                ${itemImg
                  ? `<img loading="lazy" decoding="async" src="${escHtml(itemImg)}" alt="" style="width:52px; height:52px; border-radius:8px; object-fit:cover; border:1px solid var(--border); background:#f4f4f5; cursor:pointer;" onclick="window.open('${escHtml(itemImg)}', '_blank')" title="Clique para ampliar">`
                  : `<div style="width:52px; height:52px; border-radius:8px; background:var(--bg-surface); border:1px solid var(--border); display:flex; align-items:center; justify-content:center; color:var(--text-muted);"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg></div>`}
                <div style="flex:1; min-width:0;">
                  ${it.brand ? `<span style="color:var(--gold,#c9a84c); font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em;">${escHtml(it.brand)}</span><br>` : ''}
                  <strong style="font-size:13.5px; color:var(--text-primary);">${escHtml(it.name || 'Produto')}</strong>
                  <div style="display:flex; align-items:center; gap:8px; margin-top:3px; flex-wrap:wrap;">
                    ${it.size ? `<span class="badge" style="font-size:10.5px; padding:2px 6px; background:var(--bg-hover); color:var(--text-primary); border:1px solid var(--border);">Tam: <strong>${escHtml(it.size)}</strong></span>` : ''}
                    ${it.color ? `<span class="badge" style="font-size:10.5px; padding:2px 6px; background:var(--bg-hover); color:var(--text-primary); border:1px solid var(--border);">Cor: <strong>${escHtml(it.color)}</strong></span>` : ''}
                    <span style="font-size:11.5px; color:var(--text-muted);">Qtd: <strong>${escHtml(String(it.qty || 1))}x</strong></span>
                  </div>
                </div>
                <div style="text-align:right;">
                  <span style="font-size:11px; color:var(--text-muted); display:block;">Valor</span>
                  <strong style="color:var(--text-primary); font-size:14px;">${escHtml(it.price || '')}</strong>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <!-- CARD 4: Resumo Financeiro & Detalhes de Pagamento -->
      <div style="background:var(--bg-hover, #f8f8f8); border:1px solid var(--border); border-radius:12px; padding:18px; margin-bottom:18px;">
        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:14px; border-bottom:1px solid var(--border); padding-bottom:8px;">
          <div style="font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:var(--text-muted); display:flex; align-items:center; gap:6px;">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>
            Resumo Financeiro & Pagamento
          </div>
          <span class="badge" style="background:rgba(201,168,76,0.15); color:var(--gold,#c9a84c); font-weight:700; font-size:11px; padding:2px 8px; border-radius:4px;">${escHtml(payMethodName)}</span>
        </div>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:14px; font-size:13px; margin-bottom:12px;">
          <div>
            <span style="color:var(--text-muted); font-size:11px; text-transform:uppercase; display:block;">Método de Pagamento:</span>
            <strong style="color:var(--text-primary);">${escHtml(payMethodName)}</strong>
          </div>
          <div>
            <span style="color:var(--text-muted); font-size:11px; text-transform:uppercase; display:block;">Status no Gateway:</span>
            <span style="color:${gwInfo.color}; font-weight:700; font-size:13px; display:inline-block;">${escHtml(gwInfo.label)}</span>
            <div style="font-size:11px; color:var(--text-muted); margin-top:2px; line-height:1.35;">${escHtml(gwInfo.meaning)}</div>
          </div>
          ${mpPaymentId ? `
            <div>
              <span style="color:var(--text-muted); font-size:11px; text-transform:uppercase; display:block;">ID Mercado Pago:</span>
              <span style="font-family:monospace; font-size:12px; color:var(--text-primary); font-weight:600;">${escHtml(mpPaymentId)}</span>
            </div>
          ` : ''}
          <div>
            <span style="color:var(--text-muted); font-size:11px; text-transform:uppercase; display:block;">Valor Total Pago:</span>
            <strong style="color:var(--gold,#c9a84c); font-size:18px;">${escHtml(modalTotal)}</strong>
          </div>
        </div>

        <!-- Detalhamento Financeiro: Produtos + Frete + Juros = Total -->
        <div style="background:#fff; border:1px solid var(--border); border-radius:10px; padding:12px 16px; margin-top:12px;">
          <div style="font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:var(--text-muted); margin-bottom:8px;">
            Detalhamento da Cobrança
          </div>
          <div style="display:flex; justify-content:space-between; align-items:center; padding:5px 0; font-size:13px; color:var(--text-secondary);">
            <span>Subtotal dos Produtos:</span>
            <strong style="color:var(--text-primary); font-weight:600;">${escHtml(modalSubtotal)}</strong>
          </div>
          <div style="display:flex; justify-content:space-between; align-items:center; padding:5px 0; font-size:13px; color:var(--text-secondary);">
            <span>Frete (${escHtml(shipName)}):</span>
            <strong style="color:var(--text-primary); font-weight:600;">${escHtml(modalShipping)}</strong>
          </div>
          ${modalInterest ? `
            <div style="display:flex; justify-content:space-between; align-items:center; padding:5px 0; font-size:13px; color:#b45309;">
              <span>Juros de Parcelamento (${instCount}x no cartão):</span>
              <strong style="font-weight:700;">+ ${escHtml(modalInterest)}</strong>
            </div>
          ` : ''}
          <div style="display:flex; justify-content:space-between; align-items:center; padding:10px 0 2px 0; margin-top:6px; border-top:1px dashed var(--border); font-size:14px;">
            <span style="font-weight:700; color:var(--text-primary);">Total Pago pelo Cliente:</span>
            <strong style="font-size:17px; color:var(--gold, #c9a84c); font-weight:800;">${escHtml(modalTotal)}</strong>
          </div>
          ${modalInstallmentDetail ? `
            <div style="text-align:right; font-size:11.5px; color:var(--text-muted); margin-top:2px;">
              ${escHtml(modalInstallmentDetail)}
            </div>
          ` : ''}
        </div>

        ${orderData.pixQrCode ? `
          <div style="background:#fff; border:1px solid var(--border); border-radius:8px; padding:10px 14px; display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; margin-top:8px;">
            <div style="font-size:12px; color:var(--text-secondary); display:flex; align-items:center; gap:6px;">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg>
              <span>Chave Pix Copia e Cola gerada para este pedido</span>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" onclick="navigator.clipboard.writeText('${escHtml(orderData.pixQrCode)}'); showToast('check','Chave copiada!','Código Pix pronto para envio');" style="font-size:11px; padding:4px 10px;">
              Copiar Chave Pix
            </button>
          </div>
        ` : ''}
      </div>

      <!-- CARD 5: Origem de Tráfego & Campanha (se houver rastreamento) -->
      ${trk && (trk.utm_source || trk.utm_campaign || trk.fbclid || trk.gclid) ? `
        <div style="background:var(--bg-hover, #f8f8f8); border:1px solid rgba(201,168,76,0.3); border-radius:12px; padding:14px 16px; margin-bottom:18px;">
          <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
            <div style="font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:var(--gold, #c9a84c); display:flex; align-items:center; gap:6px;">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
              Origem de Tráfego & Campanha (Ads / UTMs)
            </div>
            <span class="badge badge-gold" style="font-size:10px; padding:2px 8px;">Rastreado</span>
          </div>
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(140px, 1fr)); gap:10px; font-size:12px;">
            <div>
              <span style="color:var(--text-muted); display:block; font-size:10px; text-transform:uppercase;">Origem (Source):</span>
              <strong style="color:var(--text-primary);">${escHtml(utmSource)}</strong>
            </div>
            <div>
              <span style="color:var(--text-muted); display:block; font-size:10px; text-transform:uppercase;">Mídia (Medium):</span>
              <strong style="color:var(--text-primary);">${escHtml(utmMedium)}</strong>
            </div>
            <div>
              <span style="color:var(--text-muted); display:block; font-size:10px; text-transform:uppercase;">Campanha:</span>
              <strong style="color:var(--gold, #c9a84c);">${escHtml(utmCampaign)}</strong>
            </div>
            ${utmContent !== '—' ? `<div><span style="color:var(--text-muted); display:block; font-size:10px; text-transform:uppercase;">Conteúdo:</span><strong style="color:var(--text-primary);">${escHtml(utmContent)}</strong></div>` : ''}
            ${utmTerm !== '—' ? `<div><span style="color:var(--text-muted); display:block; font-size:10px; text-transform:uppercase;">Termo:</span><strong style="color:var(--text-primary);">${escHtml(utmTerm)}</strong></div>` : ''}
            ${clickId ? `<div><span style="color:var(--text-muted); display:block; font-size:10px; text-transform:uppercase;">Click ID:</span><span style="font-family:monospace; font-size:11px; color:var(--text-secondary);">${escHtml(clickId)}</span></div>` : ''}
          </div>
        </div>
      ` : ''}

      <!-- CARD 6: Gestão Operacional & Observações -->
      <div style="background:var(--bg-card, #fff); border:1px solid var(--border); border-radius:12px; padding:18px;">
        <div style="font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:var(--text-muted); margin-bottom:12px; display:flex; align-items:center; gap:6px;">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
          Gestão Operacional & Observações Internas
        </div>
        <div class="form-grid">
          <div class="form-group">
            <label style="font-weight:600; font-size:12px;">Status Operacional do Pedido</label>
            <select class="form-control" id="o-status" style="font-weight:600;">
              <option value="novo" ${orderData.status === 'novo' ? 'selected' : ''}>Novo</option>
              <option value="pago" ${orderData.status === 'pago' ? 'selected' : ''}>Pago / Confirmado</option>
              <option value="confirmado" ${orderData.status === 'confirmado' ? 'selected' : ''}>Confirmado</option>
              <option value="em_separacao" ${orderData.status === 'em_separacao' ? 'selected' : ''}>Em Separação</option>
              <option value="enviado" ${orderData.status === 'enviado' ? 'selected' : ''}>Enviado</option>
              <option value="entregue" ${orderData.status === 'entregue' ? 'selected' : ''}>Entregue</option>
              <option value="cancelado" ${orderData.status === 'cancelado' ? 'selected' : ''}>Cancelado</option>
            </select>
          </div>
          <div class="form-group">
            <label style="font-weight:600; font-size:12px;">Valor Total (R$)</label>
            <input type="text" class="form-control" id="o-value" value="${escHtml(String(orderData.value || '').replace('R$ ', '').trim())}" placeholder="649,00">
          </div>
          <div class="form-group form-col-full">
            <label style="font-weight:600; font-size:12px;">Observações Internas (Visível apenas para a equipe)</label>
            <textarea class="form-control" id="o-notes" rows="3" placeholder="Anotações internas sobre o pedido, código de rastreio dos correios, etc...">${escHtml(orderData.notes || '')}</textarea>
          </div>
        </div>
      </div>
    `;

    modal.classList.add('open');
    modal.classList.add('active');
  };

  window.closeOrderModal = function () {
    const modal = document.getElementById('order-modal');
    if (modal) {
      modal.classList.remove('open');
      modal.classList.remove('active');
    }
  };

  window.editOrder = function (id) {
    openOrderModal(id);
  };

  window.saveOrder = async function () {
    const id = document.getElementById('order-edit-id')?.value;
    const isEditing = Boolean(id);

    if (isEditing) {
      // Atualizando pedido existente
      const existing = allOrders.find(o => String(o.id) === String(id) || String(o.code) === String(id));
      if (!existing) {
        alert('Pedido não encontrado para salvar.');
        return;
      }
      const newStatus = getVal('o-status');
      const newNotes = getVal('o-notes');
      const newValue = getVal('o-value');

      const updatedFields = {
        status: newStatus,
        notes: newNotes,
        value: newValue ? (newValue.includes('R$') ? newValue : `R$ ${newValue}`) : existing.value
      };

      if (newStatus === 'pago' || newStatus === 'confirmado') {
        updatedFields.paymentStatus = 'approved';
      }
      if (newStatus === 'enviado') {
        updatedFields.shippedAt = existing.shippedAt || new Date().toISOString();
        if (isOrderPaidOrConfirmed(existing)) {
          updatedFields.paymentStatus = existing.paymentStatus || 'approved';
        }
      }

      try {
        await window.ntDB.orders.update(existing.id || id, updatedFields);
        const idx = allOrders.findIndex(o => String(o.id) === String(existing.id || id));
        if (idx !== -1) {
          allOrders[idx] = { ...allOrders[idx], ...updatedFields };
        }
        
        // Se mudou para pago, atualiza Meio Caminho
        if (newStatus === 'pago' || newStatus === 'confirmado') {
          const mc = allMeioCaminho.find(c => c.orderCode === existing.code || c.id === existing.id);
          if (mc) {
            mc.status = 'recuperado';
            mc.recovered = true;
            mc.finalizado = true;
            try { localStorage.setItem('nte_meio_caminho_cache', JSON.stringify(allMeioCaminho)); } catch (_) {}
            updateMeioCaminhoKPIs();
            renderMeioCaminhoTable();
          }
        }

        closeOrderModal();
        renderOrdersTable();
        showToast('check', 'Pedido atualizado!', existing.code || 'Alterações salvas com sucesso');
      } catch (e) {
        alert('Erro ao atualizar pedido: ' + e.message);
      }
      return;
    }

    // Criando novo pedido manual
    const sel = document.getElementById('o-product');
    const opt = sel?.selectedOptions[0];
    const clientName = getVal('o-client');
    const rawVal = getVal('o-value');

    if (!clientName || !rawVal) {
      alert('Preencha o Nome do Cliente e o Valor.');
      return;
    }

    const orderData = {
      client: clientName,
      clientName: clientName,
      phone: getVal('o-phone'),
      email: getVal('o-email'),
      productId: sel?.value || '',
      productName: opt?.dataset.name || '',
      productBrand: opt?.dataset.brand || '',
      imageUrl: opt?.dataset.image || '',
      size: getVal('o-size'),
      color: getVal('o-color'),
      value: rawVal.includes('R$') ? rawVal : `R$ ${rawVal}`,
      status: getVal('o-status') || 'pago',
      notes: getVal('o-notes'),
      channel: 'manual'
    };

    try {
      const newO = await window.ntDB.orders.add(orderData);
      allOrders.unshift(newO);
      closeOrderModal();
      renderOrdersTable();
      showToast('box', 'Pedido registrado!', clientName);
    } catch (e) {
      alert('Erro ao criar pedido: ' + e.message);
    }
  };

  window.confirmDeleteOrder = function (id) {
    const o = allOrders.find(o => String(o.id) === String(id));
    if (!o) {
      showToast('error', 'Pedido não encontrado', 'Recarregue a página e tente novamente.');
      return;
    }
    showConfirm(`Excluir pedido de "${o.client || ''}"?`, async () => {
      const prevOrders = [...allOrders];
      // Atualizacao otimista imediata na interface (0ms)
      allOrders = allOrders.filter(item => String(item.id) !== String(id) && String(item.code) !== String(id));
      renderOrdersTable();
      loadOverview().catch(() => {});
      showToast('trash', 'Pedido excluído', o.client || '');

      try {
        await window.ntDB.orders.delete(id);
      } catch (e) {
        console.error('Falha ao excluir o pedido:', e);
        allOrders = prevOrders;
        renderOrdersTable();
        loadOverview().catch(() => {});
        showToast('error', 'Falha ao excluir', e.message);
        alert('Erro ao excluir: ' + e.message);
      }
    });
  };

  // ══════════════════════════════════════════
  //  MÓDULO: GERADOR DE ETIQUETA DE ENVIO / CAIXA
  // ══════════════════════════════════════════
  let currentShippingLabelOrder = null;

  const SHIPPING_LABEL_FORMATS = {
    termica_100x150: {
      id: 'termica_100x150',
      name: 'Térmica 100 x 150 mm (10x15 cm) — Padrão Correios / Transportadoras',
      widthMm: 100,
      heightMm: 150,
      widthDisplay: '100 mm',
      widthCm: '(10,0 cm)',
      heightDisplay: '150 mm',
      heightCm: '(15,0 cm)',
      paperDesc: 'Papel térmico adesivo direto (Zebra, Elgin, Argox, Knup, etc.). Padrão oficial de transportadoras e Correios. Pronto para destacar e colar na caixa.',
      badge: 'Formato Oficial 10x15 cm (Térmica)',
      cssPageSize: '100mm 150mm',
      cssPageMargin: '3mm',
      previewWidthPx: 380,
      previewHeightPx: 570
    },
    termica_100x100: {
      id: 'termica_100x100',
      name: 'Térmica 100 x 100 mm (10x10 cm) — Quadrada Compacta',
      widthMm: 100,
      heightMm: 100,
      widthDisplay: '100 mm',
      widthCm: '(10,0 cm)',
      heightDisplay: '100 mm',
      heightCm: '(10,0 cm)',
      paperDesc: 'Papel térmico adesivo quadrado (10x10 cm). Layout em 2 colunas para conter todos os dados (Destinatário, CEP, Itens, Barcode e QR Code) com zero cortes.',
      badge: 'Formato Quadrado 10x10 cm (Sem Cortes)',
      cssPageSize: '100mm 100mm',
      cssPageMargin: '2.5mm',
      previewWidthPx: 380,
      previewHeightPx: 380
    },
    a4_padrao: {
      id: 'a4_padrao',
      name: 'Papel A4 (210 x 297 mm) — 1 Etiqueta com Canhoto da Expedição',
      widthMm: 210,
      heightMm: 297,
      widthDisplay: '210 mm',
      widthCm: '(21,0 cm - Folha A4)',
      heightDisplay: '297 mm',
      heightCm: '(29,7 cm - Folha A4)',
      paperDesc: 'Folha Sulfite A4 Comum. Imprime a etiqueta de caixa na metade superior, linha de corte pontilhada e comprovante de expedição da loja na parte inferior (cabe 100% em 1 página).',
      badge: 'Folha A4 (1 Etiqueta + Canhoto)',
      cssPageSize: 'A4 portrait',
      cssPageMargin: '8mm',
      previewWidthPx: 420,
      previewHeightPx: 594
    },
    a4_dupla: {
      id: 'a4_dupla',
      name: 'Papel A4 (210 x 297 mm) — 2 Etiquetas por Folha (A6 / 105x148 mm)',
      widthMm: 105,
      heightMm: 148,
      widthDisplay: '105 mm',
      widthCm: '(10,5 cm cada via)',
      heightDisplay: '148 mm',
      heightCm: '(14,8 cm cada via)',
      paperDesc: 'Folha Sulfite A4 dividida em 2 vias (1ª Via para a Caixa / 2ª Via para Arquivo da Loja). Alturas calibradas em 120 mm para caber 100% em 1 folha sem corte.',
      badge: 'Folha A4 (2 Vias A6 Sem Cortes)',
      cssPageSize: 'A4 portrait',
      cssPageMargin: '6mm',
      previewWidthPx: 420,
      previewHeightPx: 594
    },
    termica_80mm: {
      id: 'termica_80mm',
      name: 'Térmica Bobina 80 mm — Formato Contínuo Sem Cortes',
      widthMm: 80,
      heightMm: 130,
      widthDisplay: '80 mm',
      widthCm: '(8,0 cm - Área útil ~72 mm)',
      heightDisplay: 'Contínuo',
      heightCm: '(Auto / aprox. 140 mm)',
      paperDesc: 'Bobina térmica contínua de 80 mm (impressoras térmicas de balcão). Diagramação vertical contínua com zero compressão lateral.',
      badge: 'Bobina Térmica 80 mm (Contínuo)',
      cssPageSize: '80mm auto',
      cssPageMargin: '2mm 0',
      previewWidthPx: 300,
      previewHeightPx: 480
    }
  };

  const CODE128_PATTERNS = [
    "212222","222122","222221","121223","121322","131222","122213","122312","132212","221213",
    "221312","231212","112232","122132","122231","113222","123122","123221","223211","221132",
    "221231","213212","223112","312131","311222","321122","321221","312212","322112","322211",
    "212123","212321","232121","111323","131123","131321","112313","132113","132311","211313",
    "231113","231311","112133","112331","132131","113123","113321","133121","313121","211331",
    "231131","213113","213311","213131","311123","311321","331121","312113","312311","332111",
    "314111","221411","431111","111224","111422","121124","121421","141122","141221","112214",
    "112412","122114","122411","142112","142211","241211","221114","413111","241112","134111",
    "111242","121142","121241","114212","124112","124211","411212","421112","421211","212141",
    "214121","412121","111143","111341","131141","114113","114311","411113","411311","113141",
    "114131","311141","411131","211412","211214","211232","2331112"
  ];

  function generateCode128Svg(rawText, height = 44) {
    const text = String(rawText || 'NTE-0000').trim().toUpperCase().replace('#', '');
    let values = [104];
    let checkSum = 104;
    for (let i = 0; i < text.length; i++) {
      let val = text.charCodeAt(i) - 32;
      if (val < 0 || val > 95) val = 0;
      values.push(val);
      checkSum += val * (i + 1);
    }
    values.push(checkSum % 103);
    values.push(106);
    let bars = "";
    for (let v of values) {
      let p = CODE128_PATTERNS[v] || CODE128_PATTERNS[0];
      for (let j = 0; j < p.length; j++) {
        let width = parseInt(p[j], 10);
        bars += (j % 2 === 0 ? "1" : "0").repeat(width);
      }
    }
    let totalWidth = bars.length * 2;
    let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${height}" style="width:100%; max-width:${totalWidth}px; height:${height}px; display:block; margin:0 auto;" preserveAspectRatio="none">`;
    svg += `<rect width="${totalWidth}" height="${height}" fill="#ffffff"/>`;
    let inBar = false;
    let barStart = 0;
    for (let i = 0; i <= bars.length; i++) {
      let bit = bars[i];
      if (bit === '1') {
        if (!inBar) {
          inBar = true;
          barStart = i;
        }
      } else {
        if (inBar) {
          inBar = false;
          let w = (i - barStart) * 2;
          svg += `<rect x="${barStart * 2}" y="0" width="${w}" height="${height}" fill="#000000"/>`;
        }
      }
    }
    svg += `</svg>`;
    return svg;
  }

  const DEFAULT_LABEL_SENDER = {
    name: 'NT Eleganz',
    razao: 'NT Eleganz Comércio de Vestuário Ltda',
    cnpj: '69.640.668/0001-08',
    address: 'Rua Oscar Freire, 900 - Cerqueira César',
    city: 'São Paulo - SP',
    cep: '01426-000',
    phone: '(11) 99999-9999'
  };

  function getLabelSenderConfig() {
    try {
      const stored = localStorage.getItem('nte_shipping_sender_config');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && typeof parsed === 'object') {
          return { ...DEFAULT_LABEL_SENDER, ...parsed };
        }
      }
    } catch (_) {}
    return { ...DEFAULT_LABEL_SENDER };
  }

  window.saveLabelSenderConfig = function () {
    const cfg = {
      name: document.getElementById('lbl-rem-name')?.value?.trim() || DEFAULT_LABEL_SENDER.name,
      razao: document.getElementById('lbl-rem-name')?.value?.trim() || DEFAULT_LABEL_SENDER.razao,
      cnpj: document.getElementById('lbl-rem-cnpj')?.value?.trim() || DEFAULT_LABEL_SENDER.cnpj,
      address: document.getElementById('lbl-rem-address')?.value?.trim() || DEFAULT_LABEL_SENDER.address,
      city: document.getElementById('lbl-rem-city')?.value?.trim() || DEFAULT_LABEL_SENDER.city,
      cep: document.getElementById('lbl-rem-cep')?.value?.trim() || DEFAULT_LABEL_SENDER.cep,
      phone: document.getElementById('lbl-rem-phone')?.value?.trim() || DEFAULT_LABEL_SENDER.phone
    };
    try {
      localStorage.setItem('nte_shipping_sender_config', JSON.stringify(cfg));
      showToast('check', 'Remetente salvo', 'Dados padrão da loja atualizados para as próximas etiquetas');
    } catch (e) {
      console.warn('Falha ao salvar remetente:', e);
    }
    updateShippingLabelPreview();
  };

  window.toggleLabelSection = function (sec) {
    const pnl = document.getElementById(sec === 'destinatario' ? 'lbl-dest-panel' : 'lbl-rem-panel');
    const arr = document.getElementById(sec === 'destinatario' ? 'lbl-dest-arrow' : 'lbl-rem-arrow');
    if (!pnl) return;
    const isHidden = pnl.style.display === 'none' || !pnl.style.display;
    pnl.style.display = isHidden ? 'block' : 'none';
    if (arr) arr.textContent = isHidden ? '▲' : '▼';
  };

  window.lookupLabelCep = async function (rawCep) {
    const clean = String(rawCep || '').replace(/\D/g, '');
    if (clean.length !== 8) return;
    try {
      const res = await fetch(`https://viacep.com.br/ws/${clean}/json/`);
      if (!res.ok) return;
      const data = await res.json();
      if (!data.erro) {
        const streetInput = document.getElementById('lbl-dest-street');
        const neighInput = document.getElementById('lbl-dest-neigh');
        const cityInput = document.getElementById('lbl-dest-city');
        const stateInput = document.getElementById('lbl-dest-state');

        if (streetInput && data.logradouro) streetInput.value = data.logradouro;
        if (neighInput && data.bairro) neighInput.value = data.bairro;
        if (cityInput && data.localidade) cityInput.value = data.localidade;
        if (stateInput && data.uf) stateInput.value = data.uf;

        updateShippingLabelPreview();
        showToast('check', 'Endereço localizado', `${data.localidade || ''} / ${data.uf || ''}`);
      }
    } catch (_) {}
  };

  window.openShippingLabelModal = function (orderId) {
    const modal = document.getElementById('shipping-label-modal');
    if (!modal) return;

    let order = null;
    if (orderId) {
      order = allOrders.find(o => String(o.id) === String(orderId) || String(o.code) === String(orderId));
    }
    if (!order && allOrders.length > 0) {
      order = allOrders.find(o => isOrderEligibleForShippingLabel(o)) || null;
    }
    if (!order) {
      alert('Nenhum pedido pago encontrado para gerar etiqueta.');
      return;
    }

    if (!isOrderEligibleForShippingLabel(order)) {
      const gw = getGatewayStatusInfo(order);
      const statusLabel = gw.label || order.status || 'não pago';
      showToast('!', 'Etiqueta indisponível', `Etiqueta indisponível para pedidos não pagos (Status: ${statusLabel}).`);
      alert(`Atenção: Não é possível gerar etiqueta para este pedido.\n\nStatus atual: ${statusLabel}\n\nEtiquetas de envio só podem ser geradas para pedidos com pagamento aprovado (pagos). Pedidos reembolsados, pendentes ou cancelados não têm etiqueta liberada.`);
      return;
    }

    currentShippingLabelOrder = order;

    // Configura Remetente nos inputs
    const sender = getLabelSenderConfig();
    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.value = val || '';
    };

    setVal('lbl-rem-name', sender.razao || sender.name);
    setVal('lbl-rem-cnpj', sender.cnpj);
    setVal('lbl-rem-address', sender.address);
    setVal('lbl-rem-city', sender.city);
    setVal('lbl-rem-cep', sender.cep);
    setVal('lbl-rem-phone', sender.phone);

    // Configura Destinatário nos inputs
    const customer = order.customer || (order.raw_data && order.raw_data.customer) || {};
    const addr = customer.address || order.address || (order.raw_data && (order.raw_data.address || (order.raw_data.customer && order.raw_data.customer.address))) || {};

    const clientName = (order.client && order.client !== 'Cliente do site' && order.client !== 'Cliente')
      ? order.client
      : (order.clientName || customer.name || (order.raw_data && order.raw_data.client) || 'Cliente');

    const rawPhone = order.phone || customer.phone || (order.raw_data && order.raw_data.phone) || '';
    const formattedPhone = formatPhoneBR(rawPhone);
    const clientCpf = formatCPF(customer.cpf || order.cpf || (order.raw_data && order.raw_data.cpf) || '');

    setVal('lbl-dest-name', clientName);
    setVal('lbl-dest-cpf', clientCpf !== '—' ? clientCpf : '');
    setVal('lbl-dest-phone', formattedPhone);
    setVal('lbl-dest-cep', formatCEP(addr.cep || ''));
    setVal('lbl-dest-number', addr.number || addr.numero || '');
    setVal('lbl-dest-street', addr.street || addr.logradouro || addr.rua || '');
    setVal('lbl-dest-comp', addr.complement || addr.complemento || '');
    setVal('lbl-dest-neigh', addr.neighborhood || addr.bairro || '');
    setVal('lbl-dest-city', addr.city || addr.cidade || '');
    setVal('lbl-dest-state', addr.state || addr.estado || addr.uf || '');

    // Formato padrão térmico 100x150
    const fmtSelect = document.getElementById('lbl-format-select');
    if (fmtSelect && !fmtSelect.value) {
      fmtSelect.value = 'termica_100x150';
    }

    onShippingLabelFormatChange();

    modal.classList.add('open');
    modal.classList.add('active');
  };

  window.closeShippingLabelModal = function () {
    const modal = document.getElementById('shipping-label-modal');
    if (modal) {
      modal.classList.remove('open');
      modal.classList.remove('active');
    }
  };

  window.onShippingLabelFormatChange = function () {
    const fmtSelect = document.getElementById('lbl-format-select');
    const formatKey = fmtSelect ? fmtSelect.value : 'termica_100x150';
    const cfg = SHIPPING_LABEL_FORMATS[formatKey] || SHIPPING_LABEL_FORMATS.termica_100x150;

    const widthEl = document.getElementById('lbl-dim-width');
    const widthCmEl = document.getElementById('lbl-dim-width-cm');
    const heightEl = document.getElementById('lbl-dim-height');
    const heightCmEl = document.getElementById('lbl-dim-height-cm');
    const descEl = document.getElementById('lbl-dim-paper-desc');
    const badgeEl = document.getElementById('lbl-preview-badge');

    if (widthEl) widthEl.textContent = cfg.widthDisplay;
    if (widthCmEl) widthCmEl.textContent = cfg.widthCm;
    if (heightEl) heightEl.textContent = cfg.heightDisplay;
    if (heightCmEl) heightCmEl.textContent = cfg.heightCm;
    if (descEl) descEl.textContent = cfg.paperDesc;
    if (badgeEl) badgeEl.textContent = cfg.badge;

    updateShippingLabelPreview();
  };

  function getLabelRecipientFromInputs() {
    const getV = id => document.getElementById(id)?.value?.trim() || '';
    return {
      name: getV('lbl-dest-name') || 'Cliente NT Eleganz',
      cpf: getV('lbl-dest-cpf'),
      phone: getV('lbl-dest-phone'),
      cep: getV('lbl-dest-cep') || '00000-000',
      number: getV('lbl-dest-number') || 'S/N',
      street: getV('lbl-dest-street') || 'Endereço não informado',
      comp: getV('lbl-dest-comp'),
      neigh: getV('lbl-dest-neigh') || 'Centro',
      city: getV('lbl-dest-city') || 'São Paulo',
      state: (getV('lbl-dest-state') || 'SP').toUpperCase()
    };
  }

  function getLabelSenderFromInputs() {
    const getV = id => document.getElementById(id)?.value?.trim() || '';
    const def = getLabelSenderConfig();
    return {
      name: getV('lbl-rem-name') || def.name,
      razao: getV('lbl-rem-name') || def.razao,
      cnpj: getV('lbl-rem-cnpj') || def.cnpj,
      address: getV('lbl-rem-address') || def.address,
      city: getV('lbl-rem-city') || def.city,
      cep: getV('lbl-rem-cep') || def.cep,
      phone: getV('lbl-rem-phone') || def.phone
    };
  }

  function extractOrderItemsList(order) {
    if (!order) return [];
    let list = [];
    if (Array.isArray(order.items) && order.items.length > 0) {
      list = order.items;
    } else if (typeof order.items === 'string') {
      try { list = JSON.parse(order.items); } catch (_) {}
    }
    if ((!list || !list.length) && order.raw_data && order.raw_data.items) {
      try {
        list = Array.isArray(order.raw_data.items) ? order.raw_data.items : JSON.parse(order.raw_data.items);
      } catch (_) {}
    }
    if (!Array.isArray(list)) list = [];
    if (list.length === 0 && (order.productName || order.productBrand)) {
      list = [{
        name: order.productName || 'Peça Exclusiva NT Eleganz',
        brand: order.productBrand || 'NT Eleganz',
        size: order.size || '',
        color: order.color || '',
        qty: order.quantity || 1
      }];
    }
    return list;
  }

  function buildBoxLabelCardHtml(order, recipient, sender, options, formatKey = 'termica_100x150') {
    const code = order.code || ('#NTE-' + String(order.id).slice(-4).toUpperCase());
    const cleanCode = code.replace('#', '').trim();
    const itemsList = extractOrderItemsList(order);
    const totalQty = itemsList.reduce((acc, it) => acc + (parseInt(it.qty || 1, 10) || 1), 0);

    const shipping = order.shipping || (order.raw_data && order.raw_data.shipping) || {};
    const shipName = (shipping.name || shipping.title || 'SEDEX EXPRESS').toUpperCase();
    const dt = formatExactDateTime(order.createdAt || order.created_at || (order.raw_data && order.raw_data.createdAt));

    const trackingUrl = `https://nteleganz.com.br/pedido/?code=${encodeURIComponent(cleanCode)}`;
    const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=140x140&data=${encodeURIComponent(trackingUrl)}`;

    // -- FORMATO 1: TERMICA 100 x 100 mm (10x10 cm) - QUADRADA EM 2 COLUNAS (SEM CORTES) --
    if (formatKey === 'termica_100x100') {
      const barcodeSvg = options.barcode ? generateCode128Svg(cleanCode, 24) : '';
      return `
        <div class="shipping-label-card" style="width:100%; max-width:96mm; margin:0 auto; border:2px solid #000; background:#fff; color:#000; box-sizing:border-box; padding:6px 8px; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; text-align:left; line-height:1.2;">
          
          <!-- TOPO COMPACTO: NOME DA LOJA + CNPJ + CÓDIGO DO PEDIDO -->
          <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1.5px solid #000; padding-bottom:4px; margin-bottom:5px; gap:4px;">
            <div style="min-width:0; flex:1;">
              <div style="font-size:11px; font-weight:900; letter-spacing:0.05em; text-transform:uppercase; line-height:1;">
                NT ELEGANZ
              </div>
              <div style="font-size:8px; font-family:monospace; color:#333; line-height:1; margin-top:2px;">
                CNPJ: ${escHtml(sender.cnpj)}
              </div>
            </div>
            <div style="text-align:right; flex-shrink:0;">
              <div style="display:inline-block; border:1px solid #000; background:#000; color:#fff; font-weight:900; font-family:monospace; font-size:11.5px; padding:2px 6px; border-radius:2px;">
                ${escHtml(code)}
              </div>
              <div style="font-size:8px; font-weight:800; text-transform:uppercase; margin-top:1px;">
                ${escHtml(shipName)}
              </div>
            </div>
          </div>

          <!-- CORPO PRINCIPAL EM 2 COLUNAS LADO A LADO -->
          <div style="display:grid; grid-template-columns: 58% 40%; gap:6px; align-items:start; margin-bottom:5px;">
            
            <!-- COLUNA ESQUERDA: DESTINATÁRIO E CEP -->
            <div style="border:1.5px solid #000; border-radius:3px; padding:4px 6px; background:#fff;">
              <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #000; padding-bottom:2px; margin-bottom:3px;">
                <span style="font-size:8.5px; font-weight:900; background:#000; color:#fff; padding:1px 4px; border-radius:2px; text-transform:uppercase;">
                  DESTINATÁRIO
                </span>
                ${recipient.phone ? `<span style="font-size:8px; font-weight:700;">${escHtml(recipient.phone)}</span>` : ''}
              </div>

              <div style="font-size:10.5px; font-weight:800; text-transform:uppercase; color:#000; margin-bottom:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                ${escHtml(recipient.name)}
              </div>
              ${recipient.cpf ? `<div style="font-size:8px; font-family:monospace; color:#444; margin-bottom:2px;">CPF: ${escHtml(recipient.cpf)}</div>` : ''}
              
              <div style="font-size:9px; color:#000; line-height:1.2; margin-bottom:2px;">
                ${escHtml(recipient.street)}, nº <strong>${escHtml(recipient.number)}</strong>
                ${recipient.comp ? `<br><span>(${escHtml(recipient.comp)})</span>` : ''}
              </div>
              <div style="font-size:8.5px; color:#222; margin-bottom:3px;">
                ${escHtml(recipient.neigh)} — ${escHtml(recipient.city)}/${escHtml(recipient.state)}
              </div>

              <!-- CEP EM DESTAQUE -->
              <div style="border:1.5px solid #000; background:#f4f4f5; padding:2px 4px; border-radius:2px; text-align:center; margin-top:2px;">
                <span style="font-size:7.5px; font-weight:800; text-transform:uppercase; display:block; line-height:1;">CEP ENTREGA</span>
                <strong style="font-family:monospace; font-size:12px; font-weight:900; letter-spacing:0.04em;">${escHtml(recipient.cep)}</strong>
              </div>
            </div>

            <!-- COLUNA DIREITA: CÓDIGO DE BARRAS, QR CODE E RASTREIO -->
            <div style="display:flex; flex-direction:column; align-items:center; justify-content:space-between; border:1px solid #ccc; border-radius:3px; padding:4px 3px; background:#fafafa; text-align:center; height:100%; box-sizing:border-box;">
              ${options.barcode ? `
                <div style="width:100%; margin-bottom:3px;">
                  ${barcodeSvg}
                  <div style="font-family:monospace; font-size:8px; font-weight:800; margin-top:1px;">
                    * ${escHtml(cleanCode)} *
                  </div>
                </div>
              ` : ''}

              ${options.qrcode ? `
                <div style="text-align:center; margin-top:2px;">
                  <img src="${qrUrl}" alt="QR" style="width:42px; height:42px; display:block; margin:0 auto; border:1px solid #000;" onerror="this.style.display='none';">
                  <span style="font-size:7px; font-weight:800; text-transform:uppercase; display:block; margin-top:1px;">
                    Rastrear
                  </span>
                </div>
              ` : ''}
            </div>

          </div>

          <!-- DECLARAÇÃO DE CONTEÚDO COMPACTA -->
          ${options.items ? `
            <div style="border:1px solid #000; border-radius:3px; padding:3px 5px; margin-bottom:4px; font-size:8.5px;">
              <div style="display:flex; justify-content:space-between; font-weight:800; text-transform:uppercase; font-size:8px; border-bottom:1px dashed #aaa; padding-bottom:1px; margin-bottom:2px;">
                <span>Conteúdo: ${totalQty} un. (${itemsList.length} ${itemsList.length === 1 ? 'item' : 'itens'})</span>
                <span>Caixa Lacrada</span>
              </div>
              <div style="display:grid; grid-template-columns:1fr; gap:1px;">
                ${itemsList.slice(0, 2).map(it => `
                  <div style="display:flex; justify-content:space-between; font-size:8px; white-space:nowrap; overflow:hidden;">
                    <span style="font-weight:600; text-overflow:ellipsis; overflow:hidden;">
                      ${escHtml(it.name)} ${it.size ? `(${escHtml(it.size)})` : ''}
                    </span>
                    <span style="font-weight:800; font-family:monospace; margin-left:4px;">${escHtml(String(it.qty || 1))}x</span>
                  </div>
                `).join('')}
                ${itemsList.length > 2 ? `
                  <div style="font-size:7.5px; color:#555; text-align:center;">
                    + ${itemsList.length - 2} outros itens inclusos
                  </div>
                ` : ''}
              </div>
            </div>
          ` : ''}

          <!-- RODAPÉ EM LINHA ÚNICA: REMETENTE -->
          <div style="border-top:1px solid #000; padding-top:2px; font-size:7.5px; color:#222; text-align:center; line-height:1.2;">
            <strong>REMETENTE:</strong> ${escHtml(sender.razao || sender.name)} | CNPJ: ${escHtml(sender.cnpj)} | ${escHtml(sender.city)}
          </div>

        </div>
      `;
    }

    // -- FORMATO 2: TERMICA BOBINA 80 mm (CONTINUA, VERTICAL FLUIDA SEM COMPRESSAO) --
    if (formatKey === 'termica_80mm') {
      const barcodeSvg = options.barcode ? generateCode128Svg(cleanCode, 28) : '';
      return `
        <div class="shipping-label-card" style="width:100%; max-width:275px; margin:0 auto; border:2px solid #000; background:#fff; color:#000; box-sizing:border-box; padding:8px; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; text-align:center; line-height:1.25;">
          
          <!-- CABEÇALHO CENTRALIZADO -->
          <div style="border-bottom:2px solid #000; padding-bottom:5px; margin-bottom:6px;">
            <div style="font-family:Georgia, serif; font-size:14px; font-weight:900; letter-spacing:0.08em; text-transform:uppercase;">
              NT ELEGANZ
            </div>
            <div style="font-size:9px; font-family:monospace; color:#333; margin-top:1px;">
              CNPJ: ${escHtml(sender.cnpj)}
            </div>
            <div style="margin-top:4px;">
              <span style="display:inline-block; border:1.5px solid #000; background:#000; color:#fff; font-weight:900; font-family:monospace; font-size:13px; padding:2px 8px; border-radius:3px;">
                ${escHtml(code)}
              </span>
            </div>
            <div style="font-size:8.5px; font-weight:800; text-transform:uppercase; margin-top:3px; letter-spacing:0.04em;">
              MODALIDADE: ${escHtml(shipName)}
            </div>
            <div style="font-size:8px; color:#555;">Data: ${escHtml(dt.date || 'Hoje')}</div>
          </div>

          <!-- CÓDIGO DE BARRAS LINEAR -->
          ${options.barcode ? `
            <div style="border-bottom:1.5px solid #000; padding-bottom:5px; margin-bottom:6px;">
              ${barcodeSvg}
              <div style="font-family:monospace; font-size:9.5px; font-weight:800; letter-spacing:1.5px; margin-top:2px;">
                * ${escHtml(cleanCode)} *
              </div>
            </div>
          ` : ''}

          <!-- BLOCO DESTINATÁRIO -->
          <div style="border:1.5px solid #000; border-radius:4px; padding:6px; margin-bottom:6px; text-align:left; background:#fff;">
            <div style="text-align:center; margin-bottom:4px; border-bottom:1px solid #000; padding-bottom:2px;">
              <span style="font-size:9px; font-weight:900; text-transform:uppercase; letter-spacing:0.06em; background:#000; color:#fff; padding:1px 6px; border-radius:2px; display:inline-block;">
                DESTINATÁRIO
              </span>
            </div>

            <div style="font-size:11.5px; font-weight:800; text-transform:uppercase; color:#000; margin-bottom:2px;">
              ${escHtml(recipient.name)}
            </div>
            ${recipient.cpf ? `<div style="font-size:9px; font-family:monospace; color:#333; margin-bottom:2px;">CPF: ${escHtml(recipient.cpf)}</div>` : ''}
            ${recipient.phone ? `<div style="font-size:9px; font-weight:700; margin-bottom:3px;">Tel: ${escHtml(recipient.phone)}</div>` : ''}
            
            <div style="font-size:10px; color:#000; margin-bottom:2px; line-height:1.25;">
              ${escHtml(recipient.street)}, nº <strong>${escHtml(recipient.number)}</strong>
              ${recipient.comp ? `<br><span>(${escHtml(recipient.comp)})</span>` : ''}
            </div>
            <div style="font-size:9.5px; color:#222; margin-bottom:4px;">
              ${escHtml(recipient.neigh)} — ${escHtml(recipient.city)}/${escHtml(recipient.state)}
            </div>

            <!-- CEP DESTACADO -->
            <div style="border:2px solid #000; background:#f4f4f5; padding:3px; border-radius:3px; text-align:center; margin-top:4px;">
              <span style="font-size:8px; font-weight:800; text-transform:uppercase; display:block; line-height:1;">CEP DE ENTREGA</span>
              <strong style="font-family:monospace; font-size:14px; font-weight:900; letter-spacing:0.05em;">${escHtml(recipient.cep)}</strong>
            </div>
          </div>

          <!-- DECLARAÇÃO DE CONTEÚDO -->
          ${options.items ? `
            <div style="border:1.5px solid #000; border-radius:4px; padding:5px; margin-bottom:6px; text-align:left; font-size:9px;">
              <div style="display:flex; justify-content:space-between; border-bottom:1px solid #000; padding-bottom:2px; margin-bottom:3px; font-weight:800; text-transform:uppercase; font-size:8.5px;">
                <span>Conteúdo (${itemsList.length} ${itemsList.length === 1 ? 'item' : 'itens'})</span>
                <span>Total: ${totalQty} un.</span>
              </div>
              <table style="width:100%; border-collapse:collapse; font-size:8.5px;">
                <tbody>
                  ${itemsList.slice(0, 3).map(it => `
                    <tr style="border-bottom:1px dashed #eee;">
                      <td style="padding:2px 0; font-weight:600;">
                        ${escHtml(it.name)}
                        ${it.size ? `<span style="font-size:8px; color:#444;"> (${escHtml(it.size)})</span>` : ''}
                      </td>
                      <td style="text-align:right; padding:2px 0; font-weight:800; font-family:monospace; width:25px;">
                        ${escHtml(String(it.qty || 1))}x
                      </td>
                    </tr>
                  `).join('')}
                  ${itemsList.length > 3 ? `
                    <tr>
                      <td colspan="2" style="font-size:8px; color:#555; text-align:center; padding:2px 0;">
                        + ${itemsList.length - 3} outros itens no pacote
                      </td>
                    </tr>
                  ` : ''}
                </tbody>
              </table>
            </div>
          ` : ''}

          <!-- REMETENTE -->
          <div style="border-top:1.5px solid #000; padding-top:4px; margin-bottom:6px; text-align:left; font-size:8.5px; line-height:1.25; color:#111;">
            <div style="font-size:8px; font-weight:900; text-transform:uppercase; margin-bottom:1px;">REMETENTE:</div>
            <strong style="text-transform:uppercase;">${escHtml(sender.razao || sender.name)}</strong><br>
            ${escHtml(sender.address)}<br>
            ${escHtml(sender.city)} — CEP: ${escHtml(sender.cep)}<br>
            ${sender.phone ? `WhatsApp: ${escHtml(sender.phone)}` : ''}
          </div>

          <!-- QR CODE RASTREIO -->
          ${options.qrcode ? `
            <div style="text-align:center; padding-top:2px;">
              <img src="${qrUrl}" alt="QR Rastreamento" style="width:48px; height:48px; display:block; margin:0 auto; border:1px solid #000;" onerror="this.style.display='none';">
              <div style="font-size:7.5px; font-weight:800; text-transform:uppercase; margin-top:2px; letter-spacing:0.02em;">
                Aponte a câmera para rastrear
              </div>
            </div>
          ` : ''}

        </div>
      `;
    }

    // -- FORMATO 3: FOLHA A4 DUPLA (A6 - 105 x 148 mm) CALIBRADA EM 120 mm DE ALTURA MAXIMA --
    if (formatKey === 'a4_dupla') {
      const barcodeSvg = options.barcode ? generateCode128Svg(cleanCode, 26) : '';
      return `
        <div class="shipping-label-card" style="width:100%; border:2px solid #000; background:#fff; color:#000; box-sizing:border-box; padding:8px 10px; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; text-align:left; line-height:1.2;">
          
          <!-- CABEÇALHO -->
          <div style="display:flex; justify-content:space-between; align-items:flex-start; border-bottom:1.5px solid #000; padding-bottom:4px; margin-bottom:4px; gap:6px;">
            <div style="flex:1; min-width:0;">
              ${options.logo ? `
                <div style="margin-bottom:2px;">
                  <img src="../assets/images/logo-nt-eleganz.png" alt="NT Eleganz" style="height:20px; width:auto; max-width:110px; object-fit:contain; filter:grayscale(100%) contrast(160%);" onerror="this.style.display='none'; this.nextElementSibling.style.display='inline-block';">
                  <span style="display:none; font-family:Georgia, serif; font-size:12px; font-weight:800; letter-spacing:0.08em;">NT ELEGANZ</span>
                </div>
              ` : ''}
              <div style="font-size:9.5px; font-weight:800; text-transform:uppercase;">${escHtml(sender.razao || sender.name)}</div>
              <div style="font-size:8px; color:#222; font-family:monospace;">CNPJ: ${escHtml(sender.cnpj)}</div>
            </div>
            <div style="text-align:right; flex-shrink:0;">
              <div style="display:inline-block; border:1px solid #000; background:#000; color:#fff; font-weight:900; font-family:monospace; font-size:12px; padding:1px 6px; border-radius:2px;">
                ${escHtml(code)}
              </div>
              <div style="font-size:8px; font-weight:800; text-transform:uppercase; margin-top:2px;">
                ${escHtml(shipName)}
              </div>
            </div>
          </div>

          <!-- CÓDIGO DE BARRAS LINEAR -->
          ${options.barcode ? `
            <div style="text-align:center; border-bottom:1.5px solid #000; padding-bottom:3px; margin-bottom:4px;">
              ${barcodeSvg}
              <div style="font-family:monospace; font-size:9px; font-weight:800; letter-spacing:1px; margin-top:1px;">
                * ${escHtml(cleanCode)} *
              </div>
            </div>
          ` : ''}

          <!-- DESTINATÁRIO -->
          <div style="border:1.5px solid #000; border-radius:3px; padding:5px 7px; margin-bottom:4px; background:#fff;">
            <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #000; padding-bottom:2px; margin-bottom:3px;">
              <span style="font-size:8.5px; font-weight:900; text-transform:uppercase; background:#000; color:#fff; padding:1px 4px; border-radius:2px;">
                DESTINATÁRIO
              </span>
              ${recipient.phone ? `<span style="font-size:8.5px; font-weight:700;">Tel: ${escHtml(recipient.phone)}</span>` : ''}
            </div>

            <div style="font-size:11px; font-weight:800; text-transform:uppercase; margin-bottom:1px;">
              ${escHtml(recipient.name)}
            </div>
            <div style="font-size:9px; color:#000; margin-bottom:2px;">
              ${escHtml(recipient.street)}, nº <strong>${escHtml(recipient.number)}</strong> ${recipient.comp ? `(${escHtml(recipient.comp)})` : ''}
              — Bairro: ${escHtml(recipient.neigh)} — ${escHtml(recipient.city)}/${escHtml(recipient.state)}
            </div>

            <div style="border:1.5px solid #000; background:#f4f4f5; padding:2px 6px; border-radius:2px; display:inline-block; margin-top:1px;">
              <span style="font-size:7.5px; font-weight:800; text-transform:uppercase; display:block; line-height:1;">CEP ENTREGA</span>
              <strong style="font-family:monospace; font-size:12.5px; font-weight:900;">${escHtml(recipient.cep)}</strong>
            </div>
          </div>

          <!-- DECLARAÇÃO DE CONTEÚDO -->
          ${options.items ? `
            <div style="border:1px solid #000; border-radius:3px; padding:3px 5px; margin-bottom:4px; font-size:8.5px;">
              <div style="display:flex; justify-content:space-between; font-weight:800; font-size:8px; border-bottom:1px dashed #aaa; padding-bottom:1px; margin-bottom:2px;">
                <span>Declaração de Conteúdo (${itemsList.length} itens)</span>
                <span>Volumes: ${totalQty} un.</span>
              </div>
              ${itemsList.slice(0, 2).map(it => `
                <div style="display:flex; justify-content:space-between; font-size:8px;">
                  <span>${escHtml(it.name)} ${it.size ? `(${escHtml(it.size)})` : ''}</span>
                  <span style="font-weight:800; font-family:monospace;">${escHtml(String(it.qty || 1))}x</span>
                </div>
              `).join('')}
              ${itemsList.length > 2 ? `
                <div style="font-size:7.5px; color:#555; text-align:center;">+ ${itemsList.length - 2} itens adicionais</div>
              ` : ''}
            </div>
          ` : ''}

          <!-- RODAPÉ -->
          <div style="display:flex; justify-content:space-between; align-items:flex-end; gap:6px; border-top:1px solid #000; padding-top:3px;">
            <div style="font-size:8px; color:#222; flex:1; min-width:0; line-height:1.2;">
              <strong>REMETENTE:</strong> ${escHtml(sender.razao || sender.name)} — CNPJ: ${escHtml(sender.cnpj)}<br>
              ${escHtml(sender.city)} — CEP: ${escHtml(sender.cep)} ${sender.phone ? `| Tel: ${escHtml(sender.phone)}` : ''}
            </div>
            ${options.qrcode ? `
              <div style="text-align:center; flex-shrink:0;">
                <img src="${qrUrl}" alt="QR" style="width:38px; height:38px; display:block; border:1px solid #000;" onerror="this.style.display='none';">
              </div>
            ` : ''}
          </div>

        </div>
      `;
    }

    // -- FORMATO 4 E PADRAO: TERMICA 100 x 150 mm (10x15 cm) & A4 PADRAO SUPERIOR --
    const barcodeSvg = options.barcode ? generateCode128Svg(cleanCode, 38) : '';
    return `
      <div class="shipping-label-card" style="width:100%; border:2px solid #000; background:#fff; color:#000; box-sizing:border-box; padding:10px 12px; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; text-align:left; line-height:1.25;">
        
        <!-- CABEÇALHO DA ETIQUETA: LOGO, NOME, CNPJ E DADOS DO PACOTE -->
        <div style="display:flex; justify-content:space-between; align-items:flex-start; border-bottom:2px solid #000; padding-bottom:6px; margin-bottom:6px; gap:8px;">
          <div style="flex:1; min-width:0;">
            ${options.logo ? `
              <div style="margin-bottom:3px;">
                <img src="../assets/images/logo-nt-eleganz.png" alt="NT Eleganz" style="height:26px; width:auto; max-width:130px; object-fit:contain; filter:grayscale(100%) contrast(160%);" onerror="this.style.display='none'; this.nextElementSibling.style.display='inline-block';">
                <span style="display:none; font-family:Georgia, serif; font-size:14px; font-weight:800; letter-spacing:0.08em;">NT ELEGANZ</span>
              </div>
            ` : ''}
            <div style="font-size:10.5px; font-weight:800; text-transform:uppercase; letter-spacing:0.04em;">${escHtml(sender.razao || sender.name)}</div>
            <div style="font-size:9px; color:#222; font-family:monospace;">CNPJ: ${escHtml(sender.cnpj)}</div>
          </div>
          <div style="text-align:right; flex-shrink:0;">
            <div style="display:inline-block; border:1.5px solid #000; background:#000; color:#fff; font-weight:900; font-family:monospace; font-size:14px; padding:2px 8px; border-radius:3px;">
              ${escHtml(code)}
            </div>
            <div style="font-size:9px; font-weight:800; text-transform:uppercase; margin-top:2px; letter-spacing:0.03em;">
              MODALIDADE: ${escHtml(shipName)}
            </div>
            <div style="font-size:8.5px; color:#444; margin-top:1px;">
              Data: ${escHtml(dt.date || 'Hoje')}
            </div>
          </div>
        </div>

        <!-- CÓDIGO DE BARRAS LINEAR (CODE 128) -->
        ${options.barcode ? `
          <div style="text-align:center; border-bottom:2px solid #000; padding-bottom:4px; margin-bottom:6px;">
            ${barcodeSvg}
            <div style="font-family:monospace; font-size:10px; font-weight:800; letter-spacing:2px; margin-top:2px;">
              * ${escHtml(cleanCode)} *
            </div>
          </div>
        ` : ''}

        <!-- BLOCO DESTINATÁRIO -->
        <div style="border:1.5px solid #000; border-radius:4px; padding:6px 8px; margin-bottom:6px; background:#fff;">
          <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #000; padding-bottom:2px; margin-bottom:4px;">
            <div style="font-size:10px; font-weight:900; text-transform:uppercase; letter-spacing:0.08em; background:#000; color:#fff; padding:1px 5px; display:inline-block; border-radius:2px;">
              DESTINATÁRIO
            </div>
            ${recipient.phone ? `<span style="font-size:9.5px; font-weight:700;">Tel: ${escHtml(recipient.phone)}</span>` : ''}
          </div>

          <div style="font-size:12.5px; font-weight:800; text-transform:uppercase; color:#000; margin-bottom:2px;">
            ${escHtml(recipient.name)}
          </div>
          ${recipient.cpf ? `<div style="font-size:9.5px; font-family:monospace; color:#333; margin-bottom:3px;">CPF: ${escHtml(recipient.cpf)}</div>` : ''}
          
          <div style="font-size:11px; color:#000; margin-bottom:2px;">
            <strong>${escHtml(recipient.street)}</strong>, nº <strong>${escHtml(recipient.number)}</strong>
            ${recipient.comp ? `<span style="color:#333;">(${escHtml(recipient.comp)})</span>` : ''}
          </div>
          <div style="font-size:10.5px; color:#222; margin-bottom:4px;">
            Bairro: <strong>${escHtml(recipient.neigh)}</strong> — ${escHtml(recipient.city)} / ${escHtml(recipient.state)}
          </div>

          <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:4px; margin-top:3px;">
            <div style="border:2px solid #000; background:#f4f4f5; padding:2px 8px; border-radius:3px; display:inline-block;">
              <span style="font-size:9px; font-weight:800; text-transform:uppercase; letter-spacing:0.05em; display:block; line-height:1;">CEP DE ENTREGA</span>
              <strong style="font-family:monospace; font-size:15px; font-weight:900; letter-spacing:0.05em;">${escHtml(recipient.cep)}</strong>
            </div>
            <div style="font-size:9px; text-transform:uppercase; font-weight:700; color:#333;">
              Pacote de Envio / Caixa Lacrada
            </div>
          </div>
        </div>

        <!-- DECLARAÇÃO DE CONTEÚDO DA CAIXA -->
        ${options.items ? `
          <div style="border:1.5px solid #000; border-radius:4px; padding:5px 7px; margin-bottom:6px;">
            <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #000; padding-bottom:2px; margin-bottom:3px;">
              <span style="font-size:9.5px; font-weight:800; text-transform:uppercase; letter-spacing:0.05em;">
                Declaração de Conteúdo da Caixa (${itemsList.length} ${itemsList.length === 1 ? 'item' : 'itens'})
              </span>
              <span style="font-size:9px; font-weight:700;">Volumes: ${totalQty} un.</span>
            </div>
            <table style="width:100%; border-collapse:collapse; font-size:9.5px;">
              <thead>
                <tr style="border-bottom:1px solid #ccc; text-transform:uppercase; font-size:8px; color:#555;">
                  <th style="text-align:left; padding:2px 0;">Item / Descrição da Peça</th>
                  <th style="text-align:center; padding:2px 4px; width:70px;">Tam / Cor</th>
                  <th style="text-align:right; padding:2px 0; width:30px;">Qtd</th>
                </tr>
              </thead>
              <tbody>
                ${itemsList.slice(0, 4).map(it => `
                  <tr style="border-bottom:1px dashed #eee;">
                    <td style="padding:2.5px 0; font-weight:600;">
                      ${it.brand ? `<span style="font-size:8px; text-transform:uppercase; color:#444;">${escHtml(it.brand)} </span>` : ''}
                      ${escHtml(it.name || 'Produto')}
                    </td>
                    <td style="text-align:center; padding:2.5px 4px; font-size:9px; white-space:nowrap;">
                      ${it.size ? `Tam: <strong>${escHtml(it.size)}</strong>` : ''}
                      ${it.color ? ` | ${escHtml(it.color)}` : ''}
                    </td>
                    <td style="text-align:right; padding:2.5px 0; font-weight:800; font-family:monospace;">
                      ${escHtml(String(it.qty || 1))}x
                    </td>
                  </tr>
                `).join('')}
                ${itemsList.length > 4 ? `
                  <tr>
                    <td colspan="3" style="font-size:8.5px; color:#555; text-align:center; padding:2px 0;">
                      + ${itemsList.length - 4} outros itens inclusos no volume
                    </td>
                  </tr>
                ` : ''}
              </tbody>
            </table>
          </div>
        ` : ''}

        <!-- RODAPÉ: REMETENTE & QR CODE -->
        <div style="display:flex; justify-content:space-between; align-items:flex-end; gap:6px; border-top:1.5px solid #000; padding-top:4px;">
          <div style="font-size:9px; color:#111; flex:1; min-width:0; line-height:1.25;">
            <div style="font-size:8.5px; font-weight:900; text-transform:uppercase; letter-spacing:0.05em; margin-bottom:1px;">
              REMETENTE:
            </div>
            <strong style="text-transform:uppercase;">${escHtml(sender.razao || sender.name)}</strong><br>
            ${escHtml(sender.address)}<br>
            ${escHtml(sender.city)} — CEP: ${escHtml(sender.cep)}<br>
            ${sender.phone ? `WhatsApp / SAC: ${escHtml(sender.phone)}` : ''}
          </div>

          ${options.qrcode ? `
            <div style="text-align:center; flex-shrink:0;">
              <img src="${qrUrl}" alt="QR Rastreamento" style="width:48px; height:48px; display:block; margin:0 auto; border:1px solid #000;" onerror="this.style.display='none';">
              <div style="font-size:7px; font-weight:800; text-transform:uppercase; margin-top:2px; letter-spacing:0.02em;">
                Rastrear Pedido
              </div>
            </div>
          ` : ''}
        </div>

      </div>
    `;
  }

  window.updateShippingLabelPreview = function () {
    const canvas = document.getElementById('shipping-label-canvas');
    if (!canvas || !currentShippingLabelOrder) return;

    const fmtSelect = document.getElementById('lbl-format-select');
    const formatKey = fmtSelect ? fmtSelect.value : 'termica_100x150';
    const format = SHIPPING_LABEL_FORMATS[formatKey] || SHIPPING_LABEL_FORMATS.termica_100x150;

    const options = {
      items: Boolean(document.getElementById('lbl-opt-items')?.checked),
      barcode: Boolean(document.getElementById('lbl-opt-barcode')?.checked),
      qrcode: Boolean(document.getElementById('lbl-opt-qrcode')?.checked),
      logo: Boolean(document.getElementById('lbl-opt-logo')?.checked)
    };

    const recipient = getLabelRecipientFromInputs();
    const sender = getLabelSenderFromInputs();

    if (formatKey === 'a4_padrao') {
      // Formato A4: 1 Etiqueta com Linha de Corte e Canhoto da Expedição
      canvas.style.width = '420px';
      canvas.style.minHeight = '594px';
      canvas.style.padding = '14px';

      const labelCardHtml = buildBoxLabelCardHtml(currentShippingLabelOrder, recipient, sender, options, 'a4_padrao');
      const code = currentShippingLabelOrder.code || ('#NTE-' + String(currentShippingLabelOrder.id).slice(-4).toUpperCase());

      canvas.innerHTML = `
        <div style="width:100%; height:100%; display:flex; flex-direction:column; justify-content:space-between; box-sizing:border-box;">
          
          <!-- ETIQUETA DA CAIXA (PARTE SUPERIOR) -->
          <div>
            ${labelCardHtml}
          </div>

          <!-- GUIA PONTILHADA DE CORTE -->
          <div style="margin:14px 0; text-align:center; position:relative;">
            <div style="border-top:2px dashed #64748b; width:100%; position:absolute; top:50%; left:0;"></div>
            <span style="position:relative; background:#fff; padding:2px 10px; font-size:9.5px; color:#475569; font-weight:700; text-transform:uppercase; letter-spacing:0.05em; border:1px solid #cbd5e1; border-radius:4px;">
              Linha de Corte — Recortar e colar na caixa do produto
            </span>
          </div>

          <!-- COMPROVANTE DE EXPEDIÇÃO / CANHOTO DA LOJA (PARTE INFERIOR) -->
          <div class="shipping-label-canhoto" style="border:1.5px solid #000; border-radius:4px; padding:8px 10px; background:#fafafa; font-size:10px; line-height:1.3;">
            <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #000; padding-bottom:3px; margin-bottom:5px;">
              <strong style="text-transform:uppercase; font-size:10.5px;">Comprovante de Expedição / Canhoto da Loja</strong>
              <span style="font-family:monospace; font-weight:800; font-size:11.5px;">${escHtml(code)}</span>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-bottom:6px;">
              <div>
                <strong>Cliente:</strong> ${escHtml(recipient.name)}<br>
                <strong>Destino:</strong> ${escHtml(recipient.city)} / ${escHtml(recipient.state)} - CEP: ${escHtml(recipient.cep)}
              </div>
              <div style="text-align:right;">
                <strong>Valor:</strong> ${escHtml(currentShippingLabelOrder.formattedTotalPaid || currentShippingLabelOrder.value || '—')}<br>
                <strong>Frete:</strong> ${escHtml((currentShippingLabelOrder.shipping && currentShippingLabelOrder.shipping.name) || 'Padrão')}
              </div>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-top:8px; padding-top:8px; border-top:1px dashed #ccc; font-size:9px; color:#333;">
              <div>
                Assinatura Expedição: __________________________<br>
                Data do Despacho: _____/_____/_________
              </div>
              <div>
                Assinatura Recebedor: __________________________<br>
                Doc / RG: ____________________________________
              </div>
            </div>
          </div>

        </div>
      `;
    } else if (formatKey === 'a4_dupla') {
      // 2 Etiquetas por Folha (A6)
      canvas.style.width = '420px';
      canvas.style.minHeight = '594px';
      canvas.style.padding = '12px';

      const labelCardHtml = buildBoxLabelCardHtml(currentShippingLabelOrder, recipient, sender, options, 'a4_dupla');

      canvas.innerHTML = `
        <div style="width:100%; height:100%; display:flex; flex-direction:column; justify-content:space-between; box-sizing:border-box;">
          <div>
            <div style="font-size:8.5px; color:#64748b; text-align:right; margin-bottom:2px; font-weight:700;">1ª Via — Colar na Caixa</div>
            ${labelCardHtml}
          </div>
          <div style="margin:10px 0; text-align:center; position:relative;">
            <div style="border-top:2px dashed #94a3b8; width:100%; position:absolute; top:50%; left:0;"></div>
            <span style="position:relative; background:#fff; padding:1px 8px; font-size:8.5px; color:#64748b; font-weight:700; text-transform:uppercase;">
              Divisão de Página A4 (2 Etiquetas / A6)
            </span>
          </div>
          <div>
            <div style="font-size:8.5px; color:#64748b; text-align:right; margin-bottom:2px; font-weight:700;">2ª Via — Controle de Expedição</div>
            ${labelCardHtml}
          </div>
        </div>
      `;
    } else if (formatKey === 'termica_100x100') {
      // Quadrada Compacta 100x100mm
      canvas.style.width = '380px';
      canvas.style.minHeight = '380px';
      canvas.style.padding = '6px';
      canvas.innerHTML = buildBoxLabelCardHtml(currentShippingLabelOrder, recipient, sender, options, 'termica_100x100');
    } else if (formatKey === 'termica_80mm') {
      // Bobina 80mm
      canvas.style.width = '300px';
      canvas.style.minHeight = '480px';
      canvas.style.padding = '6px';
      canvas.innerHTML = buildBoxLabelCardHtml(currentShippingLabelOrder, recipient, sender, options, 'termica_80mm');
    } else {
      // Padrão Térmica 100 x 150 mm (10x15 cm)
      canvas.style.width = '380px';
      canvas.style.minHeight = '570px';
      canvas.style.padding = '8px';
      canvas.innerHTML = buildBoxLabelCardHtml(currentShippingLabelOrder, recipient, sender, options, 'termica_100x150');
    }
  };

  function buildShippingPrintHtml(formatKey) {
    if (!currentShippingLabelOrder) return '';
    const canvas = document.getElementById('shipping-label-canvas');
    if (!canvas) return '';
    return canvas.innerHTML;
  }

  function printShippingLabelDirectly(htmlContent, pageCss) {
    let printFrame = document.getElementById('nte-shipping-print-frame');
    if (!printFrame) {
      printFrame = document.createElement('iframe');
      printFrame.id = 'nte-shipping-print-frame';
      printFrame.style.position = 'fixed';
      printFrame.style.top = '-9999px';
      printFrame.style.left = '-9999px';
      printFrame.style.width = '100px';
      printFrame.style.height = '100px';
      printFrame.style.border = 'none';
      document.body.appendChild(printFrame);
    }

    const frameDoc = printFrame.contentDocument || printFrame.contentWindow.document;
    frameDoc.open();
    frameDoc.write(`
      <!DOCTYPE html>
      <html lang="pt-BR">
      <head>
        <meta charset="UTF-8">
        <title>Etiqueta de Envio - NT Eleganz</title>
        <style>
          ${pageCss}
          * {
            box-sizing: border-box !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          html, body {
            margin: 0 !important;
            padding: 0 !important;
            background: #ffffff !important;
            color: #000000 !important;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;
          }
          img {
            max-width: 100% !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          @media print {
            body {
              margin: 0 !important;
              padding: 0 !important;
            }
            .shipping-label-card, .shipping-label-canhoto {
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }
          }
        </style>
      </head>
      <body>
        <div style="width:100%; margin:0; padding:0;">
          ${htmlContent}
        </div>
        <script>
          window.onload = function() {
            setTimeout(function() {
              window.focus();
              window.print();
            }, 300);
          };
        <\/script>
      </body>
      </html>
    `);
    frameDoc.close();
  }

  window.printCurrentShippingLabel = function () {
    if (!currentShippingLabelOrder) {
      alert('Nenhum pedido selecionado para imprimir etiqueta.');
      return;
    }
    const fmtSelect = document.getElementById('lbl-format-select');
    const formatKey = fmtSelect ? fmtSelect.value : 'termica_100x150';
    const format = SHIPPING_LABEL_FORMATS[formatKey] || SHIPPING_LABEL_FORMATS.termica_100x150;

    const printContent = buildShippingPrintHtml(formatKey);
    const pageCss = `
      @page {
        size: ${format.cssPageSize};
        margin: ${format.cssPageMargin};
      }
    `;
    printShippingLabelDirectly(printContent, pageCss);
  };

  // ── Evolution API (WhatsApp 1-Clique + Prévia Conversa + QR Code) ──
  window.__nteWppApiStatus = window.__nteWppApiStatus || {
    connected: false,
    state: 'unknown',
    phone: null,
    profileName: null,
    loaded: false
  };
  let wppQrPollTimer = null;

  function formatPhoneWhatsAppPreview(rawPhone) {
    const d = cleanPhoneDigitsBR(rawPhone);
    if (!d) return '+55 Cliente';
    if (d.length === 11) return `+55 ${d.slice(0, 2)} ${d.slice(2, 7)}-${d.slice(7)}`;
    if (d.length === 10) return `+55 ${d.slice(0, 2)} ${d.slice(2, 6)}-${d.slice(6)}`;
    return `+55 ${d}`;
  }

  function resolveWhatsAppProductImages(rawItems) {
    const list = Array.isArray(rawItems) ? rawItems : [];
    const productsCatalog = (typeof allProducts !== 'undefined' && Array.isArray(allProducts)) ? allProducts : (window.allProducts || []);
    const seenUrls = new Set();
    const resolved = [];

    list.forEach(it => {
      if (!it || typeof it !== 'object') return;
      let imgUrl = String(it.image || it.imageUrl || '').trim();
      const itemId = String(it.id || it.productId || '').trim();
      const itemName = String(it.name || it.title || '').trim();

      if (!imgUrl && productsCatalog.length > 0) {
        const match = productsCatalog.find(p =>
          (itemId && String(p.id) === itemId) ||
          (it.slug && p.slug && String(p.slug) === String(it.slug)) ||
          (itemName && p.name && String(p.name).trim().toLowerCase() === itemName.toLowerCase())
        );
        if (match) {
          imgUrl = String(match.image || (Array.isArray(match.images) && match.images[0]) || '').trim();
        }
      }

      if (!imgUrl) return;
      // Normaliza caminhos relativos vindos do checkout (/assets/... vs ../assets/...) para exibir e enviar no admin
      let displayUrl = imgUrl;
      if (displayUrl.startsWith('assets/')) {
        displayUrl = '../' + displayUrl;
      }
      if (seenUrls.has(displayUrl)) return;
      seenUrls.add(displayUrl);

      const details = [];
      if (it.size) details.push(`Tam: ${it.size}`);
      if (it.color) details.push(`Cor: ${it.color}`);
      const caption = `${it.qty || 1}x ${itemName || 'Peça NT Eleganz'}${details.length ? ' (' + details.join(' | ') + ')' : ''}`;

      resolved.push({
        url: displayUrl,
        name: itemName || 'produto',
        caption
      });
    });

    return resolved;
  }

  window.syncWhatsAppApiStatusUI = syncWhatsAppApiStatusUI;
  function syncWhatsAppApiStatusUI() {
    const st = window.__nteWppApiStatus || {};
    const connected = !!st.connected;

    const pill = document.getElementById('meio-wpp-status-pill');
    const pillText = document.getElementById('meio-wpp-status-text');
    if (pill && pillText) {
      pill.classList.remove('is-connected', 'is-disconnected', 'is-loading');
      pill.classList.add(connected ? 'is-connected' : 'is-disconnected');
      if (connected) {
        const phoneLabel = st.phone ? ` (${formatPhoneBR(st.phone) || st.phone})` : '';
        pillText.textContent = `WhatsApp API Conectado${phoneLabel}`;
      } else {
        pillText.textContent = 'WhatsApp API Desconectado (Conectar)';
      }
    }

    document.querySelectorAll('.wpp-api-quick-btn').forEach(btn => {
      if (btn.dataset.sending === '1') return;
      btn.classList.remove('is-connected', 'is-disconnected');
      btn.classList.add(connected ? 'is-connected' : 'is-disconnected');
      const labelSpan = btn.querySelector('span');
      if (labelSpan) {
        const hasImgs = btn.dataset.hasImages === '1';
        labelSpan.textContent = connected ? (hasImgs ? 'Enviar API c/ Foto' : 'Enviar via API') : 'API Desconectada';
      }
      btn.title = connected
        ? 'Enviar mensagem e fotos com 1 clique via Evolution API'
        : 'WhatsApp API desconectado — clique para conectar QR Code';
    });

    const modalApiBtn = document.getElementById('whatsapp-api-send-btn');
    const modalApiLabel = document.getElementById('whatsapp-api-send-btn-label');
    if (modalApiBtn) {
      modalApiBtn.classList.remove('is-connected', 'is-disconnected');
      modalApiBtn.classList.add(connected ? 'is-connected' : 'is-disconnected');
      if (modalApiLabel && modalApiBtn.dataset.sending !== '1') {
        modalApiLabel.textContent = connected ? 'Enviar via API' : 'API Desconectada (Conectar)';
      }
    }

    // Card de conexão na aba Configurações
    const cfgDot = document.getElementById('cfg-wpp-api-dot');
    const cfgText = document.getElementById('cfg-wpp-api-status-text');
    const cfgConnectBtn = document.getElementById('cfg-wpp-api-connect-btn');
    const cfgLogoutBtn = document.getElementById('cfg-wpp-api-logout-btn');
    const cfgQrWrap = document.getElementById('cfg-wpp-qr-wrap');
    if (cfgDot && cfgText) {
      cfgDot.style.background = connected ? '#16a34a' : '#dc2626';
      if (connected) {
        const phoneLabel = st.phone ? ` · ${formatPhoneBR(st.phone) || st.phone}` : '';
        const profileLabel = st.profileName ? ` (${st.profileName})` : '';
        cfgText.textContent = `Conectado${phoneLabel}${profileLabel}`;
        cfgText.style.color = '#15803d';
      } else {
        cfgText.textContent = 'Desconectado — Escaneie o QR Code abaixo';
        cfgText.style.color = '#dc2626';
      }
    }
    if (cfgQrWrap) {
      cfgQrWrap.style.display = connected ? 'none' : 'flex';
    }
    if (cfgConnectBtn) {
      cfgConnectBtn.style.display = connected ? 'none' : '';
      cfgConnectBtn.textContent = 'Atualizar QR Code';
    }
    if (cfgLogoutBtn) cfgLogoutBtn.style.display = connected ? '' : 'none';
  }

  window.loadWhatsAppApiStatus = async function () {
    try {
      const headers = await adminApiHeaders();
      const res = await fetch('/api/whatsapp_evolution.php?action=status', { cache: 'no-store', headers });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data && typeof data.connected === 'boolean') {
        window.__nteWppApiStatus = {
          connected: !!data.connected,
          state: data.state || (data.connected ? 'open' : 'close'),
          phone: data.phone || null,
          profileName: data.profileName || null,
          loaded: true
        };
      } else {
        window.__nteWppApiStatus = { connected: false, state: 'error', phone: null, profileName: null, loaded: true };
      }
    } catch (_) {
      window.__nteWppApiStatus = { connected: false, state: 'error', phone: null, profileName: null, loaded: true };
    }
    syncWhatsAppApiStatusUI();
    return window.__nteWppApiStatus;
  };

  async function dispatchWhatsAppViaApi({ phone, message, images, checkoutId }) {
    const clean = cleanPhoneDigitsBR(phone);
    if (clean.length < 10) {
      throw new Error('Informe um número de WhatsApp válido com DDD.');
    }
    const headers = await adminApiHeaders({ 'Content-Type': 'application/json' });
    const res = await fetch('/api/whatsapp_evolution.php?action=send', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        phone: clean,
        message: message || '',
        images: Array.isArray(images) ? images : [],
        checkoutId: checkoutId || ''
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      if (data && data.disconnected) {
        window.__nteWppApiStatus.connected = false;
        window.__nteWppApiStatus.state = data.state || 'close';
        syncWhatsAppApiStatusUI();
      }
      const err = new Error(data?.error || 'Falha ao enviar mensagem pela Evolution API');
      err.disconnected = !!data?.disconnected;
      throw err;
    }
    return data;
  }

  window.sendMeioCaminhoApiQuick = async function (checkoutId, btnEl) {
    if (!window.__nteWppApiStatus.loaded) {
      await loadWhatsAppApiStatus();
    }
    if (!window.__nteWppApiStatus.connected) {
      showToast('info', 'WhatsApp API desconectado', 'Leia o QR Code para habilitar o envio com 1 clique.');
      openWhatsAppQrModal();
      return;
    }

    const list = window.allMeioCaminho || allMeioCaminho || [];
    const c = list.find(x => String(x.id) === String(checkoutId));
    if (!c) {
      showToast('error', 'Registro não encontrado', 'Atualize a lista de Meio Caminho.');
      return;
    }

    const cartItems = parseMeioCaminhoCartItems(c);
    const images = resolveWhatsAppProductImages(cartItems);
    const message = buildMeioCaminhoGreeting(c, cartItems);

    const prevHtml = btnEl ? btnEl.innerHTML : '';
    if (btnEl) {
      btnEl.dataset.sending = '1';
      btnEl.disabled = true;
      btnEl.innerHTML = '<span>Enviando...</span>';
    }

    try {
      const result = await dispatchWhatsAppViaApi({
        phone: c.phone,
        message,
        images,
        checkoutId: c.id
      });
      if (c.status !== 'recuperado' && !c.recovered) {
        c.status = 'contatado';
      }
      try { localStorage.setItem('nte_meio_caminho_cache', JSON.stringify(allMeioCaminho)); } catch (_) {}
      renderMeioCaminhoTable();
      const mediaNote = result.sentMediaCount > 0 ? ` com ${result.sentMediaCount} foto(s)` : '';
      showToast('check', 'Mensagem enviada via API!', `Enviado${mediaNote} para ${c.name || formatPhoneBR(c.phone)}.`);
    } catch (err) {
      if (err.disconnected) {
        showToast('error', 'WhatsApp desconectado', err.message);
        openWhatsAppQrModal();
      } else {
        showToast('error', 'Erro ao enviar via API', err.message);
      }
    } finally {
      if (btnEl && btnEl.isConnected) {
        delete btnEl.dataset.sending;
        btnEl.disabled = false;
        btnEl.innerHTML = prevHtml;
        syncWhatsAppApiStatusUI();
      }
    }
  };

  window.openWhatsAppQrModal = async function () {
    const modal = document.getElementById('whatsapp-qr-modal');
    const body = document.getElementById('whatsapp-qr-body');
    const refreshBtn = document.getElementById('whatsapp-qr-refresh-btn');
    if (!modal || !body) return;

    modal.classList.add('open', 'active');
    body.innerHTML = '<div style="padding:24px 0; font-size:13px; color:var(--text-muted);">Consultando Evolution API na VPS...</div>';

    const status = await loadWhatsAppApiStatus();
    if (status.connected) {
      if (refreshBtn) refreshBtn.style.display = 'none';
      const phoneLabel = status.phone ? formatPhoneWhatsAppPreview(status.phone) : 'Número conectado';
      body.innerHTML = `
        <div style="display:flex; flex-direction:column; align-items:center; gap:14px; padding:10px 0;">
          <div style="width:56px; height:56px; border-radius:50%; background:rgba(22,163,74,0.12); color:#16a34a; display:flex; align-items:center; justify-content:center;">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
          </div>
          <div>
            <div style="font-size:16px; font-weight:700; color:#15803d;">WhatsApp API Conectado</div>
            <div style="font-size:13px; color:var(--text-secondary); margin-top:4px;">${escHtml(status.profileName || 'NT Eleganz')} — ${escHtml(phoneLabel)}</div>
          </div>
          <p style="font-size:12px; color:var(--text-muted); margin:0; max-width:340px;">
            Os botões no Meio Caminho estão verdes e enviam mensagem com fotos direto em 1 clique.
          </p>
          <button type="button" class="btn btn-danger btn-sm" onclick="logoutWhatsAppApi()">Desconectar Número</button>
        </div>
      `;
      return;
    }

    if (refreshBtn) refreshBtn.style.display = '';
    await refreshWhatsAppQrCode();

    if (wppQrPollTimer) clearInterval(wppQrPollTimer);
    wppQrPollTimer = setInterval(async () => {
      const m = document.getElementById('whatsapp-qr-modal');
      if (!m || !m.classList.contains('open')) {
        clearInterval(wppQrPollTimer);
        wppQrPollTimer = null;
        return;
      }
      const st = await loadWhatsAppApiStatus();
      if (st.connected) {
        clearInterval(wppQrPollTimer);
        wppQrPollTimer = null;
        closeWhatsAppQrModal();
        renderMeioCaminhoTable();
        showToast('check', 'WhatsApp API Conectado!', 'Agora você pode enviar com fotos direto em 1 clique.');
      }
    }, 3000);
  };

  let cfgWppPollTimer = null;

  async function fetchWhatsAppQrCodePayload() {
    const headers = await adminApiHeaders({ 'Content-Type': 'application/json' });
    const res = await fetch('/api/whatsapp_evolution.php?action=connect', {
      method: 'POST',
      headers,
      body: '{}'
    });
    const data = await res.json().catch(() => ({}));
    if (data.connected) {
      await loadWhatsAppApiStatus();
      return { connected: true, data };
    }
    if (!res.ok || !data.qrBase64) {
      throw new Error(data.error || 'QR Code ainda não disponível. Tente atualizar em alguns segundos.');
    }
    return { connected: false, data };
  }

  function renderWhatsAppQrContent(container, data, imgSize = 230) {
    if (!container) return;
    const src = data.qrBase64.startsWith('data:image') ? data.qrBase64 : `data:image/png;base64,${data.qrBase64}`;
    container.innerHTML = `
      <div style="display:flex; flex-direction:column; align-items:center; gap:10px; width:100%;">
        <div style="background:#ffffff; padding:10px; border-radius:12px; border:1px solid var(--border); box-shadow:0 4px 14px rgba(0,0,0,0.08);">
          <img src="${src}" alt="QR Code WhatsApp Evolution API" style="width:${imgSize}px; height:${imgSize}px; display:block;" />
        </div>
        ${data.pairingCode ? `<div style="font-size:12px; color:var(--text-primary);">Código de pareamento: <strong style="font-family:monospace; letter-spacing:0.1em;">${escHtml(data.pairingCode)}</strong></div>` : ''}
        <div style="font-size:12px; color:var(--text-secondary); line-height:1.45; max-width:340px;">
          Abra o WhatsApp no celular da loja, toque em <strong>Aparelhos conectados &gt; Conectar aparelho</strong> e aponte a câmera para o QR Code acima.
        </div>
        <div style="font-size:11px; color:var(--text-muted);">Aguardando leitura automaticamente...</div>
      </div>
    `;
  }

  function startSettingsWhatsAppPoll() {
    if (cfgWppPollTimer) clearInterval(cfgWppPollTimer);
    cfgWppPollTimer = setInterval(async () => {
      const panel = document.getElementById('panel-configuracoes');
      if (!panel || !panel.classList.contains('active')) {
        clearInterval(cfgWppPollTimer);
        cfgWppPollTimer = null;
        return;
      }
      const st = await loadWhatsAppApiStatus();
      if (st.connected) {
        clearInterval(cfgWppPollTimer);
        cfgWppPollTimer = null;
        renderMeioCaminhoTable();
        showToast('check', 'WhatsApp API Conectado!', 'Agora você pode enviar com fotos direto em 1 clique.');
      }
    }, 3000);
  }

  window.initSettingsWhatsAppSection = async function () {
    const st = await loadWhatsAppApiStatus();
    if (!st.connected) {
      await refreshSettingsWhatsAppQrCode();
      startSettingsWhatsAppPoll();
    } else if (cfgWppPollTimer) {
      clearInterval(cfgWppPollTimer);
      cfgWppPollTimer = null;
    }
  };

  window.refreshSettingsWhatsAppQrCode = async function () {
    const wrap = document.getElementById('cfg-wpp-qr-wrap');
    if (!wrap) return;
    wrap.style.display = 'flex';
    wrap.innerHTML = '<div style="padding:18px 0; font-size:12.5px; color:var(--text-muted);">Gerando QR Code na Evolution API...</div>';
    try {
      const result = await fetchWhatsAppQrCodePayload();
      if (result.connected) {
        renderMeioCaminhoTable();
        return;
      }
      renderWhatsAppQrContent(wrap, result.data, 200);
      startSettingsWhatsAppPoll();
    } catch (err) {
      wrap.innerHTML = `<div style="padding:12px; color:#dc2626; font-size:12.5px;">${escHtml(err.message)}</div>`;
    }
  };

  window.refreshWhatsAppQrCode = async function () {
    const body = document.getElementById('whatsapp-qr-body');
    if (!body) return;
    body.innerHTML = '<div style="padding:24px 0; font-size:13px; color:var(--text-muted);">Gerando QR Code na Evolution API...</div>';
    try {
      const result = await fetchWhatsAppQrCodePayload();
      if (result.connected) {
        openWhatsAppQrModal();
        return;
      }
      renderWhatsAppQrContent(body, result.data, 230);
    } catch (err) {
      body.innerHTML = `<div style="padding:18px; color:#dc2626; font-size:13px;">${escHtml(err.message)}</div>`;
    }
  };

  window.logoutWhatsAppApi = async function () {
    const logoutBtn = document.getElementById('cfg-wpp-api-logout-btn');
    if (logoutBtn) {
      logoutBtn.disabled = true;
      logoutBtn.textContent = 'Desconectando...';
    }
    try {
      const headers = await adminApiHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch('/api/whatsapp_evolution.php?action=logout', { method: 'POST', headers, body: '{}' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || 'Falha ao desconectar WhatsApp.');
      }
      wppApiStatus = { connected: false, state: 'close', number: null, profileName: null };
      updateSettingsWhatsAppUi();
      renderMeioCaminhoTable();
      showToast('check', 'WhatsApp desconectado', 'Você pode conectar outro número quando quiser.');
      const qrModal = document.getElementById('whatsapp-qr-modal');
      if (qrModal && qrModal.classList.contains('open')) {
        openWhatsAppQrModal();
      }
      const cfgPanel = document.getElementById('panel-configuracoes');
      if (cfgPanel && cfgPanel.classList.contains('active')) {
        await refreshSettingsWhatsAppQrCode();
      }
    } catch (err) {
      showToast('error', 'Erro ao desconectar', err.message);
    } finally {
      if (logoutBtn) {
        logoutBtn.disabled = false;
        logoutBtn.textContent = 'Desconectar';
      }
    }
  };

  window.closeWhatsAppQrModal = function () {
    if (wppQrPollTimer) {
      clearInterval(wppQrPollTimer);
      wppQrPollTimer = null;
    }
    const modal = document.getElementById('whatsapp-qr-modal');
    if (modal) {
      modal.classList.remove('open', 'active');
    }
  };

  // ── WhatsApp Modal (Modelos, Prévia Estilo WhatsApp e Envio API) ──
  window.__activeWhatsAppTarget = null;

  window.openWhatsAppModalForOrder = function (orderId) {
    const o = allOrders.find(item => String(item.id) === String(orderId));
    if (o) {
      openWhatsAppModal({
        client: o.client,
        phone: o.phone || (o.raw_data && o.raw_data.phone),
        email: o.email || (o.raw_data && o.raw_data.email),
        orderCode: o.code,
        items: o.items,
        status: o.status,
        value: o.value,
        orderId: o.id
      });
    } else {
      openWhatsAppModal({ orderId });
    }
  };

  window.openWhatsAppModalForCustomer = function (customerKey) {
    const c = allCustomers.find(item => item.key === customerKey);
    if (c) {
      openWhatsAppModal({
        client: c.name,
        phone: c.cleanPhone || c.phone,
        email: c.email
      });
    }
  };

  window.openWhatsAppModalForMeioCaminho = function (checkoutId) {
    const list = window.allMeioCaminho || allMeioCaminho || [];
    const c = list.find(item => String(item.id) === String(checkoutId));
    if (!c) {
      showToast('error', 'Registro não encontrado', 'Atualize a tabela do Meio Caminho.');
      return;
    }
    const cartItems = parseMeioCaminhoCartItems(c);
    const isRecovered = (c.status === 'recuperado' || c.recovered || c.finalizado);
    const isPendingPayment = (c.status === 'pagamento_pendente' || (c.orderCode && !isRecovered));

    openWhatsAppModal({
      mode: 'meio_caminho',
      checkoutId: c.id,
      client: c.name || 'Cliente',
      phone: c.phone || '',
      email: c.email || '',
      orderCode: c.orderCode || '',
      items: cartItems,
      status: c.status || '',
      value: c.total || '',
      isPendingPayment,
      defaultMessage: buildMeioCaminhoGreeting(c, cartItems)
    });
  };

  window.updateWhatsAppPreview = function () {
    const phoneInput = document.getElementById('whatsapp-target-phone')?.value || '';
    const messageInput = document.getElementById('whatsapp-custom-message')?.value || '';
    const phonePreviewEl = document.getElementById('whatsapp-preview-phone-label');
    const bubblesEl = document.getElementById('whatsapp-preview-bubbles');
    if (!bubblesEl) return;

    if (phonePreviewEl) {
      phonePreviewEl.textContent = formatPhoneWhatsAppPreview(phoneInput || window.__activeWhatsAppTarget?.phone || '');
    }

    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const timeStr = `${hh}:${mm}`;
    const doubleCheckSvg = `<svg width="14" height="10" viewBox="0 0 18 11" fill="none"><path d="M1 5.8L4.5 9.3L12 1.8" stroke="#53bdeb" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M6.2 9.3L13.7 1.8" stroke="#53bdeb" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

    const selectedImages = getSelectedWhatsAppModalImages();
    const safeMsgHtml = escHtml(messageInput || 'Digite sua mensagem para visualizar aqui...');

    if (selectedImages.length === 0) {
      bubblesEl.innerHTML = `
        <div class="wpp-phone-bubble-out">
          <div class="wpp-phone-bubble-text">${safeMsgHtml}</div>
          <div class="wpp-phone-bubble-meta"><span>${timeStr}</span>${doubleCheckSvg}</div>
        </div>
      `;
      return;
    }

    bubblesEl.innerHTML = selectedImages.map((img, idx) => {
      const cap = idx === 0 ? safeMsgHtml : escHtml(img.caption || img.name || '');
      return `
        <div class="wpp-phone-bubble-out">
          <img src="${escHtml(img.url)}" alt="${escHtml(img.name || 'Produto')}" class="wpp-phone-bubble-img" onerror="this.style.display='none'" />
          ${cap ? `<div class="wpp-phone-bubble-text">${cap}</div>` : ''}
          <div class="wpp-phone-bubble-meta"><span>${timeStr}</span>${doubleCheckSvg}</div>
        </div>
      `;
    }).join('');
  };

  function getSelectedWhatsAppModalImages() {
    const target = window.__activeWhatsAppTarget;
    if (!target || !Array.isArray(target.mediaImages)) return [];
    const checkboxes = document.querySelectorAll('#whatsapp-media-selector input[type="checkbox"]');
    if (!checkboxes.length) return target.mediaImages;
    const selected = [];
    checkboxes.forEach(cb => {
      if (cb.checked) {
        const idx = parseInt(cb.value, 10);
        if (!Number.isNaN(idx) && target.mediaImages[idx]) {
          selected.push(target.mediaImages[idx]);
        }
      }
    });
    return selected;
  }

  window.toggleWhatsAppMediaChip = function (checkboxEl) {
    const chip = checkboxEl?.closest('.wpp-product-media-chip');
    if (chip) {
      chip.classList.toggle('is-selected', !!checkboxEl.checked);
    }
    updateWhatsAppPreview();
  };

  window.openWhatsAppModal = function (options = {}) {
    const modal = document.getElementById('whatsapp-modal');
    const title = document.getElementById('whatsapp-modal-title');
    const subtitle = document.getElementById('whatsapp-modal-subtitle');
    const body = document.getElementById('whatsapp-modal-body');
    if (!modal || !body) return;

    const client = (options.client || 'Cliente').trim();
    const clientFirstName = client.split(' ')[0] || 'Cliente';
    const phone = options.phone || '';
    const cleanPhone = cleanPhoneDigitsBR(phone);
    const orderCode = options.orderCode || '';
    const items = options.items || [];
    const status = options.status || '';
    const value = options.value || '';
    const isMeioCaminho = options.mode === 'meio_caminho';
    const mediaImages = resolveWhatsAppProductImages(Array.isArray(items) ? items : []);

    let itemsText = '';
    if (Array.isArray(items) && items.length > 0) {
      itemsText = items.map(it => `${it.qty || 1}x ${it.brand ? it.brand + ' — ' : ''}${it.name || it.title || 'peça'}${it.size ? ' (Tam: ' + it.size + ')' : ''}${it.color ? ' (' + it.color + ')' : ''}`).join(', ');
    } else if (typeof items === 'string' && items) {
      itemsText = items;
    } else {
      itemsText = 'peças exclusivas NT Eleganz';
    }

    const orderRef = orderCode ? ` ${orderCode}` : '';
    const valText = value ? `\nValor total: ${value}` : '';

    const templates = isMeioCaminho ? {
      prospeccao: options.defaultMessage || `Olá ${clientFirstName}! Tudo bem? Vi que você começou seu pedido de ${itemsText} na NT Eleganz mas parou antes de concluir. Estou enviando a foto da peça para facilitar. Posso te ajudar com alguma dúvida sobre o tamanho, frete ou formas de pagamento?`,
      pix_pendente: `Olá ${clientFirstName}! Tudo bem? Vi que seu pedido${orderRef} na NT Eleganz${value ? ' no valor de ' + value : ''} foi gerado e está aguardando a confirmação do pagamento. Posso te enviar uma nova chave Pix Copia e Cola ou ajudar na aprovação imediata?`,
      urgencia: `Olá ${clientFirstName}! Tudo bem? Passando para avisar que ainda temos a peça ${itemsText} separada no seu carrinho, mas nosso estoque gira bem rápido. Quer que eu te ajude a finalizar agora mesmo?`,
      atendimento: `Olá ${clientFirstName}! Tudo bem? Aqui é da equipe NT Eleganz. Vi seu interesse em ${itemsText} e estou por aqui para tirar qualquer dúvida de medidas, envio ou pagamento.`,
      personalizada: `Olá ${clientFirstName}!\n\n`
    } : {
      confirmacao: `Olá, ${clientFirstName}! Tudo bem?\n\nAqui é da equipe NT Eleganz. Confirmamos com sucesso o recebimento do seu pedido${orderRef} em nosso sistema:\n${itemsText}${valText}\n\nJá estamos cuidando da preparação das suas peças com todo o padrão de excelência e exclusividade da nossa marca. Caso tenha alguma preferência ou dúvida sobre o envio, estamos à sua total disposição por aqui!`,
      followup: `Olá, ${clientFirstName}! Tudo bem?\n\nAqui é da equipe NT Eleganz. Notamos que você iniciou o pedido${orderRef} em nosso site com as peças:\n${itemsText}.\n\nComo trabalhamos com coleções exclusivas e tiragem limitada, separamos o seu pedido com prioridade especial.\n\nGostaria de tirar alguma dúvida sobre tamanho, caimento, prazo de envio ou formas de pagamento para concluirmos seu pedido? Estamos à sua total disposição!`,
      envio: `Olá, ${clientFirstName}! Tudo bem?\n\nTemos ótimas notícias sobre o seu pedido${orderRef} na NT Eleganz: suas peças já foram preparadas com todo cuidado e já estão em fase de despacho e entrega!\n\nLogo você receberá seu pacote no conforto da sua casa. Qualquer dúvida ou se precisar do código de rastreamento detalhado, estamos aqui para te ajudar.`,
      posvenda: `Olá, ${clientFirstName}! Tudo bem?\n\nVimos que seu pedido${orderRef} na NT Eleganz foi entregue com sucesso! Esperamos que as peças tenham atendido plenamente suas expectativas em sofisticação, conforto e caimento.\n\nComo foi sua experiência com a nossa loja? Adoraríamos ouvir seu feedback. Conte sempre conosco para suas próximas escolhas!`,
      atendimento: `Olá, ${clientFirstName}! Tudo bem?\n\nAqui é da equipe de atendimento da NT Eleganz. Em que podemos te ajudar hoje a respeito das suas compras ou dúvidas em nossa loja? Estamos à sua total disposição!`,
      personalizada: `Olá, ${clientFirstName}!\n\n`
    };

    window.__activeWhatsAppTarget = {
      client,
      phone: cleanPhone,
      orderCode,
      checkoutId: options.checkoutId || '',
      templates,
      mediaImages
    };

    let defaultKey = isMeioCaminho ? (options.isPendingPayment ? 'pix_pendente' : 'prospeccao') : 'confirmacao';
    if (!isMeioCaminho) {
      if (status === 'enviado') defaultKey = 'envio';
      else if (status === 'entregue') defaultKey = 'posvenda';
      else if (options.isFollowUp || (!status && orderCode)) defaultKey = 'followup';
    }

    title.innerHTML = `Mensagem WhatsApp: <span style="color:var(--text-primary); font-weight:700;">${escHtml(client)}</span>`;
    if (subtitle) {
      subtitle.textContent = isMeioCaminho
        ? `Recuperação de Meio Caminho${orderCode ? ' (' + orderCode + ')' : ''} — Edite, confira a prévia e envie com 1 clique via API`
        : (orderCode ? `Pedido ${orderCode} — Selecione um modelo ou edite antes de enviar` : 'Selecione um modelo de mensagem ou edite antes de enviar');
    }

    const templateButtonsHtml = isMeioCaminho ? `
      <button type="button" class="btn btn-sm ${defaultKey === 'prospeccao' ? 'btn-primary' : 'btn-outline'}" onclick="selectWhatsAppTemplate('prospeccao', this)">Prospecção c/ Fotos</button>
      <button type="button" class="btn btn-sm ${defaultKey === 'pix_pendente' ? 'btn-primary' : 'btn-outline'}" onclick="selectWhatsAppTemplate('pix_pendente', this)">Pix / Pgto Pendente</button>
      <button type="button" class="btn btn-sm ${defaultKey === 'urgencia' ? 'btn-primary' : 'btn-outline'}" onclick="selectWhatsAppTemplate('urgencia', this)">Reserva / Estoque</button>
      <button type="button" class="btn btn-sm ${defaultKey === 'atendimento' ? 'btn-primary' : 'btn-outline'}" onclick="selectWhatsAppTemplate('atendimento', this)">Atendimento Direto</button>
      <button type="button" class="btn btn-sm ${defaultKey === 'personalizada' ? 'btn-primary' : 'btn-outline'}" onclick="selectWhatsAppTemplate('personalizada', this)">Personalizada</button>
    ` : `
      <button type="button" class="btn btn-sm ${defaultKey === 'confirmacao' ? 'btn-primary' : 'btn-outline'}" onclick="selectWhatsAppTemplate('confirmacao', this)">Confirmação de Pedido</button>
      <button type="button" class="btn btn-sm ${defaultKey === 'followup' ? 'btn-primary' : 'btn-outline'}" onclick="selectWhatsAppTemplate('followup', this)">Follow-up de Venda</button>
      <button type="button" class="btn btn-sm ${defaultKey === 'envio' ? 'btn-primary' : 'btn-outline'}" onclick="selectWhatsAppTemplate('envio', this)">Atualização de Envio</button>
      <button type="button" class="btn btn-sm ${defaultKey === 'posvenda' ? 'btn-primary' : 'btn-outline'}" onclick="selectWhatsAppTemplate('posvenda', this)">Pós-Venda / Conclusão</button>
      <button type="button" class="btn btn-sm ${defaultKey === 'atendimento' ? 'btn-primary' : 'btn-outline'}" onclick="selectWhatsAppTemplate('atendimento', this)">Atendimento Geral</button>
      <button type="button" class="btn btn-sm ${defaultKey === 'personalizada' ? 'btn-primary' : 'btn-outline'}" onclick="selectWhatsAppTemplate('personalizada', this)">Personalizada</button>
    `;

    const mediaSelectorHtml = mediaImages.length > 0 ? `
      <div style="margin-bottom:14px;">
        <label style="display:block; font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:var(--text-muted); margin-bottom:8px;">Fotos dos Produtos para Enviar Junto (Evolution API):</label>
        <div class="wpp-product-media-list" id="whatsapp-media-selector">
          ${mediaImages.map((img, idx) => `
            <label class="wpp-product-media-chip ${isMeioCaminho ? 'is-selected' : ''}">
              <input type="checkbox" value="${idx}" ${isMeioCaminho ? 'checked' : ''} onchange="toggleWhatsAppMediaChip(this)">
              <img src="${escHtml(img.url)}" alt="${escHtml(img.name)}" onerror="this.style.display='none'">
              <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:175px;">${escHtml(img.caption || img.name)}</span>
            </label>
          `).join('')}
        </div>
      </div>
    ` : '';

    body.innerHTML = `
      <div class="wpp-modal-grid">
        <div class="wpp-editor-col">
          <div style="background:var(--bg-hover, #f8f8f8); border:1px solid var(--border); border-radius:12px; padding:12px 14px; margin-bottom:14px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
            <div style="display:flex; align-items:center; gap:10px;">
              <div style="width:34px; height:34px; border-radius:50%; background:rgba(37,211,102,0.12); color:#168a3f; display:flex; align-items:center; justify-content:center; flex-shrink:0;">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>
              </div>
              <div>
                <div style="font-weight:600; font-size:13.5px; color:var(--text-primary);">${escHtml(client)}</div>
                <div style="font-size:11.5px; color:var(--text-secondary); margin-top:2px;">
                  ${orderCode ? `<span class="badge badge-gold" style="font-family:monospace; margin-right:6px; font-size:10.5px;">${escHtml(orderCode)}</span>` : ''}
                  <span>${escHtml(formatPhoneBR(phone) || 'Telefone não informado')}</span>
                </div>
              </div>
            </div>
            <div style="display:flex; align-items:center; gap:6px;">
              <label style="font-size:10.5px; font-weight:600; color:var(--text-muted); text-transform:uppercase;">WhatsApp:</label>
              <input type="text" id="whatsapp-target-phone" value="${escHtml(cleanPhone)}" placeholder="Ex: 31999999999" class="form-control" style="width:142px; padding:6px 10px; font-size:12px; font-family:monospace;" oninput="updateWhatsAppPreview()">
            </div>
          </div>

          <div style="margin-bottom:12px;">
            <label style="display:block; font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:var(--text-muted); margin-bottom:7px;">Modelos Prontos de Mensagem:</label>
            <div style="display:flex; gap:6px; flex-wrap:wrap;" id="whatsapp-template-pills">
              ${templateButtonsHtml}
            </div>
          </div>

          ${mediaSelectorHtml}

          <div>
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
              <label style="font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:var(--text-muted);">Mensagem (Edite livremente se desejar):</label>
              <span style="font-size:11px; color:var(--text-muted);" id="whatsapp-char-count">0 caracteres</span>
            </div>
            <textarea id="whatsapp-custom-message" class="form-control" style="min-height:150px; font-size:13px; line-height:1.5; padding:12px; resize:vertical; background:var(--bg-input); color:var(--text-primary); border:1px solid var(--border);" oninput="updateWhatsAppCharCount(); updateWhatsAppPreview();">${escHtml(templates[defaultKey] || '')}</textarea>
          </div>
        </div>

        <div class="wpp-preview-col">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
            <label style="font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:var(--text-muted);">Prévia no WhatsApp do Cliente</label>
            <span style="font-size:10.5px; color:var(--text-muted);">Atualização em tempo real</span>
          </div>
          <div class="wpp-phone-preview" id="whatsapp-phone-preview">
            <div class="wpp-phone-topbar">
              <div class="wpp-phone-topbar-left">
                <div class="wpp-phone-back">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 18 9 12 15 6"/></svg>
                  <span>425</span>
                </div>
                <div class="wpp-phone-avatar">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 12c2.7 0 4.8-2.1 4.8-4.8S14.7 2.4 12 2.4 7.2 4.5 7.2 7.2 9.3 12 12 12zm0 2.4c-3.2 0-9.6 1.6-9.6 4.8v2.4h19.2v-2.4c0-3.2-6.4-4.8-9.6-4.8z"/></svg>
                </div>
                <div class="wpp-phone-contact">
                  <div class="wpp-phone-number" id="whatsapp-preview-phone-label">${escHtml(formatPhoneWhatsAppPreview(cleanPhone))}</div>
                  <div class="wpp-phone-sub">Toque para adicionar aos contatos</div>
                </div>
              </div>
              <div class="wpp-phone-topbar-icons">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
              </div>
            </div>

            <div class="wpp-phone-chat-bg">
              <div class="wpp-phone-watermark">NT ELEGANZ</div>
              <div class="wpp-phone-date-pill">Hoje</div>
              <div class="wpp-phone-e2e-banner">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" style="vertical-align:-1px; margin-right:3px;"><path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z"/></svg>
                As mensagens e ligações são protegidas com a criptografia de ponta a ponta. Somente as pessoas que fazem parte da conversa podem ler, ouvir e compartilhar esse conteúdo. <strong>Saiba mais</strong>
              </div>
              <div class="wpp-phone-bubbles" id="whatsapp-preview-bubbles"></div>
            </div>

            <div class="wpp-phone-composer">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#d1d5db" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
              <div class="wpp-phone-input-fake">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>
              </div>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#d1d5db" stroke-width="2"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#d1d5db" stroke-width="2"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg>
            </div>
          </div>
        </div>
      </div>
    `;

    updateWhatsAppCharCount();
    updateWhatsAppPreview();
    syncWhatsAppApiStatusUI();
    void loadWhatsAppApiStatus();
    modal.classList.add('open');
    modal.classList.add('active');
  };

  window.selectWhatsAppTemplate = function (key, btnEl) {
    if (!window.__activeWhatsAppTarget || !window.__activeWhatsAppTarget.templates) return;
    const txt = window.__activeWhatsAppTarget.templates[key] || '';
    const textarea = document.getElementById('whatsapp-custom-message');
    if (textarea) {
      textarea.value = txt;
      updateWhatsAppCharCount();
      updateWhatsAppPreview();
    }
    const container = document.getElementById('whatsapp-template-pills');
    if (container) {
      container.querySelectorAll('button').forEach(b => {
        b.classList.remove('btn-primary');
        b.classList.add('btn-outline');
      });
    }
    if (btnEl) {
      btnEl.classList.remove('btn-outline');
      btnEl.classList.add('btn-primary');
    }
  };

  window.updateWhatsAppCharCount = function () {
    const el = document.getElementById('whatsapp-custom-message');
    const countEl = document.getElementById('whatsapp-char-count');
    if (el && countEl) {
      countEl.textContent = `${el.value.length} caracteres`;
    }
  };

  window.closeWhatsAppModal = function () {
    const modal = document.getElementById('whatsapp-modal');
    if (modal) {
      modal.classList.remove('open');
      modal.classList.remove('active');
    }
  };

  window.copyWhatsAppMessage = function () {
    const text = document.getElementById('whatsapp-custom-message')?.value || '';
    if (!text) {
      alert('Nenhuma mensagem para copiar.');
      return;
    }
    navigator.clipboard.writeText(text);
    showToast('check', 'Mensagem copiada!', 'Cole diretamente na conversa com o cliente.');
  };

  window.sendWhatsAppMessage = function () {
    let rawPhone = document.getElementById('whatsapp-target-phone')?.value || '';
    let digits = cleanPhoneDigitsBR(rawPhone);
    if (digits.length < 8) {
      alert('Por favor, informe um número de telefone WhatsApp válido com DDD.');
      document.getElementById('whatsapp-target-phone')?.focus();
      return;
    }
    const countryPhone = '55' + digits;
    const text = document.getElementById('whatsapp-custom-message')?.value || '';
    const encoded = encodeURIComponent(text);
    window.open(`https://wa.me/${countryPhone}?text=${encoded}`, '_blank');
    if (window.__activeWhatsAppTarget?.checkoutId) {
      markMeioCaminhoContacted(window.__activeWhatsAppTarget.checkoutId);
    }
    closeWhatsAppModal();
    showToast('whatsapp', 'WhatsApp aberto!', 'Conversa iniciada com o cliente.');
  };

  window.sendWhatsAppViaApiFromModal = async function () {
    if (!window.__nteWppApiStatus.loaded) {
      await loadWhatsAppApiStatus();
    }
    if (!window.__nteWppApiStatus.connected) {
      showToast('info', 'WhatsApp API desconectado', 'Leia o QR Code para habilitar o envio pela API.');
      openWhatsAppQrModal();
      return;
    }

    const rawPhone = document.getElementById('whatsapp-target-phone')?.value || '';
    const digits = cleanPhoneDigitsBR(rawPhone);
    if (digits.length < 10) {
      showToast('error', 'Telefone inválido', 'Informe um número de WhatsApp válido com DDD.');
      document.getElementById('whatsapp-target-phone')?.focus();
      return;
    }

    const message = (document.getElementById('whatsapp-custom-message')?.value || '').trim();
    const images = getSelectedWhatsAppModalImages();
    if (!message && images.length === 0) {
      showToast('error', 'Mensagem vazia', 'Digite uma mensagem ou selecione ao menos uma imagem.');
      return;
    }

    const btn = document.getElementById('whatsapp-api-send-btn');
    const label = document.getElementById('whatsapp-api-send-btn-label');
    if (btn) {
      btn.dataset.sending = '1';
      btn.disabled = true;
    }
    if (label) label.textContent = 'Enviando...';

    try {
      const target = window.__activeWhatsAppTarget || {};
      const result = await dispatchWhatsAppViaApi({
        phone: digits,
        message,
        images,
        checkoutId: target.checkoutId || ''
      });

      if (target.checkoutId) {
        const list = window.allMeioCaminho || allMeioCaminho || [];
        const mcItem = list.find(x => String(x.id) === String(target.checkoutId));
        if (mcItem && mcItem.status !== 'recuperado' && !mcItem.recovered) {
          mcItem.status = 'contatado';
        }
        try { localStorage.setItem('nte_meio_caminho_cache', JSON.stringify(allMeioCaminho)); } catch (_) {}
        renderMeioCaminhoTable();
      }

      closeWhatsAppModal();
      const mediaNote = result.sentMediaCount > 0 ? ` com ${result.sentMediaCount} foto(s)` : '';
      showToast('check', 'Mensagem enviada via API!', `Enviada${mediaNote} para ${target.client || formatPhoneBR(digits)}.`);
    } catch (err) {
      if (err.disconnected) {
        showToast('error', 'WhatsApp desconectado', err.message);
        openWhatsAppQrModal();
      } else {
        showToast('error', 'Erro ao enviar via API', err.message);
      }
    } finally {
      if (btn) {
        delete btn.dataset.sending;
        btn.disabled = false;
      }
      syncWhatsAppApiStatusUI();
    }
  };

  // ══════════════════════════════════════════
  //  CUSTOMERS (CLIENTES) MANAGEMENT
  // ══════════════════════════════════════════
  let allCustomers = [];

  function aggregateCustomersFromOrders(orders) {
    const map = new Map();

    (orders || []).forEach(order => {
      const phoneDigits = String(order.phone || '').replace(/\D/g, '');
      const rawEmail = (order.email || (order.raw_data && order.raw_data.email) || '').trim();
      const emailNorm = rawEmail.toLowerCase();
      const clientName = (order.client || 'Cliente do site').trim();

      let key = '';
      if (phoneDigits && phoneDigits.length >= 8) {
        key = `phone:${phoneDigits.slice(-8)}`;
      } else if (emailNorm) {
        key = `email:${emailNorm}`;
      } else if (clientName && clientName.toLowerCase() !== 'cliente do site') {
        key = `name:${clientName.toLowerCase()}`;
      } else {
        key = `order:${order.id || order.code || Math.random()}`;
      }

      if (!map.has(key)) {
        map.set(key, {
          key,
          name: clientName,
          phone: order.phone || '',
          cleanPhone: phoneDigits,
          email: rawEmail,
          orders: [],
          totalSpent: 0,
          lastOrderDate: order.createdAt || order.created_at || '',
          lastOrderCode: order.code || '',
          hasLGPD: Boolean(order.lgpdConsent || (order.raw_data && order.raw_data.lgpdConsent)),
        });
      }

      const cust = map.get(key);
      if (cust.name === 'Cliente do site' && clientName !== 'Cliente do site') {
        cust.name = clientName;
      }
      if (!cust.phone && order.phone) {
        cust.phone = order.phone;
        cust.cleanPhone = phoneDigits;
      }
      if (!cust.email && rawEmail) {
        cust.email = rawEmail;
      }
      if (order.lgpdConsent || (order.raw_data && order.raw_data.lgpdConsent)) {
        cust.hasLGPD = true;
      }

      cust.orders.push(order);

      const valStr = String(order.value || '0').replace(/[^\d,]/g, '').replace(',', '.');
      const valNum = parseFloat(valStr) || 0;
      cust.totalSpent += valNum;

      const orderTime = new Date(order.createdAt || order.created_at || 0).getTime();
      const lastTime = new Date(cust.lastOrderDate || 0).getTime();
      if (orderTime >= lastTime) {
        cust.lastOrderDate = order.createdAt || order.created_at;
        cust.lastOrderCode = order.code || '';
      }
    });

    const list = Array.from(map.values());
    list.sort((a, b) => new Date(b.lastOrderDate || 0) - new Date(a.lastOrderDate || 0));
    return list;
  }

  function updateCustomersKpis(customers) {
    const totalCount = customers.length;
    const withWpp = customers.filter(c => c.cleanPhone && c.cleanPhone.length >= 8).length;
    const totalRevenue = customers.reduce((sum, c) => sum + (c.totalSpent || 0), 0);
    const avgTicket = totalCount > 0 ? (totalRevenue / totalCount) : 0;

    setText('kpi-clients-total', totalCount);
    setText('kpi-clients-wpp', withWpp);
    setText('kpi-clients-revenue', fmt.currency(totalRevenue));
    setText('kpi-clients-ticket', fmt.currency(avgTicket));

    const badge = document.getElementById('clientes-nav-badge');
    if (badge) {
      if (totalCount > 0) {
        badge.textContent = totalCount;
        badge.hidden = false;
        badge.removeAttribute('hidden');
        badge.style.display = '';
      } else {
        badge.textContent = '';
        badge.hidden = true;
        badge.setAttribute('hidden', '');
        badge.style.display = 'none';
      }
    }
  }

  function renderCustomersTable(filteredList = null) {
    allCustomers = aggregateCustomersFromOrders(allOrders);
    updateCustomersKpis(allCustomers);

    const tbody = document.getElementById('customers-tbody');
    if (!tbody) return;

    const list = filteredList !== null ? filteredList : allCustomers;

    if (!list.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" class="table-empty">
            <div class="empty-state" style="padding:40px 20px; text-align:center;">
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="margin:0 auto 12px auto; display:block; opacity:0.6;"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
              <p style="font-weight:600; font-size:1rem; margin-bottom:4px; color:var(--text-primary);">Nenhum cliente encontrado</p>
              <small style="color:var(--text-muted);">Os clientes que gerarem pedidos no site aparecerão aqui automaticamente com WhatsApp e histórico.</small>
            </div>
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = list.map(c => {
      const initials = (c.name || 'C').split(' ').filter(Boolean).map(w => w[0]).slice(0, 2).join('').toUpperCase() || 'C';
      const hasPhone = c.cleanPhone && c.cleanPhone.length >= 8;

      return `
        <tr onclick="openCustomerHistoryModal('${escHtml(c.key)}')">
          <td>
            <div style="display:flex; align-items:center; gap:10px;">
              <div style="width:34px; height:34px; border-radius:50%; background:rgba(201,168,76,0.15); border:1px solid rgba(201,168,76,0.3); color:#c9a84c; display:flex; align-items:center; justify-content:center; font-weight:700; font-size:12px; flex-shrink:0;">
                ${escHtml(initials)}
              </div>
              <div>
                <strong style="color:var(--text-primary); cursor:pointer;">${escHtml(c.name)}</strong>
                ${c.hasLGPD ? '<span class="badge" style="background:rgba(37,211,102,0.12);color:#25d366;font-size:10px;padding:2px 6px;margin-left:6px;border-radius:4px;display:inline-flex;align-items:center;gap:3px;"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg> LGPD</span>' : ''}
              </div>
            </div>
          </td>
          <td>
            ${hasPhone ? `
              <button type="button" class="btn btn-sm btn-ghost" style="color:#25d366; padding:4px 8px; font-weight:500; display:inline-flex; align-items:center; gap:6px; background:rgba(37,211,102,0.08); border:1px solid rgba(37,211,102,0.25); border-radius:6px; cursor:pointer;" onclick="event.stopPropagation(); openWhatsAppModalForCustomer('${escHtml(c.key)}')" title="Enviar mensagem via WhatsApp com modelos prontos">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>
                <span>${escHtml(formatPhoneBR(c.phone || c.cleanPhone))}</span>
              </button>
            ` : '<span style="color:var(--text-muted); font-size:0.88rem;">-</span>'}
          </td>
          <td>
            ${c.email ? `<span style="color:var(--text-secondary); font-size:0.88rem;">${escHtml(c.email)}</span>` : '<span style="color:var(--text-muted);">-</span>'}
          </td>
          <td>
            <span class="badge badge-gold" style="font-weight:600;">${c.orders.length} pedido${c.orders.length > 1 ? 's' : ''}</span>
          </td>
          <td style="font-weight:600; color:var(--text-primary);">
            ${fmt.currency(c.totalSpent)}
          </td>
          <td>
            <div style="font-size:0.85rem; color:var(--text-secondary);">
              ${c.lastOrderDate ? fmt.date(c.lastOrderDate) : '-'}
            </div>
            ${c.lastOrderCode ? `<div style="font-family:monospace; font-size:11px; color:#c9a84c;">${escHtml(c.lastOrderCode)}</div>` : ''}
          </td>
          <td>
            <div style="display:flex; gap:6px;">
              <button class="btn btn-sm btn-outline" onclick="event.stopPropagation(); openCustomerHistoryModal('${escHtml(c.key)}')">
                Ver Pedidos
              </button>
              ${hasPhone ? `
                <button type="button" class="btn btn-sm" style="background:#25d366; color:#05260f; border:none; display:inline-flex; align-items:center; justify-content:center; padding:6px 10px; border-radius:6px; cursor:pointer;" onclick="event.stopPropagation(); openWhatsAppModalForCustomer('${escHtml(c.key)}')" title="Conversar no WhatsApp">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>
                </button>
              ` : ''}
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  window.renderCustomersTable = renderCustomersTable;

  window.filterCustomers = function () {
    const term = (document.getElementById('customer-search-input')?.value || '').toLowerCase().trim();
    if (!term) {
      renderCustomersTable(allCustomers);
      return;
    }
    const filtered = allCustomers.filter(c =>
      (c.name || '').toLowerCase().includes(term) ||
      (c.phone || '').includes(term) ||
      (c.cleanPhone || '').includes(term) ||
      (c.email || '').toLowerCase().includes(term)
    );
    renderCustomersTable(filtered);
  };

  window.__activeCustomerKey = null;
  window.__activeCustomerFilter = 'todos';

  window.filterCustomerModalOrders = function (filter, btnEl) {
    window.__activeCustomerFilter = filter;
    const cust = allCustomers.find(c => c.key === window.__activeCustomerKey);
    if (!cust) return;

    const tabsContainer = document.getElementById('customer-modal-tabs');
    if (tabsContainer) {
      tabsContainer.querySelectorAll('button').forEach(b => {
        b.classList.remove('btn-primary');
        b.classList.add('btn-outline');
      });
    }
    if (btnEl) {
      btnEl.classList.remove('btn-outline');
      btnEl.classList.add('btn-primary');
    }

    renderCustomerModalOrdersList(cust, filter);
  };

  function renderCustomerModalOrdersList(cust, filter = 'todos') {
    const listContainer = document.getElementById('customer-modal-orders-list');
    if (!listContainer) return;

    let orders = [...cust.orders].sort((a, b) => new Date(b.createdAt || b.created_at || 0) - new Date(a.createdAt || a.created_at || 0));

    if (filter === 'concluidos') {
      orders = orders.filter(o => o.status === 'entregue' || o.status === 'concluido');
    } else if (filter === 'andamento') {
      orders = orders.filter(o => o.status === 'novo' || o.status === 'confirmado' || o.status === 'enviado');
    } else if (filter === 'cancelados') {
      orders = orders.filter(o => o.status === 'cancelado');
    }

    if (!orders.length) {
      listContainer.innerHTML = `
        <div style="text-align:center; padding:32px 16px; background:var(--bg-surface); border:1px solid var(--border); border-radius:12px; color:var(--text-muted);">
          <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="margin:0 auto 10px auto; display:block; opacity:0.5;"><rect x="2" y="7" width="20" height="14" rx="2" ry="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>
          <div style="font-weight:600; font-size:0.95rem; color:var(--text-primary); margin-bottom:4px;">Nenhum pedido neste filtro</div>
          <div style="font-size:0.85rem;">Não há pedidos com o status selecionado para este cliente.</div>
        </div>
      `;
      return;
    }

    listContainer.innerHTML = orders.map(order => {
      const thumb = getOrderThumbnail(order);
      const orderCode = order.code || `#NTE-${String(order.id).slice(-4).toUpperCase()}`;
      const cleanCode = orderCode.replace('#', '');
      const items = Array.isArray(order.items) ? order.items : [];
      const orderValue = order.value ? (String(order.value).startsWith('R$') ? order.value : fmt.currency(order.value)) : '—';
      const orderDate = fmt.date(order.createdAt || order.created_at || new Date().toISOString());

      return `
        <div style="background:var(--bg-surface); border:1px solid var(--border); border-radius:12px; padding:18px; transition:border-color 0.15s; margin-bottom:14px;">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:14px; flex-wrap:wrap; margin-bottom:14px;">
            <div style="display:flex; align-items:center; gap:12px;">
              ${thumb ? `
                <img loading="lazy" decoding="async" src="${escHtml(thumb)}" style="width:48px; height:48px; border-radius:8px; object-fit:cover; border:1px solid var(--border); background:var(--bg-card);">
              ` : `
                <div style="width:48px; height:48px; border-radius:8px; background:rgba(201,168,76,0.1); border:1px solid rgba(201,168,76,0.25); display:flex; align-items:center; justify-content:center; color:#c9a84c;">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>
                </div>
              `}
              <div>
                <div style="display:flex; align-items:center; gap:8px;">
                  <span class="badge badge-gold" style="font-family:monospace; font-weight:700;">${escHtml(orderCode)}</span>
                  <span style="font-size:12px; color:var(--text-muted);">${escHtml(orderDate)}</span>
                </div>
                <div style="font-size:0.95rem; font-weight:600; color:var(--text-primary); margin-top:4px;">
                  ${escHtml(order.productName || (items[0] && items[0].name) || 'Pedido da Loja')}
                </div>
              </div>
            </div>

            <div style="text-align:right;">
              <div style="font-weight:700; color:#c9a84c; font-size:1.1rem;">${escHtml(orderValue)}</div>
              <div style="margin-top:4px;">${statusBadge(order.status)}</div>
            </div>
          </div>

          ${items.length > 0 ? `
            <div style="background:var(--bg-card); border:1px solid var(--border); border-radius:8px; padding:12px 14px; margin-bottom:14px; font-size:0.84rem;">
              <div style="font-weight:600; color:var(--text-secondary); margin-bottom:8px; text-transform:uppercase; letter-spacing:0.04em; font-size:11px;">Itens do Pedido (${items.length}):</div>
              ${items.map(it => `
                <div style="display:flex; justify-content:space-between; align-items:center; padding:4px 0; border-bottom:1px solid rgba(255,255,255,0.03);">
                  <div style="color:var(--text-primary);">
                    <span style="color:#c9a84c; font-weight:600;">•</span>
                    ${escHtml(it.brand ? `${it.brand} — ` : '')}${escHtml(it.name || 'Produto')}
                    ${it.size ? `<span style="color:var(--text-muted); font-size:12px; margin-left:4px;">(Tam: ${escHtml(it.size)})</span>` : ''}
                    ${it.color ? `<span style="color:var(--text-muted); font-size:12px; margin-left:4px;">(Cor: ${escHtml(it.color)})</span>` : ''}
                    <span style="font-weight:700; color:var(--text-secondary); margin-left:6px;">x${escHtml(String(it.qty || 1))}</span>
                  </div>
                  <strong style="color:#c9a84c; font-size:0.85rem;">${escHtml(it.price || '')}</strong>
                </div>
              `).join('')}
            </div>
          ` : ''}

          <div style="display:flex; justify-content:flex-end; align-items:center; gap:8px; flex-wrap:wrap; border-top:1px solid var(--border); padding-top:12px;">
            <a href="/order/${encodeURIComponent(cleanCode)}" target="_blank" class="btn btn-sm btn-outline" style="text-decoration:none; display:inline-flex; align-items:center; gap:5px;">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
              <span>Ver no Site</span>
            </a>

            <button type="button" class="btn btn-sm" style="background:#25d366; color:#05260f; font-weight:700; border:none; display:inline-flex; align-items:center; gap:5px; cursor:pointer;" onclick="openWhatsAppModalForOrder('${escHtml(String(order.id))}')">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>
              <span>WhatsApp</span>
            </button>

            <button type="button" class="btn btn-sm btn-primary" onclick="closeCustomerModal(); openOrderModal('${escHtml(order.id)}');">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px;"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              <span>Ver Detalhes</span>
            </button>
          </div>
        </div>
      `;
    }).join('');
  }

  window.openCustomerHistoryModal = function (customerKey) {
    const cust = allCustomers.find(c => c.key === customerKey);
    if (!cust) return;

    window.__activeCustomerKey = customerKey;
    window.__activeCustomerFilter = 'todos';

    const modal = document.getElementById('customer-modal');
    const title = document.getElementById('customer-modal-title');
    const body = document.getElementById('customer-modal-body');
    if (!modal || !body) return;

    title.innerHTML = `Histórico do Cliente: <span style="color:#c9a84c;">${escHtml(cust.name)}</span>`;

    const initials = (cust.name || 'C').split(' ').filter(Boolean).map(w => w[0]).slice(0, 2).join('').toUpperCase() || 'C';
    const totalOrders = cust.orders.length;
    const completedOrders = cust.orders.filter(o => o.status === 'entregue' || o.status === 'concluido').length;
    const inProgressOrders = cust.orders.filter(o => o.status === 'novo' || o.status === 'confirmado' || o.status === 'enviado').length;
    const cancelledOrders = cust.orders.filter(o => o.status === 'cancelado').length;
    const hasPhone = cust.cleanPhone && cust.cleanPhone.length >= 8;

    body.innerHTML = `
      <!-- Customer Profile Header Card -->
      <div style="background:var(--bg-card); border:1px solid var(--border); border-radius:14px; padding:20px; margin-bottom:20px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:16px;">
        <div style="display:flex; align-items:center; gap:14px;">
          <div style="width:48px; height:48px; border-radius:50%; background:rgba(201,168,76,0.15); border:1.5px solid rgba(201,168,76,0.4); color:#c9a84c; display:flex; align-items:center; justify-content:center; font-weight:700; font-size:16px; flex-shrink:0;">
            ${escHtml(initials)}
          </div>
          <div>
            <div style="font-size:1.15rem; font-weight:700; color:var(--text-primary);">${escHtml(cust.name)}</div>
            <div style="display:flex; align-items:center; gap:14px; margin-top:5px; font-size:0.86rem; color:var(--text-muted); flex-wrap:wrap;">
              ${cust.phone ? `
                <span style="display:inline-flex; align-items:center; gap:5px; color:var(--text-secondary);">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
                  ${escHtml(cust.phone)}
                </span>
              ` : ''}
              ${cust.email ? `
                <span style="display:inline-flex; align-items:center; gap:5px; color:var(--text-secondary);">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>
                  ${escHtml(cust.email)}
                </span>
              ` : ''}
              ${cust.hasLGPD ? `
                <span style="color:#25d366; font-size:11px; display:inline-flex; align-items:center; gap:4px; background:rgba(37,211,102,0.1); padding:2px 8px; border-radius:4px; border:1px solid rgba(37,211,102,0.2);">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
                  LGPD Ativo
                </span>
              ` : ''}
            </div>
          </div>
        </div>

        <div>
          ${hasPhone ? `
            <button type="button" class="btn" style="background:#25d366; color:#05260f; font-weight:700; border:none; display:inline-flex; align-items:center; gap:7px; padding:9px 16px; border-radius:8px; font-size:13px; cursor:pointer;" onclick="openWhatsAppModalForCustomer('${escHtml(cust.key)}')">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>
              <span>Mensagem no WhatsApp</span>
            </button>
          ` : ''}
        </div>
      </div>

      <!-- Customer KPI Summary Grid -->
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:12px; margin-bottom:20px;">
        <div style="background:var(--bg-card); border:1px solid var(--border); border-radius:10px; padding:12px 14px; text-align:center;">
          <div style="font-size:11px; text-transform:uppercase; letter-spacing:0.05em; color:var(--text-muted); margin-bottom:4px;">Total Pedidos</div>
          <div style="font-size:1.3rem; font-weight:700; color:var(--text-primary);">${totalOrders}</div>
        </div>
        <div style="background:var(--bg-card); border:1px solid var(--border); border-radius:10px; padding:12px 14px; text-align:center;">
          <div style="font-size:11px; text-transform:uppercase; letter-spacing:0.05em; color:var(--text-muted); margin-bottom:4px;">Total Gasto</div>
          <div style="font-size:1.3rem; font-weight:700; color:#c9a84c;">${fmt.currency(cust.totalSpent)}</div>
        </div>
        <div style="background:var(--bg-card); border:1px solid var(--border); border-radius:10px; padding:12px 14px; text-align:center;">
          <div style="font-size:11px; text-transform:uppercase; letter-spacing:0.05em; color:var(--text-muted); margin-bottom:4px;">Concluídos</div>
          <div style="font-size:1.3rem; font-weight:700; color:#16a34a;">${completedOrders}</div>
        </div>
        <div style="background:var(--bg-card); border:1px solid var(--border); border-radius:10px; padding:12px 14px; text-align:center;">
          <div style="font-size:11px; text-transform:uppercase; letter-spacing:0.05em; color:var(--text-muted); margin-bottom:4px;">Em Andamento</div>
          <div style="font-size:1.3rem; font-weight:700; color:#eab308;">${inProgressOrders}</div>
        </div>
      </div>

      <!-- Filter Tabs by Status -->
      <div id="customer-modal-tabs" style="display:flex; gap:8px; margin-bottom:16px; border-bottom:1px solid var(--border); padding-bottom:12px; flex-wrap:wrap;">
        <button type="button" class="btn btn-sm btn-primary" onclick="filterCustomerModalOrders('todos', this)">
          Todos (${totalOrders})
        </button>
        <button type="button" class="btn btn-sm btn-outline" onclick="filterCustomerModalOrders('concluidos', this)">
          Concluídos (${completedOrders})
        </button>
        <button type="button" class="btn btn-sm btn-outline" onclick="filterCustomerModalOrders('andamento', this)">
          Em Andamento (${inProgressOrders})
        </button>
        ${cancelledOrders > 0 ? `
          <button type="button" class="btn btn-sm btn-outline" onclick="filterCustomerModalOrders('cancelados', this)">
            Cancelados (${cancelledOrders})
          </button>
        ` : ''}
      </div>

      <!-- Orders List Container -->
      <div id="customer-modal-orders-list"></div>
    `;

    renderCustomerModalOrdersList(cust, 'todos');

    modal.classList.add('open');
    modal.classList.add('active');
  };

  window.closeCustomerModal = function () {
    const modal = document.getElementById('customer-modal');
    if (modal) {
      modal.classList.remove('open');
      modal.classList.remove('active');
    }
  };

  // ══════════════════════════════════════════
  //  SETTINGS
  // ══════════════════════════════════════════

  function loadSettings() {
    const config = window.ntDB?.config() || {};
    const wppSettings = JSON.parse(localStorage.getItem('nte_wpp_settings') || '{}');

    // Set current DB mode
    currentDBMode = config.mode || 'local';
    document.querySelectorAll('.db-mode-option').forEach(opt => {
      opt.classList.toggle('active', opt.dataset.mode === currentDBMode);
    });
    selectDBMode(currentDBMode, null, false);

    // Fill Firebase fields
    if (config.firebase) {
      setValue('fb-api-key', config.firebase.apiKey || '');
      setValue('fb-auth-domain', config.firebase.authDomain || '');
      setValue('fb-project-id', config.firebase.projectId || '');
      setValue('fb-storage-bucket', config.firebase.storageBucket || '');
      setValue('fb-app-id', config.firebase.appId || '');
    }

    // Fill Supabase fields
    if (config.supabase) {
      setValue('sb-url', config.supabase.url || '');
      setValue('sb-anon-key', config.supabase.anonKey || '');
    }

    // WhatsApp
    setValue('wpp-number', wppSettings.number || '5575999283496');
    setValue('wpp-greeting', wppSettings.greeting || 'Olá! Vim pelo site da NT Eleganz e gostaria de saber mais sobre os produtos.');

    // Username
    setValue('new-username', window.ntAuth?.getUsername() || 'admin');

    // Carrega formas de entrega configuradas
    if (typeof window.loadAdminShippingMethods === 'function') {
      window.loadAdminShippingMethods();
    }

    // Carrega configurações de roteamento dinâmico de checkout
    if (typeof window.loadDynamicCheckoutSettings === 'function') {
      window.loadDynamicCheckoutSettings();
    }

    // Carrega configurações do Mercado Pago
    if (typeof window.loadMercadoPagoSettings === 'function') {
      window.loadMercadoPagoSettings();
    }
  }

  window.selectDBMode = function (mode, el, updateDOM = true) {
    currentDBMode = mode;
    if (el && updateDOM) {
      document.querySelectorAll('.db-mode-option').forEach(opt => opt.classList.remove('active'));
      el.classList.add('active');
    }

    document.getElementById('firebase-fields').classList.toggle('visible', mode === 'firebase');
    document.getElementById('supabase-fields').classList.toggle('visible', mode === 'supabase');
  };

  window.saveDBConfig = async function () {
    const alertEl = document.getElementById('db-alert');
    let config = { mode: currentDBMode };

    if (currentDBMode === 'firebase') {
      config.firebase = {
        apiKey: getVal('fb-api-key'),
        authDomain: getVal('fb-auth-domain'),
        projectId: getVal('fb-project-id'),
        storageBucket: getVal('fb-storage-bucket'),
        appId: getVal('fb-app-id'),
      };
    } else if (currentDBMode === 'supabase') {
      config.supabase = {
        url: getVal('sb-url'),
        anonKey: getVal('sb-anon-key'),
      };
    }

    try {
      const result = await window.ntDB.setConfig(config);
      if (currentDBMode !== 'local' && (!result?.ok || result.mode !== currentDBMode)) {
        throw new Error(result?.error || 'Não foi possível conectar ao banco selecionado. Revise as credenciais.');
      }
      allProducts = await window.ntDB.products.getAll();
      await syncProducts(true);
      const labels = { local: 'LocalStorage', firebase: 'Firebase', supabase: 'Supabase', hostinger: 'Hostinger (produtos)' };
      document.getElementById('db-mode-label').textContent = labels[currentDBMode];
      alertEl.innerHTML = `<div class="alert alert-success"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>Configuração salva! Banco: ${labels[currentDBMode]}</div>`;
      showToast('check', 'DB configurado!', labels[currentDBMode]);
    } catch (e) {
      alertEl.innerHTML = `<div class="alert alert-danger"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>Erro: ${e.message}</div>`;
    }
  };

  window.testDBConnection = async function () {
    const btn = document.getElementById('test-db-btn');
    btn.textContent = 'Testando...';
    btn.disabled = true;
    const alertEl = document.getElementById('db-alert');

    try {
      const products = await window.ntDB.products.getAll();
      alertEl.innerHTML = `<div class="alert alert-success"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>Conexão OK! ${products.length} produto(s) encontrado(s).</div>`;
    } catch (e) {
      alertEl.innerHTML = `<div class="alert alert-danger"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/></svg>Falha na conexão: ${e.message}</div>`;
    } finally {
      btn.textContent = 'Testar Conexão';
      btn.disabled = false;
    }
  };

  window.saveCredentials = async function () {
    const alertEl = document.getElementById('cred-alert');
    const newUser = getVal('new-username');
    const currentPass = getVal('current-pass');
    const newPass = getVal('new-pass');
    const confirmPass = getVal('confirm-pass');

    if (!currentPass) {
      alertEl.innerHTML = '<div class="alert alert-danger">Informe a senha atual.</div>';
      return;
    }

    if (newPass && newPass !== confirmPass) {
      alertEl.innerHTML = '<div class="alert alert-danger">As novas senhas não coincidem.</div>';
      return;
    }

    let result = { success: true };

    if (newUser && newUser !== window.ntAuth?.getUsername()) {
      result = await window.ntAuth.changeUsername(currentPass, newUser);
    }

    if (result.success && newPass) {
      result = await window.ntAuth.changePassword(currentPass, newPass);
    }

    if (result.success) {
      alertEl.innerHTML = '<div class="alert alert-success"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>Credenciais atualizadas com sucesso!</div>';
      document.getElementById('sidebar-username').textContent = newUser || window.ntAuth?.getUsername();
      document.getElementById('sidebar-avatar').textContent = (newUser || 'A').charAt(0).toUpperCase();
      setValue('current-pass', '');
      setValue('new-pass', '');
      setValue('confirm-pass', '');
    } else {
      alertEl.innerHTML = `<div class="alert alert-danger">${result.error}</div>`;
    }
  };

  window.saveWhatsApp = function () {
    const alertEl = document.getElementById('wpp-alert');
    const settings = {
      number: getVal('wpp-number'),
      greeting: getVal('wpp-greeting'),
    };
    localStorage.setItem('nte_wpp_settings', JSON.stringify(settings));
    alertEl.innerHTML = '<div class="alert alert-success"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>WhatsApp atualizado!</div>';
    showToast('whatsapp', 'WhatsApp salvo!', settings.number);
  };

  // ── Gestão de Formas de Envio (Checkout de Luxo) ──
  let adminShippingMethods = [];

  window.loadAdminShippingMethods = async function () {
    const container = document.getElementById('shipping-methods-container');
    if (!container) return;
    try {
      const res = await fetch('/api/shipping_methods.php?all=1', { cache: 'no-store' });
      const data = await res.json();
      if (data && Array.isArray(data.methods)) {
        adminShippingMethods = data.methods;
      } else {
        adminShippingMethods = [];
      }
    } catch (e) {
      console.warn('Erro ao carregar métodos de frete:', e);
      adminShippingMethods = [
        { id: 'minipac', name: 'Mini Pac', price: 30.0, deadline: '10 a 15 dias úteis', freeAbove: null, active: true, singleItemOnly: true },
        { id: 'pac', name: 'PAC', price: 60.0, deadline: '8 a 12 dias úteis', freeAbove: null, active: true, singleItemOnly: false },
        { id: 'sedex', name: 'Sedex Express', price: 85.0, deadline: '2 a 6 dias úteis', freeAbove: null, active: true, singleItemOnly: false }
      ];
    }
    renderAdminShippingMethods();
  };

  window.renderAdminShippingMethods = function () {
    const container = document.getElementById('shipping-methods-container');
    if (!container) return;
    if (adminShippingMethods.length === 0) {
      container.innerHTML = '<div style="color:var(--text-muted);font-size:13px;">Nenhuma forma de entrega cadastrada. Clique em "+ Nova Forma de Envio".</div>';
      return;
    }

    container.innerHTML = adminShippingMethods.map((m, idx) => `
      <div style="background:var(--bg-secondary, #f4f2ee);border:1px solid var(--border-color, #e5e0d8);border-radius:8px;padding:14px;display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <div style="font-weight:600;font-size:14px;color:var(--text-primary, #111);">
            #${idx + 1} — ${m.name || 'Nova Opção'}
          </div>
          <div style="display:flex;align-items:center;gap:12px;">
            <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
              <input type="checkbox" ${m.active !== false ? 'checked' : ''} onchange="toggleShippingActive(${idx}, this.checked)" />
              Ativo
            </label>
            <button type="button" class="btn btn-sm btn-danger" style="padding:2px 8px;font-size:11px;" onclick="removeShippingMethod(${idx})">Remover</button>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(180px, 1fr));gap:10px;">
          <div>
            <label style="font-size:11px;color:var(--text-muted);display:block;margin-bottom:3px;">Nome do Método</label>
            <input type="text" class="form-control" value="${m.name || ''}" placeholder="Ex: Sedex Express" oninput="updateShippingField(${idx}, 'name', this.value)" />
          </div>
          <div>
            <label style="font-size:11px;color:var(--text-muted);display:block;margin-bottom:3px;">Valor (R$)</label>
            <input type="number" step="0.5" class="form-control" value="${m.price !== undefined ? m.price : 0}" placeholder="38.00" oninput="updateShippingField(${idx}, 'price', parseFloat(this.value) || 0)" />
          </div>
          <div>
            <label style="font-size:11px;color:var(--text-muted);display:block;margin-bottom:3px;">Prazo Estimado</label>
            <input type="text" class="form-control" value="${m.deadline || ''}" placeholder="2 a 4 dias úteis" oninput="updateShippingField(${idx}, 'deadline', this.value)" />
          </div>
          <div>
            <label style="font-size:11px;color:var(--text-muted);display:block;margin-bottom:3px;">Grátis Acima de (R$) <span style="font-size:10px;">(opcional)</span></label>
            <input type="number" step="10" class="form-control" value="${m.freeAbove || ''}" placeholder="Deixe vazio se não houver" oninput="updateShippingField(${idx}, 'freeAbove', this.value ? parseFloat(this.value) : null)" />
          </div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;padding-top:8px;border-top:1px dashed var(--border-color, #e5e0d8);">
          <label style="display:inline-flex;align-items:center;gap:8px;font-size:12px;cursor:pointer;background:${m.singleItemOnly ? 'rgba(201,168,76,0.15)' : '#fff'};padding:5px 12px;border-radius:6px;border:1px solid ${m.singleItemOnly ? '#c9a84c' : 'var(--border-color, #d5cfc5)'};color:${m.singleItemOnly ? '#855f17' : 'var(--text-secondary, #555)'};font-weight:600;transition:all 0.2s ease;">
            <input type="checkbox" ${m.singleItemOnly ? 'checked' : ''} onchange="updateShippingField(${idx}, 'singleItemOnly', this.checked); renderAdminShippingMethods();" />
            <span>Apenas para 1 peça</span>
            <small style="font-size:10px;font-weight:400;color:var(--text-muted);">(Exclusivo para pedidos com apenas 1 item no carrinho)</small>
          </label>
          ${m.singleItemOnly ? '<span style="font-size:10px;background:#c9a84c;color:#000;font-weight:800;padding:2px 8px;border-radius:4px;text-transform:uppercase;letter-spacing:0.5px;">1 Peça Apenas</span>' : ''}
        </div>
      </div>
    `).join('');
  };

  window.addNewShippingMethod = function () {
    adminShippingMethods.push({
      id: 'ship_' + Date.now().toString(36),
      name: 'Nova Entrega Personalizada',
      price: 25.0,
      deadline: '3 a 5 dias úteis',
      freeAbove: null,
      active: true,
      singleItemOnly: false
    });
    renderAdminShippingMethods();
  };

  window.removeShippingMethod = function (idx) {
    if (confirm('Deseja realmente remover esta opção de frete?')) {
      adminShippingMethods.splice(idx, 1);
      renderAdminShippingMethods();
    }
  };

  window.toggleShippingActive = function (idx, active) {
    if (adminShippingMethods[idx]) {
      adminShippingMethods[idx].active = active;
    }
  };

  window.updateShippingField = function (idx, field, val) {
    if (adminShippingMethods[idx]) {
      adminShippingMethods[idx][field] = val;
    }
  };

  window.saveAllShippingMethods = async function () {
    const alertEl = document.getElementById('shipping-alert');
    const saveBtn = document.getElementById('btn-save-shipping');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Salvando...';
    }
    try {
      const token = window.ntAuth?.getToken?.() || '';
      const res = await fetch('/api/shipping_methods.php', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': token ? `Bearer ${token}` : ''
        },
        body: JSON.stringify({ methods: adminShippingMethods })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Erro ao salvar configurações de frete');
      }
      if (alertEl) {
        alertEl.innerHTML = '<div class="alert alert-success" style="margin-top:8px;">Formas de entrega atualizadas com sucesso!</div>';
        setTimeout(() => { if (alertEl) alertEl.innerHTML = ''; }, 4000);
      }
      showToast('check', 'Frete atualizado!', `${adminShippingMethods.length} formas de envio salvas`);
    } catch (err) {
      if (alertEl) {
        alertEl.innerHTML = `<div class="alert alert-danger" style="margin-top:8px;">${err.message}</div>`;
      }
      showToast('!', 'Erro ao salvar frete', err.message);
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Salvar Formas de Envio';
      }
    }
  };

  // ── Roteamento de Checkout Dinâmico (WhatsApp vs Checkout Banco) ──
  let dynamicCheckoutMode = 'always_wpp';

  window.selectCheckoutMode = function (mode, el) {
    dynamicCheckoutMode = mode;
    document.querySelectorAll('.chk-mode-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.chkMode === mode);
    });
    const schedBlock = document.getElementById('chk-schedule-settings');
    if (schedBlock) {
      schedBlock.style.display = (mode === 'schedule') ? 'block' : 'none';
    }
    updateDynamicCheckoutLivePreview();
  };

  window.loadDynamicCheckoutSettings = async function () {
    const alertEl = document.getElementById('dynamic-checkout-alert');
    if (alertEl) alertEl.innerHTML = '';
    try {
      const res = await fetch('/api/checkout_settings.php?admin=1', { cache: 'no-store' });
      if (!res.ok) throw new Error('Falha ao carregar configurações de checkout');
      const data = await res.json();
      const settings = (data && data.settings) ? data.settings : (data || {});

      dynamicCheckoutMode = settings.mode || 'always_wpp';
      document.querySelectorAll('.chk-mode-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.chkMode === dynamicCheckoutMode);
      });

      const schedBlock = document.getElementById('chk-schedule-settings');
      if (schedBlock) {
        schedBlock.style.display = dynamicCheckoutMode === 'schedule' ? 'block' : 'none';
      }

      const startInput = document.getElementById('chk-wpp-start');
      if (startInput) startInput.value = settings.wppStartTime || '09:00';

      const endInput = document.getElementById('chk-wpp-end');
      if (endInput) endInput.value = settings.wppEndTime || '19:00';

      const activeDays = Array.isArray(settings.wppActiveDays) ? settings.wppActiveDays : [1, 2, 3, 4, 5, 6];
      for (let d = 0; d <= 6; d++) {
        const chk = document.getElementById(`chk-day-${d}`);
        if (chk) chk.checked = activeDays.includes(d);
      }

      updateDynamicCheckoutLivePreview(data);
    } catch (err) {
      console.warn('[dynamic-checkout] Erro ao carregar configurações:', err);
      updateDynamicCheckoutLivePreview();
    }
  };

  window.updateDynamicCheckoutLivePreview = function (serverStatus) {
    const indicator = document.getElementById('dynamic-checkout-live-indicator');
    const explanation = document.getElementById('chk-explanation-text');
    if (!indicator || !explanation) return;

    const startVal = (document.getElementById('chk-wpp-start')?.value || '09:00').trim();
    const endVal = (document.getElementById('chk-wpp-end')?.value || '19:00').trim();

    const selectedDays = [];
    const dayNames = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
    for (let d = 0; d <= 6; d++) {
      if (document.getElementById(`chk-day-${d}`)?.checked) {
        selectedDays.push(d);
      }
    }

    // Calcular status atual com base no Horário de Brasília
    let isWppNow = false;
    let reason = '';

    if (dynamicCheckoutMode === 'always_wpp') {
      isWppNow = true;
      reason = 'Só WhatsApp: 100% dos pedidos vão para o WhatsApp da loja. Os botões de checkout online somem do site e o servidor recusa pagamento novo. Para reativar o pagamento online, escolha "Os dois" e salve.';
      indicator.innerHTML = '🟢 Só WhatsApp (pagamento online desligado)';
      indicator.style.background = 'rgba(37,211,102,0.15)';
      indicator.style.color = '#25D366';
      indicator.style.borderColor = 'rgba(37,211,102,0.3)';
    } else if (dynamicCheckoutMode === 'both') {
      isWppNow = true;
      reason = 'Os dois: o carrinho mostra "Finalizar Compra no Site" (Pix ou cartão via Mercado Pago) e "Finalizar pedido no WhatsApp", e o cliente escolhe. O pagamento online está ligado.';
      indicator.innerHTML = '🔀 WhatsApp + Checkout Online';
      indicator.style.background = 'rgba(201,168,76,0.15)';
      indicator.style.color = '#c9a84c';
      indicator.style.borderColor = 'rgba(201,168,76,0.3)';
    } else if (dynamicCheckoutMode === 'always_bank') {
      isWppNow = false;
      reason = 'Modo Fixo 24h: 100% dos cliques em comprar ou finalizar pedido vão para o Checkout Online com pagamento integrado no site.';
      indicator.innerHTML = '🟣 Checkout Banco 24h Ativo';
      indicator.style.background = 'rgba(168,85,247,0.15)';
      indicator.style.color = '#c084fc';
      indicator.style.borderColor = 'rgba(168,85,247,0.3)';
    } else {
      // Modo horário programado
      try {
        const now = new Date();
        const bsbFormatter = new Intl.DateTimeFormat('pt-BR', {
          timeZone: 'America/Sao_Paulo',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false
        });
        const parts = bsbFormatter.formatToParts(now);
        const curHour = parseInt(parts.find(p => p.type === 'hour')?.value || '0', 10);
        const curMin = parseInt(parts.find(p => p.type === 'minute')?.value || '0', 10);
        const curTotalMin = curHour * 60 + curMin;

        const dayFormatter = new Intl.DateTimeFormat('en-US', {
          timeZone: 'America/Sao_Paulo',
          weekday: 'short'
        });
        const dayStr = dayFormatter.format(now).toLowerCase();
        const dayMap = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
        const bsbDay = dayMap[dayStr] !== undefined ? dayMap[dayStr] : now.getDay();

        const [sH, sM] = startVal.split(':').map(n => parseInt(n, 10));
        const [eH, eM] = endVal.split(':').map(n => parseInt(n, 10));
        const startMin = (sH || 0) * 60 + (sM || 0);
        const endMin = (eH || 0) * 60 + (eM || 0);

        const isDayActive = selectedDays.includes(bsbDay);
        let isTimeActive = false;

        if (startMin <= endMin) {
          isTimeActive = (curTotalMin >= startMin && curTotalMin < endMin);
        } else {
          isTimeActive = (curTotalMin >= startMin || curTotalMin < endMin);
        }

        isWppNow = isDayActive && isTimeActive;

        const curFormattedTime = `${String(curHour).padStart(2, '0')}:${String(curMin).padStart(2, '0')}`;
        const daysLabels = selectedDays.length === 7 ? 'Todos os dias' : (selectedDays.length === 6 && !selectedDays.includes(0) ? 'Segunda a Sábado' : selectedDays.map(d => dayNames[d]).join(', '));

        if (isWppNow) {
          indicator.innerHTML = `🟢 WhatsApp Ativo Agora (${curFormattedTime})`;
          indicator.style.background = 'rgba(37,211,102,0.15)';
          indicator.style.color = '#25D366';
          indicator.style.borderColor = 'rgba(37,211,102,0.3)';
          reason = `Agora são ${curFormattedTime} em Brasília (dentro do expediente configurado). O botão está direcionando para o WhatsApp. Após as ${endVal}, o site direcionará automaticamente para o Checkout Online com pagamento integrado.`;
        } else {
          indicator.innerHTML = `🟣 Checkout Banco Ativo Agora (${curFormattedTime})`;
          indicator.style.background = 'rgba(168,85,247,0.15)';
          indicator.style.color = '#c084fc';
          indicator.style.borderColor = 'rgba(168,85,247,0.3)';
          reason = `Agora são ${curFormattedTime} em Brasília (fora do horário de WhatsApp: ${daysLabels} das ${startVal} às ${endVal}). O site está direcionando automaticamente para o Checkout Online com pagamento integrado (PIX / Cartão).`;
        }
      } catch (e) {
        reason = `Horário configurado: ${startVal} às ${endVal}.`;
      }
    }

    explanation.textContent = reason;
  };

  window.saveDynamicCheckoutSettings = async function () {
    const alertEl = document.getElementById('dynamic-checkout-alert');
    const saveBtn = document.getElementById('btn-save-dynamic-checkout');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Salvando...';
    }

    const startVal = (document.getElementById('chk-wpp-start')?.value || '09:00').trim();
    const endVal = (document.getElementById('chk-wpp-end')?.value || '19:00').trim();
    const selectedDays = [];
    for (let d = 0; d <= 6; d++) {
      if (document.getElementById(`chk-day-${d}`)?.checked) {
        selectedDays.push(d);
      }
    }

    const payload = {
      mode: dynamicCheckoutMode,
      wppStartTime: startVal,
      wppEndTime: endVal,
      wppActiveDays: selectedDays
    };

    try {
      const authHeader = (typeof getUploadAuthHeader === 'function') ? await getUploadAuthHeader() : {};
      const res = await fetch('/api/checkout_settings.php', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authHeader || {})
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(res.status === 401
          ? 'Sessão do painel expirada. Saia e entre de novo para salvar.'
          : (data.error || 'Erro ao salvar configurações de checkout'));
      }

      if (alertEl) {
        alertEl.innerHTML = '<div class="alert alert-success" style="margin-bottom:14px;"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;margin-right:6px;"><polyline points="20 6 9 17 4 12"/></svg>Configurações de checkout dinâmico atualizadas com sucesso!</div>';
        setTimeout(() => { if (alertEl) alertEl.innerHTML = ''; }, 4500);
      }

      const activeNow = data.currentStatus && data.currentStatus.activeCheckout;
      const activeLabel = activeNow === 'both' ? 'WhatsApp e checkout online ativos agora'
        : (activeNow === 'bank' ? 'Checkout online ativo agora' : 'Só WhatsApp ativo agora (pagamento online desligado)');
      showToast('check', 'Checkout Dinâmico Salvo!', activeLabel);
      updateDynamicCheckoutLivePreview(data.currentStatus || data);
    } catch (err) {
      if (alertEl) {
        alertEl.innerHTML = `<div class="alert alert-danger" style="margin-bottom:14px;">${err.message}</div>`;
      }
      showToast('!', 'Erro ao salvar checkout', err.message);
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Salvar Configurações de Checkout';
      }
    }
  };

  // ── Integração Oficial Mercado Pago ──
  window.loadMercadoPagoSettings = async function () {
    const alertEl = document.getElementById('mp-alert');
    if (alertEl) alertEl.innerHTML = '';
    try {
      const res = await fetch('/api/mercadopago.php?admin=1', { cache: 'no-store', headers: await adminApiHeaders() });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.settings) {
        const s = data.settings;
        setValue('mp-public-key', s.publicKey || '');
        setValue('mp-access-token', s.accessToken || '');
        setValue('mp-webhook-secret', s.webhookSecret || '');
        setValue('mp-statement-descriptor', s.statementDescriptor || 'NT ELEGANZ');
        setValue('mp-webhook-url', s.webhookUrl || 'https://nteleganz.com.br/api/mercadopago_webhook.php');

        const indicator = document.getElementById('mp-live-indicator');
        if (indicator) {
          if (s.accessToken && s.publicKey) {
            indicator.textContent = '🟢 Conectado';
            indicator.style.color = '#009EE3';
            indicator.style.borderColor = 'rgba(0,158,227,0.3)';
            indicator.style.background = 'rgba(0,158,227,0.15)';
          } else {
            indicator.textContent = '⚠️ Não Configurado';
            indicator.style.color = '#eab308';
            indicator.style.borderColor = 'rgba(234,179,8,0.3)';
            indicator.style.background = 'rgba(234,179,8,0.15)';
          }
        }
      }
    } catch (e) {
      console.warn('[MercadoPago] Falha ao carregar credenciais:', e);
    }
  };

  window.saveMercadoPagoSettingsAdmin = async function () {
    const alertEl = document.getElementById('mp-alert');
    const saveBtn = document.getElementById('btn-save-mercadopago');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Salvando...';
    }

    const payload = {
      action: 'save_settings',
      publicKey: (document.getElementById('mp-public-key')?.value || '').trim(),
      accessToken: (document.getElementById('mp-access-token')?.value || '').trim(),
      webhookSecret: (document.getElementById('mp-webhook-secret')?.value || '').trim(),
      statementDescriptor: (document.getElementById('mp-statement-descriptor')?.value || 'NT ELEGANZ').trim()
    };

    try {
      const authHeader = (typeof getUploadAuthHeader === 'function') ? await getUploadAuthHeader() : {};
      const res = await fetch('/api/mercadopago.php', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authHeader || {})
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Erro ao salvar credenciais do Mercado Pago');
      }

      if (alertEl) {
        alertEl.innerHTML = '<div class="alert alert-success" style="margin-bottom:14px;"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;margin-right:6px;"><polyline points="20 6 9 17 4 12"/></svg>Credenciais do Mercado Pago atualizadas com sucesso!</div>';
        setTimeout(() => { if (alertEl) alertEl.innerHTML = ''; }, 4500);
      }

      showToast('check', 'Mercado Pago Conectado!', 'Credenciais salvas com sucesso');
      loadMercadoPagoSettings();
    } catch (err) {
      if (alertEl) {
        alertEl.innerHTML = `<div class="alert alert-danger" style="margin-bottom:14px;">${err.message}</div>`;
      }
      showToast('!', 'Erro Mercado Pago', err.message);
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Salvar Credenciais do Mercado Pago';
      }
    }
  };

  window.togglePasswordVisibility = function (inputId, btn) {
    const input = document.getElementById(inputId);
    if (!input) return;
    if (input.type === 'password') {
      input.type = 'text';
      if (btn) btn.textContent = 'Ocultar';
    } else {
      input.type = 'password';
      if (btn) btn.textContent = 'Ver';
    }
  };

  window.copyWebhookUrl = function () {
    const input = document.getElementById('mp-webhook-url');
    if (!input) return;
    navigator.clipboard?.writeText(input.value).then(() => {
      showToast('check', 'Copiado!', 'URL do webhook copiada');
    }).catch(() => {
      input.select();
      document.execCommand('copy');
      showToast('check', 'Copiado!', 'URL do webhook copiada');
    });
  };

  window.loadTrackingSettings = async function () {
    const alertEl = document.getElementById('tracking-alert');
    if (alertEl) alertEl.innerHTML = '';
    try {
      const authHeader = await getUploadAuthHeader();
      const res = await fetch('/api/tracking.php', {
        headers: authHeader ? { ...authHeader } : {},
        cache: 'no-store'
      });
      const data = await res.json();
      if (data && data.success && data.settings) {
        const s = data.settings;
        setValue('meta-pixel-id', s.meta_pixel_id || '');
        setValue('meta-pageview-pixel-id', s.meta_pageview_pixel_id || '');
        const pvEnabledCheck = document.getElementById('meta-pageview-enabled');
        if (pvEnabledCheck) pvEnabledCheck.checked = s.meta_pageview_enabled !== false;
        const pvMainCheck = document.getElementById('meta-pageview-main-also');
        if (pvMainCheck) pvMainCheck.checked = s.meta_pageview_on_main !== false;
        setValue('meta-capi-token', s.meta_capi_token || '');
        setValue('meta-test-code', s.meta_test_event_code || '');
        setValue('gtm-id', s.gtm_id || '');
        setValue('ga4-id', s.ga4_id || '');
        setValue('gads-id', s.google_ads_conversion_id || '');
        setValue('gads-label', s.google_ads_conversion_label || '');
        setValue('tiktok-pixel-id', s.tiktok_pixel_id || '');
        const activeCheck = document.getElementById('tracking-active');
        if (activeCheck) activeCheck.checked = s.active !== false;
      }
    } catch (err) {
      console.warn('Erro ao carregar configurações de tracking:', err);
    }
  };

  window.saveTrackingSettings = async function () {
    const alertEl = document.getElementById('tracking-alert');
    const saveBtn = document.getElementById('btn-save-tracking');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Salvando...';
    }

    const payload = {
      meta_pixel_id: document.getElementById('meta-pixel-id')?.value.trim() || '',
      meta_pageview_pixel_id: document.getElementById('meta-pageview-pixel-id')?.value.trim() || '',
      meta_pageview_enabled: document.getElementById('meta-pageview-enabled')?.checked ?? true,
      meta_pageview_on_main: document.getElementById('meta-pageview-main-also')?.checked ?? true,
      meta_capi_token: document.getElementById('meta-capi-token')?.value.trim() || '',
      meta_test_event_code: document.getElementById('meta-test-code')?.value.trim() || '',
      gtm_id: document.getElementById('gtm-id')?.value.trim() || '',
      ga4_id: document.getElementById('ga4-id')?.value.trim() || '',
      google_ads_conversion_id: document.getElementById('gads-id')?.value.trim() || '',
      google_ads_conversion_label: document.getElementById('gads-label')?.value.trim() || '',
      tiktok_pixel_id: document.getElementById('tiktok-pixel-id')?.value.trim() || '',
      active: document.getElementById('tracking-active')?.checked ?? true
    };

    try {
      const authHeader = await getUploadAuthHeader();
      const res = await fetch('/api/tracking.php', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authHeader || {})
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (res.ok && data.success) {
        if (alertEl) {
          alertEl.innerHTML = `
            <div class="alert alert-success" style="display:flex;align-items:center;gap:8px;padding:12px 16px;border-radius:8px;margin-bottom:16px;background:rgba(39,174,96,0.12);color:#27ae60;border:1px solid rgba(39,174,96,0.3);">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>
              <span>Configurações de tráfego e pixels salvas com sucesso! O rastreamento já está ativo na loja.</span>
            </div>
          `;
        }
        showToast('check', 'Pixels Salvos!', 'Rastreamento atualizado com sucesso.');
      } else {
        throw new Error(data.error || 'Erro ao salvar configurações.');
      }
    } catch (err) {
      if (alertEl) {
        alertEl.innerHTML = `
          <div class="alert alert-danger" style="display:flex;align-items:center;gap:8px;padding:12px 16px;border-radius:8px;margin-bottom:16px;background:rgba(235,87,87,0.12);color:#eb5757;border:1px solid rgba(235,87,87,0.3);">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
            <span>Falha ao salvar: ${err.message}</span>
          </div>
        `;
      }
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Salvar Configurações de Tráfego';
      }
    }
  };

  window.testMetaCapi = async function () {
    const testResultEl = document.getElementById('meta-test-result');
    const testBtn = document.getElementById('btn-test-capi');
    if (testBtn) {
      testBtn.disabled = true;
      testBtn.textContent = 'Enviando disparo teste...';
    }
    if (testResultEl) {
      testResultEl.innerHTML = '<span style="color:var(--text-muted);font-size:12px;">Enviando evento de teste para a Graph API da Meta...</span>';
    }

    try {
      const authHeader = await getUploadAuthHeader();
      const res = await fetch('/api/tracking.php?test=meta', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authHeader || {})
        },
        body: JSON.stringify({
          clientName: 'Teste Gestor Tráfego',
          email: 'teste.gestor@nteleganz.com.br',
          phone: '11999998888'
        })
      });
      const data = await res.json();
      const capiRes = data.capi_result;
      if (capiRes && capiRes.success) {
        testResultEl.innerHTML = `
          <div style="background:rgba(39,174,96,0.1); border:1px solid rgba(39,174,96,0.3); color:#27ae60; padding:10px 14px; border-radius:6px; font-size:12px; margin-top:10px;">
            <strong>✓ Sucesso!</strong> Evento Purchase recebido pelos servidores da Meta (HTTP ${capiRes.http_code}).
            <br><small style="opacity:0.85;">Event ID: ${capiRes.event_id}. Se você inseriu o Código de Teste, o evento já apareceu na aba "Testar Eventos" do Gerenciador de Eventos da Meta.</small>
          </div>
        `;
      } else {
        const errMsg = capiRes?.response?.error?.message || capiRes?.reason || 'Falha no teste';
        testResultEl.innerHTML = `
          <div style="background:rgba(235,87,87,0.1); border:1px solid rgba(235,87,87,0.3); color:#eb5757; padding:10px 14px; border-radius:6px; font-size:12px; margin-top:10px;">
            <strong>✕ Erro na API da Meta:</strong> ${errMsg}
            <br><small style="opacity:0.85;">Certifique-se de salvar o Pixel ID e o Token da API de Conversões antes de testar.</small>
          </div>
        `;
      }
    } catch (err) {
      if (testResultEl) {
        testResultEl.innerHTML = `<div style="color:#eb5757; font-size:12px; margin-top:8px;">Erro na requisição: ${err.message}</div>`;
      }
    } finally {
      if (testBtn) {
        testBtn.disabled = false;
        testBtn.textContent = 'Testar Disparo na API da Meta (CAPI)';
      }
    }
  };

  // ── CATEGORIAS DA LOJA (Gestão de Coleções) ──
  let allCategories = [];

  function resolveCategoryImg(img) {
    if (!img) return '/assets/images/category-camisetas.webp';
    if (img.startsWith('data:') || img.startsWith('http://') || img.startsWith('https://')) return img;
    if (img.startsWith('/')) return img;
    return '/' + img.replace(/^\.\.\//, '').replace(/^\.\//, '');
  }

  window.loadCategories = async function (forceRefresh = false) {
    const grid = document.getElementById('categories-grid');
    const countEl = document.getElementById('categories-result-count');
    const alertEl = document.getElementById('category-alert');
    if (alertEl) alertEl.innerHTML = '';

    if (grid && (!allCategories.length || forceRefresh)) {
      grid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: 40px; color: var(--text-muted);"><div class="spinner" style="margin: 0 auto 12px;"></div>Carregando categorias...</div>';
    }

    try {
      const res = await fetch('/api/categories.php?all=1', { cache: 'no-store' });
      const data = await res.json();
      if (data && Array.isArray(data.categories)) {
        allCategories = data.categories;
      }
    } catch (e) {
      console.warn('Erro ao carregar categorias da API:', e);
      if (!allCategories.length) {
        allCategories = [
          { id: 'camisetas', name: 'Camisetas', image: '/assets/images/category-camisetas.webp', active: true },
          { id: 'shorts', name: 'Shorts', image: '/assets/images/category-shorts.webp', active: true },
          { id: 'calcados', name: 'Calçados', image: '/assets/images/category-calcados.webp', active: true },
          { id: 'hoodies', name: 'Hoodies', image: '/assets/images/category-hoodies.webp', active: true }
        ];
      }
    }

    renderCategoriesGrid();
    syncCategoryDropdowns();
  };

  function renderCategoriesGrid() {
    const grid = document.getElementById('categories-grid');
    const countEl = document.getElementById('categories-result-count');
    if (!grid) return;

    if (countEl) {
      countEl.textContent = `${allCategories.length} ${allCategories.length === 1 ? 'categoria cadastrada' : 'categorias cadastradas'}`;
    }

    if (!allCategories.length) {
      grid.innerHTML = `
        <div style="grid-column: 1/-1; text-align: center; padding: 60px 20px; background: var(--bg-surface); border-radius: var(--radius-lg); border: 1px dashed var(--border);">
          <div style="font-size: 32px; margin-bottom: 8px;">📁</div>
          <h3 style="font-size: 16px; font-weight: 600; margin-bottom: 4px;">Nenhuma categoria encontrada</h3>
          <p style="color: var(--text-muted); font-size: 13px; margin-bottom: 16px;">Crie categorias para organizar seus produtos na vitrine.</p>
          <button type="button" class="btn btn-primary" onclick="openCategoryModal()">+ Adicionar Categoria</button>
        </div>
      `;
      return;
    }

    grid.innerHTML = allCategories.map(cat => {
      const imgSrc = resolveCategoryImg(cat.image);
      const safeName = (cat.name || '').replace(/"/g, '&quot;');
      const safeId = (cat.id || '').replace(/"/g, '&quot;');

      return `
        <div class="category-admin-card" style="background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--radius-lg); overflow: hidden; display: flex; flex-direction: column; transition: transform 0.2s, box-shadow 0.2s; box-shadow: var(--shadow-sm);">
          <div style="position: relative; width: 100%; aspect-ratio: 3/4; background: #0a0a0a; overflow: hidden;">
            <img loading="lazy" decoding="async" src="${imgSrc}" alt="${safeName}" style="width: 100%; height: 100%; object-fit: cover; display: block;" onerror="this.onerror=null; this.src='/assets/images/category-camisetas.webp';" />
            <div style="position: absolute; top: 12px; right: 12px;">
              <span class="badge ${cat.active !== false ? 'badge-success' : 'badge-inactive'}" style="font-size: 10px; font-weight: 600; padding: 4px 8px; border-radius: 4px; background: rgba(0,0,0,0.65); color: #fff; backdrop-filter: blur(4px);">
                ${cat.active !== false ? 'Ativa' : 'Inativa'}
              </span>
            </div>
            <div style="position: absolute; bottom: 0; left: 0; right: 0; background: linear-gradient(to top, rgba(0,0,0,0.92) 0%, rgba(0,0,0,0.4) 70%, transparent 100%); padding: 24px 16px 12px;">
              <h3 style="color: #ffffff; margin: 0 0 2px 0; font-size: 18px; font-weight: 700; text-shadow: 0 1px 3px rgba(0,0,0,0.8);">${safeName}</h3>
              <span style="color: rgba(255,255,255,0.7); font-size: 11px; font-family: monospace;">slug: ${safeId}</span>
            </div>
          </div>
          <div style="padding: 12px 14px; display: flex; justify-content: space-between; align-items: center; background: var(--bg-card); border-top: 1px solid var(--border); gap: 8px;">
            <a href="/collections/?categoria=${encodeURIComponent(cat.id)}" target="_blank" class="btn btn-secondary btn-sm" style="font-size: 11px; padding: 6px 10px; display: inline-flex; align-items: center; gap: 4px;" title="Ver na loja">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" x2="21" y1="14" y2="3"/></svg>
              Ver Loja
            </a>
            <div style="display: flex; gap: 6px;">
              <button type="button" class="btn btn-secondary btn-sm" onclick="openCategoryModal('${safeId}')" style="font-size: 11px; padding: 6px 10px;" title="Editar Categoria">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                Editar
              </button>
              <button type="button" class="btn btn-secondary btn-sm" onclick="deleteCategory('${safeId}', '${safeName}')" style="font-size: 11px; padding: 6px 10px; color: var(--danger);" title="Excluir Categoria">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  function syncCategoryDropdowns() {
    const productCategorySelect = document.getElementById('p-category');
    const filterCategorySelect = document.getElementById('product-filter-cat');
    if (!allCategories.length) return;

    if (productCategorySelect) {
      const currentVal = productCategorySelect.value;
      productCategorySelect.innerHTML = allCategories.map(cat => `
        <option value="${cat.id}">${cat.name}</option>
      `).join('');
      if (currentVal && allCategories.some(c => c.id === currentVal)) {
        productCategorySelect.value = currentVal;
      }
    }

    if (filterCategorySelect) {
      const currentFilter = filterCategorySelect.value;
      filterCategorySelect.innerHTML = '<option value="">Todas categorias</option>' + allCategories.map(cat => `
        <option value="${cat.id}">${cat.name}</option>
      `).join('');
      if (currentFilter) {
        filterCategorySelect.value = currentFilter;
      }
    }
  }

  window.openCategoryModal = function (categoryId = null) {
    const modal = document.getElementById('category-modal');
    const titleEl = document.getElementById('category-modal-title');
    const idInput = document.getElementById('cat-edit-id');
    const nameInput = document.getElementById('cat-name');
    const imgValInput = document.getElementById('cat-image-val');
    const previewBox = document.getElementById('cat-preview-box');
    const previewImg = document.getElementById('cat-preview-img');
    const previewLabel = document.getElementById('cat-preview-label');
    const fileInput = document.getElementById('cat-image-file');

    if (!modal) return;
    if (fileInput) fileInput.value = '';

    if (categoryId && typeof categoryId === 'string') {
      const cat = allCategories.find(c => c.id === categoryId);
      if (cat) {
        if (titleEl) titleEl.textContent = 'Editar Categoria';
        if (idInput) idInput.value = cat.id;
        if (nameInput) nameInput.value = cat.name || '';
        if (imgValInput) imgValInput.value = cat.image || '';
        if (previewImg) previewImg.src = resolveCategoryImg(cat.image);
        if (previewLabel) previewLabel.textContent = 'Imagem Atual';
        if (previewBox) previewBox.style.display = cat.image ? 'block' : 'none';
      }
    } else {
      if (titleEl) titleEl.textContent = 'Nova Categoria';
      if (idInput) idInput.value = '';
      if (nameInput) nameInput.value = '';
      if (imgValInput) imgValInput.value = '';
      if (previewBox) previewBox.style.display = 'none';
    }

    modal.classList.add('active');
    setTimeout(() => nameInput?.focus(), 100);
  };

  window.closeCategoryModal = function () {
    const modal = document.getElementById('category-modal');
    if (modal) modal.classList.remove('active');
  };

  window.handleCategoryImageSelect = async function (event) {
    const file = event.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      alert('Por favor, selecione um arquivo de imagem válido (PNG, JPG, WebP).');
      return;
    }

    try {
      const dataUrl = await readImage(file);
      const optimizedWebp = await resizeImageToWebP(dataUrl, 1000, 0.82);
      const imgValInput = document.getElementById('cat-image-val');
      const previewBox = document.getElementById('cat-preview-box');
      const previewImg = document.getElementById('cat-preview-img');
      const previewLabel = document.getElementById('cat-preview-label');

      if (imgValInput) imgValInput.value = optimizedWebp;
      if (previewImg) previewImg.src = optimizedWebp;
      if (previewLabel) previewLabel.textContent = 'Nova imagem selecionada';
      if (previewBox) previewBox.style.display = 'block';
    } catch (err) {
      alert('Erro ao processar imagem: ' + err.message);
    }
  };

  window.removeCategorySelectedImage = function () {
    const fileInput = document.getElementById('cat-image-file');
    const imgValInput = document.getElementById('cat-image-val');
    const previewBox = document.getElementById('cat-preview-box');
    if (fileInput) fileInput.value = '';
    if (imgValInput) imgValInput.value = '';
    if (previewBox) previewBox.style.display = 'none';
  };

  window.saveCategory = async function () {
    const idInput = document.getElementById('cat-edit-id');
    const nameInput = document.getElementById('cat-name');
    const imgValInput = document.getElementById('cat-image-val');
    const saveBtn = document.getElementById('btn-save-category');

    const name = nameInput?.value.trim() || '';
    if (!name) {
      alert('Por favor, informe o nome da categoria.');
      nameInput?.focus();
      return;
    }

    const image = imgValInput?.value.trim() || '';
    if (!image) {
      alert('Por favor, selecione uma imagem para a categoria.');
      return;
    }

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Salvando...';
    }

    const payload = {
      id: idInput?.value.trim() || '',
      name: name,
      image: image,
      active: true
    };

    try {
      const res = await fetch('/api/categories.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Erro ao salvar categoria');
      }

      showToast('check', 'Categoria Salva!', `A categoria "${name}" foi salva com sucesso.`);
      closeCategoryModal();
      await loadCategories(true);
    } catch (err) {
      alert('Falha ao salvar categoria: ' + err.message);
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Salvar Categoria';
      }
    }
  };

  window.deleteCategory = function (id, name) {
    showConfirm(`Deseja realmente excluir a categoria "${name}"? Os produtos vinculados a ela não serão excluídos.`, async () => {
      const prevCategories = [...allCategories];
      // Atualizacao otimista imediata na interface (0ms)
      allCategories = allCategories.filter(c => String(c.id) !== String(id));
      renderCategoriesGrid();
      syncCategoryDropdowns();
      showToast('trash', 'Categoria Excluída', `A categoria "${name}" foi removida.`);

      try {
        const res = await fetch('/api/categories.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'delete', id: id })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Erro ao excluir categoria');
        }
      } catch (err) {
        console.error('Falha ao excluir categoria:', err);
        allCategories = prevCategories;
        renderCategoriesGrid();
        syncCategoryDropdowns();
        showToast('error', 'Erro ao excluir', err.message);
        alert('Erro ao excluir: ' + err.message);
      }
    });
  };

  // ══════════════════════════════════════════
  //  FEEDBACKS DE CLIENTES (ADMIN)
  // ══════════════════════════════════════════
  let allFeedbacks = [];

  function resolveFeedbackImg(img) {
    if (!img) return '../assets/images/feedback-1.webp';
    if (img.startsWith('http://') || img.startsWith('https://') || img.startsWith('data:')) return img;
    const clean = img.replace(/^\/+/, '');
    return clean.startsWith('assets/') ? '../' + clean : '../assets/images/' + clean;
  }

  window.loadFeedbacks = async function (forceRefresh = false) {
    const grid = document.getElementById('feedbacks-grid');
    const countEl = document.getElementById('feedbacks-result-count');
    const alertEl = document.getElementById('feedback-alert');
    if (alertEl) alertEl.innerHTML = '';

    if (grid && (!allFeedbacks.length || forceRefresh)) {
      grid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: 40px; color: var(--text-muted);"><div class="spinner" style="margin: 0 auto 12px;"></div>Carregando feedbacks...</div>';
    }

    try {
      const res = await fetch('/api/feedbacks.php?all=1', { cache: 'no-store' });
      const data = await res.json();
      if (data && Array.isArray(data.feedbacks)) {
        allFeedbacks = data.feedbacks;
      }
    } catch (e) {
      console.warn('Erro ao carregar feedbacks da API:', e);
      if (!allFeedbacks.length) {
        allFeedbacks = Array.from({ length: 13 }, (_, i) => ({
          id: `fb-${i + 1}`,
          title: `Feedback ${i + 1}`,
          image: `/assets/images/feedback-${i + 1}.webp`,
          order: i + 1,
          active: true
        }));
      }
    }

    renderFeedbacksGrid();
  };

  function renderFeedbacksGrid() {
    const grid = document.getElementById('feedbacks-grid');
    const countEl = document.getElementById('feedbacks-result-count');
    if (!grid) return;

    if (countEl) {
      countEl.textContent = `${allFeedbacks.length} ${allFeedbacks.length === 1 ? 'feedback cadastrado' : 'feedbacks cadastrados'} (exibidos no carrossel)`;
    }

    if (!allFeedbacks.length) {
      grid.innerHTML = `
        <div style="grid-column: 1/-1; text-align: center; padding: 60px 20px; background: var(--bg-surface); border-radius: var(--radius-lg); border: 1px dashed var(--border);">
          <div style="font-size: 32px; margin-bottom: 8px;">💬</div>
          <h3 style="font-size: 16px; font-weight: 600; margin-bottom: 4px;">Nenhum feedback cadastrado</h3>
          <p style="color: var(--text-muted); font-size: 13px; margin-bottom: 16px;">Adicione fotos de conversas e depoimentos para exibir no carrossel da vitrine.</p>
          <button type="button" class="btn btn-primary" onclick="openFeedbackModal()">+ Adicionar Feedback</button>
        </div>
      `;
      return;
    }

    allFeedbacks.sort((a, b) => (a.order || 0) - (b.order || 0));

    grid.innerHTML = allFeedbacks.map((fb, idx) => {
      const imgSrc = resolveFeedbackImg(fb.image);
      const safeTitle = (fb.title || `Feedback ${idx + 1}`).replace(/"/g, '&quot;');
      const safeId = (fb.id || '').replace(/"/g, '&quot;');
      const isFirst = idx === 0;
      const isLast = idx === allFeedbacks.length - 1;

      return `
        <div class="feedback-admin-card" data-id="${safeId}" style="background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--radius-lg); overflow: hidden; display: flex; flex-direction: column; transition: transform 0.2s, box-shadow 0.2s; box-shadow: var(--shadow-sm); position: relative;">
          <!-- Top indicators -->
          <div style="position: relative; width: 100%; aspect-ratio: 9/16; background: #0f0f10; overflow: hidden; display: flex; align-items: center; justify-content: center;">
            <img src="${imgSrc}" alt="${safeTitle}" loading="lazy" style="width: 100%; height: 100%; object-fit: cover;" onerror="if(!this.dataset.vpsTried){this.dataset.vpsTried='1';this.src='https://137-131-233-254.sslip.io/nteleganz/uploads/'+this.src.split('/').pop();}else{this.src='../assets/images/feedback-1.webp';}" />
            
            <!-- Badge de Posição / Ordem -->
            <span style="position: absolute; top: 10px; left: 10px; background: rgba(10,10,10,0.88); color: #fff; padding: 4px 10px; border-radius: 9999px; font-size: 11px; font-weight: 700; letter-spacing: 0.05em; backdrop-filter: blur(6px); border: 1px solid rgba(255,255,255,0.18);">
              #${idx + 1}
            </span>

            <!-- Status de Visibilidade -->
            <button type="button" onclick="toggleFeedbackActive('${safeId}')" title="${fb.active ? 'Ocultar na vitrine' : 'Exibir na vitrine'}" style="position: absolute; top: 10px; right: 10px; background: ${fb.active ? 'rgba(22,163,74,0.92)' : 'rgba(120,120,120,0.92)'}; color: #fff; border: none; border-radius: 9999px; padding: 3px 8px; font-size: 10px; font-weight: 700; cursor: pointer; text-transform: uppercase;">
              ${fb.active ? 'Ativo' : 'Oculto'}
            </button>
          </div>

          <!-- Informações e Ações -->
          <div style="padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; flex: 1; justify-content: space-between; border-top: 1px solid var(--border);">
            <div>
              <div style="font-weight: 600; font-size: 13px; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${safeTitle}">
                ${safeTitle}
              </div>
              <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px;">
                Posição: ${idx + 1} de ${allFeedbacks.length}
              </div>
            </div>

            <!-- Controles de Posição (Mover Frente / Trás) -->
            <div style="display: flex; gap: 6px; align-items: center; justify-content: space-between; padding-top: 4px; border-top: 1px dashed var(--border);">
              <div style="display: flex; gap: 4px;">
                <button type="button" class="btn btn-secondary btn-sm" onclick="moveFeedback('${safeId}', -1)" ${isFirst ? 'disabled style="opacity:0.35; cursor:not-allowed;"' : ''} title="Mover para frente (posição anterior)" style="padding: 5px 9px;">
                  ◀
                </button>
                <button type="button" class="btn btn-secondary btn-sm" onclick="moveFeedback('${safeId}', 1)" ${isLast ? 'disabled style="opacity:0.35; cursor:not-allowed;"' : ''} title="Mover para trás (próxima posição)" style="padding: 5px 9px;">
                  ▶
                </button>
              </div>

              <!-- Editar e Excluir -->
              <div style="display: flex; gap: 6px;">
                <button type="button" class="btn btn-secondary btn-sm" onclick="openFeedbackModal('${safeId}')" title="Editar informações ou foto" style="padding: 5px 9px;">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                </button>
                <button type="button" class="btn btn-sm" onclick="deleteFeedback('${safeId}', '${safeTitle}')" title="Excluir feedback" style="padding: 5px 9px; color: var(--danger); background: var(--danger-bg); border: 1px solid rgba(220,38,38,0.2);">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                </button>
              </div>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  window.moveFeedback = async function (id, direction) {
    try {
      const res = await fetch('/api/feedbacks.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'move', id, direction })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Erro ao alterar posição');
      }
      allFeedbacks = data.feedbacks;
      renderFeedbacksGrid();
      showToast('check', 'Posição Atualizada', 'A ordem dos feedbacks no carrossel foi salva.');
    } catch (err) {
      alert('Erro ao mover feedback: ' + err.message);
    }
  };

  window.toggleFeedbackActive = async function (id) {
    const item = allFeedbacks.find(f => f.id === id);
    if (!item) return;
    const newActive = !item.active;
    try {
      const res = await fetch('/api/feedbacks.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          feedback: {
            id: item.id,
            title: item.title,
            image: item.image,
            active: newActive
          }
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Erro ao alterar visibilidade');
      allFeedbacks = data.feedbacks;
      renderFeedbacksGrid();
      showToast('check', newActive ? 'Feedback Ativado' : 'Feedback Ocultado', `O feedback agora está ${newActive ? 'visível' : 'oculto'} no carrossel.`);
    } catch (err) {
      alert('Erro: ' + err.message);
    }
  };

  window.openFeedbackModal = function (editId = null) {
    const modal = document.getElementById('feedback-modal');
    const titleEl = document.getElementById('feedback-modal-title');
    const idInput = document.getElementById('fb-edit-id');
    const titleInput = document.getElementById('fb-title');
    const posSelect = document.getElementById('fb-position-select');
    const imageVal = document.getElementById('fb-image-val');
    const previewBox = document.getElementById('fb-preview-box');
    const previewImg = document.getElementById('fb-preview-img');
    const previewLabel = document.getElementById('fb-preview-label');

    if (!modal) return;

    if (editId) {
      const item = allFeedbacks.find(f => f.id === editId);
      if (!item) return;
      if (titleEl) titleEl.textContent = 'Editar Feedback';
      if (idInput) idInput.value = item.id;
      if (titleInput) titleInput.value = item.title || '';
      if (imageVal) imageVal.value = item.image || '';
      if (posSelect) posSelect.style.display = 'none';

      if (previewBox && previewImg) {
        previewImg.onerror = function() {
          if (!this.dataset.vpsTried) {
            this.dataset.vpsTried = '1';
            this.src = 'https://137-131-233-254.sslip.io/nteleganz/uploads/' + this.src.split('/').pop();
          }
        };
        previewImg.src = resolveFeedbackImg(item.image);
        if (previewLabel) previewLabel.textContent = 'Foto Atual';
        previewBox.style.display = 'block';
      }
    } else {
      if (titleEl) titleEl.textContent = 'Novo Feedback de Cliente';
      if (idInput) idInput.value = '';
      if (titleInput) titleInput.value = `Feedback ${allFeedbacks.length + 1}`;
      if (imageVal) imageVal.value = '';
      if (posSelect) posSelect.style.display = 'block';
      if (previewBox) previewBox.style.display = 'none';
      if (previewImg) previewImg.src = '';
    }

    modal.classList.add('active');
  };

  window.closeFeedbackModal = function () {
    const modal = document.getElementById('feedback-modal');
    if (modal) modal.classList.remove('active');
    const fileInput = document.getElementById('fb-image-file');
    if (fileInput) fileInput.value = '';
  };

  window.handleFeedbackImageSelect = function (event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function (e) {
      const rawBase64 = e.target.result;
      
      const img = new Image();
      img.onload = function () {
        const maxWidth = 720;
        const maxHeight = 1440;
        let w = img.width;
        let h = img.height;

        if (w > maxWidth || h > maxHeight) {
          const scale = Math.min(maxWidth / w, maxHeight / h);
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
        }

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);

        let optimizedBase64 = canvas.toDataURL('image/webp', 0.82);
        if (!optimizedBase64.startsWith('data:image/webp')) {
          optimizedBase64 = canvas.toDataURL('image/jpeg', 0.85);
        }

        const previewBox = document.getElementById('fb-preview-box');
        const previewImg = document.getElementById('fb-preview-img');
        const previewLabel = document.getElementById('fb-preview-label');
        const imageVal = document.getElementById('fb-image-val');

        if (previewImg) previewImg.src = optimizedBase64;
        if (imageVal) imageVal.value = optimizedBase64;
        const approxKb = Math.round((optimizedBase64.length * 3 / 4) / 1024);
        if (previewLabel) previewLabel.textContent = `Pronta (~${approxKb} KB otimizada)`;
        if (previewBox) previewBox.style.display = 'block';
      };
      img.src = rawBase64;
    };
    reader.readAsDataURL(file);
  };

  window.removeFeedbackSelectedImage = function () {
    const previewBox = document.getElementById('fb-preview-box');
    const previewImg = document.getElementById('fb-preview-img');
    const imageVal = document.getElementById('fb-image-val');
    const fileInput = document.getElementById('fb-image-file');

    if (previewBox) previewBox.style.display = 'none';
    if (previewImg) previewImg.src = '';
    if (imageVal) imageVal.value = '';
    if (fileInput) fileInput.value = '';
  };

  window.saveFeedback = async function () {
    const idInput = document.getElementById('fb-edit-id');
    const titleInput = document.getElementById('fb-title');
    const posSelect = document.getElementById('fb-position-select');
    const imageVal = document.getElementById('fb-image-val');
    const saveBtn = document.getElementById('btn-save-feedback');

    const image = imageVal?.value.trim();
    if (!image) {
      alert('Por favor, selecione uma foto de feedback do seu computador ou celular.');
      return;
    }

    const editId = idInput?.value.trim() || '';
    const title = titleInput?.value.trim() || `Feedback ${allFeedbacks.length + 1}`;
    const position = posSelect ? posSelect.value : 'end';

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Otimizando e Salvando…';
    }

    const payload = {
      action: 'save',
      feedback: {
        id: editId,
        title: title,
        image: image,
        order: (!editId && position === 'start') ? 1 : null,
        active: true
      }
    };

    try {
      const res = await fetch('/api/feedbacks.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Erro ao salvar feedback');
      }

      showToast('check', 'Feedback Salvo!', `"${title}" foi salvo com sucesso e adicionado ao carrossel.`);
      closeFeedbackModal();
      await loadFeedbacks(true);
    } catch (err) {
      alert('Falha ao salvar feedback: ' + err.message);
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Salvar Feedback';
      }
    }
  };

  window.deleteFeedback = function (id, title) {
    showConfirm(`Deseja realmente excluir o feedback "${title}"? Ele será removido permanentemente do carrossel.`, async () => {
      const prevFeedbacks = [...allFeedbacks];
      // Atualizacao otimista imediata na interface (0ms)
      allFeedbacks = allFeedbacks.filter(f => String(f.id) !== String(id));
      renderFeedbacksGrid();
      showToast('trash', 'Feedback Removido', `O feedback foi excluído do carrossel.`);

      try {
        const res = await fetch('/api/feedbacks.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'delete', id: id })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Erro ao excluir feedback');
        }
      } catch (err) {
        console.error('Falha ao excluir feedback:', err);
        allFeedbacks = prevFeedbacks;
        renderFeedbacksGrid();
        showToast('error', 'Erro ao excluir', err.message);
        alert('Erro ao excluir: ' + err.message);
      }
    });
  };

  // ── Export / Import ──
  window.exportData = function () {
    window.ntDB?.export();
    showToast('save', 'Exportando dados...', 'arquivo JSON sendo baixado');
  };

  window.importData = async function (e) {
    const file = e.target.files[0];
    if (!file) return;
    try {
      await window.ntDB?.import(file);
      allProducts = await window.ntDB.products.getAll();
      allOrders = await window.ntDB.orders.getAll();
      showToast('check', 'Dados importados!', `${allProducts.length} produtos, ${allOrders.length} pedidos`);
      loadOverview();
    } catch (err) {
      alert('Erro ao importar: ' + err.message);
    }
  };

  // ══════════════════════════════════════════
  //  UTILITIES
  // ══════════════════════════════════════════

  function statusBadge(status) {
    const map = {
      novo: 'badge-info',
      confirmado: 'badge-warning',
      enviado: 'badge-gold',
      entregue: 'badge-success',
      cancelado: 'badge-danger',
    };
    const cls = map[status] || 'badge-muted';
    const label = status ? status.charAt(0).toUpperCase() + status.slice(1) : '—';
    return `<span class="badge ${cls}">${escHtml(label)}</span>`;
  }

  window.statusBadge = statusBadge;
  window.orderStatusBadge = statusBadge;

  function escHtml(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function setText(id, val) {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  }

  function getVal(id) {
    return document.getElementById(id)?.value?.trim() || '';
  }

  function setValue(id, val) {
    const el = document.getElementById(id);
    if (el) el.value = val;
  }

  // ── Confirm Modal ──
window.showConfirm = function (msg, callback) {
    
    // Remove any existing dynamic confirm modal
    const existing = document.getElementById('dynamic-confirm-modal');
    if (existing) existing.remove();
    
    confirmCallback = callback;
    
    // Build modal dynamically (bypass all CSS)
    const overlay = document.createElement('div');
    overlay.id = 'dynamic-confirm-modal';
    overlay.style.cssText = `
      position: fixed !important;
      inset: 0 !important;
      z-index: 99999 !important;
      background: rgba(0,0,0,0.6) !important;
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      padding: 20px !important;
      font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif) !important;
    `;
    overlay.onclick = (e) => { if (e.target === overlay) closeDynamicConfirmModal(); };
    
    const modal = document.createElement('div');
    modal.style.cssText = `
      background: var(--bg-surface, #0f0f0f) !important;
      border: 1px solid var(--border, rgba(201, 168, 76, 0.3)) !important;
      border-radius: 16px !important;
      max-width: min(420px, 90vw) !important;
      width: 100% !important;
      overflow: hidden !important;
      box-shadow: 
        0 4px 24px rgba(0, 0, 0, 0.4),
        0 0 0 1px rgba(201, 168, 76, 0.1),
        inset 0 1px 0 rgba(255, 255, 255, 0.05) !important;
      color: var(--text-primary, #f2efe9) !important;
      animation: slideUp 0.25s cubic-bezier(0.16, 1, 0.3, 1) !important;
    `;
    
    // Header
    const overlayEl = document.createElement('div');
    overlayEl.id = 'dynamic-confirm-modal';
    overlayEl.style.cssText = `
      position: fixed !important;
      inset: 0 !important;
      z-index: 99999 !important;
      background: rgba(0, 0, 0, 0.55) !important;
      backdrop-filter: blur(8px) !important;
      -webkit-backdrop-filter: blur(8px) !important;
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      padding: clamp(16px, 4vw, 24px) !important;
      font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif) !important;
      animation: fadeIn 0.2s ease-out !important;
    `;
    overlayEl.onclick = (e) => { if (e.target === overlayEl) closeDynamicConfirmModal(); };
    
    const modalEl = document.createElement('div');
    modalEl.style.cssText = `
      background: var(--bg-surface, #1a1a1a) !important;
      border: 2px solid var(--gold, #c9a84c) !important;
      border-radius: var(--radius-xl, 12px) !important;
      max-width: 420px !important;
      width: 100% !important;
      overflow: hidden !important;
      box-shadow: var(--shadow-lg, 0 20px 60px rgba(0,0,0,0.7)) !important;
      color: var(--text-primary, #f2efe9) !important;
    `;
    
    const header = document.createElement('div');
    header.style.cssText = `
      display: flex !important;
      align-items: center !important;
      justify-content: space-between !important;
      padding: 16px 20px !important;
      border-bottom: 1px solid var(--border, rgba(201, 168, 76, 0.2)) !important;
      background: rgba(201, 168, 76, 0.03) !important;
    `;
    header.innerHTML = `
      <h3 style="margin:0;font-size:1rem;font-weight:600;color:var(--text-primary, #f2efe9);letter-spacing:0.01em;">Confirmar</h3>
      <button onclick="closeDynamicConfirmModal()" style="
        width: 32px !important;
        height: 32px !important;
        border: none !important;
        border-radius: 8px !important;
        background: var(--bg-hover, rgba(255,255,255,0.04)) !important;
        color: var(--text-muted, #888) !important;
        font-size: 1.25rem !important;
        cursor: pointer !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        transition: all 0.15s ease !important;
      " onmouseover="this.style.background='var(--bg-hover,rgba(255,255,255,0.08))'" onmouseout="this.style.background='var(--bg-hover,rgba(255,255,255,0.04))'">×</button>
    `;
    
    // Body
    const body = document.createElement('div');
    body.style.cssText = `padding: 20px 24px !important; text-align: center !important;`;
    body.innerHTML = `
      <p style="margin:0;color:var(--text-secondary, #bbb);line-height:1.6;font-size:.9rem;">${escHtml(msg)}</p>
    `;
    
    // Footer
    const footer = document.createElement('div');
    footer.style.cssText = `
      display:flex !important; justify-content:center !important; gap:10px !important;
      padding:16px 20px !important; border-top:1px solid var(--border, rgba(201,168,76,0.2)) !important;
      background: rgba(201, 168, 76, 0.03) !important;
    `;
    footer.innerHTML = `
      <button onclick="closeDynamicConfirmModal()" style="
        padding:10px 20px !important;
        border:1px solid rgba(201,168,76,0.2) !important;
        border-radius:8px !important;
        background:transparent !important;
        color:#bbb !important;
        cursor:pointer !important;
        font-size:.85rem !important;
        font-weight:500 !important;
        transition:all 0.15s ease !important;
      " onmouseover="this.style.borderColor='#c9a84c';this.style.color='#c9a84c'" onmouseout="this.style.borderColor='rgba(201,168,76,0.2)';this.style.color='#bbb'">Cancelar</button>
      <button onclick="confirmDynamicConfirm()" style="
        padding:10px 20px !important;
        border:none !important;
        border-radius:8px !important;
        background:#e03e3e !important;
        color:#fff !important;
        font-weight:600 !important;
        cursor:pointer !important;
        font-size:.85rem !important;
        box-shadow:0 2px 8px rgba(224,62,62,0.3) !important;
        transition:background-color 0.15s ease !important;
      " onmouseover="this.style.backgroundColor='#c02e2e'" onmouseout="this.style.backgroundColor='#e03e3e'">Confirmar exclusão</button>
    `;
    
    modalEl.style.cssText = `
      background: var(--bg-surface, #1a1a1a) !important;
      border: 2px solid var(--gold, #c9a84c) !important;
      border-radius: var(--radius-xl, 12px) !important;
      max-width: 420px !important;
      width: 100% !important;
      overflow: hidden !important;
      box-shadow: var(--shadow-lg, 0 20px 60px rgba(0,0,0,0.7)) !important;
      color: var(--text-primary, #f2efe9) !important;
    `;
    
    modalEl.appendChild(header);
    modalEl.appendChild(body);
    modalEl.appendChild(footer);
    
    overlayEl.appendChild(modalEl);
    document.body.appendChild(overlayEl);
    
    return true;
  };

  window.closeDynamicConfirmModal = function () {
    const modal = document.getElementById('dynamic-confirm-modal');
    if (modal) modal.remove();
  };

  window.confirmDynamicConfirm = async function () {
    const cb = confirmCallback;
    if (cb) {
      closeDynamicConfirmModal();
      try { await cb(); } catch (e) { console.error('Confirm callback error:', e); alert('Erro: ' + e.message); }
    }
  };

  window.closeConfirm = function () {
    const modal = document.getElementById('confirm-modal');
    if (modal) {
      modal.classList.remove('open');
      // Clear inline styles we forced with !important
      modal.style.removeProperty('opacity');
      modal.style.removeProperty('visibility');
      modal.style.removeProperty('pointer-events');
      // Clear child modal styles
      const modalChild = modal.querySelector('.modal');
      if (modalChild) {
        modalChild.style.removeProperty('opacity');
        modalChild.style.removeProperty('visibility');
        modalChild.style.removeProperty('position');
        modalChild.style.removeProperty('z-index');
      }
      const parent = modal.parentElement;
      if (parent) {
        parent.style.removeProperty('opacity');
        parent.style.removeProperty('visibility');
      }
      document.body.style.removeProperty('opacity');
      document.body.style.removeProperty('visibility');
    }
    confirmCallback = null;
  };

  // ── Toast (SVG Vectors — Zero Emojis) ──
  const toastIcons = {
    check: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>',
    error: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#dc2626" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
    info: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#c9a84c" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
    bell: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#c9a84c" stroke-width="2.2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',
    box: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#c9a84c" stroke-width="2.2"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
    trash: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#dc2626" stroke-width="2.2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
    whatsapp: '<svg width="18" height="18" viewBox="0 0 24 24" fill="#25d366"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>',
    save: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#c9a84c" stroke-width="2.2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>'
  };

  const mapIcon = {
    '✓': toastIcons.check,
    'check': toastIcons.check,
    '🔔': toastIcons.bell,
    'bell': toastIcons.bell,
    '✦': toastIcons.info,
    'info': toastIcons.info,
    '!': toastIcons.info,
    '📦': toastIcons.box,
    'box': toastIcons.box,
    '🗑️': toastIcons.trash,
    '🗑': toastIcons.trash,
    'trash': toastIcons.trash,
    '✘': toastIcons.error,
    'error': toastIcons.error,
    '💬': toastIcons.whatsapp,
    'whatsapp': toastIcons.whatsapp,
    '💾': toastIcons.save,
    'save': toastIcons.save
  };

  function showToast(icon, title, msg) {
    let container = document.getElementById('admin-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'admin-toast-container';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }

    const toastIcon = mapIcon[icon] || (String(icon).startsWith('<svg') ? icon : toastIcons.info);

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML = `
      <span class="toast-icon" style="display:flex;align-items:center;justify-content:center;width:24px;height:24px;flex-shrink:0;">${toastIcon}</span>
      <div>
        <div class="toast-title">${escHtml(title)}</div>
        ${msg ? `<div class="toast-desc">${escHtml(msg)}</div>` : ''}
      </div>
    `;

    container.appendChild(toast);
    setTimeout(() => {
      toast.style.transition = 'opacity 0.3s ease, transform 0.3s ease';
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(30px)';
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  }

  // ── Start ──
  // Uma alteração feita nesta aba já foi aplicada em allProducts, então
  // sincronizar de novo aqui seria trabalho duplicado. Alterações vindas de
  // outra aba/dispositivo chegam com detail.external e precisam ser buscadas.
  window.addEventListener('nte:products-changed', event => {
    if (event?.detail?.source === 'current-window') return;
    syncProducts(false, { force: true });
  });
  window.addEventListener('nte:leads-changed', () => { refreshLeads(); });
  window.addEventListener('nte:orders-changed', event => {
    if (event?.detail?.source === 'current-window') return;
    refreshOrders();
  });
  window.addEventListener('storage', event => {
    if (event.key === 'nte_hydrated_products' || event.key === 'nte_products') syncProducts(false, { force: true });
    if (event.key === 'nte_leads') refreshLeads();
    if (event.key === 'nte_orders') refreshOrders();
  });
  document.addEventListener('DOMContentLoaded', () => {
    setupProductNameInput();
    document.getElementById('p-category')?.addEventListener('change', updateSizeSuggestions);
    document.getElementById('p-price')?.addEventListener('input', () => window.updateVipDiscountPreview());
    document.querySelectorAll('.nav-item').forEach(item => {
      item.setAttribute('role', 'button');
      item.setAttribute('tabindex', '0');
      item.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          item.click();
        }
      });
    });
  // ── ÁREA VIP & ASSINATURAS ──
  window.toggleVipFields = function(active) {
    const wrap = document.getElementById('vip-duration-wrap');
    if (wrap) wrap.style.display = active ? 'flex' : 'none';
  };

  let allVipMembers = [];

  async function loadVipPanel() {
    try {
      const authHdrs = await adminApiHeaders();
      const token = getAnyAdminToken();
      const tokenParam = token ? ('&token=' + encodeURIComponent(token)) : '';
      const [settingsRes, membersRes] = await Promise.all([
        fetch('../api/vip.php?action=admin_settings' + tokenParam, { headers: authHdrs, cache: 'no-store' }),
        fetch('../api/vip.php?action=list_members' + tokenParam, { headers: authHdrs, cache: 'no-store' })
      ]);

      if (settingsRes.ok) {
        const sData = await settingsRes.json();
        if (sData.settings) {
          const s = sData.settings;
          const setV = (id, val) => { const el = document.getElementById(id); if (el && val !== undefined) el.value = val; };
          setV('vip-monthly-price', Number(s.monthlyPrice || 29.9).toFixed(2).replace('.', ','));
          setV('vip-lifetime-price', Number(s.lifetimePrice || 69.9).toFixed(2).replace('.', ','));
          setV('vip-early-access-hours', s.defaultEarlyAccessHours || 48);
          setV('vip-enabled-status', s.enabled ? 'true' : 'false');
          setV('vip-whatsapp-link', s.whatsappGroupLink || '');
          setV('vip-coupon-code', (s.vipCouponCode !== undefined && s.vipCouponCode !== null) ? s.vipCouponCode : '');
          setV('vip-coupon-discount', (s.vipCouponDiscount !== undefined && s.vipCouponDiscount !== null && s.vipCouponDiscount !== '') ? s.vipCouponDiscount : 0);
          setV('vip-title', s.title || 'NT ELEGANZ VIP');
          setV('vip-subtitle', s.subtitle || '');
        }
      }

      if (membersRes.ok) {
        const mData = await membersRes.json();
        if (mData.kpis) {
          const k = mData.kpis;
          const setT = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
          setT('kpi-vip-active', k.activeMembers || 0);
          setT('kpi-vip-total', k.totalMembers || 0);
          setT('kpi-vip-monthly', k.monthlyMembers || 0);
          setT('kpi-vip-lifetime', k.lifetimeMembers || 0);
          setT('kpi-vip-revenue', 'R$ ' + Number(k.totalRevenue || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 }));

          const navBadge = document.getElementById('vip-nav-badge');
          if (navBadge) {
            navBadge.textContent = k.activeMembers || 0;
            navBadge.hidden = !k.activeMembers;
          }
        }

        allVipMembers = Array.isArray(mData.members) ? mData.members : [];

        // Garante que o catálogo de produtos esteja disponível para a aba de produtos VIP
        if ((!allProducts || !allProducts.length) && window.ntDB?.products?.getAll) {
          try {
            allProducts = await window.ntDB.products.getAll();
          } catch (e) {
            console.error('Erro ao carregar produtos para a aba VIP:', e);
          }
        }

        renderVipProductsSection();
        applyVipMemberFilters();
      }
    } catch (err) {
      console.error('Erro ao carregar painel VIP:', err);
    }
  }
  window.loadVipPanel = loadVipPanel;

  window.saveVipSettingsForm = async function(triggerBtn) {
    const allSaveBtns = document.querySelectorAll('.btn-save-vip-action, #btn-save-vip');
    const alertBox = document.getElementById('vip-alert');

    allSaveBtns.forEach(b => {
      b.disabled = true;
      b.dataset.origText = b.dataset.origText || b.textContent;
      b.textContent = 'Salvando…';
    });

    try {
      const getNum = (id, fallback) => {
        const raw = (document.getElementById(id)?.value || '').replace(/[^\d,\.]/g, '');
        const v = raw.replace(/\./g, '').replace(',', '.');
        const n = parseFloat(v);
        return (!isNaN(n) && n > 0) ? n : fallback;
      };

      const linkInput = document.getElementById('vip-whatsapp-link');
      const whatsappGroupLink = (linkInput?.value || '').trim();
      const token = getAnyAdminToken();

      const couponVal = (document.getElementById('vip-coupon-code')?.value || '').trim().toUpperCase();
      const discountRaw = (document.getElementById('vip-coupon-discount')?.value || '').trim();
      const discountVal = discountRaw === '' ? 0 : Math.max(0, parseFloat(discountRaw) || 0);

      const payload = {
        token: token,
        monthlyPrice: getNum('vip-monthly-price', 29.90),
        lifetimePrice: getNum('vip-lifetime-price', 69.90),
        defaultEarlyAccessHours: parseInt(document.getElementById('vip-early-access-hours')?.value || '48', 10) || 48,
        enabled: document.getElementById('vip-enabled-status')?.value !== 'false',
        whatsappGroupLink: whatsappGroupLink,
        vipCouponCode: couponVal,
        vipCouponDiscount: discountVal,
        title: (document.getElementById('vip-title')?.value || 'NT ELEGANZ VIP').trim(),
        subtitle: (document.getElementById('vip-subtitle')?.value || '').trim()
      };

      const tokenParam = token ? ('&token=' + encodeURIComponent(token)) : '';
      const res = await fetch('../api/vip.php?action=save_settings' + tokenParam, {
        method: 'POST',
        headers: await adminApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (res.ok && data.success) {
        if (alertBox) {
          alertBox.innerHTML = '<div style="background:#f0fdf4; border:1px solid #bbf7d0; color:#166534; padding:12px 16px; border-radius:8px; margin-bottom:16px; font-size:13px; font-weight:600;">Configurações da Área VIP atualizadas com sucesso!</div>';
          setTimeout(() => { if (alertBox) alertBox.innerHTML = ''; }, 4000);
        }
        showToast('check', 'Configurações VIP salvas!', 'O link do grupo e os benefícios foram salvos com sucesso.');
        allSaveBtns.forEach(b => { b.textContent = 'Salvo com sucesso!'; });
        setTimeout(() => {
          allSaveBtns.forEach(b => { b.textContent = b.dataset.origText || 'Salvar Configurações'; });
        }, 2200);
      } else {
        showToast('error', 'Erro ao salvar', data.error || 'Erro ao salvar configurações VIP.');
        alert(data.error || 'Erro ao salvar configurações VIP.');
      }
    } catch (e) {
      console.error('Erro ao salvar VIP:', e);
      showToast('error', 'Falha de conexão', 'Erro de conexão ao salvar configurações VIP.');
      alert('Erro de conexão ao salvar configurações VIP.');
    } finally {
      allSaveBtns.forEach(b => { b.disabled = false; });
    }
  };

  let currentVipTabFilter = 'all';

  window.filterVipMembersByTab = function(filter, triggerBtn) {
    currentVipTabFilter = filter;
    document.querySelectorAll('.btn-filter-vip').forEach(b => {
      b.classList.remove('active');
    });
    if (triggerBtn) triggerBtn.classList.add('active');
    applyVipMemberFilters();
  };

  function applyVipMemberFilters() {
    const q = (document.getElementById('vip-member-search')?.value || '').toLowerCase().trim();
    const today = new Date();
    today.setHours(0,0,0,0);

    let list = Array.isArray(allVipMembers) ? [...allVipMembers] : [];

    if (currentVipTabFilter === 'monthly') {
      list = list.filter(m => m.plan !== 'lifetime');
    } else if (currentVipTabFilter === 'lifetime') {
      list = list.filter(m => m.plan === 'lifetime');
    } else if (currentVipTabFilter === 'expired') {
      list = list.filter(m => {
        if (m.plan === 'lifetime' || !m.expiresAt) return false;
        const exp = new Date(m.expiresAt);
        exp.setHours(0,0,0,0);
        const diff = Math.round((exp - today) / (1000 * 60 * 60 * 24));
        return diff < 0 || m.status === 'expired';
      });
    } else if (currentVipTabFilter === 'expiring') {
      list = list.filter(m => {
        if (m.plan === 'lifetime' || !m.expiresAt) return false;
        const exp = new Date(m.expiresAt);
        exp.setHours(0,0,0,0);
        const diff = Math.round((exp - today) / (1000 * 60 * 60 * 24));
        return diff >= 0 && diff <= 5 && m.status === 'active';
      });
    }

    if (q) {
      list = list.filter(m => {
        const name = (m.customer?.name || '').toLowerCase();
        const phone = (m.customer?.phone || '').toLowerCase();
        const email = (m.customer?.email || '').toLowerCase();
        const insta = (m.customer?.instagram || '').toLowerCase();
        const code = (m.subCode || '').toLowerCase();
        return name.includes(q) || phone.includes(q) || email.includes(q) || insta.includes(q) || code.includes(q);
      });
    }

    renderVipMembersTable(list);
  }

  window.filterVipMembersTable = function() {
    applyVipMemberFilters();
  };

  function renderVipMembersTable(members) {
    const tbody = document.getElementById('vip-members-tbody');
    if (!tbody) return;

    // Atualiza contadores dos filtros rápidos na lista total
    const today = new Date();
    today.setHours(0,0,0,0);
    let expiredCount = 0;
    let expiringCount = 0;

    (allVipMembers || []).forEach(m => {
      if (m.plan !== 'lifetime' && m.expiresAt) {
        const exp = new Date(m.expiresAt);
        exp.setHours(0,0,0,0);
        const diff = Math.round((exp - today) / (1000 * 60 * 60 * 24));
        if (diff < 0 || m.status === 'expired') {
          expiredCount++;
        } else if (diff >= 0 && diff <= 5 && m.status === 'active') {
          expiringCount++;
        }
      }
    });

    const expBadge = document.getElementById('vip-count-expired');
    if (expBadge) expBadge.textContent = expiredCount;
    const expSoonBadge = document.getElementById('vip-count-expiring');
    if (expSoonBadge) expSoonBadge.textContent = expiringCount;

    if (!members || !members.length) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:32px; color:var(--text-muted); font-size:13px;">Nenhum assinante VIP encontrado com os filtros atuais.</td></tr>';
      return;
    }

    tbody.innerHTML = members.map(m => {
      const cust = m.customer || {};
      const name = escHtml(cust.name || 'Cliente');
      const rawInsta = (cust.instagram || '').trim();
      const cleanInsta = escHtml(rawInsta.replace(/^@/, '').replace(/[^A-Za-z0-9._]/g, ''));
      const instaDisplay = cleanInsta ? `<div style="margin-bottom:2px;"><a href="https://instagram.com/${cleanInsta}" target="_blank" style="color:#b45309; text-decoration:none; font-weight:700; font-size:12px; display:inline-flex; align-items:center; gap:4px;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="2" width="20" height="20" rx="5" ry="5"></rect><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"></path><line x1="17.5" y1="6.5" x2="17.51" y2="6.5"></line></svg> @${cleanInsta}</a></div>` : '';
      const rawPhone = escHtml(cust.phone || '');
      const cleanPhone = String(cust.phone || '').replace(/\D/g, '');
      const email = escHtml(cust.email || '—');
      const isLifetime = (m.plan === 'lifetime');
      const planBadge = isLifetime
        ? '<span style="background:#fef9e7; color:#b45309; border:1px solid #fde68a; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:700;">VITALÍCIO</span>'
        : '<span style="background:#f3f4f6; color:#374151; border:1px solid #e5e7eb; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:600;">MENSAL</span>';

      const amountFormatted = 'R$ ' + Number(m.amount || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
      const methodLabel = m.paymentMethod === 'pix' ? 'Pix' : m.paymentMethod === 'credit_card' ? 'Cartão' : 'Manual Admin';

      const statusMap = {
        active: '<span style="background:#dcfce7; color:#15803d; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:700;">Ativo</span>',
        pending: '<span style="background:#fef3c7; color:#b45309; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:700;">Pendente</span>',
        expired: '<span style="background:#fee2e2; color:#b91c1c; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:700;">Expirado</span>',
        cancelled: '<span style="background:#fee2e2; color:#b91c1c; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:700;">Cancelado</span>'
      };
      const statusBadge = statusMap[m.status] || m.status;

      const startedFormatted = m.startedAt ? new Date(m.startedAt).toLocaleDateString('pt-BR') : '—';
      const expFormatted = isLifetime
        ? 'Permanente'
        : (m.expiresAt ? new Date(m.expiresAt).toLocaleDateString('pt-BR') : '—');

      let expiryDetail = '';
      if (!isLifetime && m.expiresAt) {
        const exp = new Date(m.expiresAt);
        exp.setHours(0,0,0,0);
        const diff = Math.round((exp - today) / (1000 * 60 * 60 * 24));
        if (diff < 0) {
          const abs = Math.abs(diff);
          expiryDetail = `<div style="margin-top:3px;"><span style="background:#fef2f2; color:#b91c1c; border:1px solid #fecaca; padding:2px 6px; border-radius:8px; font-size:10px; font-weight:700;">Vencido há ${abs} ${abs === 1 ? 'dia' : 'dias'}</span></div>`;
        } else if (diff === 0) {
          expiryDetail = `<div style="margin-top:3px;"><span style="background:#fffbeb; color:#b45309; border:1px solid #fde68a; padding:2px 6px; border-radius:8px; font-size:10px; font-weight:700;">Vence hoje</span></div>`;
        } else if (diff <= 5) {
          expiryDetail = `<div style="margin-top:3px;"><span style="background:#fffbeb; color:#b45309; border:1px solid #fde68a; padding:2px 6px; border-radius:8px; font-size:10px; font-weight:600;">Vence em ${diff} ${diff === 1 ? 'dia' : 'dias'}</span></div>`;
        } else {
          expiryDetail = `<div style="margin-top:3px;"><span style="background:#f0fdf4; color:#166534; border:1px solid #bbf7d0; padding:2px 6px; border-radius:8px; font-size:10px; font-weight:600;">Vence em ${diff} dias</span></div>`;
        }
      }

      const phoneLink = cleanPhone ? `<a href="https://wa.me/55${cleanPhone}" target="_blank" style="color:var(--text-secondary); text-decoration:none; display:inline-flex; align-items:center; gap:4px; font-size:11px;"><span>${rawPhone}</span></a>` : '—';

      const isAct = (m.status === 'active');
      const safeId = escHtml(String(m.id || '').replace(/[^A-Za-z0-9_-]/g, ''));
      const statusBtn = isAct
        ? `<button type="button" class="btn btn-secondary btn-sm" onclick="toggleVipMemberStatus('${safeId}', 'cancelled')" style="padding:4px 8px; font-size:11px; height:auto; color:#b91c1c;">Cancelar</button>`
        : `<button type="button" class="btn btn-primary btn-sm" onclick="toggleVipMemberStatus('${safeId}', 'active')" style="padding:4px 8px; font-size:11px; height:auto;">Ativar</button>`;
      const passwordBtn = `<button type="button" class="btn btn-secondary btn-sm" onclick="setVipMemberPassword('${safeId}')" title="${m.hasPassword ? 'Redefinir a senha do membro' : 'Este membro ainda não tem senha'}" style="padding:4px 8px; font-size:11px; height:auto;">${m.hasPassword ? 'Nova senha' : 'Definir senha'}</button>`;
      const cobrarBtn = !isLifetime
        ? `<button type="button" class="btn btn-sm" onclick="openVipRenewalModal('${safeId}')" style="padding:4px 8px; font-size:11px; height:auto; background:#16a34a; border:1px solid #15803d; color:#fff; font-weight:600;" title="Cobrar mensalidade e gerar Pix">Cobrar</button>`
        : '';
      const actionBtn = `<div style="display:inline-flex; gap:6px; flex-wrap:wrap; justify-content:flex-end;">${cobrarBtn}${passwordBtn}${statusBtn}</div>`;

      return `
        <tr style="border-bottom:1px solid var(--border); font-size:13px;">
          <td style="padding:12px;">
            ${instaDisplay}
            <div style="font-weight:600; color:var(--text-primary);">${name}</div>
            <div>${phoneLink}</div>
            <div style="font-size:11px; color:var(--text-muted);">${email}</div>
          </td>
          <td style="padding:12px;">${planBadge}</td>
          <td style="padding:12px; font-weight:600;">${amountFormatted}</td>
          <td style="padding:12px; color:var(--text-secondary);">${methodLabel}</td>
          <td style="padding:12px;">${statusBadge}</td>
          <td style="padding:12px;">
            <div style="font-size:12px;">Início: ${startedFormatted}</div>
            <div style="font-size:11px; color:var(--text-muted);">Venc: ${expFormatted}</div>
            ${expiryDetail}
          </td>
          <td style="padding:12px; text-align:right;">${actionBtn}</td>
        </tr>
      `;
    }).join('');
  }

  // ── GESTÃO DE RENOVAÇÃO & COBRANÇA PIX (MENSALISTAS) ──
  let activeRenewalMember = null;
  let activeRenewalPixData = null;

  window.openVipRenewalManagementModal = function() {
    openVipRenewalModal(null);
  };

  window.openVipRenewalModal = function(memberId) {
    const modal = document.getElementById('vip-renewal-modal');
    if (!modal) return;

    const select = document.getElementById('vip-renewal-member-select');
    if (!select) return;

    const monthlyList = (allVipMembers || []).filter(m => m.plan !== 'lifetime');
    if (!monthlyList.length) {
      alert('Não há assinantes do plano mensal cadastrados.');
      return;
    }

    const today = new Date();
    today.setHours(0,0,0,0);

    // Ordena: primeiro os vencidos, depois os que vencem em breve, depois os demais
    monthlyList.sort((a, b) => {
      const aExp = a.expiresAt ? new Date(a.expiresAt) : new Date(0);
      const bExp = b.expiresAt ? new Date(b.expiresAt) : new Date(0);
      return aExp - bExp;
    });

    select.innerHTML = monthlyList.map(m => {
      const name = m.customer?.name || m.customer?.instagram || 'Cliente';
      const phone = m.customer?.phone || '';
      let statusDesc = '';
      if (m.expiresAt) {
        const exp = new Date(m.expiresAt);
        exp.setHours(0,0,0,0);
        const diff = Math.round((exp - today) / (1000 * 60 * 60 * 24));
        if (diff < 0) statusDesc = `[Vencido há ${Math.abs(diff)}d]`;
        else if (diff === 0) statusDesc = '[Vence hoje]';
        else if (diff <= 5) statusDesc = `[Vence em ${diff}d]`;
        else statusDesc = `[Vence em ${diff}d]`;
      }
      return `<option value="${escHtml(m.id)}">${statusDesc} ${escHtml(name)} (${escHtml(phone)})</option>`;
    }).join('');

    if (memberId) {
      select.value = memberId;
    }

    modal.classList.add('open');
    onVipRenewalMemberSelected();
  };

  window.closeVipRenewalModal = function() {
    const modal = document.getElementById('vip-renewal-modal');
    if (modal) modal.classList.remove('open');
    activeRenewalMember = null;
    activeRenewalPixData = null;
  };

  window.onVipRenewalMemberSelected = function() {
    const select = document.getElementById('vip-renewal-member-select');
    const memberId = select?.value;
    activeRenewalMember = (allVipMembers || []).find(m => m.id === memberId) || null;
    activeRenewalPixData = null;

    const pixBox = document.getElementById('vip-renewal-pix-box');
    if (pixBox) pixBox.style.display = 'none';
    const qrImg = document.getElementById('vip-renewal-qr-img');
    if (qrImg) qrImg.style.display = 'none';
    const pixCodeInput = document.getElementById('vip-renewal-pix-code');
    if (pixCodeInput) pixCodeInput.value = '';

    const summaryEl = document.getElementById('vip-renewal-member-summary');
    if (!summaryEl || !activeRenewalMember) return;

    const m = activeRenewalMember;
    const name = m.customer?.name || 'Cliente';
    const phone = m.customer?.phone || '';
    const insta = m.customer?.instagram || '';

    const today = new Date();
    today.setHours(0,0,0,0);
    const expDate = m.expiresAt ? new Date(m.expiresAt) : null;
    let diffDays = null;
    let statusNotice = '';

    if (expDate && !isNaN(expDate.getTime())) {
      expDate.setHours(0,0,0,0);
      diffDays = Math.round((expDate - today) / (1000 * 60 * 60 * 24));
      const expFmt = new Date(m.expiresAt).toLocaleDateString('pt-BR');

      if (diffDays < 0) {
        const abs = Math.abs(diffDays);
        statusNotice = `<div style="background:#fef2f2; border:1px solid #fecaca; color:#991b1b; padding:8px 12px; border-radius:6px; font-weight:700; font-size:12px; margin-top:8px;">Mensalidade vencida há ${abs} ${abs === 1 ? 'dia' : 'dias'} (Venceu em ${expFmt})</div>`;
      } else if (diffDays === 0) {
        statusNotice = `<div style="background:#fffbeb; border:1px solid #fde68a; color:#b45309; padding:8px 12px; border-radius:6px; font-weight:700; font-size:12px; margin-top:8px;">Mensalidade vence hoje (em ${expFmt})</div>`;
      } else if (diffDays <= 5) {
        statusNotice = `<div style="background:#fffbeb; border:1px solid #fde68a; color:#b45309; padding:8px 12px; border-radius:6px; font-weight:700; font-size:12px; margin-top:8px;">Mensalidade vence em ${diffDays} ${diffDays === 1 ? 'dia' : 'dias'} (em ${expFmt})</div>`;
      } else {
        statusNotice = `<div style="background:#f0fdf4; border:1px solid #bbf7d0; color:#166534; padding:8px 12px; border-radius:6px; font-weight:600; font-size:12px; margin-top:8px;">Mensalidade ativa. Vence em ${diffDays} dias (em ${expFmt})</div>`;
      }
    }

    summaryEl.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:8px;">
        <div>
          <div style="font-weight:700; font-size:14px; color:var(--text-primary);">${escHtml(name)}</div>
          <div style="font-size:12px; color:var(--text-secondary); margin-top:2px;">
            ${insta ? 'Instagram: ' + escHtml(insta) + ' &bull; ' : ''}WhatsApp: ${escHtml(phone)}
          </div>
        </div>
        <div style="text-align:right;">
          <span style="background:#f3f4f6; color:#374151; border:1px solid #e5e7eb; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:700;">PLANO MENSAL</span>
        </div>
      </div>
      ${statusNotice}
    `;

    const monthlyPriceInput = document.getElementById('vip-monthly-price');
    const configuredPrice = monthlyPriceInput ? monthlyPriceInput.value : '29,90';
    const renewalAmountInput = document.getElementById('vip-renewal-amount');
    if (renewalAmountInput) {
      renewalAmountInput.value = configuredPrice || '29,90';
    }

    updateVipRenewalMessageText();
  };

  function buildRenewalMessageString(member, amountText, pixCode = '') {
    if (!member) return '';
    const name = (member.customer?.name || '').trim() || 'cliente';
    const firstName = name.split(' ')[0];
    const expDate = member.expiresAt ? new Date(member.expiresAt) : null;
    const expFmt = expDate ? expDate.toLocaleDateString('pt-BR') : '';

    const today = new Date();
    today.setHours(0,0,0,0);
    let diffDays = null;
    let statusSentence = '';

    if (expDate && !isNaN(expDate.getTime())) {
      expDate.setHours(0,0,0,0);
      diffDays = Math.round((expDate - today) / (1000 * 60 * 60 * 24));
      if (diffDays < 0) {
        const abs = Math.abs(diffDays);
        statusSentence = `Passando para avisar que a sua assinatura mensal da Area VIP NT Eleganz venceu ha ${abs} ${abs === 1 ? 'dia' : 'dias'} (em ${expFmt}).`;
      } else if (diffDays === 0) {
        statusSentence = `Passando para avisar que a sua assinatura mensal da Area VIP NT Eleganz vence hoje (${expFmt}).`;
      } else {
        statusSentence = `Passando para avisar que a sua assinatura mensal da Area VIP NT Eleganz vence em ${diffDays} ${diffDays === 1 ? 'dia' : 'dias'} (em ${expFmt}).`;
      }
    } else {
      statusSentence = 'Passando para falar sobre a renovacao da sua assinatura da Area VIP NT Eleganz.';
    }

    const pixBlock = pixCode
      ? `Chave Pix Copia e Cola:\n${pixCode}\n\nComo pagar:\n1. Abra o aplicativo do seu banco\n2. Escolha a opcao Pix Copia e Cola\n3. Cole o codigo acima e confirme o pagamento`
      : `[Clique no botao "Gerar Codigo Pix" para gerar o Pix copia e cola e inclui-lo automaticamente aqui]`;

    return `Ola, ${firstName}! Tudo bem?

${statusSentence}

Para continuar aproveitando o acesso antecipado aos novos drops, pecas exclusivas e todos os beneficios VIP, basta efetuar o pagamento da renovacao no valor de R$ ${amountText}.

${pixBlock}

Assim que o pagamento for aprovado, seu acesso e estendido automaticamente por mais 30 dias.

Qualquer duvida, estou a disposicao!
NT Eleganz`;
  }

  function updateVipRenewalMessageText() {
    const msgEl = document.getElementById('vip-renewal-message');
    if (!msgEl || !activeRenewalMember) return;
    const amountVal = document.getElementById('vip-renewal-amount')?.value || '29,90';
    const pixCode = activeRenewalPixData?.qrCode || '';
    msgEl.value = buildRenewalMessageString(activeRenewalMember, amountVal, pixCode);
  }

  window.generateVipRenewalPix = async function() {
    if (!activeRenewalMember) {
      alert('Selecione um membro mensal.');
      return;
    }

    const btn = document.getElementById('btn-generate-vip-pix');
    const amountRaw = (document.getElementById('vip-renewal-amount')?.value || '29,90').replace(/[^\d,\.]/g, '');
    const amountNum = parseFloat(amountRaw.replace(/\./g, '').replace(',', '.')) || 29.90;
    const token = getAnyAdminToken();

    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Gerando Pix…';
    }

    try {
      const res = await fetch('../api/vip.php?action=generate_renewal_pix', {
        method: 'POST',
        headers: await adminApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          token: token,
          memberId: activeRenewalMember.id,
          amount: amountNum
        })
      });

      const data = await res.json();
      if (res.ok && data.success) {
        activeRenewalPixData = data;
        const pixBox = document.getElementById('vip-renewal-pix-box');
        if (pixBox) pixBox.style.display = 'block';

        const pixInput = document.getElementById('vip-renewal-pix-code');
        if (pixInput) pixInput.value = data.qrCode || '';

        const qrImg = document.getElementById('vip-renewal-qr-img');
        if (qrImg && data.qrCodeBase64) {
          qrImg.src = 'data:image/png;base64,' + data.qrCodeBase64;
          qrImg.style.display = 'block';
        }

        updateVipRenewalMessageText();
        showToast('check', 'Pix Gerado!', 'Código Copia e Cola pronto para envio.');
      } else {
        alert(data.error || 'Erro ao gerar Pix de renovação.');
      }
    } catch (e) {
      console.error('Erro ao gerar Pix:', e);
      alert('Erro de conexão ao gerar Pix.');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Gerar Código Pix';
      }
    }
  };

  window.copyVipPixCode = function() {
    const code = document.getElementById('vip-renewal-pix-code')?.value || activeRenewalPixData?.qrCode;
    if (!code) {
      alert('Gere o código Pix primeiro.');
      return;
    }
    navigator.clipboard.writeText(code).then(() => {
      const fb = document.getElementById('vip-renewal-feedback');
      if (fb) {
        fb.textContent = 'Código Pix Copia e Cola copiado para a área de transferência!';
        setTimeout(() => { fb.textContent = ''; }, 3000);
      }
      showToast('check', 'Pix copiado!', 'Código Pix copiado com sucesso.');
    });
  };

  window.copyVipRenewalMessage = function() {
    const text = document.getElementById('vip-renewal-message')?.value;
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
      const fb = document.getElementById('vip-renewal-feedback');
      if (fb) {
        fb.textContent = 'Mensagem de cobrança copiada com sucesso!';
        setTimeout(() => { fb.textContent = ''; }, 3000);
      }
      showToast('check', 'Mensagem copiada!', 'Texto pronto para colar no WhatsApp.');
    });
  };

  window.sendVipRenewalWhatsApp = function() {
    if (!activeRenewalMember) return;
    const rawPhone = activeRenewalMember.customer?.phone || '';
    const cleanPhone = String(rawPhone).replace(/\D/g, '');
    const text = document.getElementById('vip-renewal-message')?.value || '';

    if (!cleanPhone) {
      alert('Este membro não possui telefone/WhatsApp cadastrado.');
      return;
    }

    navigator.clipboard.writeText(text).catch(() => {});
    const url = `https://wa.me/55${cleanPhone}?text=${encodeURIComponent(text)}`;
    window.open(url, '_blank');
  };

  // ── GESTÃO DE PRODUTOS LIBERADOS NO VIP ──
  window.renderVipProductsSection = function() {
    const tbody = document.getElementById('vip-products-tbody');
    if (!tbody) return;

    const vipProducts = (allProducts || []).filter(p => productIsVipExclusive(p) || productVipDiscount(p) > 0);

    if (!vipProducts.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" style="text-align:center; padding:32px; color:var(--text-muted); font-size:13px;">
            Nenhum produto configurado para o VIP no momento.<br>
            <button type="button" class="btn btn-secondary btn-sm" onclick="openAddVipProductModal()" style="margin-top:10px;">
              Adicionar Primeiro Produto ao VIP
            </button>
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = vipProducts.map(p => {
      const imgSrc = resolveAdminProductImg(p.image);
      const originalPrice = escHtml(p.price || '—');
      const baseNum = Number(p.priceNum) || fmt.parsePrice(p.price);
      const discountPct = productVipDiscount(p);
      const isExclusive = productIsVipExclusive(p);

      let discountDisplay = '<span style="color:var(--text-muted); font-size:12px;">Sem desconto extra</span>';
      if (discountPct > 0) {
        const vipPriceNum = Math.round(baseNum * (100 - discountPct)) / 100;
        const vipPriceFormatted = fmt.currency(vipPriceNum);
        discountDisplay = `
          <div><span style="background:#fef3c7; color:#b45309; border:1px solid #fde68a; padding:2px 6px; border-radius:8px; font-size:11px; font-weight:700;">${discountPct}% OFF</span></div>
          <div style="font-weight:700; color:#166534; font-size:12px; margin-top:2px;">VIP: ${vipPriceFormatted}</div>
        `;
      }

      let durationDisplay = '';
      if (isExclusive) {
        const dur = String(p.vipReleaseDuration || '48');
        if (dur === 'forever') {
          durationDisplay = '<span style="background:#fef9e7; color:#b45309; border:1px solid #fde68a; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:700;">Permanente VIP</span>';
        } else {
          durationDisplay = `<span style="background:#f0fdf4; color:#166534; border:1px solid #bbf7d0; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:600;">Exclusivo ${dur}h</span>`;
        }
      } else {
        durationDisplay = '<span style="color:var(--text-muted); font-size:12px;">Aberto (Desconto VIP ativo)</span>';
      }

      const safeId = escHtml(String(p.id));

      return `
        <tr style="border-bottom:1px solid var(--border); font-size:13px;">
          <td style="padding:10px 12px;">
            <img src="${escHtml(imgSrc)}" alt="${escHtml(p.name)}" style="width:44px; height:44px; object-fit:cover; border-radius:6px; border:1px solid var(--border);" onerror="window.handleAdminThumbError(this);" />
          </td>
          <td style="padding:10px 12px;">
            <div style="font-size:11px; text-transform:uppercase; letter-spacing:0.5px; color:var(--text-muted); font-weight:700;">${escHtml(p.brand || '—')}</div>
            <div style="font-weight:600; color:var(--text-primary);"><a href="/products/?id=${encodeURIComponent(p.id)}" target="_blank" style="color:inherit; text-decoration:none;">${escHtml(p.name || '—')}</a></div>
          </td>
          <td style="padding:10px 12px; font-weight:600;">${originalPrice}</td>
          <td style="padding:10px 12px;">${discountDisplay}</td>
          <td style="padding:10px 12px;">${durationDisplay}</td>
          <td style="padding:10px 12px; text-align:right;">
            <div style="display:inline-flex; gap:6px; justify-content:flex-end;">
              <button type="button" class="btn btn-secondary btn-sm" onclick="openEditVipProductModal('${safeId}')" style="padding:4px 8px; font-size:11px; height:auto;">Editar</button>
              <button type="button" class="btn btn-secondary btn-sm" onclick="removeProductFromVip('${safeId}')" style="padding:4px 8px; font-size:11px; height:auto; color:#b91c1c;">Remover do VIP</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  };

  window.filterVipProductsTable = function() {
    const q = (document.getElementById('vip-product-search')?.value || '').toLowerCase().trim();
    const tbody = document.getElementById('vip-products-tbody');
    if (!tbody) return;

    let vipProducts = (allProducts || []).filter(p => productIsVipExclusive(p) || productVipDiscount(p) > 0);
    if (q) {
      vipProducts = vipProducts.filter(p => (p.name || '').toLowerCase().includes(q) || (p.brand || '').toLowerCase().includes(q));
    }
    if (!vipProducts.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--text-muted); font-size:13px;">Nenhum produto VIP encontrado com o filtro.</td></tr>';
      return;
    }
    tbody.innerHTML = vipProducts.map(p => {
      const imgSrc = resolveAdminProductImg(p.image);
      const originalPrice = escHtml(p.price || '—');
      const baseNum = Number(p.priceNum) || fmt.parsePrice(p.price);
      const discountPct = productVipDiscount(p);
      const isExclusive = productIsVipExclusive(p);
      let discountDisplay = '<span style="color:var(--text-muted); font-size:12px;">Sem desconto extra</span>';
      if (discountPct > 0) {
        const vipPriceNum = Math.round(baseNum * (100 - discountPct)) / 100;
        discountDisplay = `<div><span style="background:#fef3c7; color:#b45309; border:1px solid #fde68a; padding:2px 6px; border-radius:8px; font-size:11px; font-weight:700;">${discountPct}% OFF</span></div><div style="font-weight:700; color:#166534; font-size:12px; margin-top:2px;">VIP: ${fmt.currency(vipPriceNum)}</div>`;
      }
      let durationDisplay = '';
      if (isExclusive) {
        const dur = String(p.vipReleaseDuration || '48');
        durationDisplay = dur === 'forever'
          ? '<span style="background:#fef9e7; color:#b45309; border:1px solid #fde68a; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:700;">Permanente VIP</span>'
          : `<span style="background:#f0fdf4; color:#166534; border:1px solid #bbf7d0; padding:3px 8px; border-radius:12px; font-size:11px; font-weight:600;">Exclusivo ${dur}h</span>`;
      } else {
        durationDisplay = '<span style="color:var(--text-muted); font-size:12px;">Aberto (Desconto VIP ativo)</span>';
      }
      const safeId = escHtml(String(p.id));
      return `
        <tr style="border-bottom:1px solid var(--border); font-size:13px;">
          <td style="padding:10px 12px;"><img src="${escHtml(imgSrc)}" alt="${escHtml(p.name)}" style="width:44px; height:44px; object-fit:cover; border-radius:6px; border:1px solid var(--border);" onerror="window.handleAdminThumbError(this);" /></td>
          <td style="padding:10px 12px;"><div style="font-size:11px; text-transform:uppercase; letter-spacing:0.5px; color:var(--text-muted); font-weight:700;">${escHtml(p.brand || '—')}</div><div style="font-weight:600; color:var(--text-primary);">${escHtml(p.name || '—')}</div></td>
          <td style="padding:10px 12px; font-weight:600;">${originalPrice}</td>
          <td style="padding:10px 12px;">${discountDisplay}</td>
          <td style="padding:10px 12px;">${durationDisplay}</td>
          <td style="padding:10px 12px; text-align:right;">
            <div style="display:inline-flex; gap:6px; justify-content:flex-end;">
              <button type="button" class="btn btn-secondary btn-sm" onclick="openEditVipProductModal('${safeId}')" style="padding:4px 8px; font-size:11px; height:auto;">Editar</button>
              <button type="button" class="btn btn-secondary btn-sm" onclick="removeProductFromVip('${safeId}')" style="padding:4px 8px; font-size:11px; height:auto; color:#b91c1c;">Remover do VIP</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  };

  window.openAddVipProductModal = function() {
    const modal = document.getElementById('vip-product-modal');
    if (!modal) return;

    const titleEl = document.getElementById('vip-product-modal-title');
    if (titleEl) {
      titleEl.innerHTML = `
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
        Adicionar Produto ao VIP
      `;
    }
    document.getElementById('vip-p-id').value = '';

    const pickerSec = document.getElementById('vip-p-picker-section');
    if (pickerSec) pickerSec.style.display = 'block';

    const changeBtn = document.getElementById('vip-p-change-btn');
    if (changeBtn) changeBtn.style.display = 'none';

    populateVipCategoryFilter();
    if (document.getElementById('vip-p-cat-filter')) document.getElementById('vip-p-cat-filter').value = '';
    if (document.getElementById('vip-p-search-filter')) document.getElementById('vip-p-search-filter').value = '';

    filterVipCandidates();
    renderVipProductPreview(null);

    document.getElementById('vip-p-exclusive').checked = true;
    document.getElementById('vip-p-duration').value = '48';
    document.getElementById('vip-p-discount').value = '';
    toggleVipProductModalDuration(true);
    updateVipProductModalCalc();

    modal.classList.add('open');
  };

  window.openEditVipProductModal = function(productId) {
    const modal = document.getElementById('vip-product-modal');
    if (!modal) return;

    const p = (allProducts || []).find(item => String(item.id) === String(productId));
    if (!p) {
      alert('Produto não encontrado.');
      return;
    }

    const titleEl = document.getElementById('vip-product-modal-title');
    if (titleEl) {
      titleEl.innerHTML = `
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
        Editar Produto no VIP
      `;
    }
    document.getElementById('vip-p-id').value = p.id;

    const pickerSec = document.getElementById('vip-p-picker-section');
    if (pickerSec) pickerSec.style.display = 'none';

    const changeBtn = document.getElementById('vip-p-change-btn');
    if (changeBtn) changeBtn.style.display = 'inline-flex';

    populateVipCategoryFilter();
    filterVipCandidates();

    const isExcl = productIsVipExclusive(p);
    document.getElementById('vip-p-exclusive').checked = isExcl;
    document.getElementById('vip-p-duration').value = p.vipReleaseDuration || '48';
    const disc = productVipDiscount(p);
    document.getElementById('vip-p-discount').value = disc > 0 ? String(disc) : '';

    toggleVipProductModalDuration(isExcl);
    renderVipProductPreview(p);
    updateVipProductModalCalc();

    modal.classList.add('open');
  };

  window.closeVipProductModal = function() {
    const modal = document.getElementById('vip-product-modal');
    if (modal) modal.classList.remove('open');
  };

  window.toggleVipPickerSection = function(show) {
    const pickerSec = document.getElementById('vip-p-picker-section');
    if (pickerSec) {
      pickerSec.style.display = show ? 'block' : 'none';
      if (show) {
        filterVipCandidates();
      }
    }
  };

  window.populateVipCategoryFilter = function() {
    const select = document.getElementById('vip-p-cat-filter');
    if (!select) return;

    const catsMap = new Map();
    if (Array.isArray(allCategories)) {
      allCategories.forEach(c => {
        if (c && c.id) catsMap.set(String(c.id).toLowerCase(), c.name || c.id);
      });
    }
    if (Array.isArray(allProducts)) {
      allProducts.forEach(p => {
        if (p && p.category) {
          const k = String(p.category).toLowerCase();
          if (!catsMap.has(k)) {
            catsMap.set(k, categoryLabel(p.category) || p.category);
          }
        }
      });
    }

    const cats = Array.from(catsMap.entries()).map(([id, name]) => ({ id, name }));
    cats.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

    select.innerHTML = '<option value="">Todas as Categorias (' + (allProducts || []).length + ' peças)</option>' +
      cats.map(c => `<option value="${escHtml(c.id)}">${escHtml(c.name)}</option>`).join('');
  };

  window.filterVipCandidates = function() {
    const catVal = (document.getElementById('vip-p-cat-filter')?.value || '').toLowerCase().trim();
    const searchVal = (document.getElementById('vip-p-search-filter')?.value || '').toLowerCase().trim();
    const selectedId = document.getElementById('vip-p-id')?.value || '';
    const container = document.getElementById('vip-p-candidates-container');
    const countEl = document.getElementById('vip-p-candidates-count');
    if (!container) return;

    let list = (allProducts || []).filter(p => {
      if (!p) return false;
      if (catVal) {
        const pCat = String(p.category || '').toLowerCase().trim();
        if (pCat !== catVal) return false;
      }
      if (searchVal) {
        const pName = String(p.name || '').toLowerCase();
        const pBrand = String(p.brand || '').toLowerCase();
        const pCode = String(p.code || p.id || '').toLowerCase();
        if (!pName.includes(searchVal) && !pBrand.includes(searchVal) && !pCode.includes(searchVal)) {
          return false;
        }
      }
      return true;
    });

    list.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR'));

    if (countEl) {
      countEl.textContent = `${list.length} ${list.length === 1 ? 'peça encontrada' : 'peças encontradas'}`;
    }

    if (!list.length) {
      container.innerHTML = `
        <div style="text-align:center; padding:18px; color:var(--text-muted); font-size:12px;">
          Nenhum produto encontrado com os filtros aplicados.
        </div>
      `;
      return;
    }

    container.innerHTML = list.map(p => {
      const isSelected = String(p.id) === String(selectedId);
      const isVip = productIsVipExclusive(p) || productVipDiscount(p) > 0;
      const catName = categoryLabel(p.category);
      const imgSrc = resolveAdminProductImg(p.image);
      const priceText = p.price || fmt.currency(Number(p.priceNum) || 0);
      const safeId = escHtml(String(p.id));

      return `
        <div class="vip-cand-item" 
             data-id="${safeId}"
             onclick="selectVipProductCandidate('${safeId}')"
             style="display:flex; align-items:center; gap:10px; padding:7px 9px; border-radius:8px; cursor:pointer; background:${isSelected ? '#f0fdf4' : '#fff'}; border:${isSelected ? '2px solid #16a34a' : '1px solid var(--border)'}; transition:all 0.15s ease;">
          <img src="${escHtml(imgSrc)}" alt="${escHtml(p.name || '')}" style="width:42px; height:42px; object-fit:cover; border-radius:6px; flex-shrink:0; border:1px solid var(--border); background:#f3f4f6;" onerror="window.handleAdminThumbError(this);" />
          <div style="flex:1; min-width:0;">
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <span style="font-size:10px; text-transform:uppercase; letter-spacing:0.5px; color:var(--text-muted); font-weight:700;">${escHtml(p.brand || '—')}</span>
              <span style="font-size:10px; padding:1px 5px; border-radius:4px; background:#f3f4f6; color:#4b5563;">${escHtml(catName)}</span>
              ${isVip ? '<span style="font-size:10px; padding:1px 5px; border-radius:4px; background:#fef3c7; color:#b45309; font-weight:700; border:1px solid #fde68a;">No VIP</span>' : ''}
            </div>
            <div style="font-size:12.5px; font-weight:600; color:var(--text-primary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-top:2px;">
              ${escHtml(p.name || 'Sem nome')}
            </div>
            <div style="font-size:12px; font-weight:700; color:#166534; margin-top:2px;">
              ${escHtml(priceText)}
            </div>
          </div>
          <div style="flex-shrink:0; margin-left:4px;">
            <div style="width:20px; height:20px; border-radius:50%; border:2px solid ${isSelected ? '#16a34a' : '#d1d5db'}; background:${isSelected ? '#16a34a' : '#fff'}; display:flex; align-items:center; justify-content:center; color:#fff; font-size:10px; font-weight:bold;">
              ${isSelected ? '✓' : ''}
            </div>
          </div>
        </div>
      `;
    }).join('');
  };

  window.selectVipProductCandidate = function(productId) {
    document.getElementById('vip-p-id').value = productId;
    const p = (allProducts || []).find(item => String(item.id) === String(productId));

    renderVipProductPreview(p);
    updateVipProductModalCalc();

    if (p) {
      const isExcl = productIsVipExclusive(p);
      document.getElementById('vip-p-exclusive').checked = isExcl || true;
      document.getElementById('vip-p-duration').value = p.vipReleaseDuration || '48';
      toggleVipProductModalDuration(document.getElementById('vip-p-exclusive').checked);
      const disc = productVipDiscount(p);
      if (disc > 0) {
        document.getElementById('vip-p-discount').value = String(disc);
      }
      updateVipProductModalCalc();
    }

    document.querySelectorAll('.vip-cand-item').forEach(el => {
      const isThis = el.getAttribute('data-id') === String(productId);
      el.style.background = isThis ? '#f0fdf4' : '#fff';
      el.style.border = isThis ? '2px solid #16a34a' : '1px solid var(--border)';
      const circle = el.querySelector('div:last-child > div');
      if (circle) {
        circle.style.borderColor = isThis ? '#16a34a' : '#d1d5db';
        circle.style.background = isThis ? '#16a34a' : '#fff';
        circle.textContent = isThis ? '✓' : '';
      }
    });

    const prevCard = document.getElementById('vip-p-selected-card');
    if (prevCard) {
      prevCard.style.borderColor = '#16a34a';
      prevCard.style.background = '#f0fdf4';
    }
  };

  function renderVipProductPreview(p) {
    const imgEl = document.getElementById('vip-p-preview-img');
    const brandEl = document.getElementById('vip-p-preview-brand');
    const catEl = document.getElementById('vip-p-preview-cat');
    const nameEl = document.getElementById('vip-p-preview-name');
    const priceEl = document.getElementById('vip-p-preview-price');
    const badgeEl = document.getElementById('vip-p-preview-vip-badge');
    const cardEl = document.getElementById('vip-p-selected-card');

    if (!p) {
      if (imgEl) imgEl.src = '';
      if (brandEl) brandEl.textContent = '—';
      if (catEl) catEl.textContent = 'Geral';
      if (nameEl) nameEl.textContent = 'Nenhum produto selecionado';
      if (priceEl) priceEl.textContent = 'Preço: —';
      if (badgeEl) badgeEl.style.display = 'none';
      if (cardEl) {
        cardEl.style.borderColor = '#d1d5db';
        cardEl.style.background = '#f9fafb';
      }
      return;
    }

    const isVip = productIsVipExclusive(p) || productVipDiscount(p) > 0;
    if (imgEl) imgEl.src = resolveAdminProductImg(p.image);
    if (brandEl) brandEl.textContent = p.brand || '—';
    if (catEl) catEl.textContent = categoryLabel(p.category);
    if (nameEl) nameEl.textContent = p.name || 'Sem nome';
    if (priceEl) priceEl.textContent = 'Preço na Loja: ' + (p.price || fmt.currency(Number(p.priceNum) || 0));
    if (badgeEl) badgeEl.style.display = isVip ? 'inline-block' : 'none';
    if (cardEl) {
      cardEl.style.borderColor = '#16a34a';
      cardEl.style.background = '#f0fdf4';
    }
  }

  window.toggleVipProductModalDuration = function(checked) {
    const group = document.getElementById('vip-p-duration-group');
    if (group) group.style.display = checked ? 'block' : 'none';
  };

  window.updateVipProductModalCalc = function() {
    const previewEl = document.getElementById('vip-p-discount-preview');
    if (!previewEl) return;

    const pId = document.getElementById('vip-p-id')?.value;
    const p = (allProducts || []).find(item => String(item.id) === String(pId));

    const discountVal = parseFloat(document.getElementById('vip-p-discount')?.value || '0') || 0;
    if (!p || discountVal <= 0) {
      previewEl.textContent = '';
      return;
    }

    const baseNum = Number(p.priceNum) || fmt.parsePrice(p.price);
    if (!baseNum || baseNum <= 0) {
      previewEl.textContent = '';
      return;
    }

    const vipPriceNum = Math.round(baseNum * (100 - discountVal)) / 100;
    previewEl.textContent = `Preço Normal: ${fmt.currency(baseNum)} | Preço VIP: ${fmt.currency(vipPriceNum)} (${discountVal}% de desconto)`;
  };

  window.saveVipProductModal = async function() {
    const productId = document.getElementById('vip-p-id')?.value;

    if (!productId) {
      alert('Selecione uma peça na lista acima antes de salvar.');
      return;
    }

    const isExcl = document.getElementById('vip-p-exclusive')?.checked || false;
    const duration = document.getElementById('vip-p-duration')?.value || '48';
    const discountRaw = document.getElementById('vip-p-discount')?.value || '0';
    const discountVal = Math.max(0, Math.min(90, Math.round(parseFloat(discountRaw) || 0)));

    if (!isExcl && discountVal <= 0) {
      alert('Selecione ao menos um benefício VIP (Exclusividade de Acesso ou Desconto %).');
      return;
    }

    const btn = document.getElementById('btn-save-vip-product');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Salvando…';
    }

    try {
      const updateData = {
        isVipExclusive: isExcl,
        vipExclusive: isExcl,
        vipReleaseDuration: isExcl ? duration : '48',
        vipDiscountPercent: discountVal
      };

      const saved = await window.ntDB.products.update(productId, updateData);

      // Atualiza allProducts localmente
      allProducts = (allProducts || []).map(item => {
        if (item.id === productId) {
          return { ...item, ...(saved || {}), ...updateData };
        }
        return item;
      });

      renderVipProductsSection();
      renderProductsTable();
      closeVipProductModal();
      showToast('check', 'Produto salvo no VIP!', 'Os benefícios VIP da peça foram atualizados com sucesso.');
    } catch (e) {
      console.error('Erro ao salvar produto no VIP:', e);
      alert('Erro ao atualizar produto no banco de dados.');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Salvar Produto no VIP';
      }
    }
  };

  window.removeProductFromVip = async function(productId) {
    const p = (allProducts || []).find(item => item.id === productId);
    const pName = p ? `${p.brand || ''} ${p.name || ''}`.trim() : 'o produto';

    if (!confirm(`Deseja remover "${pName}" da Área VIP? A peça voltará a ser vendida normalmente na loja sem desconto ou exclusividade VIP.`)) {
      return;
    }

    try {
      const updateData = {
        isVipExclusive: false,
        vipExclusive: false,
        vipDiscountPercent: 0
      };

      const saved = await window.ntDB.products.update(productId, updateData);

      allProducts = (allProducts || []).map(item => {
        if (item.id === productId) {
          return { ...item, ...(saved || {}), ...updateData };
        }
        return item;
      });

      renderVipProductsSection();
      renderProductsTable();
      showToast('check', 'Produto removido do VIP', 'A peça voltou para as configurações normais.');
    } catch (e) {
      console.error('Erro ao remover produto do VIP:', e);
      alert('Erro ao remover produto do VIP.');
    }
  };

  window.toggleVipMemberStatus = async function(id, newStatus) {
    if (!confirm(`Deseja alterar o status deste membro para "${newStatus === 'active' ? 'Ativo' : 'Cancelado'}"?`)) return;
    try {
      const res = await fetch('../api/vip.php?action=toggle_member', {
        method: 'POST',
        headers: await adminApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ id, status: newStatus })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        await loadVipPanel();
      } else {
        alert(data.error || 'Erro ao alterar status do membro.');
      }
    } catch (e) {
      console.error(e);
      alert('Erro de conexão ao alterar status do membro.');
    }
  };

  window.openAddVipMemberModal = function() {
    const modal = document.getElementById('vip-member-modal');
    if (modal) {
      modal.classList.add('open');
      const instaEl = document.getElementById('vip-m-instagram');
      if (instaEl) instaEl.value = '';
      document.getElementById('vip-m-name').value = '';
      document.getElementById('vip-m-phone').value = '';
      document.getElementById('vip-m-email').value = '';
      document.getElementById('vip-m-plan').value = 'lifetime';
      const pwdEl = document.getElementById('vip-m-password');
      if (pwdEl) pwdEl.value = '';
    }
  };

  window.closeAddVipMemberModal = function() {
    const modal = document.getElementById('vip-member-modal');
    if (modal) modal.classList.remove('open');
  };

  window.saveNewVipMember = async function() {
    const instagram = document.getElementById('vip-m-instagram')?.value.trim();
    const phone = document.getElementById('vip-m-phone')?.value.trim();
    const name = document.getElementById('vip-m-name')?.value.trim();
    const email = document.getElementById('vip-m-email')?.value.trim();
    const plan = document.getElementById('vip-m-plan')?.value || 'lifetime';
    const password = document.getElementById('vip-m-password')?.value || '';

    if (!instagram || !phone) {
      alert('@ do Instagram e WhatsApp são obrigatórios para cadastrar o membro.');
      return;
    }
    if (password.length < 6) {
      alert('Defina uma senha de pelo menos 6 caracteres para o membro entrar na Área VIP.');
      document.getElementById('vip-m-password')?.focus();
      return;
    }

    const btn = document.getElementById('btn-save-vip-member');
    if (btn) { btn.disabled = true; btn.textContent = 'Cadastrando…'; }

    try {
      const res = await fetch('../api/vip.php?action=toggle_member', {
        method: 'POST',
        headers: await adminApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          manualAdd: true,
          instagram,
          name: name || instagram,
          phone,
          email,
          plan,
          password,
          status: 'active'
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        closeAddVipMemberModal();
        await loadVipPanel();
      } else {
        alert(data.error || 'Erro ao cadastrar membro.');
      }
    } catch (e) {
      console.error(e);
      alert('Erro ao cadastrar membro.');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Cadastrar Membro'; }
    }
  };

    Promise.resolve(window.ntAuth?.requireAuth?.()).then(authenticated => {
      if (!authenticated) return;
      return init();
    }).then(() => {
      if (!window.ntAuth?.getUsername()) return;
      // Cloud data sources do not share the browser storage event. Polling keeps
      // an open dashboard current without needing an additional realtime service.
      window.setInterval(() => refreshLeads(), 30000);
      window.setInterval(() => {
        if (!document.hidden && currentDBMode !== 'local') syncProducts(false, { force: true });
      }, 20000);
      window.setInterval(() => {
        if (!document.hidden && currentDBMode !== 'local') refreshOrders();
      }, 25000);
      window.setInterval(() => {
        if (!document.hidden) loadMeioCaminho();
      }, 25000);
    }).catch(error => {
      console.error('Não foi possível iniciar a dashboard:', error);
      hideLoader();
      showToast('!', 'Falha ao iniciar a dashboard', error?.message || 'Verifique a configuração do banco de dados.');
    });
  });

  // Watchdog: em redes móveis a autenticação/Supabase pode pendurar e manter o
  // loader infinito sem nenhuma explicação. Se o boot não concluir em 12s,
  // esconde o spinner e expõe o erro real (ou orientação) na tela.
  window.setTimeout(() => {
    const loader = document.getElementById('admin-loader');
    if (!loader || loader.classList.contains('hidden')) return;
    hideLoader();
    const errEl = document.getElementById('login-error') || document.querySelector('.login-error');
    const msg = 'A autenticação está demorando mais que o esperado. Verifique sua conexão (rede móvel) e tente novamente.';
    if (errEl) {
      errEl.textContent = msg;
      errEl.classList.add('visible');
      return;
    }
    showToast('!', 'Conexão lenta', msg);
  }, 12000);

  // ── Construtor do Checkout (Aba Checkout) ──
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

  function normalizeCheckoutBuilderState(raw) {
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

  function readCheckoutBuilderFromDom() {
    const steps = {};
    const fields = {};
    Object.keys(DEFAULT_CHECKOUT_BUILDER.steps).forEach((k) => {
      const el = document.getElementById(`chk-step-${k}`);
      steps[k] = el ? Boolean(el.checked) : DEFAULT_CHECKOUT_BUILDER.steps[k];
    });
    Object.keys(DEFAULT_CHECKOUT_BUILDER.fields).forEach((k) => {
      const el = document.getElementById(`chk-field-${k}`);
      fields[k] = el ? Boolean(el.checked) : DEFAULT_CHECKOUT_BUILDER.fields[k];
    });
    return { steps, fields };
  }

  function renderCheckoutBuilderForm(builder) {
    const state = normalizeCheckoutBuilderState(builder);
    Object.keys(state.steps).forEach((k) => {
      const el = document.getElementById(`chk-step-${k}`);
      if (el) el.checked = state.steps[k];
    });
    Object.keys(state.fields).forEach((k) => {
      const el = document.getElementById(`chk-field-${k}`);
      if (el) el.checked = state.fields[k];
    });
    syncCheckoutBuilderPreviewAndCards(state);
  }

  function syncCheckoutBuilderPreviewAndCards(state) {
    const current = state || readCheckoutBuilderFromDom();

    const identCard = document.getElementById('chk-builder-card-identificacao');
    const identDesc = document.getElementById('chk-builder-ident-desc');
    if (identCard) identCard.classList.toggle('is-step-disabled', !current.steps.identificacao);
    if (identDesc) {
      identDesc.textContent = current.steps.identificacao
        ? 'Escolha quais campos serão solicitados e validados na etapa de Identificação.'
        : 'Etapa de Identificação desativada — os campos abaixo não serão exibidos no checkout.';
    }

    const addrCard = document.getElementById('chk-builder-card-endereco');
    const addrDesc = document.getElementById('chk-builder-addr-desc');
    if (addrCard) addrCard.classList.toggle('is-step-disabled', !current.steps.endereco);
    if (addrDesc) {
      addrDesc.textContent = current.steps.endereco
        ? 'Escolha quais campos do endereço serão exibidos e exigidos na etapa de Entrega.'
        : 'Etapa de Endereço desativada — os campos abaixo não serão exibidos no checkout.';
    }

    const pillsEl = document.getElementById('chk-builder-flow-pills');
    if (pillsEl) {
      const stepsList = [];
      if (current.steps.identificacao) {
        stepsList.push('Identificação');
      }
      if (current.steps.endereco || current.steps.frete) {
        const parts = [];
        if (current.steps.endereco) parts.push('Endereço');
        if (current.steps.frete) parts.push('Frete');
        stepsList.push(parts.join(' + '));
      }
      if (current.steps.resumo || stepsList.length === 0) {
        stepsList.push(current.steps.resumo ? 'Resumo do Pedido' : 'Finalizar Pedido');
      }

      const flow = stepsList.map((label, i) => {
        const isLast = i === stepsList.length - 1;
        const suffix = isLast && label !== 'Finalizar Pedido' ? ' (Finalizar)' : '';
        const cls = isLast ? 'chk-flow-pill is-payment' : 'chk-flow-pill';
        return `<span class="${cls}">${i + 1}. ${label}${suffix}</span>`;
      });
      pillsEl.innerHTML = flow.join('<span class="chk-flow-arrow">&rarr;</span>');
    }
  }

  async function loadCheckoutBuilderSettings() {
    try {
      const res = await fetch('/api/checkout_settings.php?_=' + Date.now());
      if (!res.ok) throw new Error('Falha ao carregar configurações do checkout.');
      const data = await res.json();
      const builder = (data && data.settings && data.settings.builder) ? data.settings.builder : DEFAULT_CHECKOUT_BUILDER;
      renderCheckoutBuilderForm(builder);
    } catch (err) {
      renderCheckoutBuilderForm(DEFAULT_CHECKOUT_BUILDER);
      const alertEl = document.getElementById('chk-builder-alert');
      if (alertEl) {
        alertEl.innerHTML = `<div class="alert alert-danger" style="margin-bottom:14px;">${err.message || 'Não foi possível carregar as configurações do checkout.'}</div>`;
      }
    }
  }

  function onCheckoutBuilderChange() {
    syncCheckoutBuilderPreviewAndCards(readCheckoutBuilderFromDom());
  }

  function resetCheckoutBuilderDefaults() {
    renderCheckoutBuilderForm(DEFAULT_CHECKOUT_BUILDER);
    showToast('check', 'Padrão Restaurado', 'Clique em "Salvar Configurações do Checkout" para aplicar no site.');
  }

  async function saveCheckoutBuilderSettings() {
    const saveBtn = document.getElementById('chk-builder-save-btn');
    const alertEl = document.getElementById('chk-builder-alert');
    if (alertEl) alertEl.innerHTML = '';
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Salvando...';
    }

    const builder = readCheckoutBuilderFromDom();

    try {
      const authHeader = (typeof getUploadAuthHeader === 'function') ? await getUploadAuthHeader() : {};
      const res = await fetch('/api/checkout_settings.php', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authHeader || {}),
        },
        body: JSON.stringify({ builder }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(res.status === 401
          ? 'Sessão do painel expirada. Saia e entre de novo para salvar.'
          : (data.error || 'Erro ao salvar configurações do checkout.'));
      }

      if (data.settings && data.settings.builder) {
        renderCheckoutBuilderForm(data.settings.builder);
      }

      if (alertEl) {
        alertEl.innerHTML = '<div class="alert alert-success" style="margin-bottom:14px;"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;margin-right:6px;"><polyline points="20 6 9 17 4 12"/></svg>Etapas e campos do checkout atualizados com sucesso!</div>';
        setTimeout(() => { if (alertEl) alertEl.innerHTML = ''; }, 4500);
      }
      showToast('check', 'Checkout Atualizado!', 'As etapas e campos configurados já estão ativos no site.');
    } catch (err) {
      if (alertEl) {
        alertEl.innerHTML = `<div class="alert alert-danger" style="margin-bottom:14px;">${err.message}</div>`;
      }
      showToast('!', 'Erro ao salvar checkout', err.message);
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Salvar Configurações do Checkout';
      }
    }
  }

  window.loadCheckoutBuilderSettings = loadCheckoutBuilderSettings;
  window.onCheckoutBuilderChange = onCheckoutBuilderChange;
  window.resetCheckoutBuilderDefaults = resetCheckoutBuilderDefaults;
  window.saveCheckoutBuilderSettings = saveCheckoutBuilderSettings;

})();
