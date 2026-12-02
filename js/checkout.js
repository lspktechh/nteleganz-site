/**
 * NT Eleganz — Bridge de Checkout Oficial
 * Redireciona para a página dedicada /checkout/ (ou, com a chave de checkout em "só WhatsApp", fecha
 * o pedido pelo WhatsApp).
 */
(function () {
  'use strict';
  window.nteCheckout = {
    open: function () {
      var dyn = window.NTDynamicCheckout;
      if (dyn && typeof dyn.isOnlineCheckoutAllowed === 'function' && !dyn.isOnlineCheckoutAllowed()) {
        // Pagamento online desligado no painel: segue pelo carrinho/WhatsApp
        if (window.ntCart && typeof window.ntCart.checkoutWhatsApp === 'function' && window.ntCart.items().length > 0) {
          window.ntCart.checkoutWhatsApp();
        } else {
          window.location.href = '/?abrir=carrinho';
        }
        return;
      }
      window.location.href = '/checkout/';
    }
  };
})();
