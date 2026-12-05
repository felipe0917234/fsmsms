'use strict';
// Consulta somente GET para campanhas cujo cadastro no DirectAds ficou órfão/antigo.
// Não altera anúncios nem apaga metadados, gasto ou histórico.
const store=require('./db');
const meta=require('./integrations/meta');
const KEY='campaign_status.direct';
const TTL=15*60000;
const DA_TTL=6.5*3600000;
const age=(at,now)=>now-Date.parse(at||'');
const fresh=(at,now,ttl)=>Number.isFinite(age(at,now)) && age(at,now)>=-60000 && age(at,now)<=ttl;
const known=new Set(['ACTIVE','PAUSED','ARCHIVED','DELETED','WITH_ISSUES','IN_PROCESS']);
const saved=()=>store.snapshot(KEY)?.value||{};
function orphan(c,now) {
  return (c.account_listed!==undefined && c.account_listed!==1) || c.account_archived===1 || !c.account_id ||
    (!!c.updated_at && !fresh(c.updated_at,now,DA_TTL));
}
function decorate(c,proof,now=Date.now()) {
  const pending=orphan(c,now);
  const match=proof?.id===c.id && proof.account_id===meta.accountId(c.fb_account_id);
  if(match && !proof.error && fresh(proof.checked_at,now,TTL) && known.has(proof.status))
    return {...c,status:proof.status,status_source:'meta',status_checked_at:proof.checked_at,status_reason:'Consultado diretamente na Meta.'};
  if(pending || (match && proof.error && (!proof.attempted_at || !c.updated_at || Date.parse(proof.attempted_at)>=Date.parse(c.updated_at))))
    return {...c,status:'UNKNOWN',status_source:'unconfirmed',status_checked_at:proof?.checked_at||c.updated_at||null,
      status_reason:pending?'O cadastro do DirectAds deixou de ser atualizado. Status atual sem confirmação.':'A Meta não confirmou o status atual. Não significa que a campanha foi excluída.'};
  return {...c,status_source:'directads',status_checked_at:c.updated_at||null,status_reason:'Último status informado pelo DirectAds.'};
}
async function read(c) {
  let failure;
  for(const token of meta.tokens()){
    try{
      const r=await meta.graph('GET',c.id,{token,params:{fields:'id,account_id,status,effective_status'}});
      if(r.id!==c.id || meta.accountId(r.account_id)!==meta.accountId(c.fb_account_id) || !known.has(r.status))
        throw Error('Meta: identidade ou status da campanha não confirmado.');
      return {id:c.id,account_id:meta.accountId(r.account_id),status:r.status,effective_status:r.effective_status||null,checked_at:new Date().toISOString()};
    }catch(e){failure=e;}
  }
  throw failure||Error('Meta: nenhum token disponível.');
}
let running;
async function sync() {
  if(running)return running;
  if(!meta.configured())return {skipped:true,rows:0};
  running=(async()=>{
    const now=Date.now(),proofs=saved();
    const rows=store.all(`SELECT c.*,a.fb_id fb_account_id,a.listed account_listed,a.archived account_archived
      FROM da_campaigns c LEFT JOIN da_accounts a ON a.id=c.account_id`);
    // Volumes sem gasto também precisam da consulta; zero de gasto não prova pausa.
    const candidates=rows.filter(c=>/^\d+$/.test(c.id) && /^\d+$/.test(meta.accountId(c.fb_account_id)) && orphan(c,now))
      .sort((a,b)=>Number(b.status==='ACTIVE')-Number(a.status==='ACTIVE') ||
        (Date.parse(proofs[a.id]?.attempted_at)||0)-(Date.parse(proofs[b.id]?.attempted_at)||0)).slice(0,30);
    let count=0;
    for(const c of candidates){
      const attempted_at=new Date().toISOString();
      try{proofs[c.id]={...await read(c),attempted_at};count++;}
      catch(e){proofs[c.id]={...proofs[c.id],id:c.id,account_id:meta.accountId(c.fb_account_id),attempted_at,
        error:meta.safeError(e.message).replace(/https?:\/\/\S+/g,'[Meta]').slice(0,400),error_code:e.code||null};}
    }
    if(candidates.length)store.snapshot(KEY,proofs);
    return {rows:count,checked:candidates.length,partial:count<candidates.length};
  })();
  try{return await running;}finally{running=null;}
}
module.exports={decorate,saved,sync,orphan};
