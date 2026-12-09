import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const mode = process.argv[2];
if (!mode) {
  const dir = mkdtempSync(path.join(tmpdir(),'navera-wallet-'));
  try {
    for (const testMode of ['true','false']) {
      const run = spawnSync(process.execPath, ['--no-warnings',fileURLToPath(import.meta.url),testMode], {
        stdio:'inherit', env:{ ...process.env, DB:path.join(dir,'wallet.db'), NODE_ENV:'test', WALLET_TEST_MODE:testMode,
          RAZORPAY_KEY_ID:'', MSG91_AUTH_KEY:'', WHATSAPP_TOKEN:'', ADMIN_KEY:'wallet-qa-local' }
      });
      assert.equal(run.status,0);
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
} else {
  const db = new DatabaseSync(process.env.DB);
  if (mode === 'true') {
    db.exec("CREATE TABLE users(id integer primary key,phone text unique,name text,community_id int,flat text,token text,ref_code text,referred_by int); INSERT INTO users(id,phone,name) VALUES(1,'9876510001','Wallet QA')");
    db.exec("CREATE TABLE wallet_tx(id integer primary key,user_id int,amount int,note text,ts int); INSERT INTO wallet_tx VALUES(1,1,400,'Old deposit',1),(2,1,-100,'Old order',2)");
  }
  const { start } = await import('./server.js');
  const server = await start({host:'127.0.0.1',port:0});
  const url = 'http://127.0.0.1:' + server.address().port + '/api';
  async function request(token, route, body, method) {
    const res = await fetch(url + route, { method:method || (body ? 'POST' : 'GET'), headers:{'content-type':'application/json',authorization:'Bearer '+token},
      body:body ? JSON.stringify(body) : undefined });
    return { status:res.status, data:await res.json() };
  }
  async function login(phone) {
    const otp = await request('','/otp',{phone});
    const reply = await request('','/login',{phone,name:'Wallet QA',code:otp.data.dev_code});
    assert.equal(reply.status,200);
    return reply.data.token;
  }
  try {
    const a = await login('9876510001'), b = await login('9876510002');
    const summary = async (t = a) => (await request(t,'/wallet/summary')).data;
    const history = async () => (await request(a,'/wallet/history')).data.entries;
    const begin = (key,amount = 500,t = a) => request(t,'/wallet/topups',{amount,idempotency_key:key});
    const confirm = (id,outcome,t = a) => request(t,'/wallet/topups/'+id+'/test-confirm',{outcome});
    const migrated = db.prepare("SELECT amount FROM wallet_ledger WHERE customer=1 AND note='migrated test balance'").all();
    assert.deepEqual(migrated.map(r=>r.amount),[300]);
    assert.equal((await request(a,'/wallet/topup',{amount:500})).status,403);
    assert.equal((await request(a,'/admin/wallet',{phone:'9876510001',amount:100})).status,401);
    const retiredKey = await fetch(url+'/admin/wallet',{method:'POST',headers:{
      'content-type':'application/json','x-admin-key':'navera-admin'
    },body:JSON.stringify({phone:'9876510001',amount:100})});
    assert.equal(retiredKey.status,401);
    assert.equal((await request(a,'/wallet/ledger',{amount:500})).status,404);
    assert.equal((await request('','/wallet/summary')).status,401);
    assert.equal((await request(a,'/pay/create',{amount:500})).status,503);
    assert.equal((await request(a,'/pay/verify',{})).status,503);
    if (mode === 'false') {
      const initial = (await summary()).balance;
      assert.equal((await summary()).test_mode,false);
      assert.equal((await confirm(1,'Success')).status,404);
      assert.equal((await begin('off-state-test')).data.error,'Not configured');
      assert.equal((await summary()).balance,initial);
      console.log('PASS simulator disabled, Razorpay stub, blocked credit routes, migration restart');
    } else {
      assert.equal((await summary()).balance,300);
      assert.equal((await summary(b)).is_low,false);
      const p = await Promise.all([begin('concurrent-start'),begin('concurrent-start')]);
      assert.equal(p[0].status,200); assert.equal(p[1].status,200); assert.equal(p[0].data.id,p[1].data.id);
      assert.equal(p[0].data.status,'pending');
      const id = p[0].data.id;
      assert.equal((await begin('concurrent-start',600)).status,409);
      assert.equal((await begin('concurrent-start',500,b)).status,409);
      assert.equal((await confirm(id,'Success',b)).status,404);
      assert.equal((await confirm(id,'Pending')).data.status,'pending');
      assert.equal((await summary()).balance,300);
      assert.equal((await history())[0].status,'pending');
      const success = await Promise.all([confirm(id,'Success'),confirm(id,'Success')]);
      assert.ok(success.every(r=>r.data.status==='succeeded'));
      assert.equal((await confirm(id,'Failed')).data.status,'succeeded');
      assert.equal((await summary()).balance,800);
      assert.equal(db.prepare('SELECT count(*) AS n FROM wallet_ledger WHERE topup_id=?').get(id).n,1);
      const failed = (await begin('failed-attempt')).data.id;
      assert.equal((await confirm(failed,'Failed')).data.status,'failed');
      assert.equal((await confirm(failed,'Success')).data.status,'failed');
      assert.equal((await summary()).balance,800);
      assert.ok((await history()).some(r=>r.status==='failed'));
      for (const sql of ["UPDATE wallet_ledger SET amount=9","DELETE FROM wallet_ledger"])
        assert.throws(()=>db.exec(sql),/append-only/);
      assert.throws(()=>db.exec("INSERT INTO wallet_ledger(customer,entry_type,amount,note,created_at) VALUES(1,'adjustment',-801,'test',1)"),/Insufficient/);
      const config = (await summary()).settings;
      for (const amount of [config.min-1, config.max+1,1.5]) assert.equal((await begin('invalid-amount',amount)).status,400);
      for (const amount of [config.min,config.max]) assert.equal((await begin('boundary-'+amount,amount)).status,200);
      const top = (await begin('low-nudge-test',config.threshold,b)).data;
      await confirm(top.id,'Success',b);
      assert.equal((await summary(b)).is_low,false);
      await request(b,'/me',{community_id:1,flat:'QA'},'PUT');
      const date = (await request(b,'/slots?community_id=1')).data[0].date;
      const order = {date,items:[{variant_id:1,qty:1}],pay:'cod'};
      assert.equal((await request(b,'/orders',order)).status,200);
      assert.equal((await summary(b)).balance,config.threshold);
      const purchase = await request(b,'/orders',{...order,pay:'wallet'});
      assert.equal(purchase.status,200);
      const owner = async (route, body) => {
        const result = await fetch(url+route,{method:'POST',headers:{'content-type':'application/json','x-admin-key':process.env.ADMIN_KEY},body:JSON.stringify(body)});
        assert.equal(result.status,200,await result.text());
      };
      const deliver = id => owner('/admin/orders/'+id,{delivered:true});
      assert.equal((await summary(b)).balance,config.threshold);
      assert.equal((await summary(b)).reserved,purchase.data.total);
      await deliver(purchase.data.id);
      assert.equal((await summary(b)).balance,config.threshold-purchase.data.total);
      assert.equal((await summary(b)).is_low,true);
      const entry = (await request(b,'/wallet/history')).data.entries[0];
      assert.equal(entry.title,'Order #'+purchase.data.id);
      assert.equal(entry.note,undefined);
      const c = await login('9876510003');
      await request(c,'/me',{community_id:1,flat:'QA'},'PUT');
      const credit = await begin('delivery-wallet-500',500,c);
      await confirm(credit.data.id,'Success',c);
      const funds = async () => {
        const s = await summary(c);
        return [s.balance,s.reserved,s.available];
      };
      const place = (ref, items=order.items) => request(c,'/orders',{...order,items,pay:'wallet',client_ref:ref});
      const ledger = db.prepare('SELECT amount FROM wallet_ledger WHERE order_id=? ORDER BY id');
      const paid = id => db.prepare('SELECT paid FROM orders WHERE id=?').get(id).paid;
      const o = (await place('first-wallet')).data;
      assert.equal(o.total,165); assert.equal(paid(o.id),0);
      assert.deepEqual(await funds(),[500,165,335]); assert.equal(ledger.all(o.id).length,0);
      const over = await request(c,'/orders',{...order,items:[{variant_id:2,qty:1}],pay:'wallet',available:9999,total:1});
      assert.equal(over.status,402);
      assert.equal((await place('first-wallet')).data.id,o.id);assert.deepEqual(await funds(),[500,165,335]);
      await Promise.all([deliver(o.id),deliver(o.id)]);
      assert.deepEqual(await funds(),[335,0,335]);assert.deepEqual(ledger.all(o.id).map(r=>r.amount),[-165]);assert.equal(paid(o.id),1);

      const cancelled = (await place('cancel-before-delivery')).data;
      assert.equal((await request(c,'/orders/'+cancelled.id+'/cancel',{})).status,200);
      assert.deepEqual(await funds(),[335,0,335]);assert.equal(ledger.all(cancelled.id).length,0);
      const short = (await place('delivery-shortfall')).data;
      await owner('/admin/wallet',{phone:'9876510003',amount:-300,note:'QA adjustment'});
      assert.deepEqual(await funds(),[35,165,-130]);
      await deliver(short.id);await deliver(short.id);
      assert.deepEqual(await funds(),[35,0,35]);assert.equal(ledger.all(short.id).length,0);assert.equal(paid(short.id),0);
      const failures = db.prepare('SELECT needed,balance FROM wallet_debit_failures WHERE order_id=?').all(short.id);
      assert.deepEqual(failures.map(f=>[f.needed,f.balance]),[[165,35]]);
      const uid = db.prepare('SELECT id FROM users WHERE phone=?').get('9876510003').id;
      const count = () => db.prepare('SELECT count(*) AS n FROM wallet_ledger WHERE customer=?').get(uid).n;
      const prior = count();
      const cod = (await request(c,'/orders',order)).data;
      const upi = (await request(c,'/orders/pay/verify',{...order,test_mode:true,client_ref:'direct-upi'})).data;
      await deliver(cod.id);await deliver(upi.id);
      assert.equal(count(),prior);assert.deepEqual(await funds(),[35,0,35]);
      assert.equal(paid(cod.id),0);assert.equal(paid(upi.id),1);

      // Reproduce the rows saved by slice 1 at placement.
      function prepaid() {
        const id = db.prepare("INSERT INTO orders(user_id,date,total,pay_method,paid,created_at) VALUES(?, ?, 10, 'wallet', 1, ?)").run(uid,date,Date.now()).lastInsertRowid;
        db.prepare("INSERT INTO wallet_ledger(customer,entry_type,amount,order_id,note,created_at) VALUES(?,'order_debit',-10,?,?,?)").run(uid,id,'Order #'+id,Date.now());
        return id;
      }
      const old = prepaid();
      assert.deepEqual(await funds(),[25,0,25]);await deliver(old);
      assert.deepEqual(await funds(),[25,0,25]);assert.equal(ledger.all(old).length,1);
      const reverse = prepaid();
      assert.equal((await request(c,'/orders/'+reverse+'/cancel',{})).status,200);
      assert.equal((await request(c,'/orders/'+reverse+'/cancel',{})).status,409);
      assert.deepEqual(ledger.all(reverse).map(r=>r.amount),[-10,10]);assert.deepEqual(await funds(),[25,0,25]);

      // A paid online (UPI) order that is cancelled is refunded to the wallet only, exactly once.
      const refunds = id => db.prepare("SELECT amount,note FROM wallet_ledger WHERE order_id=? AND entry_type='adjustment'").all(id);
      const cancel = id => request(c,'/orders/'+id+'/cancel',{});
      const payOnline = ref => request(c,'/orders/pay/verify',{...order,test_mode:true,client_ref:ref});
      const orderRow = async id => (await request(c,'/orders')).data.find(r=>r.id===id);
      const promoBefore = (await request(c,'/wallet')).data.promo_received;
      const u1 = (await payOnline('refund-upi-1')).data;
      assert.equal(u1.total,165);assert.equal(paid(u1.id),1);assert.deepEqual(await funds(),[25,0,25]);
      assert.equal((await cancel(u1.id)).status,200);
      assert.deepEqual(refunds(u1.id).map(r=>[r.amount,r.note]),[[165,'Refund order #'+u1.id]]);
      assert.deepEqual(await funds(),[190,0,190]);
      assert.equal(paid(u1.id),1); // the payment record is kept for the audit trail
      assert.equal((await cancel(u1.id)).status,409);
      assert.equal(refunds(u1.id).length,1);assert.deepEqual(await funds(),[190,0,190]);
      const flagged = await orderRow(u1.id);
      assert.equal(flagged.status,'cancelled');assert.equal(flagged.wallet_refunded,true);
      const refundRow = (await request(c,'/wallet/history')).data.entries[0];
      assert.deepEqual([refundRow.title,refundRow.amount,refundRow.note],['Refund for Order #'+u1.id,165,undefined]);
      const compat = (await request(c,'/wallet')).data;
      assert.equal(compat.tx.find(t=>t.order_id===u1.id).kind,'refund');
      assert.equal(compat.promo_received,promoBefore); // a refund is the customer's own money, never promo credit

      const u2 = (await payOnline('refund-upi-2')).data;
      const both = await Promise.all([cancel(u2.id),cancel(u2.id)]);
      assert.deepEqual(both.map(r=>r.status).sort(),[200,409]);
      assert.equal(refunds(u2.id).length,1);assert.deepEqual(await funds(),[355,0,355]);
      assert.throws(()=>db.prepare("INSERT INTO wallet_ledger(customer,entry_type,amount,order_id,note,created_at) VALUES(?,'adjustment',1,?,'Refund again',?)")
        .run(uid,u2.id,Date.now()),/UNIQUE/); // the ledger itself refuses a second refund for one order

      // No refund for orders that were not paid online, and none once preparation has started.
      const unpaidOnline = db.prepare("INSERT INTO orders(user_id,date,total,pay_method,paid,created_at) VALUES(?, ?, 40, 'upi', 0, ?)").run(uid,date,Date.now()).lastInsertRowid;
      const cod2 = (await request(c,'/orders',order)).data, wallet2 = (await place('refund-none-wallet')).data;
      for (const id of [unpaidOnline,cod2.id,wallet2.id]) {
        assert.equal((await cancel(id)).status,200);assert.equal(refunds(id).length,0);
      }
      assert.deepEqual(await funds(),[355,0,355]);
      const u3 = (await payOnline('refund-upi-3')).data, u4 = (await payOnline('refund-upi-4')).data;
      await owner('/admin/orders/'+u3.id,{stage:'out'});await deliver(u4.id);
      for (const id of [u3.id,u4.id]) {
        assert.equal((await cancel(id)).status,409);assert.equal(refunds(id).length,0);
      }
      assert.deepEqual(await funds(),[355,0,355]);
      // A customer whose only wallet entry is a refund has not used the wallet: no low-balance nudge.
      const d = await login('9876510004');
      await request(d,'/me',{community_id:1,flat:'QA'},'PUT');
      const dOrder = (await request(d,'/orders/pay/verify',{...order,test_mode:true,client_ref:'refund-only'})).data;
      assert.equal((await summary(d)).is_low,false);
      assert.equal((await request(d,'/orders/'+dOrder.id+'/cancel',{})).status,200);
      const refundOnly = await summary(d);
      assert.deepEqual([refundOnly.balance,refundOnly.is_low],[165,false]);
      console.log('PASS paid online orders: cancel refunds to the wallet once, never twice, never as promo or a nudge; no refund for unpaid, cash, wallet or started orders');

      const note = 'Correction for returned pack';
      await owner('/admin/wallet',{phone:'9876510003',amount:1,note});
      await owner('/admin/wallet',{phone:'9876510003',amount:2});
      await owner('/admin/wallet',{phone:'9876510003',amount:3,note:'   '});
      for (const view of ['recent','all']) {
        const adjustments = (await request(c,'/wallet/history?view='+view)).data.entries.slice(0,3);
        assert.deepEqual(adjustments.map(r=>[r.title,r.amount,r.note]),
          [['Adjustment',3,undefined],['Adjustment',2,undefined],['Adjustment',1,note]]);
      }
      assert.ok(!(await history()).some(r=>r.note===note));

      const expired = (await begin('expired-history')).data;
      db.prepare("UPDATE wallet_topups SET status='expired' WHERE id=?").run(expired.id);
      const all = (await request(a,'/wallet/history?limit=50')).data.entries;
      const recent = (await request(a,'/wallet/history?limit=50&view=recent')).data.entries;
      assert.ok(all.filter(r=>r.topup_id).every(r=>r.title==='Added to wallet'));
      for (const status of ['failed','expired']) {
        assert.ok(all.some(r=>r.status===status));assert.ok(!recent.some(r=>r.status===status));
      }
      for(const status of ['succeeded','pending']) assert.ok(recent.some(r=>r.status===status));
      console.log('PASS ₹500 → reserve ₹165 → debit once on delivery; COD and UPI isolation, shortfall, cancellation, client amount ignored, legacy paid orders & reversals');
      const first = (await request(a,'/wallet/history?limit=2')).data;
      const second = (await request(a,'/wallet/history?limit=2&before='+first.next)).data;
      assert.ok(first.next && second.entries.length);
      assert.ok(!second.entries.some(r=>first.entries.some(f=>f.topup_id && f.topup_id===r.topup_id)));
      console.log('PASS migration, pending/failed/success, replay, concurrent requests, customer isolation, ledger guards, limits, pagination, nudge, COD and wallet orders');
    }
  } finally { await new Promise(resolve=>server.close(resolve)); db.close(); }
}
