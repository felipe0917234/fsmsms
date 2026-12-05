'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require('node:path').join(__dirname, '../integrations/primehoney/checkout-ic.js'), 'utf8');
function browser(options = {}) {
  const listeners = {}, calls = [], storage = options.storage || new Map(), attributes = { 'data-enabled': 'true', ...options.attributes };
  const script = { getAttribute: k => attributes[k] || null, setAttribute: (k,v) => attributes[k] = v };
  const document = { currentScript: script, cookie: 'rtkclickid-store=old-visit-1234', addEventListener: (k,fn) => listeners[k] = fn };
  const window = { __primeHoneyClickId: options.id === undefined ? 'current-visit-1234' : options.id };
  const context = vm.createContext({ window, document, URL, URLSearchParams, location: { href: 'https://loja-exemplo.com/pr1m3/', search: options.search || '' }, sessionStorage: {
    getItem: k => { if(options.blocked) throw Error(); return storage.get(k); },
    setItem: (k,v) => { if(options.blocked) throw Error(); storage.set(k,v); }, removeItem: k => storage.delete(k)
  }, fetch: (url,opts) => { calls.push({url,opts}); return options.reject ? Promise.reject(Error('offline')) : Promise.resolve({type:'opaque'}); } });
  vm.runInContext(source, context);
  function click(href = 'https://trk.loja-exemplo.com/click/1?sub12=v3_preserve', event = {}, linkAttrs = {}) {
    const link = {href, hasAttribute: k => k in linkAttrs, getAttribute: k => linkAttrs[k]};
    const e = {type:'click', button:0, isTrusted:true, defaultPrevented:false, target:{closest: () => link}, ...event};
    listeners[e.type](e); return link;
  }
  return { calls, storage, attributes, script, context, click, window, listeners };
}
test('clique real envia apenas IC do visitante atual, preservando navegação, chave VTurb e kit', () => {
  const b=browser(); assert.equal(b.calls.length,0);
  const before='https://trk.loja-exemplo.com/click/3?clickid=stale-visit-555&sub12=v3_preserve&rtkck=99';
  const link=b.click(before); assert.equal(link.href,before);
  assert.equal(b.calls.length,1); const u=new URL(b.calls[0].url);
  assert.equal(u.origin,'https://trk.loja-exemplo.com'); assert.equal(u.pathname,'/postback');
  assert.deepEqual(Object.fromEntries(u.searchParams),{clickid:'current-visit-1234',type:'InitiateCheckout'});
  assert.equal(b.calls[0].opts.keepalive,true); assert.equal(b.calls[0].opts.credentials,'omit'); assert.equal(b.calls[0].opts.mode,'no-cors');
});
test('duplo clique, troca de kit, retorno à página e instalação duplicada não repetem IC', () => {
  const b=browser(); b.click(); b.click('https://trk.loja-exemplo.com/click/2'); b.click('https://trk.loja-exemplo.com/click/3');
  vm.runInContext(source,b.context); b.click(); assert.equal(b.calls.length,1);
  const returned=browser({storage:b.storage}); returned.click(); assert.equal(returned.calls.length,0);
  const next=browser({storage:b.storage,id:'next-real-visit-123'}); next.click(); assert.equal(next.calls.length,1);
});
test('ignora links externos, outros caminhos, eventos artificiais, cancelados e botão direito', () => {
  const b=browser();
  for(const url of ['https://evil.test/click/1','https://trk.loja-exemplo.com.evil.test/click/1','http://trk.loja-exemplo.com/click/1','https://trk.loja-exemplo.com/click/4','https://trk.loja-exemplo.com/terms','javascript:alert(1)']) b.click(url);
  b.click(undefined,{isTrusted:false}); b.click(undefined,{defaultPrevented:true}); b.click(undefined,{type:'auxclick',button:2});
  b.click(undefined,{}, {download:''}); b.click(undefined,{}, {'aria-disabled':'true'}); assert.equal(b.calls.length,0);
  b.click(undefined,{type:'auxclick',button:1}); assert.equal(b.calls.length,1);
});
test('sem identidade desta visita não usa cookie antigo; aceita link decorado e rtkcid', () => {
  const b=browser({id:''}); b.click(); assert.equal(b.calls.length,0); assert.equal(b.attributes['data-status'],'missing-clickid');
  b.click('https://trk.loja-exemplo.com/click/2?clickid=link-visit-1234'); assert.equal(new URL(b.calls[0].url).searchParams.get('clickid'),'link-visit-1234');
  const c=browser({id:'',search:'?rtkcid=url-visit-1234'}); c.click(); assert.equal(c.calls.length,1);
  const invalid=browser({id:'{clickid}'}); invalid.click(); assert.equal(invalid.calls.length,0);
});
test('bloqueio de storage não impede IC nem deduplicação na página; erro permite nova tentativa', async () => {
  const b=browser({blocked:true}); b.click(); b.click(); assert.equal(b.calls.length,1);
  const bad=browser({reject:true}); bad.click(); await Promise.resolve(); assert.equal(bad.attributes['data-status'],'transport-error');
  bad.click(); assert.equal(bad.calls.length,2); await Promise.resolve();
});
test('chave de desligamento e modo de teste nunca enviam evento', () => {
  const b=browser({attributes:{'data-enabled':'false'}}); b.click(); assert.equal(b.calls.length,0);
  const c=browser({attributes:{'data-dry-run':'true'}}); c.click(); assert.equal(c.calls.length,0); assert.equal(c.attributes['data-status'],'dry-run');
  const d=browser(); d.window.__dtcCheckoutIC.enabled=false; d.click(); assert.equal(d.calls.length,0);
});
