'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
let dir,server,store,health,app,base;
const token='test_meta_health_token_123456789012345';
let status=1,reason=0,checks=[],failCore=false,failChecks=false,wrongId=false,missingStatus=false;
const calls=[];
test.before(async()=>{
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'dtc-account-health-'));
  server=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://localhost'),id=u.pathname.split('/').pop(),fields=u.searchParams.get('fields');
    calls.push({method:req.method,url:u.toString(),auth:req.headers.authorization});
    const send=(r,code=200)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(r));};
    if(id==='act_2'||failCore||req.headers.authorization.includes('bad_token'))return send({error:{code:200,message:'Denied '+token}},403);
    if(fields.includes('failed_delivery_checks'))return failChecks?send({error:{code:100,message:'Unsupported diagnostics '+token}},400):send({id,failed_delivery_checks:checks});
    send({id:wrongId?'act_999':id,account_status:missingStatus?undefined:status,disable_reason:reason});
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  Object.assign(process.env,{DATA_DIR:dir,NO_SCHEDULER:'1',META_GRAPH:`http://127.0.0.1:${server.address().port}`,PORT:'0'});
  store=require('../server/db');health=require('../server/meta-account-health');
  store.setSecret('meta.tokens',token);
  for(const id of ['1','2'])store.run('INSERT INTO da_accounts(id,fb_id,name,listed,archived,status,payment_state) VALUES(?,?,?,1,0,?,?)','a'+id,'act_'+id,'Conta '+id,'ACTIVE','PRESENT');
  app=require('../server/index').server;await new Promise(r=>app.listen(0,'127.0.0.1',r));base=`http://127.0.0.1:${app.address().port}`;
});
test.after(async()=>{await new Promise(r=>app.close(r));await new Promise(r=>server.close(r));store.close();fs.rmSync(dir,{recursive:true,force:true});});
const one=()=>health.current().find(a=>a.account_id==='1');
test('distingue impedimento, carência, motivo de pagamento e código desconhecido sem inventar recusa bancária',()=>{
  assert.equal(health.classify({account_status:3,disable_reason:0}).payment,'unsettled');
  assert.equal(health.classify({account_status:3}).blocked,true);
  assert.equal(health.classify({account_status:2,disable_reason:3}).payment,'risk');
  for(const s of [8,9])assert.equal(health.classify({account_status:s}).blocked,false);
  const unknown=health.classify({account_status:2,disable_reason:22});assert.equal(unknown.payment,'unknown');assert.match(unknown.reason_label,/22/);
  assert.equal(health.classify({account_status:999}).blocked,null);
  assert.equal(health.classify({account_status:1,disable_reason:0,balance:2000,payment_state:'PRESENT'}).problem,false);
});
test('consulta somente GET, registra primeira leitura, acesso negado é desconhecido e não bloqueio',async()=>{
  const r=await health.sync();assert.equal(r.rows,1);assert.equal(r.partial,true);
  assert.equal(one().confirmed,true);assert.equal(one().status_label,'Ativa');
  assert.equal(health.info().active,1,'conta sem acesso não entra no total de ativas');
  const denied=health.current().find(a=>a.account_id==='2');assert.equal(denied.access,'denied');assert.equal(denied.blocked,null);assert.equal(denied.problem,false);
  assert.equal(health.history().length,1);assert.equal(health.history()[0].kind,'initial');
  assert.ok(calls.every(c=>c.method==='GET'&&c.auth==='Bearer '+token&&!c.url.includes(token)&&!c.url.includes('funding')));
  assert.ok(!JSON.stringify(health.current()).includes(token));
});
test('deduplica leituras iguais e guarda mudanças e recuperações; ocorrência nova gera outro alerta',async()=>{
  await health.sync();assert.equal(health.history().length,1);
  status=3;await health.sync();const first=health.alerts().find(x=>x.id.startsWith('meta_account_1_'));
  assert.equal(one().blocked,true);assert.equal(health.history().length,2);
  await health.sync();assert.equal(health.history().length,2);
  status=1;await health.sync();assert.equal(health.alerts().some(x=>x.id.startsWith('meta_account_1_')),false);
  status=3;await health.sync();const next=health.alerts().find(x=>x.id.startsWith('meta_account_1_'));assert.notEqual(first.id,next.id);
  assert.equal(health.history()[0].kind,'change');
});
test('falha não apaga último bloqueio nem inventa recuperação e não vaza token',async()=>{
  const previous=one();const n=health.history().length;failCore=true;
  await health.sync();const a=one();assert.equal(a.account_status,3);assert.equal(a.checked_at,previous.checked_at);assert.equal(a.confirmed,false);assert.equal(a.occurrence,previous.occurrence);
  assert.equal(health.history().length,n);assert.match(health.alerts().find(x=>x.id.startsWith('meta_account_1_')).title,/última situação/);
  assert.ok(!JSON.stringify(a).includes(token));failCore=false;
});
test('dados com mais de 15 minutos perdem confirmação atual sem apagar a evidência',async()=>{
  await health.sync();const a=one(),old=health.decorate(a,Date.parse(a.checked_at)+16*60000);
  assert.equal(old.stale,true);assert.equal(old.confirmed,false);assert.equal(old.blocked,true);
});
test('erro no diagnóstico opcional conserva estado e aviso anterior, sem guardar extra_info',async()=>{
  status=1;checks=[{check_name:'delivery_test',summary:'Aviso de entrega',description:'Descrição '+token,extra_info:{card:'DO_NOT_STORE'}}];
  await health.sync();const prior=one();assert.equal(prior.problem,true);
  assert.ok(!JSON.stringify(store.all('SELECT * FROM meta_account_health_history')).includes('DO_NOT_STORE'));
  assert.ok(!JSON.stringify(prior).includes(token));
  failChecks=true;await health.sync();assert.deepEqual(one().checks,prior.checks);assert.equal(one().checks_at,prior.checks_at);assert.equal(one().checks_stale,true);assert.equal(one().confirmed,true);assert.equal(one().problem,true);
  failChecks=false;checks=[];await health.sync();assert.equal(one().problem,false);assert.equal(one().checks_stale,false);
});
test('resposta malformada ou de outra conta não substitui status confirmado',async()=>{
  const old=one();wrongId=true;await health.sync();assert.equal(one().checked_at,old.checked_at);assert.equal(one().confirmed,false);
  wrongId=false;missingStatus=true;await health.sync();assert.equal(one().checked_at,old.checked_at);assert.equal(one().account_status,1);
  missingStatus=false;
});
test('testa outro token quando o primeiro não autoriza e não exige gerenciamento para leitura',async()=>{
  store.setSecret('meta.tokens','bad_token_12345678901234567890,'+token);await health.sync();assert.equal(one().confirmed,true);
  assert.ok(!calls.some(c=>c.url.includes('/permissions')));store.setSecret('meta.tokens',token);
});
test('API de contas entrega resumo, evidências e histórico sem trocar status/cadastro DirectAds',async()=>{
  status=3;await require('../server/sync').runJob('meta_accounts');
  const r=await fetch(base+'/api/accounts?from=2026-10-01&to=2026-10-30'),b=await r.json();assert.equal(r.status,200);
  assert.equal(b.health.confirmed,1);assert.equal(b.health.payment_attention,1);assert.equal(b.health.blocked,1);assert.equal(b.health.unavailable,1);
  assert.equal(b.health.active,0,'cadastro ACTIVE do DirectAds não substitui pagamento pendente na Meta');
  assert.equal(b.accounts.find(x=>x.id==='a1').status,'ACTIVE');assert.equal(b.accounts.find(x=>x.id==='a1').health.account_status,3);assert.ok(b.health_history.length);
  assert.ok(!JSON.stringify(b).includes(token));assert.ok(require('../server/metrics').alerts().some(x=>x.id.startsWith('meta_account_1_')));
  assert.equal(store.get('SELECT COUNT(*) n FROM guard_log').n,0);
});

test('uma linha por ID Meta no pagamento: preserva homônimas, saldo atual, gasto diário único e desempenho dos perfis anteriores',async t=>{
  const {addDays}=require('../server/util'), now=new Date().toISOString(), day=now.slice(0,10), yesterday=addDays(day,-1);
  const oldSource=store.getSetting('spend.source');
  const accounts=[
    ['fresh','act_800','Liz',1,now,28.53], ['copy','800','Liz',1,'2025-01-02',21.09],
    ['old','act_800','Nome anterior',0,'2025-01-01',90], ['other','act_801','Liz',1,now,15],
    ['noid-a','','Sem ID',1,now,10], ['noid-b','','Sem ID',1,now,20],
  ];
  t.after(()=>{
    store.setSetting('spend.source',oldSource);
    for(const [id] of accounts){store.run('DELETE FROM da_account_daily WHERE account_id=?',id);store.run('DELETE FROM da_campaigns WHERE account_id=?',id);store.run('DELETE FROM da_accounts WHERE id=?',id);}
    store.run("DELETE FROM rt_daily WHERE campaign_id='aliases-test'");
    store.run("DELETE FROM meta_spend_checks WHERE account_id='800'");
    store.run("DELETE FROM meta_account_health WHERE account_id='800'");
  });
  for(const [id,fb,name,listed,sync,balance] of accounts)
    store.upsert('da_accounts',[{id,fb_id:fb,name,listed,last_sync_at:sync,updated_at:now,timezone:'UTC',currency:'USD',balance}]);
  store.run("INSERT INTO meta_account_health(account_id,account_status,checked_at) VALUES('800',3,?)",now);
  for(const [id,local,revenue] of [['camp-f','fresh',30],['camp-o','old',70],['camp-h','other',9]]) {
    store.upsert('da_campaigns',[{id,account_id:local,status:'ACTIVE',daily_budget:10}]);
    store.upsert('rt_daily',[{date:day,campaign_id:'aliases-test',offer_id:'f',source_id:'s',rt_campaign_id:id,revenue}]);
  }
  for(const [id,date,spend,at] of [['fresh',day,0,now],['copy',day,52,'2025-01-01'],['old',yesterday,43.75,now]])
    store.upsert('da_account_daily',[{account_id:id,date,spend,updated_at:at}]);
  const read=async()=>{const r=await fetch(base+'/api/accounts?from='+day+'&to='+day+'&currency=USD');assert.equal(r.status,200);return r.json();};
  store.setSetting('spend.source','directads');
  const b=await read(), liz=b.accounts.filter(x=>x.health?.account_id==='800');
  assert.equal(liz.length,1); assert.equal(liz[0].id,'fresh'); assert.equal(liz[0].health.payment,'unsettled');
  assert.equal(liz[0].balance,28.53);assert.equal(liz[0].spend_today,0);assert.equal(liz[0].spend_yesterday,43.75);
  assert.equal(liz[0].campaigns_total,2);assert.equal(liz[0].perf.revenue,100);
  assert.equal(b.accounts.find(x=>x.id==='other').perf.revenue,9);
  assert.equal(b.accounts.filter(x=>x.name==='Sem ID').length,2);
  store.setSetting('spend.source','meta');
  store.upsert('meta_spend_checks',[{account_id:'800',date:day,daily_spend:12.5,hourly_spend:12.5,fetched_at:now,closed:0}]);
  const official=await read();
  assert.equal(official.accounts.reduce((n,a)=>n+a.spend_today_usd,0),12.5);
  assert.equal(official.accounts.find(a=>a.id==='fresh').spend_yesterday,43.75);
  for (const status of [1,2]) {
    store.run("UPDATE meta_account_health SET account_status=? WHERE account_id='800'",status);
    const changed=await read(), rows=changed.accounts.filter(a=>String(a.fb_id).replace(/^act_/,'')==='800');
    assert.equal(rows.length,1,'contas ativas e desabilitadas também aparecem uma única vez');
    assert.equal(rows[0].health.account_status,status);
    assert.equal(changed.accounts.reduce((n,a)=>n+a.spend_today_usd,0),12.5);
  }
  assert.equal(store.get("SELECT COUNT(*) n FROM da_accounts WHERE fb_id IN ('act_800','800')").n,3);
});
test('consulta analítica exclui mensagens brutas e diagnóstico; tabela guarda códigos auditáveis',()=>{
  const policy=require('../server/sql-policy');
  const sqlite=new (require('node:sqlite').DatabaseSync)(path.join(dir,'controle.db'),{readOnly:true});
  for(const table of ['meta_account_health','meta_account_health_history']){
    const cols=policy.columns(sqlite,table).map(c=>c.name);assert.ok(cols.includes('account_status'));assert.ok(cols.includes('disable_reason'));assert.ok(!cols.includes('checks'));assert.ok(!cols.includes('error'));
  }
  sqlite.close();
});

test('total de ativas deduplica contas Meta e exclui leituras antigas, falhas e outros status',()=>{
  const original=store.get('SELECT * FROM meta_account_health WHERE account_id=?','1');
  const now=new Date().toISOString();
  try {
    store.run("INSERT INTO da_accounts(id,fb_id,name,listed,archived,status) VALUES('a1-copy','1','Mesma conta, outro cadastro',1,0,'ACTIVE')");
    store.run('UPDATE meta_account_health SET account_status=1,error=NULL,checked_at=? WHERE account_id=?',now,'1');
    assert.equal(health.info().active,1);assert.equal(health.info().accounts,2);
    store.run('UPDATE meta_account_health SET checked_at=? WHERE account_id=?',new Date(Date.now()-16*60000).toISOString(),'1');
    assert.equal(health.info().active,0,'status Ativa antigo precisa ser reconfirmado');
    store.run('UPDATE meta_account_health SET checked_at=?,error=? WHERE account_id=?',now,'Falha de leitura','1');
    assert.equal(health.info().active,0,'último status Ativa preservado após falha não é confirmação atual');
    store.run('UPDATE meta_account_health SET error=NULL WHERE account_id=?','1');
    for(const code of [2,3,7,8,9,100,101,999]) {
      store.run('UPDATE meta_account_health SET account_status=? WHERE account_id=?',code,'1');
      assert.equal(health.info().active,0,`status ${code} não é Ativa`);
    }
  } finally {
    store.run("DELETE FROM da_accounts WHERE id='a1-copy'");
    store.upsert('meta_account_health',[original]);
  }
});
