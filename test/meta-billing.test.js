'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const now = Date.parse('2026-11-09T12:00:00Z') / 1000;
const tokens = ['billing_test_primary_12345678','billing_test_partner_12345678'];
let store, meta, billing, dir, original;
const fixture = (id, value, when = now - 3600, kind = 'charge', currency = 'USD') => ({
  event_type:'ad_account_billing_' + kind, event_time:new Date(when*1000).toISOString(),
  extra_data:JSON.stringify({transaction_id:id,currency,new_value:value,type:'payment_amount'}),
});
test.before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(),'dtc-billing-'));
  process.env.DATA_DIR = dir;
  store = require('../server/db');
  meta = require('../server/integrations/meta');
  billing = require('../server/meta-billing');
  original = meta.graph;
});
test.after(() => { meta.graph=original; store.close(); fs.rmSync(dir,{recursive:true,force:true}); });
test.beforeEach(() => {
  for (const table of ['meta_billing_events','meta_billing_windows','meta_billing_periods','meta_billing_accounts','da_accounts','snapshots'])
    store.run('DELETE FROM '+table);
  store.setSecret('meta.tokens',tokens.join(','));
});
function install(activity) {
  meta.graph = async (method,path,{token,params}) => {
    assert.equal(method,'GET');
    if (path === 'me/adaccounts') return {data:[{account_id:'1', name:'Meta A'},{account_id:'2', name:'Meta B'}]};
    assert.equal(params.add_children,false);
    assert.ok(!params.category);
    if (params.until < now - 8*86400) return {data:[]};
    return activity({id:path.split('/')[0].slice(4),token,...params});
  };
}
test('agrupa perfis pelo ID, usa outro token com acesso e soma apenas cobranças em USD com referência exata',async()=>{
  store.run("INSERT INTO da_accounts(id,fb_id,name) VALUES ('primary','act_1','Apelido'),('secondary','1','Outro')");
  const a = fixture('29121224683222993-29435248017296708',4900);
  install(({id,token})=>{
    if (id==='2' && token===tokens[0]) throw Object.assign(new Error('acesso'),{code:200});
    return {data:id==='1'?[a,a,fixture('b',1806,now-3000),fixture('b',1806,now-2900,'refund'),
      {...a,event_type:'funding_event_successful'},fixture('missing',null),fixture('new',200,now-800,'charge','XYZ')]:
      [fixture('b',1500,now-2999),fixture('failed',1500,now-400,'charge_failed')]};
  });
  await billing.sync(now); await billing.sync(now+600);
  const d=billing.list({},now+600);
  assert.equal(d.accounts.length,2);
  assert.ok(d.accounts.every(x=>x.complete));
  assert.equal(d.count,7);
  assert.deepEqual(d.totals.find(t=>t.currency==='USD'),{currency:'USD',charges:4,valued:3,amount:82.06});
  assert.equal(d.events[0].kind,'failed');
  assert.equal(d.events.find(e=>e.reference==='new').amount,null);
  assert.equal(d.events.find(e=>e.reference==='29121224683222993-29435248017296708').amount,49);
  assert.equal(billing.latestCharges().get('2').amount,15);
});
test('preserva eventos e retoma o cursor após falha, sem declarar o período completo cedo',async()=>{
  let fail = true;
  install(({id,after})=>{
    if (id==='2') throw Object.assign(new Error('Sem acesso'),{code:200});
    if (!after) return {data:[fixture('one',4900)],paging:{next:'example',cursors:{after:'page-2'}}};
    if (fail) throw new Error('indisponível');
    return {data:[fixture('two',10100)]};
  });
  await billing.sync(now);
  let d=billing.list({},now);
  assert.equal(d.count,1); assert.equal(d.accounts.find(a=>a.account_id==='2').access,'denied');
  assert.ok(!d.accounts[0].complete);
  fail=false; await billing.sync(now+601);
  d=billing.list({account:'1'},now+601);
  assert.equal(d.count,2); assert.equal(d.accounts.find(a=>a.account_id==='1').complete,true);
});
test('ordena globalmente, pagina sem duplicar empates e filtra pelo dia no fuso do painel',async()=>{
  install(({id})=>({data:Array.from({length:35},(_,n)=>fixture(id+'-'+n,100,now-5))}));
  await billing.sync(now);
  const first=billing.list({},now), next=billing.list({before:first.next},now);
  assert.equal(first.events.length,50); assert.equal(next.events.length,20);
  assert.equal(new Set([...first.events,...next.events].map(e=>e.id)).size,70);
  assert.equal(billing.list({account:'2'},now).count,35);
  assert.equal(billing.list({from:'2026-11-08',to:'2026-11-08'},now).count,0);
  assert.throws(()=>billing.list({before:'bad'},now));
  assert.throws(()=>billing.queue({from:'2026-12-01',to:'2026-12-31'},now));
  billing.queue({from:'2026-06-01',to:'2026-06-30'},now);
  await billing.sync(now+10);
  assert.ok(billing.list({from:'2026-06-01',to:'2026-06-30'},now+10).accounts.every(a=>a.complete));
});
