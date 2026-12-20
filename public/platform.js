// Where the app runs, decided once, here: the Android app (Capacitor) or a normal browser (naverafresh.in, npm start).
// Every Android-only feature asks window.NAVERA_NATIVE. In a browser it is false, and no Capacitor plugin is loaded or
// called (push notifications, the Cashfree screen, the phone's settings, the Back button, the status bar).
window.NAVERA_NATIVE = (() => {
  try { return !!window.Capacitor?.isNativePlatform?.(); } catch { return false; }
})();
