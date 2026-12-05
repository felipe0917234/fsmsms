'use strict';
// Read projection only. Never insert a conversion or send a platform postback.
const store = require('./db');
const fx = require('./fx');
const dims = ['source_id','source','campaign_id','campaign','rt_campaign_id','rt_campaign','rt_adgroup_id','rt_adgroup','rt_ad_id','rt_ad','offer_id','offer','country'];
const range = (row,from,to) => row.date >= from && row.date <= to;
const key = o => String(o.order_number || o.id);
const validRT = c => !/^(?:1|true|yes|duplicate)$/i.test(c.dup || '') && !/reject|cancel|declin|refund/i.test(c.status || '');
function shared(from,to) {
  // Fetch all siblings, even across midnight or separate reporting periods. The
  // order number identifies the sale; the click only locates the group.
  const found = store.all(`SELECT DISTINCT o.clickid FROM hw_orders o WHERE o.date BETWEEN ? AND ? AND o.is_test=0 AND o.clickid!=''
    AND EXISTS (SELECT 1 FROM hw_orders s WHERE s.clickid=o.clickid AND s.is_test=0 AND COALESCE(NULLIF(s.order_number,''),s.id)!=COALESCE(NULLIF(o.order_number,''),o.id))`,from,to);
  if (!found.length) return {events:[],links:new Map()};
  const clicks=JSON.stringify(found.map(r=>r.clickid));
  const rows=store.all("SELECT o.id,o.order_number,o.clickid,o.date,o.product,o.paid_at,o.net,o.currency,o.status, (SELECT COUNT(*) FROM hw_finance f WHERE f.order_id=o.id AND f.type='IN') fin, (SELECT COUNT(*) FROM hw_finance f WHERE f.order_id=o.id AND f.type='IN' AND COALESCE(f.canceled_at,'')='') alive FROM hw_orders o WHERE o.is_test=0 AND o.clickid IN (SELECT value FROM json_each(?)) ORDER BY o.paid_at,o.id",clicks);
  const numbers=JSON.stringify(rows.flatMap(o=>[o.id,o.order_number].filter(Boolean)));
  const events=store.all('SELECT * FROM rt_conversions WHERE clickid IN (SELECT value FROM json_each(?)) OR (is_purchase=1 AND order_id IN (SELECT value FROM json_each(?))) ORDER BY conv_time,id',clicks,numbers);
  const orders=new Map(); for(const o of rows) { const k=key(o); if(!orders.has(k)) orders.set(k,o); }
  const aliases=new Map(rows.flatMap(o=>[[o.id,key(o)],[key(o),key(o)]]));
  const matched=new Map(), used=new Set(),links=new Map(), records=[];
  const purchases=events.filter(e=>e.is_purchase && validRT(e));
  const bind=(k,r)=>{matched.set(k,r);used.add(r.id);links.set(r.id,k);};
  for(const r of purchases) {const k=aliases.get(r.order_id); if(k&&!matched.has(k)) bind(k,r);}
  const eligible=o=>(o.fin?o.alive>0:o.status==='PAID') && o.net>0 && ['USD','BRL'].includes(o.currency || 'USD');
  const usd=o=>fx.toUsd(o.net,o.currency||'USD',o.date);
  for(const r of purchases) {
    if(used.has(r.id)||r.order_id) continue;
    const choices=[...orders].filter(([k,o])=>!matched.has(k)&&o.clickid===r.clickid)
      .sort(([,a],[,b])=> Math.abs(usd(a)-r.payout)-Math.abs(usd(b)-r.payout) ||
        Math.abs(Date.parse(a.paid_at)-Date.parse(r.conv_time))-Math.abs(Date.parse(b.paid_at)-Date.parse(r.conv_time)) || key(a).localeCompare(key(b)));
    if(choices.length) bind(choices[0][0],r);
  }
  for(const [k,o] of orders) {
    if(!eligible(o)) continue;
    const rt=matched.get(k);
    if(rt){if(range(rt,from,to))records.push({...rt,matched:true});continue;}
    if(!range(o,from,to))continue;
    const context=events.filter(e=>e.clickid===o.clickid && validRT(e));
    const info={};for(const d of dims){const vs=new Set(context.map(e=>e[d]).filter(Boolean));info[d]=vs.size===1?[...vs][0]:'';}
    if(new Set(rows.filter(s=>s.clickid===o.clickid).map(s=>s.product).filter(Boolean)).size>1){info.offer_id='';info.offer='';}
    records.push({...info,id:'hw-order:'+k,order_id:k,clickid:o.clickid,conv_time:o.paid_at,date:o.date,payout:usd(o),
      offer:info.offer||o.product||'',type:'Purchase',is_purchase:1,status:'PAID',ledger_source:'H&W',matched:false});
  }
  return {events:records,links};
}
// Daily reports and event detail arrive independently. Reserve the raw aggregate's
// slots for unrelated purchases, then consume any remaining slots once per order.
function additions(from,to,facts,fields,ledger) {
  const orders=ledger.events;
  if(!orders.length)return [];
  const id=r=>JSON.stringify(fields.map(f=>r[f]||''));
  const capacity=new Map(), known=new Set(orders.filter(x=>x.matched).map(x=>x.id));
  for(const r of facts)capacity.set(id(r),(capacity.get(id(r))||0)+(r.purchases||0));
  for(const r of store.all('SELECT id,dup,status,date,campaign_id,offer_id,source_id,rt_campaign_id,rt_adgroup_id,rt_ad_id FROM rt_conversions WHERE date BETWEEN ? AND ? AND is_purchase=1',from,to))
    if(!known.has(r.id)&&validRT(r))capacity.set(id(r),(capacity.get(id(r))||0)-1);
  const extra=[];
  for(const r of [...orders].sort((a,b)=>Number(b.matched)-Number(a.matched))){const k=id(r),slots=capacity.get(k)||0;if(slots>0)capacity.set(k,slots-1);else extra.push(r);}
  return extra;
}
function eventView(from,to) {
  const ledger=shared(from,to), extra=ledger.events.filter(e=>!e.matched);
  if(!extra.length&&!ledger.links.size)return {sql:"(SELECT r.*, 'RedTrack' AS ledger_source, r.order_id AS panel_order FROM rt_conversions r)",params:[]};
  const fields=store.all('PRAGMA table_info(rt_conversions)').map(r=>r.name);
  return {sql:`(SELECT r.*,'RedTrack' AS ledger_source,COALESCE(NULLIF(r.order_id,''),(SELECT j.value FROM json_each(?) j WHERE j.key=r.id)) AS panel_order FROM rt_conversions r
    UNION ALL SELECT ${fields.map(k=>"json_extract(j.value,'$."+k+"')").join(',')},'H&W',json_extract(j.value,'$.order_id') FROM json_each(?) j)`,
    params:[JSON.stringify(Object.fromEntries(ledger.links)),JSON.stringify(extra)]};
}
module.exports={shared,additions,eventView};
