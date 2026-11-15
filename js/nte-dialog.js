/**
 * NT Eleganz — Aviso da loja (substitui o alert() nativo do navegador).
 * Modal centralizado, na identidade da loja, com botão "Entendi" liberado
 * após 3s e a explicação do que aconteceu.
 *
 * Uso:
 *   nteAlert('mensagem')                       -> Promise que resolve ao fechar
 *   nteAlert('mensagem', { title, buttonText, delayMs, tone, onClose })
 *     tone: 'warning' (padrão) | 'error' | 'info' | 'success'
 */
(function () {
  'use strict';
  if (window.nteAlert) return;

  var STYLE_ID = 'nte-dialog-style';

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var css =
      '.nte-dialog-overlay{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;' +
      'padding:20px;background:rgba(10,10,10,.6);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);' +
      'opacity:0;transition:opacity .22s ease;font-family:\'Inter\',-apple-system,BlinkMacSystemFont,sans-serif}' +
      '.nte-dialog-overlay.nte-open{opacity:1}' +
      '.nte-dialog-card{width:100%;max-width:420px;background:#ffffff;border-radius:16px;overflow:hidden;' +
      'box-shadow:0 24px 70px rgba(0,0,0,.45);border-top:4px solid #111111;' +
      'transform:translateY(12px) scale(.97);transition:transform .24s cubic-bezier(.2,.8,.2,1)}' +
      '.nte-dialog-overlay.nte-open .nte-dialog-card{transform:translateY(0) scale(1)}' +
      '.nte-dialog-head{display:flex;align-items:center;gap:12px;padding:22px 24px 6px}' +
      '.nte-dialog-ic{flex:0 0 auto;width:42px;height:42px;border-radius:50%;display:flex;align-items:center;justify-content:center;' +
      'background:#f2f2f2;color:#141414}' +
      '.nte-dialog-ic svg{width:22px;height:22px}' +
      '.nte-dialog-title{margin:0;font-family:\'Cormorant Garamond\',Georgia,serif;font-weight:700;font-size:24px;' +
      'line-height:1.15;color:#0a0a0a;letter-spacing:.2px}' +
      '.nte-dialog-body{padding:8px 24px 20px;color:#555555;font-size:14.5px;line-height:1.55;white-space:pre-line;word-break:break-word}' +
      '.nte-dialog-foot{padding:0 24px 22px}' +
      '.nte-dialog-btn{width:100%;border:0;border-radius:10px;padding:14px 18px;font-family:inherit;font-weight:600;font-size:15px;' +
      'color:#ffffff;background:#111111;cursor:pointer;transition:background .18s ease,opacity .18s ease;letter-spacing:.3px}' +
      '.nte-dialog-btn:hover:not(:disabled){background:#000000}' +
      '.nte-dialog-btn:disabled{cursor:not-allowed;background:#c2c2c2;color:#ffffff}' +
      '@media (max-width:420px){.nte-dialog-title{font-size:21px}.nte-dialog-head{padding-top:20px}}';
    var el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = css;
    document.head.appendChild(el);
  }

  var ICONS = {
    warning: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
    success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>'
  };

  var DEFAULT_TITLES = {
    warning: 'Atenção',
    error: 'Algo não saiu como esperado',
    info: 'Aviso',
    success: 'Tudo certo'
  };

  window.nteAlert = function (message, opts) {
    opts = opts || {};
    var tone = ICONS[opts.tone] ? opts.tone : 'warning';
    var delayMs = typeof opts.delayMs === 'number' ? opts.delayMs : 3000;
    var title = opts.title || DEFAULT_TITLES[tone];
    var buttonText = opts.buttonText || 'Entendi';

    return new Promise(function (resolve) {
      injectStyle();

      var overlay = document.createElement('div');
      overlay.className = 'nte-dialog-overlay';
      overlay.setAttribute('role', 'alertdialog');
      overlay.setAttribute('aria-modal', 'true');

      var card = document.createElement('div');
      card.className = 'nte-dialog-card';

      var head = document.createElement('div');
      head.className = 'nte-dialog-head';
      var ic = document.createElement('div');
      ic.className = 'nte-dialog-ic ' + tone;
      ic.innerHTML = ICONS[tone];
      var h = document.createElement('h2');
      h.className = 'nte-dialog-title';
      h.textContent = title;
      head.appendChild(ic);
      head.appendChild(h);

      var body = document.createElement('div');
      body.className = 'nte-dialog-body';
      body.textContent = String(message == null ? '' : message);

      var foot = document.createElement('div');
      foot.className = 'nte-dialog-foot';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'nte-dialog-btn';
      foot.appendChild(btn);

      card.appendChild(head);
      card.appendChild(body);
      card.appendChild(foot);
      overlay.appendChild(card);
      document.body.appendChild(overlay);

      // anima entrada
      requestAnimationFrame(function () { overlay.classList.add('nte-open'); });

      var closed = false;
      function close() {
        if (closed) return;
        closed = true;
        overlay.classList.remove('nte-open');
        setTimeout(function () {
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          try { if (typeof opts.onClose === 'function') opts.onClose(); } catch (e) {}
          resolve();
        }, 220);
      }

      // Botão liberado só após o tempo (padrão 3s), com contagem regressiva.
      var remaining = Math.ceil(delayMs / 1000);
      function paint() {
        btn.textContent = remaining > 0 ? (buttonText + ' (' + remaining + ')') : buttonText;
      }
      btn.disabled = true;
      paint();
      var timer = setInterval(function () {
        remaining -= 1;
        paint();
        if (remaining <= 0) {
          clearInterval(timer);
          btn.disabled = false;
          try { btn.focus(); } catch (e) {}
        }
      }, 1000);
      if (delayMs <= 0) { clearInterval(timer); btn.disabled = false; }

      btn.addEventListener('click', function () {
        if (btn.disabled) return;
        clearInterval(timer);
        close();
      });
    });
  };

  // Atalho compatível, caso algum código antigo chame window.alert diretamente.
  window.nteConfirmUnderstood = window.nteAlert;
})();
