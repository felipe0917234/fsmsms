'use strict';
const {test,before,after}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
let db,status,server,dir;let mode='ARCHIVED';const calls=[];const token='fake_campaign_status_token_123456789';
const id='123456789',fb='998877',now=()=>new Date().toISOString();
before(async()=>{
 dir=fs.mkdtempSync(path.join(os.tmpdir(),'dtc-status-'));
 server=http.createServer((req,res)=>{calls.push(req.method);const u=new URL(req.url,'http://localhost');
  assert.equal(req.headers.authorization,'Bearer '+token);assert.equal(u.searchParams.has('access_token'),false);
  res.setHeader('Content-Type','application/json');
  if(mode==='denied'){res.statusCode=403;res.end(JSON.stringify({error:{code:10,message:'Denied '+token}}));return;}
  res.end(JSON.stringify({id,account_id:mode==='wrong'?'222':fb,status:mode,effective_status:mode}));
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 Object.assign(process.env,{DATA_DIR:dir,NO_SCHEDULER:'1',META_GRAPH:'http://127.0.0.1:'+server.address().port});
 db=require('../server/db');status=require('../server/campaign-status');db.setSecret('meta.tokens',token);
 db.run("INSERT INTO da_accounts(id,fb_id,name,listed) VALUES('old',?,'Conta',0)",'act_'+fb);
 db.run("INSERT INTO da_accounts(id,fb_id,name,listed) VALUES('new',?,'Conta',1)",'act_'+fb);
 db.run("INSERT INTO da_campaigns(id,account_id,name,status,updated_at) VALUES(?,'old','Antiga','ACTIVE',?)",id,now());
});
after(async()=>{await new Promise(r=>server.close(r));db.close();fs.rmSync(dir,{recursive:true,force:true});});
const row=()=>({id,account_id:'old',fb_account_id:'act_'+fb,account_listed:0,status:'ACTIVE',updated_at:now()});
test('cadastro órfão não comprova ativa; recriar a mesma conta não renova a campanha antiga',()=>{
 assert.equal(status.decorate(row()).status,'UNKNOWN');
 assert.equal(status.decorate({...row(),account_id:'new',account_listed:1}).status,'ACTIVE');
 assert.equal(status.decorate({...row(),account_listed:1,updated_at:'2020-01-01T00:00:00Z'}).status,'UNKNOWN');
});
test('Meta confirma arquivada mesmo se cache continua ativo; consulta só GET',async()=>{
 await status.sync();const p=status.saved()[id];assert.equal(p.status,'ARCHIVED');
 assert.equal(status.decorate(row(),p).status,'ARCHIVED');assert.deepEqual(calls,['GET']);
 assert.equal(db.get('SELECT status FROM da_campaigns WHERE id=?',id).status,'ACTIVE','histórico do fornecedor preservado');
 assert.equal(db.get('SELECT COUNT(*) n FROM actions_log').n,0);
});
test('erro de permissão e expiração não são prova de exclusão, falha não vaza token',async()=>{
 const p=status.saved()[id];assert.equal(status.decorate(row(),p,Date.parse(p.checked_at)+16*60000).status,'UNKNOWN');
 mode='denied';await status.sync();const denied=status.saved()[id];
 assert.equal(denied.status,'ARCHIVED');assert.equal(status.decorate(row(),denied).status,'UNKNOWN');
 assert.ok(!JSON.stringify(denied).includes(token));
});
test('resposta de outra conta é descartada; recuperação de acesso restaura status correto',async()=>{
 mode='wrong';await status.sync();assert.equal(status.decorate(row(),status.saved()[id]).status,'UNKNOWN');
 mode='PAUSED';await status.sync();assert.equal(status.decorate(row(),status.saved()[id]).status,'PAUSED');
 mode='ACTIVE';await status.sync();assert.equal(status.decorate(row(),status.saved()[id]).status,'ACTIVE');
});
test('filtro de ativas usa a confirmação sem alterar valores da campanha',async()=>{
 db.run("INSERT INTO rt_entities(kind,id,title,extra) VALUES('source','meta','Meta','{\"alias\":\"facebook\"}')");
 db.run("INSERT INTO rt_daily(date,campaign_id,offer_id,source_id,rt_campaign_id,clicks,cost) VALUES('2026-11-05','rt','offer','meta',?,50,90)",id);
 const metrics=require('../server/metrics'),range={from:'2026-11-05',to:'2026-11-05',dim:'meta_campaign'};
 const active=metrics.breakdown({...range,filters:{campaign_status:'ACTIVE'}});
 assert.equal(active.rows.length,1);mode='ARCHIVED';await status.sync();
 const all=metrics.breakdown(range),filtered=metrics.breakdown({...range,filters:{campaign_status:'ACTIVE'}});
 assert.equal(all.rows[0].meta.status,'ARCHIVED');assert.equal(filtered.rows.length,0);
 assert.equal(all.total.spend,active.total.spend);assert.equal(all.total.clicks,active.total.clicks);
});
