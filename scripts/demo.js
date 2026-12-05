'use strict';
// Modo demonstração: sobe um simulador das plataformas com dados fictícios e abre o painel em cima dele.
// Uso: npm run demo   (não toca nos seus dados reais; usa uma pasta temporária)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mock = require('../test/mock-platforms');

(async () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  // "Agora" do mundo fictício = hora atual em São Paulo (as 2 últimas horas ainda sem custo no RedTrack, como na vida real).
  const nowHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) % 24;
  const world = mock.buildWorld({ today, days: 45, nowHour });
  // Cenário padrão: contas de anúncio em Los Angeles (mesmo fuso do painel); a conta do RedTrack fictícia fica em São Paulo.
  for (const acc of world.accounts) acc.tz = 'America/Los_Angeles';
  const m = await mock.start({ world, daWritable: process.env.DEMO_WRITABLE === '1' });
  const dir = process.env.DEMO_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'controle-demo-'));
  Object.assign(process.env, m.env, { DATA_DIR: dir, NO_SCHEDULER: '1', RT_REFILL_MS: '1', RT_BURST: '100', PORT: process.env.PORT || '4318' });
  const store = require('../server/db');
  const sync = require('../server/sync');
  if (process.env.DEMO_EMPTY !== '1') {
    store.setSecret('redtrack.api_key', m.rtKey); store.setSecret('directads.api_key', m.daKey); store.setSecret('vturb.api_key', m.vtKey);
    const res = await sync.runAll({ full: true });
    console.log(res.map((r) => `${r.job}: ${r.status} ${r.message || ''}`).join('\n'));
    const expenses = require('../server/expenses');
    const first = `${today.slice(0, 7)}-01`;
    const prev = new Date(`${first}T00:00:00Z`); prev.setUTCMonth(prev.getUTCMonth() - 1); const prevFirst = prev.toISOString().slice(0, 10);
    expenses.create({ date: prevFirst, category: 'Ferramentas', description: 'DirectAds — plano Pro', amount: 197, currency: 'USD', recurrence: 'monthly', spread: true });
    expenses.create({ date: prevFirst, category: 'Ferramentas', description: 'RedTrack — plano Builder', amount: 79, currency: 'USD', recurrence: 'monthly', spread: true });
    expenses.create({ date: first, category: 'Contas/BM/Perfis', description: 'Aluguel de 3 BMs', amount: 1500, currency: 'BRL', recurrence: 'monthly', spread: true });
    expenses.create({ date: today, category: 'Proxy/Contingência', description: 'Proxies residenciais', amount: 45, currency: 'USD', recurrence: 'none' });
    store.setSetting('fees.ad_spend_pct', 3.5); store.setSetting('fees.tax_pct', 6); store.setSetting('fees.tax_base', 'revenue');
    store.run('INSERT OR REPLACE INTO goals (month, profit_target, revenue_target, spend_limit, currency) VALUES (?, ?, ?, ?, ?)', today.slice(0, 7), 12000, 30000, 15000, 'USD');
    // H&W fictício: um pedido por compra dos últimos 10 dias (um reembolsado, um só no H&W)
    const hw = require('../server/integrations/hwhub');
    const pur = world.conversions.filter((c) => c.type === 'Purchase').slice(0, 120);
    const orders = pur.slice(2).map((c, i) => ({ id: `ord-${i}`, orderNumber: `ORD-DEMO-${String(i).padStart(5, '0')}`, utm: { sub1: c.clickid, utm_campaign: c.rt_campaign, utm_content: c.rt_ad, utm_term: c.rt_adgroup }, status: i % 37 === 5 ? 'REFUNDED' : 'PAID', currency: 'USD', type: 'INITIAL', isTest: false,
      paidAt: c.conv_time, externalCreatedAt: c.conv_time, products: [{ sku: 'DEMO', name: `${c.offer.split(' ')[0]} 3 + 3 Bottles`, isUpsell: false, affiliateCommission: { valueGross: c.payout * 100, valueFee: 0, valueNet: c.payout * 100, commissionType: 'CPA' } }],
      customer: { name: 'Cliente Demo' }, values: { totalGross: c.payout * 100, totalNet: c.payout * 100, totalFee: 0 } }));
    orders.push({ id: 'ord-rec', orderNumber: 'ORD-DEMO-REC01', utm: {}, status: 'PAID', currency: 'USD', type: 'RECURRING', paidAt: `${today}T01:10:00-03:00`, products: [{ name: 'Wellness Club - Booklets', affiliateCommission: { valueGross: 2955, valueFee: 443, valueNet: 2512, commissionType: 'REV_SHARE' } }], values: { totalGross: 2955, totalNet: 2512, totalFee: 443 } });
    const finances = orders.map((o, i) => { const paid = new Date(o.paidAt); const rel = new Date(paid.getTime() + 7 * 86400000); return { id: `fin-${i}`, code: `cmm_${1000 + i}`, category: 'COMMISSION', type: 'IN', status: rel > new Date() ? 'PENDING' : 'RELEASED', currency: 'USD', grossValue: o.values.totalGross, netValue: o.values.totalNet, feeValue: o.values.totalFee, orderId: o.id, createdAt: paid.toISOString(), paidAt: paid.toISOString(), releaseAt: rel.toISOString() }; });
    finances.push({ id: 'fin-w1', code: 'wth_9604192', category: 'WITHDRAW', type: 'OUT', status: 'RELEASED', currency: 'USD', grossValue: -214512, netValue: -214512, feeValue: 0, createdAt: new Date(Date.now() - 6 * 86400000).toISOString(), releaseAt: new Date(Date.now() - 5 * 86400000).toISOString() });
    const pend = finances.filter((f) => f.status === 'PENDING').reduce((a, f) => a + f.netValue, 0);
    hw.ingest({ orders, finances, balance: { balance: { available: 84000, pending: { release: pend, retention: 0 } }, withdraws: { approved: 214512, pending: 0 } }, fee: { amount: 15 } });
  }
  const { server } = require('../server/index');
  const config = require('../server/config');
  server.listen(config.PORT, config.HOST, () => console.log(`\n  DEMONSTRAÇÃO (dados fictícios): http://localhost:${config.PORT}\n  Pasta temporária: ${dir}\n`));
})().catch((e) => { console.error(e); process.exit(1); });
