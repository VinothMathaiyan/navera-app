// Cashfree checkout, shared by Add money (wallet.js) and Pay now for orders (pay.js).
// The server (edge functions cashfree-topup and cashfree-order) makes the Cashfree order and gives the app only a
// payment_session_id. What happened is always asked of the server afterwards; Cashfree's own callback is never trusted.
// Website: Cashfree's checkout page over ours (Cashfree.js v3). Android app: Cashfree's own screen
// (capacitor-plugin-cashfree-pg), so the SDK itself opens GPay / PhonePe / Paytm for UPI.
// NAVERA_CONFIG.CASHFREE_CHECKOUT: 'web' (Cashfree's checkout page, UPI only) or 'upi' (the SDK's list of UPI apps).
window.NaveraCashfree = (() => {
  function sdk() {
    const cap = window.Capacitor;
    if (!window.NAVERA_NATIVE || !cap.isPluginAvailable?.('CFPaymentGateway')) return null;
    return cap.Plugins.CFPaymentGateway || null;
  }
  let web;
  function loadWeb() {
    if (window.Cashfree) return Promise.resolve(window.Cashfree);
    if (!web) web = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
      script.onload = () => window.Cashfree ? resolve(window.Cashfree) : reject();
      script.onerror = () => reject();
      document.head.appendChild(script);
    }).catch(() => { web = null; throw new Error('Could not load Cashfree.'); });
    return web;
  }
  // Website: resolves { closed } once Cashfree's window is closed or done (closed: nothing was paid there, as far as the
  // page knows), or null when the payment was left meanwhile (isOpen() false). exitHref: where "Close and check payment"
  // goes, a page load that checks the payment; onExit runs just before.
  async function openWeb({ sessionId, env, exitHref, isOpen, onExit }) {
    let closed;
    try {
      const Cashfree = await loadWeb();
      if (!isOpen()) return null;
      // Cashfree hides its desktop close control in narrow windows. Its frame
      // can consume Back, so offer an explicit return outside the frame.
      const exit = document.createElement('button');
      exit.type = 'button';
      exit.popover = 'manual';
      exit.className = 'wallet-checkout-exit';
      exit.textContent = 'Close and check payment';
      exit.onclick = () => {
        if (!isOpen()) return;
        onExit?.();
        location.replace(exitHref);
      };
      let result;
      try {
        const checkout = Cashfree({ mode: env }).checkout({ paymentSessionId: sessionId, redirectTarget: '_modal' });
        document.body.appendChild(exit);
        // The SDK appends its overlay asynchronously with the maximum z-index.
        // A manual popover stays above it without making checkout inert.
        exit.showPopover?.();
        result = await checkout;
      } finally {
        exit.remove();
      }
      closed = !result?.paymentDetails && !result?.redirect;
    } catch {
      closed = true;
    }
    return { closed };
  }
  // Android app: Cashfree's screen. The promise settles when that screen closes, paid or not; it rejects when the screen
  // could not open (nothing was paid).
  function openNative(plugin, { sessionId, orderId, env }) {
    const session = { payment_session_id: sessionId, orderID: orderId, environment: env === 'production' ? 'PRODUCTION' : 'SANDBOX' };
    return window.NAVERA_CONFIG?.CASHFREE_CHECKOUT === 'upi'
      ? plugin.doUPIPayment({ session, theme: { primaryTextColor: '#1F3A26', backgroundColor: '#FFFFFF' } })
      : plugin.doWebCheckoutPayment({ session, theme: { navigationBarBackgroundColor: '#2F5D3A', navigationBarTextColor: '#FFFFFF' } });
  }
  const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  // A return from Cashfree's page (?topup=<id> or ?pay=<id>): the id, and the address without it. Other query values and
  // the fragment stay; only our own #checkout-closed marker (from "Close and check payment") is taken off and reported.
  function takeReturn(param, href = location.href) {
    const url = new URL(href), id = url.searchParams.get(param);
    if (!id || !UUID.test(id)) return null;
    const closed = url.hash === '#checkout-closed';
    if (closed) url.hash = '';
    url.searchParams.delete(param);
    return { id, closed, href: url.pathname + url.search + url.hash };
  }
  return { sdk, loadWeb, openWeb, openNative, takeReturn, UUID };
})();
