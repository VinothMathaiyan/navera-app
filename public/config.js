// Where the customer app gets its data. One setting:
//   'local'    : this server's /api (server.js + SQLite), as before
//   'supabase' : the Supabase DEV project, directly from the app (round A: sign in, profile, catalog, one-time orders)
// The URL and publishable key are safe to ship in the app. Never put a service_role key or any other secret here.
// OTP_CHANNEL: how the sign-in code reaches the customer, 'sms' or 'whatsapp'. Only the code screen's words change;
// Supabase makes, sends and checks the code either way.
// CASHFREE_CHECKOUT: the screen Add money opens when settings.wallet_provider is 'cashfree' (Android app only).
//   'web' : Cashfree's checkout page in Cashfree's own Android screen, UPI only (UPI app buttons, UPI ID, QR); works in sandbox
//   'upi' : the Cashfree SDK's native list of the UPI apps installed on the phone
// No Cashfree key is ever in the app: it only gets a payment_session_id from the server.
window.NAVERA_CONFIG = {
  CASHFREE_CHECKOUT: 'web',
  OTP_CHANNEL: 'whatsapp',
  DATA_SOURCE: 'supabase',
  SUPABASE_URL: 'https://rnwsmaktsklyyceyjtga.supabase.co', // navera-dev only
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_EQlgbOXiHidJVNQJyt4j2Q_WhhqGNBf',
};
