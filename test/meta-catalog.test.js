'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const id = '12345678', account = '887766', date = '2026-11-07';
let store, meta, catalog, metrics, controls, dir, mode, original, originalContext;
const key = 'meta_campaign_config:' + id;
const campaign = { id, name: 'Campanha nova', account_id: account, status: 'ACTIVE', daily_budget: '100000', bid_strategy: 'LOWEST_COST_WITH_BID_CAP' };
const adset = { id: '33333', campaign_id: id, account_id: account, status: 'ACTIVE', bid_amount: 18000 };
before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(),'dtc-catalog-'));
  Object.assign(process.env, { DATA_DIR:dir, NO_SCHEDULER:'1' });
  store = require('../server/db'); meta = require('../server/integrations/meta'); catalog = require('../server/meta-catalog');
  metrics = require('../server/metrics'); controls = require('../server/meta-controls');
  store.setSecret('meta.tokens', 'dummy_catalog_test_token_only'); original = meta.graph;
  originalContext = meta.managementContext;
  meta.managementContext = async fb => {
    assert.equal(fb,account);
    return {token:'test',account:{id:'act_'+account,currency:'USD',account_status:1}};
  };
  store.upsert('meta_spend_accounts', [{id:account, da_id:'local', name:'Conta nova', currency:'USD'}]);
  store.upsert('meta_spend_campaigns', [{id, account_id:account, name:campaign.name}]);
  store.upsert('rt_daily', [{date, campaign_id:'rt', offer_id:'offer', source_id:'meta', rt_campaign_id:id, clicks:10,cost:50}]);
  meta.graph = async (method, route, {params}) => {
    if (method === 'POST') {
      assert.equal(mode, 'edit'); assert.equal(route,id); campaign.daily_budget=String(params.daily_budget); return { success:true };
    }
    if (route === id) return {...campaign,account_id:mode==='wrong'?'22222':account};
    assert.equal(route,id+'/adsets');
    if (params.after) {
      if (mode==='partial') throw Error('segunda página indisponível');
      return {data:[{...adset,id:'33334',bid_amount:19000},{...adset,id:'33335',status:'PAUSED',bid_amount:30000}]};
    }
    return {data:[adset],paging:{next:'never-followed',cursors:{after:'next'}}};
  };
});
after(() => {meta.graph=original;meta.managementContext=originalContext;store.close();fs.rmSync(dir,{recursive:true,force:true});});
const breakdown = (filters={}) => metrics.breakdown({from:date,to:date,dim:'meta_campaign',filters});
const refresh = async () => {store.run("UPDATE snapshots SET updated_at='2000-01-01' WHERE key=?",key);await catalog.sync();};
test('campanha somente na Meta aparece em Ativas com CBO e faixa completa dos conjuntos ativos', async () => {
  assert.equal(breakdown().rows[0].meta.status,'UNKNOWN');
  await refresh();
  const r=breakdown({campaign_status:'ACTIVE'}).rows[0];
  assert.equal(r.account,'Conta nova'); assert.equal(r.meta.daily_budget,1000);
  assert.deepEqual([r.meta.bid_min,r.meta.bid_max,r.meta.bid_sets],[180,190,2]);
  assert.equal(r.spend,50); assert.equal(store.get('SELECT COUNT(*) n FROM da_campaigns').n,0);
});
test('editor e prévia de lote reconhecem campanha oficial; edição confirmada atualiza tabela e histórico', async () => {
  const d=await controls.inspect(id); assert.equal(d.campaign.daily_budget,1000); assert.equal(d.adsets.length,3);
  const bulk=await require('../server/meta-bulk').preview({campaign_id:id,amount:200}); assert.equal(bulk.rows.length,3);
  const p=await controls.preview({campaign_id:id,level:'campaign',id,kind:'budget',amount:1200});
  mode='edit'; const result=await controls.apply({preview_id:p.preview_id,confirm:true});
  assert.equal(result.ok,true); assert.equal(breakdown().rows[0].meta.daily_budget,1200);
  assert.equal(store.get('SELECT campaign_id FROM actions_log WHERE id=?',result.acao_id).campaign_id,id);
});
test('lista parcial não gera faixa, conta divergente e leitura vencida não entram no filtro', async () => {
  mode='partial'; await refresh();
  const r=breakdown().rows[0].meta; assert.equal(r.status,'ACTIVE'); assert.equal(r.bid_max,undefined);
  const p=store.snapshot(key).value; store.snapshot(key,{...p,checked_at:'2000-01-01'});
  assert.equal(breakdown({campaign_status:'ACTIVE'}).rows.length,0);
  mode='wrong'; await refresh(); assert.equal(breakdown().rows[0].meta.status,'UNKNOWN');
  assert.equal(breakdown().rows[0].meta.daily_budget,undefined);
});
