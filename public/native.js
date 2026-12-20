// Android app (Capacitor) only: the Back button, the status bar, and links that belong in other apps.
// In a browser (window.NAVERA_NATIVE false, public/platform.js) this file does nothing.
(() => {
  if (!window.NAVERA_NATIVE) return;
  const cap = window.Capacitor;
  const { App, StatusBar } = cap.Plugins;
  document.documentElement.classList.add('native'); // index.html paints the strip under the status bar brand green

  // Status bar: light icons on brand green. Android 15+ draws the app under the status bar, so there the colour comes
  // from the green strip in index.html; older Android uses this background colour.
  StatusBar?.setStyle({ style: 'DARK' }).catch(() => {});
  StatusBar?.setBackgroundColor({ color: '#2F5D3A' }).catch(() => {});

  // Back: close the open sheet, else go back one screen, else go to Home; on Home, leave the app (appBack in index.html).
  App?.addListener('backButton', () => { if (!window.appBack?.()) App.exitApp(); });

  // WhatsApp (wa.me), phone (tel:) and any other address outside the app open in their own app, never inside this one.
  // The app is at https://localhost; navigating the page elsewhere makes Android hand the link to the app that owns it.
  const outside = href => {
    try { const u = new URL(href, location.href); return u.origin !== location.origin; } catch { return false; }
  };
  addEventListener('click', e => { // bubbling on window: runs after the app's own click handler, which wins if it acted
    const a = e.target.closest?.('a[href]');
    if (!a || e.defaultPrevented || !outside(a.href)) return;
    e.preventDefault();
    location.href = a.href;
  });
  const open = window.open;
  window.open = (url, ...rest) => {
    if (url && outside(String(url))) { location.href = String(url); return null; }
    return open.call(window, url, ...rest);
  };
})();
