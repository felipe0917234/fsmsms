'use strict';
const {test,after}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dtc-ledger-'));process.env.DATA_DIR=dir;process.env.NO_SCHEDULER='1';
const db=require('../server/db'),m=require('../server/metrics'),ledger=require('../server/order-ledger');
after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
const ctx={campaign_id:'ph',offer_id:'kit6',source_id:'meta1',rt_campaign_id:'100'};
function order(id,num,day,time,field={}){db.upsert('hw_orders',[{id,order_number:num,clickid:'visitor',status:'PAID',is_test:0,net:240,currency:'USD',date:day,paid_at:day+'T'+time+'Z',product:'PrimeHoney',...field}]);}
function rt(id,day,time,extra={}){db.upsert('rt_conversions',[{id,...ctx,rt_adgroup_id:'g',rt_ad_id:'a',clickid:'visitor',is_purchase:1,type:'Purchase',payout:240,date:day,conv_time:day+'T'+time+'Z',...extra}]);}
function totals(d){return ['meta_campaign','creative'].map(dim=>{let x=m.breakdown({from:d,to:d,dim}).total;return [x.purchases,x.revenue,x.spend];});}
test('different orders share a click; repeat imports, an adjacent-day postback and different sync order never add a third sale',()=>{
 const day='2026-11-06',next='2026-11-07',range={from:day,to:day};
 order('A','order:A',day,'16:00:00');order('B','order:B',day,'16:10:00');order('B','order:B',day,'16:10:00');
 order('copy-B','order:B',day,'16:10:00');order('T','test',day,'16:15:00',{is_test:1});order('C','chargeback',day,'16:20:00',{status:'CHARGEBACK'});
 db.upsert('rt_daily',[{...ctx,date:day,cost:33,purchases:1,revenue:240}]);
 db.upsert('rt_ad_daily',[{date:day,rt_campaign_id:'100',rt_adgroup_id:'g',rt_ad_id:'a',cost:33,purchases:1,revenue:240}]);
 rt('one',day,'16:00:02');
 assert.deepEqual(totals(day),[[2,480,33],[2,480,33]]);
 const view=ledger.eventView(day,day);let rows=db.all('SELECT panel_order,ledger_source FROM '+view.sql+' WHERE date=? ORDER BY panel_order',...view.params,day);
 assert.deepEqual(rows.map(x=>[x.panel_order,x.ledger_source]),[['order:A','RedTrack'],['order:B','H&W']]);
 assert.equal(m.intraday({date:day}).totals.purchases,2);
 // Aggregate arrives first. Do not count again.
 db.run("UPDATE rt_daily SET purchases=2,revenue=480 WHERE date=?",day);db.run("UPDATE rt_ad_daily SET purchases=2,revenue=480 WHERE date=?",day);
 assert.deepEqual(totals(day),[[2,480,33],[2,480,33]]);
 rt('two',day,'16:10:01',{order_id:'order:B'});
 assert.equal(ledger.shared(day,day).events.filter(x=>!x.matched).length,0);
 db.run("UPDATE rt_daily SET purchases=1,revenue=240 WHERE date=?",day);db.run("UPDATE rt_ad_daily SET purchases=1,revenue=240 WHERE date=?",day);
 // Detail arrives first. Keep both confirmed orders on screen.
 assert.deepEqual(totals(day),[[2,480,33],[2,480,33]]);
 db.run("UPDATE rt_conversions SET date=?,conv_time=? WHERE id='two'",next,next+'T08:01:00Z');
 assert.deepEqual(totals(day),[[1,240,33],[1,240,33]]);
 assert.equal(ledger.shared(day,next).events.filter(x=>!x.matched).length,0);
});
test('paid orders count without a purchase postback; an explicit order takes precedence over time and chargebacks',()=>{
 const day='2026-11-08',cl='second-click';
 for(const [id,t] of [['ord1','10:01:00'],['ord2','10:15:00']])order(id,id,day,t,{clickid:cl});
 order('cb','cb',day,'10:30:00',{clickid:cl,status:'REFUNDED'});
 assert.deepEqual(totals(day),[[2,480,0],[2,480,0]]);
 rt('late',day,'10:01:00',{order_id:'ord2',clickid:cl});
 const v=ledger.eventView(day,day),result=db.all('SELECT panel_order, ledger_source FROM '+v.sql+' WHERE date=? ORDER BY panel_order',...v.params,day);
 assert.deepEqual(result.map(x=>[x.panel_order,x.ledger_source]),[['ord1','H&W'],['ord2','RedTrack']]);
 assert.deepEqual(totals(day),[[2,480,0],[2,480,0]]);
 const rec=m.reconcile({from:day,to:day});assert.deepEqual(rec.only_hw.map(o=>o.order_number),['ord1']);
});
test('one daily budget for multiple Meta profiles; missing ad breakdown, other sources, campaign filters and displayed cents',()=>{
 const days=['2026-11-10','2026-11-11'];db.setSetting('spend.source','directads');
 for(const [i,date] of days.entries()){
  for(const s of ['one','two']){db.upsert('rt_entities',[{kind:'source',id:s,title:s,extra:'{"alias":"facebook"}'}]);db.upsert('rt_daily',[{date,campaign_id:'red',rt_campaign_id:'multi',source_id:s,offer_id:'kit',cost:25,clicks:3}]);}
  db.upsert('spend_adj',[{date,rt_campaign_id:'multi',spend:100,rt_cost:50}]);
  db.upsert('rt_daily',[{date,campaign_id:'nb',rt_campaign_id:'news',source_id:'nb',offer_id:'other',cost:10,clicks:3}]);
  db.upsert('rt_entities',[{kind:'source',id:'nb',title:'NewsBreak',extra:'{"alias":"newsbreak"}'}]);
  if(!i)for(const id of ['a1','a2','a3']){db.upsert('rt_names',[{kind:'ad',id,name:id}]);db.upsert('rt_ad_daily',[{date,rt_campaign_id:'multi',rt_adgroup_id:'g',rt_ad_id:id,cost:20,clicks:2}]);}
 }
 for(const [filters,expected] of [[{},220],[{rt_campaign_id:'multi'},200],[{source_id:'one'},100],[{source_id:'nb'},20]]){
  for(const dim of ['meta_campaign','creative','ad','adset']){const d=m.breakdown({from:days[0],to:days[1],dim,filters});
  assert.equal(Math.round(d.total.spend*100),expected*100);assert.equal(d.rows.reduce((z,r)=>z+Math.round(r.spend*100),0),expected*100);}
 }
});
