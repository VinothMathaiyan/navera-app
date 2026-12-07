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
          RAZORPAY_KEY_ID:'', MSG91_AUTH_KEY:'', WHATSAPP_TOKEN:'', ADMIN_KEY:'' }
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
      assert.equal((await summary(b)).balance,config.threshold-purchase.data.total);
      assert.equal((await summary(b)).is_low,true);
      const entry = (await request(b,'/wallet/history')).data.entries[0];
      assert.equal(entry.title,'Order NAV-'+String(purchase.data.id).padStart(3,'0'));
      const first = (await request(a,'/wallet/history?limit=2')).data;
      const second = (await request(a,'/wallet/history?limit=2&before='+first.next)).data;
      assert.ok(first.next && second.entries.length);
      assert.ok(!second.entries.some(r=>first.entries.some(f=>f.topup_id && f.topup_id===r.topup_id)));
      console.log('PASS migration, pending/failed/success, replay, concurrent requests, customer isolation, ledger guards, limits, pagination, nudge, COD and wallet orders');
    }
  } finally { await new Promise(resolve=>server.close(resolve)); db.close(); }
}
