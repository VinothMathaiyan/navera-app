// A fresh start for a Supabase check: before the browser opens, sign a test customer in from Node (test numbers take
// code 123456) and cancel what an earlier run left behind: open one-time orders that can still be cancelled, and the
// weekly plan. Orders the customer can no longer cancel (past the cutoff, being prepared or on the way) stay; the
// checks measure the wallet relative to its starting balance, so what those orders hold does not matter.
// Only the publishable key from public/config.js is used, as the app does.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const config = fs.readFileSync(fileURLToPath(new URL('../public/config.js', import.meta.url)), 'utf8');
const URL_ = /SUPABASE_URL:\s*'([^']+)'/.exec(config)[1], KEY = /SUPABASE_PUBLISHABLE_KEY:\s*'([^']+)'/.exec(config)[1];

export async function freshState(phone, { code = '123456' } = {}) {
  const headers = token => ({ apikey: KEY, 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) });
  const call = async (path, token, init = {}) => {
    const r = await fetch(URL_ + path, { ...init, headers: headers(token) });
    const body = r.status === 204 ? null : await r.json().catch(() => null);
    if (!r.ok) throw Object.assign(new Error(body?.message || body?.msg || 'HTTP ' + r.status), { status: r.status });
    return body;
  };
  const rpc = (name, token, args = {}) => call('/rest/v1/rpc/' + name, token, { method: 'POST', body: JSON.stringify(args) });
  const { access_token: token } = await call('/auth/v1/verify', null, { method: 'POST', body: JSON.stringify({ type: 'sms', phone: '+91' + phone, token: code }) });
  const out = { cancelled: [], kept: [], plan: false };
  try {
    if (await rpc('app_plan', token)) { await rpc('app_plan_cancel', token); out.plan = true; }
    const open = await call('/rest/v1/orders?select=id,reference,status,subscription_id&status=not.in.(cancelled,delivered)&order=delivery_date', token);
    for (const o of open) {
      if (o.status !== 'confirmed' || o.subscription_id) { out.kept.push(o.reference); continue; }
      try { await rpc('app_cancel_order', token, { p_order_id: o.id }); out.cancelled.push(o.reference); }
      catch { out.kept.push(o.reference); } // past its cutoff: the database refuses, and that is fine
    }
  } finally {
    await call('/auth/v1/logout?scope=local', token, { method: 'POST' }).catch(() => {});
  }
  console.log(`Fresh start for ${phone}: ${out.plan ? 'plan cancelled; ' : ''}cancelled ${out.cancelled.join(', ') || 'nothing'}` +
    (out.kept.length ? `; kept ${out.kept.join(', ')} (can no longer be cancelled)` : ''));
  return out;
}
