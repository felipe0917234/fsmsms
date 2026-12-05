'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const code=fs.readFileSync(path.join(__dirname,'../integrations/cogniclear/track.js'),'utf8');
const META='6cffe09ed20c42859e77bb12',NB='674fc06cadc76f2f024e259c',OLD='6550b8817c9322b79eaf97b4',CLICK='6cde1c978da7196f70805cf4',NEW='656633e5c5ce40239c9309ca';
function browser(query='',options={}){
 const requests=[],listeners={},scripts=[];const location=new URL('https://loja-exemplo.com/c0gn1/'+query);
 const link={href:'https://order.wealthpay.io/checkout?hid=preserved&affid=affiliate',hasAttribute:k=>k==='data-checkout'};
 const document={cookie:options.cookie||'',querySelectorAll:()=>[link],addEventListener:(n,fn)=>{(listeners[n]??=[]).push(fn);},createElement:()=>({}),head:{appendChild:x=>scripts.push(x)}};
 const window={location,COGNICLEAR_CONFIG:{campaignId:META,newsbreakCampaignId:NB,trackingOrigin:'https://trk.loja-exemplo.com',clickUrl:'https://trk.loja-exemplo.com/click',checkoutUrl:link.href},setInterval:()=>1,clearInterval:()=>{}};
 class XHR{open(method,url){this.url=url;}send(){requests.push(this);if(this.url.includes('format=json')&&!options.pending){this.status=options.failure?503:200;this.responseText=JSON.stringify({clickid:NEW});this.onload();}}}
 vm.runInNewContext(code,{window,document,URL,URLSearchParams,XMLHttpRequest:XHR,console:{warn(){}}});
 return {window,document,link,requests:requests.map(r=>new URL(r.url)),scripts,click:()=>listeners.click?.forEach(fn=>fn({target:{closest:()=>link}}))};
}
test('NewsBreak redirect preserves incoming click, sends only a view, and skips Meta helpers',()=>{
 const b=browser(`?rtkcmpid=${NB}&rtkcid=${CLICK}&utm_source=newsbreak&sub12=v3_test`);
 assert.equal(b.window.__cogniClearClickId,CLICK);assert.equal(b.window.__cogniClearTracking.campaignId,NB);
 assert.deepEqual(b.requests.map(u=>u.pathname),['/view']);assert.equal(b.scripts.length,0);
 assert.equal(new URL(b.link.href).searchParams.get('clickid'),CLICK);assert.equal(new URL(b.link.href).searchParams.get('sub12'),'v3_test');
});
test('direct NewsBreak visit records its own route and callback, without old Meta cookies',()=>{
 const b=browser(`?rtkcmpid=${NB}&ref_id=callback-test&sub1=campaign-test&sub5=ad-test`,{cookie:'_fbp=old-meta; _fbc=old-meta-click; rtkclickid-store=stale-click'});
 const u=b.requests[0];assert.equal(u.pathname,'/'+NB);assert.equal(u.searchParams.get('ref_id'),'callback-test');assert.equal(u.searchParams.get('sub5'),'ad-test');assert.equal(u.searchParams.has('sub19'),false);assert.equal(b.window.__cogniClearClickId,NEW);
});
test('Meta route and incoming click continue working',()=>{
 const b=browser(`?rtkcmpid=${META}&rtkcid=${CLICK}`);assert.equal(b.window.__cogniClearClickId,CLICK);assert.equal(b.window.__cogniClearTracking.campaignId,META);assert.equal(b.scripts.length,1);
});
test('unknown product campaign cannot reuse a checkout click or select an arbitrary route',()=>{
 const b=browser(`?rtkcmpid=${OLD}&rtkcid=${CLICK}`);assert.equal(b.requests[0].pathname,'/'+META);assert.equal(b.window.__cogniClearClickId,NEW);
});
test('fresh default visit ignores a stale tracking cookie',()=>{
 const b=browser('',{cookie:'rtkclickid-store='+CLICK});assert.equal(b.requests[0].pathname,'/'+META);assert.equal(b.window.__cogniClearClickId,NEW);
});
test('pending and failed tracking retain the original product checkout',()=>{
 for(const option of [{pending:true},{failure:true}]){const b=browser(`?rtkcmpid=${NB}`,option);const u=new URL(b.link.href);assert.equal(u.hostname,'order.wealthpay.io');assert.equal(u.searchParams.get('hid'),'preserved');assert.equal(u.searchParams.get('affid'),'affiliate');assert.equal(u.searchParams.has('clickid'),false);}
});
test('link decoration keeps the exit key and VTurb key when reprocessing a click',()=>{
 const b=browser(`?rtkcmpid=${NB}&rtkcid=${CLICK}`);const u=new URL(b.link.href);u.searchParams.set('sub13','dtc1_'+'a'.repeat(32)+'_1');u.searchParams.set('sub12','v3_test');b.link.href=u.href;b.click();const after=new URL(b.link.href);assert.equal(after.searchParams.get('sub13'),u.searchParams.get('sub13'));assert.equal(after.searchParams.get('sub12'),'v3_test');assert.equal(after.searchParams.get('clickid'),CLICK);
});
test('recovery URL with explicit campaign and click does not create another session',()=>{
 const b=browser(`?rtkcmpid=${NB}&rtkcid=${CLICK}&utm_source=newsbreak`);assert.equal(b.requests.filter(u=>u.searchParams.has('format')).length,0);assert.equal(b.window.__cogniClearClickId,CLICK);
});
