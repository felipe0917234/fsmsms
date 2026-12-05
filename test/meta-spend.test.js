'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const http = require('node:http');
const token = 'fake-meta-spend-token-xxxxxxxxxxxxxxxx';
const LA = 'America/Los_Angeles', NY = 'America/New_York', NOW = Date.parse('2026-10-30T19:00:00Z');
let store, source, metrics, spend, server, dir; let mode = '', calls = [];
const near = (a,b) => assert.ok(Math.abs(a-b)<0.0001, `${a} != ${b}`);
const row = (account,id,date,hour,spend) => ({ account_id:account,campaign_id:id,campaign_name:'Campaign '+id,date_start:date,date_stop:date,spend:String(spend),hourly_stats_aggregated_by_advertiser_time_zone:`${hour}:00:00 - ${hour}:59:59` });
const facts = [row('1','101','2026-10-29','10',80),row('1','101','2026-10-30','01',100),row('1','102','2026-10-30','02',20),
  row('2','201','2026-10-29','02',5),row('2','201','2026-10-29','10',30),row('2','201','2026-10-30','01',10),row('2','201','2026-10-30','04',40)];
test.before(async () => {
  server=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://localhost'); calls.push({method:req.method,path:u.pathname,query:u.search,auth:req.headers.authorization});
    const send=(body,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body));};
    const id=u.pathname.split('/')[2]?.replace('act_','');
    if(id==='3') return send({error:{message:'No access',code:200}},403);
    // Conta 4: criada em 30/10. Como na Meta de verdade, o relatório POR HORA vem vazio se o período começa antes disso.
    if(!u.pathname.endsWith('/insights')) return send({id:'act_'+id,name:'Account '+id,currency:mode==='currency'?'EUR':'USD',timezone_name:id==='2'?NY:LA,...(id==='4'&&mode!=='noborn'?{created_time:'2026-10-30T05:00:00-0700'}:{})});
    const after=u.searchParams.get('after');
    if(mode==='page-failure' && after) return send({error:{message:'failed '+token,code:2}},500);
    const range=JSON.parse(u.searchParams.get('time_range')); let data=facts.filter(r=>r.account_id===id && r.date_start>=range.since && r.date_start<=range.until);
    if(mode==='empty') data=[];
    const hourly=!!u.searchParams.get('breakdowns');
    if(id==='4' && hourly && (mode==='blind' || range.since<'2026-10-30')) data=[];
    if(mode==='lower') data=data.map(r=>({...r,spend:String(Number(r.spend)/2)}));
    // Buracos do relatório por hora: o relatório por hora da conta 1 some no dia aberto e perde US$ 20 no fim do dia fechado.
    if(mode==='holes' && id==='1' && hourly) data=data.filter(r=>r.date_start!=='2026-10-30');
    else if(mode==='holes' && id==='1') data=data.map(r=>r.date_start==='2026-10-29'&&r.campaign_id==='101'?{...r,spend:String(Number(r.spend)+20)}:r);
    if(u.searchParams.get('level')==='account') {
      const sums=new Map(); for(const r of data)sums.set(r.date_start,(sums.get(r.date_start)||0)+Number(r.spend));
      data=[...sums].map(([date,n])=>({account_id:id,date_start:date,date_stop:date,spend:String(n+(mode==='mismatch'?100:0))}));
    } else if(!hourly) {
      // Total oficial de cada campanha em cada dia, como a Meta devolve sem a quebra por hora.
      const sums=new Map(); for(const r of data){const k=r.date_start+'|'+r.campaign_id;sums.set(k,{account_id:id,campaign_id:r.campaign_id,campaign_name:r.campaign_name,date_start:r.date_start,date_stop:r.date_start,spend:String(Number((sums.get(k)||{}).spend||0)+Number(r.spend))});}
      data=[...sums.values()];
    }
    if(mode==='malformed' && data.length) data[0]={...data[0],spend:'invalid'};
    const offset=Number(after)||0, slice=data.slice(offset,offset+2);
    if(mode==='duplicate' && after && slice.length) slice[0]=data[0];
    send({data:slice,...(offset+2<data.length?{paging:{next:'https://evil.invalid/?access_token=must-not-follow',cursors:{after:String(offset+2)}}}:{})});
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'dtc-meta-spend-'));
  Object.assign(process.env,{DATA_DIR:dir,NO_SCHEDULER:'1',META_GRAPH:`http://127.0.0.1:${server.address().port}`});
  store=require('../server/db');source=require('../server/integrations/meta-spend');metrics=require('../server/metrics');spend=require('../server/spend');
  store.setSecret('meta.tokens',token);store.setSetting('spend.source','meta');store.setSetting('redtrack.hourly_from','2026-10-01');
  for(const id of ['1','2','3'])store.run('INSERT INTO da_accounts(id,fb_id,name,timezone,currency,listed) VALUES(?,?,?,?,?,1)','a'+id,'act_'+id,'Account '+id,id==='2'?NY:LA,'USD');
  for(const [id,account] of [['101','a1'],['103','a1'],['201','a2'],['301','a3']])store.run('INSERT INTO da_campaigns(id,account_id,name) VALUES(?,?,?)',id,account,'Campaign '+id);
  for(const [id,alias] of [['m','facebook'],['nb','newsbreak']])store.run('INSERT INTO rt_entities(kind,id,title,extra) VALUES(?,?,?,?)','source',id,alias,JSON.stringify({alias}));
  for(const [offer,src,id,cost] of [['old','m','101',900],['new','m','101',100],['zero','m','103',20],['ny','m','201',75],['nb','nb','101',7],['fallback','m','301',15]]) {
    store.run('INSERT INTO rt_daily(date,campaign_id,offer_id,source_id,rt_campaign_id,cost,clicks,purchases,revenue) VALUES(?,?,?,?,?,?,10,1,110)','2026-10-30','rt'+offer,offer,src,id,cost);
    const old=store.get('SELECT cost FROM rt_hourly WHERE date=? AND hour=1 AND source_id=? AND rt_campaign_id=?','2026-10-30',src,id);
    store.run('INSERT OR REPLACE INTO rt_hourly(date,hour,source_id,rt_campaign_id,cost,clicks) VALUES(?,1,?,?,?,10)','2026-10-30',src,id,(old?.cost||0)+cost);
  }
});
test.after(async()=>{store.close();await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});});
const load=async t=>{t.mock.timers.enable({apis:['Date'],now:NOW});return source.sync({from:'2026-10-29',to:'2026-10-30'});};
test('paginação completa, dia da conta convertido para o painel, conta negada sinalizada',async t=>{
  const r=await load(t);assert.equal(r.ok,2);assert.equal(r.partial,true);assert.equal(r.accounts,3);
  const sums=store.all('SELECT date,account_id,SUM(spend) n FROM meta_spend_hourly GROUP BY date,account_id');
  near(sums.find(x=>x.date==='2026-10-29'&&x.account_id==='2').n,40);
  near(sums.find(x=>x.date==='2026-10-30'&&x.account_id==='2').n,40);
  assert.equal(store.get('SELECT COUNT(*) n FROM meta_spend_days WHERE account_id=?','3').n,0);
  assert.ok(calls.some(c=>c.query.includes('after=')));assert.ok(calls.every(c=>c.method==='GET'&&c.auth==='Bearer '+token&&!c.query.includes(token)));
});
test('mesma campanha em duas ofertas não duplica gasto; zero oficial vence custo RT; campanha sem tracking entra; NewsBreak preservado',t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const b=metrics.breakdown({from:'2026-10-30',to:'2026-10-30',dim:'meta_campaign'});
  assert.equal(b.spend_source,'meta');
  near(b.total.spend,100+20+40+7+15);assert.equal(b.total.purchases,6);near(b.total.revenue,660);
  near(b.rows.find(r=>r.rt_campaign_id==='101'&&r.platform==='meta').spend,100);
  near(b.rows.find(r=>r.rt_campaign_id==='103').spend,0);
  near(b.rows.find(r=>r.rt_campaign_id==='102').spend,20);
  near(metrics.overview({from:'2026-10-30',to:'2026-10-30'}).totals.spend,b.total.spend);
  const l=metrics.live();near(l.spend,b.total.spend);near(l.spend_meta,160);near(l.spend_meta_fallback,15);near(l.estimated_missing,0);near(l.hours.reduce((s,h)=>s+h.spend,0),b.total.spend);
  near(metrics.intraday({date:'2026-10-30'}).totals.spend,b.total.spend);
});
test('ressincronização idempotente e correção para valor menor substitui custo antigo',async t=>{
  const before=store.get('SELECT COUNT(*) n,SUM(spend) nsum FROM meta_spend_hourly');await load(t);assert.deepEqual(store.get('SELECT COUNT(*) n,SUM(spend) nsum FROM meta_spend_hourly'),before);
  mode='lower';await source.sync({from:'2026-10-29',to:'2026-10-30'});near(metrics.live().spend_meta,80);mode='';
});
test('falha na segunda página preserva todos os últimos valores e não expõe token',async t=>{
  const before=store.all('SELECT * FROM meta_spend_hourly');mode='page-failure';const r=await load(t);assert.equal(r.partial,true);assert.ok(!JSON.stringify(r).includes(token));assert.deepEqual(store.all('SELECT * FROM meta_spend_hourly'),before);mode='';
});
test('diferença entre o total da conta e as campanhas não bloqueia a leitura oficial: grava e avisa',async t=>{
  store.run("UPDATE meta_spend_days SET fetched_at='2026-10-01T00:00:00Z'");
  mode='mismatch';const r=await load(t);mode='';
  assert.equal(r.ok,2);assert.match(r.message,/Avisos \(não impedem a leitura oficial\)/);assert.match(r.message,/Account 1: em 29\/10 o total da conta na Meta \(US\$ 180\.00\) difere da soma das campanhas \(US\$ 80\.00\)/);
  assert.doesNotMatch(r.message,/Última leitura preservada|divergem/);
  assert.equal(store.get("SELECT COUNT(*) n FROM meta_spend_days WHERE fetched_at='2026-10-01T00:00:00Z'").n,0,'todos os dias foram regravados com a leitura nova');
  near(metrics.live().spend_meta,160); // os valores cheios substituíram a leitura anterior (que estava pela metade)
  near(store.get("SELECT daily_spend FROM meta_spend_checks WHERE account_id='1' AND date='2026-10-29'").daily_spend,180);
});
test('linha repetida ou gasto inválido nunca soma duplicidade nem vira zero',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});const before=store.all('SELECT * FROM meta_spend_hourly');
  for(const fail of ['duplicate','malformed']) {mode=fail;const r=await source.sync({from:'2026-10-29',to:'2026-10-30'});assert.equal(r.partial,true);}
  assert.deepEqual(store.all('SELECT * FROM meta_spend_hourly'),before);mode='';
});
test('resposta completa vazia limpa custo antigo, sem apagar tracking',async t=>{
  mode='empty';await load(t);near(metrics.live().spend_meta,0);assert.equal(metrics.live().purchases,6);mode='';
});
test('moeda incompatível não contamina USD, e leitura antiga fica sinalizada',async t=>{
  mode='currency';const r=await load(t);assert.equal(r.ok,0);assert.match(r.message,/moeda/);mode='';
  store.run("UPDATE meta_spend_days SET fetched_at='2026-10-30T10:00:00Z'");assert.ok(spend.info().accounts.filter(a=>a.complete).every(a=>a.stale));
});
test('período inválido/futuro é recusado antes de consultas externas',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});const n=calls.length;
  for(const range of [{from:'2026-10-31',to:'2026-10-31'},{from:'2026-01-01',to:'2026-10-30'},{from:'2026-10-30',to:'2026-10-01'}]) await assert.rejects(source.sync(range));
  assert.equal(calls.length,n);
});
test('gatilhos não agem com cobertura oficial incompleta nas contas ativas',async t=>{
  await load(t);store.run("UPDATE da_campaigns SET status='ACTIVE' WHERE id='101'");
  const evaluation=require('../server/guard').evaluate(NOW);
  assert.ok(evaluation.notes.some(n=>n.includes('Gastos oficiais Meta incompletos')));
  assert.equal(evaluation.findings.length,0);
});
test('conta histórica sem acesso não torna a rodada parcial, mas o gasto do período fora da leitura oficial continua sinalizado',async t=>{
  const scope=require('../server/account-scope'),day='2026-10-30';
  const first=await load(t);assert.equal(first.partial,true);assert.match(first.message,/Account 3/);
  let cov=metrics.spendCoverage(day,day).coverage;
  assert.deepEqual(cov.operation.issues.map(i=>i.name),['Account 3']);near(cov.gaps.accounts.find(g=>g.id==='3').spend,15);
  const total=metrics.overview({from:day,to:day}).totals.spend;
  scope.set('meta:3','historical',{origin:'teste'});
  const r=await source.sync({from:'2026-10-29',to:day});
  assert.equal(r.partial,false);assert.equal(r.accounts,3);assert.deepEqual(r.operation,{ok:2,accounts:2});assert.deepEqual(r.historical,{ok:0,accounts:1});
  assert.doesNotMatch(r.message,/Account 3/);assert.match(r.message,/Históricas: 0\/1/);
  assert.ok(store.snapshot('meta_spend.last_sync').value.errors.some(e=>e.includes('Account 3')),'diagnóstico completo preservado');
  cov=metrics.spendCoverage(day,day).coverage;
  assert.equal(cov.operation.issues.length,0);assert.deepEqual([cov.historical.accounts,cov.historical.unread],[1,1]);
  const gap=cov.gaps.accounts.find(g=>g.id==='3');assert.equal(gap.scope,'historical');near(gap.spend,15);near(cov.gaps.spend,15);
  assert.equal(cov.attention,true,'período com gasto fora da leitura oficial não parece completo');
  near(metrics.overview({from:day,to:day}).totals.spend,total);near(metrics.live().spend_meta_fallback,15);
  assert.equal(metrics.live().spend_info.coverage.attention,true);
  store.run("UPDATE rt_daily SET cost=0 WHERE rt_campaign_id='301'");
  cov=metrics.spendCoverage(day,day).coverage;
  assert.equal(cov.gaps.accounts.length,0);assert.equal(cov.attention,false,'histórica sem leitura e sem gasto no período não gera aviso');
  store.run("UPDATE rt_daily SET cost=15 WHERE rt_campaign_id='301'");
  scope.set('meta:3','operation',{origin:'teste'});
  assert.equal((await source.sync({from:'2026-10-29',to:day})).partial,true,'de volta à operação, a falta de acesso volta a ser aviso');
});
test('conta criada dentro da janela: o relatório por hora vazio da Meta não vira gasto zero',async t=>{
  // Cenário: conta criada no dia, com gasto no total da conta e campanha com US$ 0 no painel.
  const day='2026-10-30';
  facts.push(row('4','401',day,'06',50),row('4','401',day,'07',12.5));
  store.run('INSERT INTO da_accounts(id,fb_id,name,timezone,currency,listed) VALUES(?,?,?,?,?,1)','a4','act_4','Account 4',LA,'USD');
  store.run('INSERT INTO da_campaigns(id,account_id,name) VALUES(?,?,?)','401','a4','Campaign 401');
  const hourlyCalls=()=>calls.filter(c=>c.path.includes('act_4/insights')&&c.query.includes('breakdowns')).map(c=>JSON.parse(new URLSearchParams(c.query).get('time_range')));
  const spendOf=()=>metrics.breakdown({from:day,to:day,dim:'meta_campaign'}).rows.find(r=>r.rt_campaign_id==='401');
  // 1) Com a data de criação informada, a consulta por hora já começa no dia em que a conta nasceu.
  calls=[];await load(t);
  assert.deepEqual(hourlyCalls(),[{since:day,until:day}]);
  near(store.get('SELECT SUM(spend) n FROM meta_spend_hourly WHERE account_id=?','4').n,62.5);near(spendOf().spend,62.5);
  assert.equal(store.get('SELECT COUNT(*) n FROM meta_spend_days WHERE account_id=?','4').n,2,'o dia anterior à criação é zero oficial de verdade');
  near(store.get('SELECT hourly_spend FROM meta_spend_checks WHERE account_id=? AND date=?','4',day).hourly_spend,62.5);
  // 2) Sem a data de criação, a rede de segurança percebe total com gasto e horas vazias e pergunta o dia sozinho.
  mode='noborn';calls=[];store.run("DELETE FROM meta_spend_hourly WHERE account_id='4'");
  const again=()=>source.sync({from:'2026-10-29',to:day});
  const second=await again();
  assert.deepEqual(hourlyCalls(),[{since:'2026-10-29',until:day},{since:day,until:day}]);
  near(spendOf().spend,62.5);assert.doesNotMatch(second.message,/Account 4/);
  // 3) Se nem a segunda pergunta traz as horas, vale o total oficial da campanha no dia, repartido pelas horas já
  //    passadas: nem zero, nem fonte alternativa. A rodada só avisa.
  mode='blind';store.run('INSERT INTO rt_daily(date,campaign_id,offer_id,source_id,rt_campaign_id,cost,clicks,purchases,revenue) VALUES(?,?,?,?,?,?,10,0,0)',day,'rt401','o401','m','401',33);
  const third=await again();mode='';
  assert.match(third.message,/Account 4: relatório por hora da Meta incompleto em 30\/10 \(US\$ 0\.00 de US\$ 62\.50\)/);
  assert.ok(!store.snapshot('meta_spend.last_sync').value.errors.some(e=>e.includes('Account 4')),'aviso não é erro: a conta teve leitura oficial');
  assert.equal(store.get('SELECT COUNT(*) n FROM meta_spend_days WHERE account_id=?','4').n,2);
  assert.equal(store.get('SELECT COUNT(*) n FROM meta_spend_hourly WHERE account_id=? AND date=?','4',day).n,13,'00h até a hora atual da conta (12h)');
  near(store.get('SELECT SUM(spend) n FROM meta_spend_hourly WHERE account_id=? AND date=?','4',day).n,62.5);
  near(spendOf().spend,62.5); // o total oficial, não os US$ 33 do RedTrack
  near(store.get('SELECT hourly_spend FROM meta_spend_checks WHERE account_id=? AND date=?','4',day).hourly_spend,0);
  // 4) Quando a Meta volta a devolver as horas, o dia volta a usar as horas reais.
  const fourth=await again();
  assert.doesNotMatch(fourth.message,/Account 4/);near(spendOf().spend,62.5);
  assert.equal(store.get('SELECT COUNT(*) n FROM meta_spend_hourly WHERE account_id=? AND date=?','4',day).n,2);
  assert.equal(store.get('SELECT COUNT(*) n FROM meta_spend_days WHERE account_id=?','4').n,2);
});
test('relatório por hora com buracos: vale o total oficial por campanha, sem cair para a fonte alternativa',async t=>{
  // Cenário: contas sem nenhuma hora no dia e com as últimas horas da véspera faltando.
  const day='2026-10-30',sumDay=(d,id)=>store.get('SELECT SUM(spend) n,COUNT(*) c FROM meta_spend_hourly WHERE account_id=? AND date=? AND campaign_id=?','1',d,id);
  mode='holes';const r=await load(t);mode='';
  assert.match(r.message,/Account 1: relatório por hora da Meta incompleto em 30\/10 \(US\$ 0\.00 de US\$ 120\.00\)/);
  assert.match(r.message,/Account 1: relatório por hora da Meta incompleto em 29\/10 \(US\$ 80\.00 de US\$ 100\.00\)/);
  assert.ok(!store.snapshot('meta_spend.last_sync').value.errors.some(e=>e.includes('Account 1')));
  // Dia aberto sem nenhuma hora: total oficial de cada campanha repartido de 00h até a hora atual da conta.
  near(sumDay(day,'101').n,100);assert.equal(sumDay(day,'101').c,13);near(sumDay(day,'102').n,20);
  // Dia fechado em que as horas pararam às 10h: a hora lida fica como veio e a falta vai para as horas seguintes.
  near(store.get("SELECT spend FROM meta_spend_hourly WHERE account_id='1' AND date='2026-10-29' AND hour=10 AND campaign_id='101'").spend,80);
  near(sumDay('2026-10-29','101').n,100);assert.equal(sumDay('2026-10-29','101').c,14);
  assert.equal(store.get("SELECT COUNT(*) n FROM meta_spend_days WHERE account_id='1'").n,2,'os dois dias têm cobertura oficial');
  near(metrics.breakdown({from:day,to:day,dim:'meta_campaign'}).rows.find(x=>x.rt_campaign_id==='101'&&x.platform==='meta').spend,100);
  near(store.get("SELECT hourly_spend FROM meta_spend_checks WHERE account_id='1' AND date=?",day).hourly_spend,0);
  near(store.get("SELECT daily_spend FROM meta_spend_checks WHERE account_id='1' AND date=?",day).daily_spend,120);
  await source.sync({from:'2026-10-29',to:day});assert.equal(sumDay(day,'101').c,1,'com as horas de volta, grava as horas reais');
});
test('acerto das horas com o total oficial da campanha',()=>{
  const m=(o)=>new Map(Object.entries(o).map(([h,n])=>[Number(h),n])),sum=(x)=>[...x.values()].reduce((s,n)=>s+n,0);
  const same=m({1:10,2:5});assert.equal(source.reconcile(same,15,23,false),same,'centavos de arredondamento não mexem em nada');
  assert.equal(source.reconcile(same,15.004,23,false),same);
  let x=source.reconcile(m({1:10,2:5}),12,23,false);near(sum(x),12);near(x.get(1),8); // dia fechado: sobra é ajustada na proporção
  const open=m({1:10,2:5});assert.equal(source.reconcile(open,12,5,true),open,'dia aberto: a leitura por hora é a mais nova e fica');
  x=source.reconcile(m({1:10,2:5}),21,5,true);near(sum(x),21);near(x.get(1),10);near(x.get(3),2);near(x.get(5),2);assert.equal(x.has(0),false); // falta vai para depois da última hora lida
  x=source.reconcile(m({22:10,23:5}),18,23,false);near(sum(x),18);near(x.get(22),12); // sem hora livre: proporção
  x=source.reconcile(new Map(),24,23,false);assert.equal(x.size,24);near(x.get(7),1); // dia fechado sem hora nenhuma
  x=source.reconcile(m({3:0}),6,3,true);near(sum(x),6);near(x.get(3),6);
});
