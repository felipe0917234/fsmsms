import { api } from '../api.js';
import { h, badge, card, dataTable, toast } from '../ui.js';
import { money, dateTime, dateBr, int } from '../format.js';

let account = '', period = 'recent', pages = [], previousRange = '';
export function selectBillingAccount(id) { account = id; pages = []; }
const labels = {
  charge:['Cobrança','good'], failed:['Falha','bad'], declined:['Recusada','bad'],
  refund:['Reembolso',''], chargeback:['Contestação','warn'], reversal:['Contestação revertida',''],
};
function metaHref(id, reference) {
  const url = new URL('https://business.facebook.com/latest/billing_hub/payment_activity/' + (reference ? 'transaction_details/' : ''));
  url.searchParams.set('asset_id',id); url.searchParams.set('payment_account_id',id);
  if (reference) url.searchParams.set('transaction_id',reference);
  return url.href;
}
export async function renderBilling(root,{rangeParams,refresh,softRefresh}) {
  const global = rangeParams();
  const range = period === 'panel' ? {from:global.from,to:global.to} : {};
  const rangeKey = JSON.stringify(range);
  if (rangeKey !== previousRange) { pages = []; previousRange = rangeKey; }
  const d = await api.get('/api/accounts/billing', { ...range, account, before:pages.at(-1) || '' });
  const names = new Map(d.accounts.map(a=>[a.account_id,a.name]));
  const selected = account ? d.accounts.filter(a=>a.account_id===account) : d.accounts;
  // Contas históricas sem leitura ficam numa lista secundária: não entram no aviso de cobertura das contas em operação.
  // Ao escolher uma conta específica, a situação dela aparece sempre, seja qual for a organização.
  const watched = a => !!account || a.watched !== false;
  const incomplete = selected.filter(a=>!a.complete && watched(a));
  const archived = selected.filter(a=>!watched(a));
  const archivedIncomplete = archived.filter(a=>!a.complete);
  const why = a => a.access==='denied'?'sem acesso com os tokens atuais':a.access==='error'?'falha na última leitura':'histórico em aberto';
  const controls = h('div',{class:'toolbar',style:{display:'flex',gap:'8px',flexWrap:'wrap'}},
    h('select',{'aria-label':'Conta das cobranças',style:{maxWidth:'100%'},onchange:e=>{ selectBillingAccount(e.target.value); refresh(); }},
      h('option',{value:'',selected:!account},'Todas as contas'),
      d.accounts.map(a=>h('option',{value:a.account_id,selected:account===a.account_id},a.name+' · '+a.account_id))),
    h('select',{'aria-label':'Período das cobranças',onchange:e=>{ period=e.target.value; pages=[]; refresh(); }},
      h('option',{value:'recent',selected:period==='recent'},'Últimos 30 dias'),
      h('option',{value:'panel',selected:period==='panel'},'Período do painel')),
    h('button',{class:'btn sm',disabled:!d.configured || d.running,onclick:async e=>{
      const btn=e.currentTarget; btn.disabled=true;
      try { await api.post('/api/accounts/billing/sync',{from:d.from,to:d.to}); toast('Consulta solicitada à Meta.'); refresh(); }
      catch (err) { btn.disabled=false; toast(err.message,{error:true}); }
    }}, d.running ? 'Consultando…' : 'Buscar na Meta'),
    account && h('a',{class:'btn sm',href:metaHref(account),target:'_blank',rel:'noopener noreferrer'},'Abrir faturamento da conta'));
  root.append(controls);
  const paid = d.totals.reduce((n,t)=>n+t.charges,0);
  const tile = (label,value,foot)=>h('div',{class:'tile'},h('div',{class:'label'},label),h('div',{class:'value'},value),h('div',{class:'foot'},foot));
  const tiles = h('div',{class:'kpis'},tile('Cobranças registradas',int(paid),dateBr(d.from)+' a '+dateBr(d.to)));
  for (const t of d.totals) tiles.append(tile('Valor cobrado · '+(t.currency || 'moeda desconhecida'),t.amount==null?'A conferir':money(t.amount,t.currency,2),
    int(t.valued)+' de '+int(t.charges)+' com valor informado'));
  const inOperation = selected.length-archived.length;
  tiles.append(tile(account ? 'Conta consultada no período' : 'Contas em operação consultadas',(inOperation-incomplete.length)+' / '+inOperation,
    'Com leitura completa das atividades disponíveis'+(archived.length ? ' · '+int(archived.length)+' histórica(s) à parte' : '')));
  root.append(tiles);
  if (!d.configured) root.append(h('div',{class:'note'},'Conecte o token da Meta para atualizar as cobranças. ',h('a',{href:'#/config'},'Abrir configurações')));
  if (d.discovery && !d.discovery.complete) root.append(h('div',{class:'note'},'A Meta não confirmou a lista de contas de todos os tokens.'));
  if (incomplete.length) root.append(h('details',{class:'note'},h('summary',null,'Cobertura parcial · '+int(incomplete.length)+(account ? ' conta' : ' conta(s) em operação')),
    incomplete.map(a=>h('div',{class:'small'},a.name+' · '+why(a)))));
  if (archivedIncomplete.length) root.append(h('details',{class:'small muted',style:{margin:'0 0 12px'}},
    h('summary',null,'Contas históricas sem leitura de cobranças · '+int(archivedIncomplete.length)+' (diagnóstico secundário)'),
    archivedIncomplete.map(a=>h('div',{class:'small'},a.name+' · '+why(a))),
    h('div',{class:'small'},'Os lançamentos já importados dessas contas continuam na lista abaixo.')));
  const table = dataTable({rows:d.events,emptyText:incomplete.length || archivedIncomplete.length || !selected.length ? 'Nenhum lançamento importado neste período. Consulte a cobertura ou use Buscar na Meta.' : 'A Meta não retornou lançamentos no período.',
    columns:[
      {key:'at',label:'Data e hora ↓',align:'l',render:e=>dateTime(e.at)},
      {key:'account',label:'Conta de anúncios',align:'l',class:'name',render:e=>h('span',null,names.get(e.account_id) || e.account_id,h('span',{class:'sub'},e.account_id))},
      {key:'kind',label:'Lançamento',align:'l',render:e=>badge(...labels[e.kind])},
      {key:'amount',label:'Valor',render:e=>e.amount==null?'A conferir'+(e.currency?' · '+e.currency:''):money(e.amount,e.currency,2)},
      {key:'reference',label:'Transação na Meta',align:'l',render:e=>h('a',{href:metaHref(e.account_id,e.reference),target:'_blank',rel:'noopener noreferrer'},e.reference || 'Ver faturamento')},
    ].map(c=>({...c,sortable:false}))});
  root.append(card(account?'Cobranças da conta':'Cobranças de todas as contas',{flush:true,sub:'Mais recentes primeiro · '+d.timezone+' · '+int(d.count)+' lançamento(s)'},table));
  if (pages.length || d.next) root.append(h('div',{class:'toolbar'},
    h('button',{class:'btn sm',disabled:!pages.length,onclick:()=>{pages.pop();refresh();}},'Mais recentes'),
    h('span',{class:'small muted'},'Página '+(pages.length+1)),
    h('button',{class:'btn sm',disabled:!d.next,onclick:()=>{pages.push(d.next);refresh();}},'Mais antigas')));
  root.append(h('p',{class:'small muted'},'Dados das atividades de faturamento da Meta. Abra a transação para conferir a forma de pagamento e o comprovante. Algumas tentativas recusadas aparecem apenas no faturamento da conta.'));
  if (d.running) { const timer=setTimeout(softRefresh||refresh,12000); return ()=>clearTimeout(timer); }
}
