// Push notifications on the Android app (Capacitor @capacitor/push-notifications + the app's own NaveraNotifications
// plugin in android/.../NaveraNotificationsPlugin.java). In a browser window.Capacitor is missing: NaveraPush.available
// is false and every call does nothing, so index.html can call these without checking where it runs.
//
// The server (Supabase) keeps one row per phone: index.html sends the FCM token with app_push_register when the customer
// is signed in, and app_push_unregister on sign-out (data-supabase.js). The token is kept here so sign-out can name it.
//
// state(): 'on'          notifications allowed and the "Order updates" channel switched on
//          'off'         never asked yet (Android 13+): the app may ask
//          'blocked'     the customer said no, or turned them off in the phone's settings: only the settings can undo it
//          'unsupported' a browser, or an app build without the plugin
(() => {
  const cap = window.Capacitor;
  const Push = cap?.isNativePlatform?.() ? cap.Plugins?.PushNotifications : null;
  const Own = Push ? cap.Plugins?.NaveraNotifications : null; // status and the settings screen; missing in an older build
  const TOKEN = 'nv_push_token';
  const handlers = { token: [], received: [], tapped: [] }, early = { token: [], received: [], tapped: [] };
  const call = (f, v) => { try { f(v); } catch (e) { console.error(e); } };
  // an event before index.html has said what to do with it (a tap that opened the app) waits for its handler
  const emit = (k, v) => { if (handlers[k].length) for (const f of handlers[k]) call(f, v); else early[k].push(v); };
  const on = k => f => { handlers[k].push(f); for (const v of early[k].splice(0)) call(f, v); };

  let registering = null;
  if (Push) {
    // a new token: on register(), and whenever Firebase changes it
    Push.addListener('registration', ({ value }) => {
      registering = null;
      if (!value) return;
      try { localStorage[TOKEN] = value; } catch { /* private mode */ }
      emit('token', value);
    });
    Push.addListener('registrationError', e => { registering = null; console.warn('Push registration failed', e?.error); });
    // a push while the app is open: index.html shows its own banner (capacitor.config.json shows no system notification)
    Push.addListener('pushNotificationReceived', n => emit('received', msg(n)));
    // a push tapped in the phone's notification list, also when that tap is what opened the app
    Push.addListener('pushNotificationActionPerformed', a => emit('tapped', msg(a?.notification)));
  }
  // { kind, notification_id, order_id, title, body } from a Firebase message (its data, and its notification part if any)
  function msg(n) {
    const d = n?.data || {};
    return { kind: d.kind || '', notification_id: d.notification_id || null, order_id: d.order_id || null,
      title: n?.title || d.title || '', body: n?.body || d.body || '' };
  }

  async function state() {
    if (!Push) return 'unsupported';
    let perm = 'prompt';
    try { perm = (await Push.checkPermissions()).receive; } catch { return 'unsupported'; }
    if (perm === 'prompt' || perm === 'prompt-with-rationale') return 'off';
    if (perm !== 'granted') return 'blocked';
    if (!Own) return 'on';
    try { const s = await Own.status(); return s.enabled && s.channel ? 'on' : 'blocked'; } catch { return 'on'; }
  }
  // asks Firebase for this phone's token; the 'registration' listener above passes it on
  function register() {
    if (!Push || registering) return;
    registering = Push.register().catch(e => { registering = null; console.warn('Push register failed', e); });
  }
  // when allowed: get the token (on sign-in, on each start of the app, after the customer turns them on)
  async function start() {
    if ((await state()) === 'on') register();
  }
  // Android's own question (Android 13+; older phones are allowed already). Returns the state afterwards.
  async function ask() {
    if (!Push) return 'unsupported';
    try { await Push.requestPermissions(); } catch { /* the answer is read below */ }
    const s = await state();
    if (s === 'on') register();
    return s;
  }
  const openSettings = () => Own?.openSettings().catch(() => {});
  const token = () => { try { return localStorage[TOKEN] || null; } catch { return null; } };
  // drop the push that opened the app and the ones still in the phone's list once the customer has seen them in the app
  const clearDelivered = () => Push?.removeAllDeliveredNotifications().catch(() => {});

  window.NaveraPush = {
    available: !!Push, canOpenSettings: !!Own,
    state, start, ask, openSettings, token, clearDelivered,
    onToken: on('token'), onReceived: on('received'), onTapped: on('tapped'),
  };
})();
