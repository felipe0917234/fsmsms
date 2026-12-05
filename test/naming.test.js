'use strict';
// Padrão de nomes (segunda versão, 18/11/2026): regras (sem banco), conferência do que está em uso, API. Banco temporário, sem rede.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const naming = require('../server/naming');
let dir, store, audit, metrics, org, app, base;
const LA = 'America/Los_Angeles';
const j = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};
const GOOD = '[PrimeHoney][USA][1-10-3][BIDCAP180][TESTE][ML02][IMG01-03-05][18/11]CA07';
const OLD = '[CogniClear][USA+CA][1-10-3][BIDCAP][IMG01-03-05][14/11]Tereza-CA01'; // no padrão da primeira versão

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtc-naming-'));
  Object.assign(process.env, { DATA_DIR: dir, NO_SCHEDULER: '1', PORT: '0', PUBLIC_HOST: '' });
  store = require('../server/db'); audit = require('../server/naming-audit'); metrics = require('../server/metrics'); org = require('../server/org');
  const now = new Date().toISOString();
  for (const [id, fb, name, business, listed] of [['a1', 'act_1', 'CA07', 'Tereza Rocha', 1], ['a2', 'act_2', 'Tereza-CA02', 'Tereza Rocha', 1], ['a3', 'act_3', 'Kelly-CA01', 'Kelly Souza', 1], ['a4', 'act_4', 'LIA-CA03', 'BM LIA', 1], ['a6', 'act_6', 'CA09 - BM Antiga', 'Antiga', 1]])
    store.upsert('da_accounts', [{ id, fb_id: fb, name, business, listed, archived: 0, status: 'ACTIVE', payment_state: 'PRESENT', timezone: LA, currency: 'USD', updated_at: now, last_sync_at: now }]);
  // Kelly-CA01 está desabilitada na Meta: não recebe número sozinha.
  for (const [id, status] of [['1', 1], ['2', 1], ['3', 2], ['4', 1]]) store.run('INSERT INTO meta_account_health(account_id,da_id,name,account_status,disable_reason,checks,checked_at,attempted_at,checks_at,changed_at,occurrence) VALUES(?,?,?,?,0,?,?,?,?,?,1)', id, 'a' + id, 'x', status, '[]', now, now, now, now);
  require('../server/account-scope').set('meta:6', 'historical', { origin: 'teste' });
  const camp = (id, account_id, name, created_time) => store.upsert('da_campaigns', [{ id, account_id, name, status: 'ACTIVE', created_time, updated_at: now }]);
  camp('c1', 'a1', GOOD, '2026-11-20T10:00:00-0800');
  camp('c2', 'a2', '[PrimeHoney][USA][1-10-3][BIDCAP][IMG][20/11]Tereza-CA02', '2026-11-20T12:00:00-0800');
  camp('c3', 'a1', OLD, '2026-11-16T15:30:00-0800'); // antes da adoção da segunda versão
  camp('c4', 'a1', '[PrimeHoney][USA][1-5-x][COSTCAP120][ESCALA][ML01][VID02][19/11]CA07', '2026-11-19T07:59:00Z'); // 18/11 23:59 em Los Angeles: ainda antes
  camp('c5', 'a1', '[PrimeHoney][USA][1-5-x][COSTCAP120][ESCALA][ML01][VID02][19/11]CA07', '2026-11-19T08:00:00Z'); // 19/11 00:00 em Los Angeles: já vale
  store.upsert('da_adsets', [{ id: 's1', campaign_id: 'c1', name: 'CJ01-BROAD-T-45+-AUTO', status: 'ACTIVE', updated_at: now }, { id: 's2', campaign_id: 'c1', name: 'CJ02-LAL1-M-35-64-FEED', status: 'ACTIVE', updated_at: now },
    { id: 's3', campaign_id: 'c2', name: 'CJ01-BROAD', status: 'ACTIVE', updated_at: now }, { id: 's4', campaign_id: 'c2', name: 'CJ02-BROAD-T-18+-AUTO', status: 'ACTIVE', updated_at: now }]);
  app = require('../server/index').server; await new Promise((r) => app.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${app.address().port}`;
});
test.after(async () => { await new Promise((r) => app.close(r)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('campanha no padrão passa; cada desvio diz o que falta, com o exemplo certo', () => {
  const ok = naming.checkCampaign(GOOD);
  assert.deepEqual([ok.ok, ok.issues], [true, []]);
  assert.deepEqual(ok.parts, { product: 'PrimeHoney', geo: 'USA', structure: '1-10-3', strategy: 'BIDCAP', bid: '180', phase: 'TESTE', page: 'ML02', creatives: 'IMG01-03-05', creative_type: 'Imagem', date: '18/11', account: 'CA07', extras: [] });
  for (const good of ['[CogniClear][USA+CA][1-5-x][COSTCAP95][VALID][CC01][VID02][01/12]CA02', '[VidaMax][BR][2-5-2][CBO][ESCALA][VSL03][VID01+IMG02-03][31/01]CA110', '[PrimeHoney][USA][1-x-x][ABO][TESTE][LP01][CAR07][09/02]CA03'])
    assert.equal(naming.checkCampaign(good).ok, true, good);
  const issues = (name) => naming.checkCampaign(name).issues.join(' | ');
  // um nome certo na primeira versão do padrão agora diz exatamente o que mudou
  assert.equal(issues(OLD), 'Falta fase, página. | Estratégia [BIDCAP]: junte o lance, como BIDCAP180. | Conta "Tereza-CA01": use CA e o número, como CA07.');
  assert.match(issues('[PrimeHoney][USA][1-10-3][BID][AD01-03-05IMG][07/11]CA01 - BM Galileu'), /Estratégia \[BID\]: use BIDCAP ou COSTCAP com o lance \(BIDCAP180\), CBO ou ABO\. \| Criativos \[AD01-03-05IMG\]/);
  assert.match(issues('[MemoFlow][CBO][1-10-10]CA01 - USD - BM04'), /^Falta país, fase, página, criativos, data \(dd\/mm\)\./);
  assert.equal(issues('[PrimeHoney][1-10-3][USA][BIDCAP180][TESTE][ML02][VID02][14/11]CA02'), 'Etiquetas fora de ordem: use [Produto][País][Estrutura][Estratégia][Fase][Página][Criativos][dd/mm]Conta.');
  assert.match(issues('Campanha sem tags'), /^Sem etiquetas entre colchetes/);
  assert.match(issues('[PrimeHoney][USA][1-10-3][BIDCAP180][TESTE][ML02][IMG01][14/11]'), /Falta a conta no fim do nome, como CA07/);
  assert.match(issues('[PrimeHoney][USA][1-10-3][BIDCAP180][TESTE][ML02][IMG01][31/13]CA01'), /Data \[31\/13\] inválida/);
  assert.match(issues('[PrimeHoney][USA][1-10-3][BIDCAP180][TESTE][ML02][IMG01][14/11][Black Friday]CA01'), /Etiqueta \[Black Friday\] não faz parte do padrão/);
  assert.match(issues('[PrimeHoney][USA][1-10-3][BIDCAP180][CBO][TESTE][ML02][IMG01][14/11]CA01'), /Etiqueta \[CBO\] repetida \(estratégia já informado\)/);
  assert.match(issues('[PrimeHoney][USA][1-10-3][BIDCAP180][Teste][ML02][IMG01][14/11]CA01'), /Fase \[Teste\]: use TESTE, VALID, ESCALA/);
  assert.match(issues('[PrimeHoney][USA][1-10-3][CBO180][TESTE][ML02][IMG01][14/11]CA01'), /Estratégia \[CBO180\]/, 'CBO e ABO não levam lance');
  assert.match(issues('[Prime Honey][USA][1-10-3][BIDCAP180][TESTE][ML02][IMG01][14/11]CA01'), /Produto \[Prime Honey\]: uma palavra só/);
  assert.match(issues('[PrimeHoney][USA][1-10-3][BIDCAP180][TESTE][ML02][IMG1-3][14/11]CA01'), /Criativos \[IMG1-3\]/, 'números com dois dígitos');
  assert.match(issues('[PrimeHoney][USA][1-10-3][BIDCAP180][TESTE][ML02][IMG01][14/11]Tereza-CA01'), /Conta "Tereza-CA01": use CA e o número/);
  // produto cujo nome contém VID ou parece sigla continua sendo produto
  assert.equal(naming.parseCampaign('[VidaMax][BR][1-5-2][CBO][TESTE][LP01][VID01][01/12]CA02').product, 'VidaMax');
  assert.equal(naming.parseCampaign('[USA][BR][1-5-2][CBO][VID01][01/12]CA02').geo, 'BR');
});

test('leitura tolerante dos nomes antigos: país, tipo de criativo e etiquetas continuam saindo', () => {
  const a = naming.parseCampaign('[PrimeHoney][USA][1-5-x][BIDCAP][IMG][10/11]Rogerio-CA03');
  assert.deepEqual([a.product, a.geo, a.structure, a.strategy, a.bid, a.phase, a.page, a.creative_type, a.date, a.account], ['PrimeHoney', 'USA', '1-5-x', 'BIDCAP', '', '', '', 'Imagem', '10/11', 'Rogerio-CA03']);
  const b = naming.parseCampaign('[MemoFlow][BIDCAP][1-50-1][AD05img]CA01 - BM Lunar 07');
  assert.deepEqual([b.geo, b.creative_type, b.account, b.page], ['', 'Imagem', 'CA01 - BM Lunar 07', ''], 'AD05img é criativo antigo, não página');
  assert.equal(naming.parseCampaign('[CogniClear][USA+CA][1-10-3][BIDCAP][VID03][09/11]AM-CA01').creative_type, 'Vídeo');
  assert.equal(naming.creativeTypeOf('VID01+IMG02'), 'Imagem + vídeo'); assert.equal(naming.creativeTypeOf('CAR03'), 'Carrossel'); assert.equal(naming.creativeTypeOf('SCARCITY'), '');
  assert.deepEqual(naming.strategyOf('COSTCAP095'), { strategy: 'COSTCAP', bid: '95' }); assert.deepEqual(naming.strategyOf('BID CAP'), { strategy: 'BID CAP', bid: '' });
  assert.equal(naming.parseCampaign('').product, ''); assert.equal(naming.parseCampaign(null).account, '');
  // siglas de três letras que não são país
  for (const t of ['IMG', 'CBO', 'ABO', 'BID', 'CAR']) assert.equal(naming.parseCampaign(`[X1][${t}]Conta`).geo, '', t);
});

test('conjunto, criativo e código-base: versões e ganchos somam no criativo, nome antigo fica como está', () => {
  for (const ok of ['CJ01-BROAD-T-45+-AUTO', 'CJ07-LAL1-M-35-64-FEED', 'CJ10-RMK30-H-18+-REELS']) assert.equal(naming.checkAdset(ok).ok, true, ok);
  for (const bad of ['Conjunto 1', 'CJ1-BROAD-T-45+-AUTO', 'CJ01', 'CJ01-BROAD', 'CJ01-BROAD-X-45+-AUTO', 'CJ01-BROAD-T-45-AUTO', 'CJ01-BROAD-T-45+-TUDO', 'CJ01-broad-T-45+-AUTO', '']) assert.equal(naming.checkAdset(bad).ok, false, bad);
  assert.deepEqual(naming.parseAdset('CJ03-BROAD-T-45+-AUTO'), { number: '03', audience: 'BROAD', gender: 'T', age: '45+', placement: 'AUTO', targeting: 'BROAD-T-45+-AUTO' });
  assert.deepEqual(['CJ03-BROAD-T-45+-AUTO', 'CJ09-BROAD-T-45+-AUTO', 'CJ03-BROAD', 'Conjunto novo', '', null].map(naming.targetingOf), ['BROAD-T-45+-AUTO', 'BROAD-T-45+-AUTO', 'BROAD', '(fora do padrão)', '(fora do padrão)', '(fora do padrão)']);
  assert.deepEqual(naming.parseCreative('PH-IMG05-V2'), { product_code: 'PH', type: 'IMG', number: '05', hook: null, version: 2, base: 'PH-IMG05' });
  assert.deepEqual(naming.parseCreative('CC-VID02-H3-V1'), { product_code: 'CC', type: 'VID', number: '02', hook: 3, version: 1, base: 'CC-VID02' });
  for (const ok of ['PH-CAR01-V1', 'PH-IMG105-V1']) assert.equal(naming.checkCreative(ok).ok, true, ok);
  for (const bad of ['limpa_AD05', 'AD05', 'PH-IMG5-V1', 'PH-GIF05-V1', 'ph-img05-v1', 'PH-IMG05', 'PH-IMG05-V', 'PH-IMG05-H2', '']) assert.equal(naming.checkCreative(bad).ok, false, bad);
  assert.equal(naming.creativeBase('PH-IMG05-V2'), 'PH-IMG05'); assert.equal(naming.creativeBase('PH-IMG05-V11'), 'PH-IMG05'); assert.equal(naming.creativeBase('PH-IMG05-H2-V1'), 'PH-IMG05');
  assert.equal(naming.creativeBase('CC-VID02-V1'), 'CC-VID02'); assert.notEqual(naming.creativeBase('PH-VID05-V1'), naming.creativeBase('PH-IMG05-V1'));
  assert.equal(naming.creativeBase('limpa_AD05'), 'limpa_AD05'); assert.equal(naming.creativeBase('AD05'), 'AD05', 'nome antigo não é juntado por suposição');
  assert.equal(naming.creativeBase(null), ''); assert.equal(naming.creativeBase(undefined), '');
  assert.deepEqual(['PrimeHoney', 'CogniClear', 'MemoFlow', 'memoflow', 'A', 'Slim2Go', 'P1'].map((p) => naming.productCode(p)), ['PH', 'CC', 'MF', 'ME', 'A', 'SG', 'P'], 'só letras entram na sigla');
  assert.equal(naming.productCode('PrimeHoney', { PrimeHoney: 'pho' }), 'PHO');
  for (const ok of ['CA01', 'CA07', 'CA110']) assert.match(ok, naming.RE.account);
  for (const bad of ['Tereza-CA01', 'CA1', 'ca01', 'CA01 ', 'CA0001']) assert.doesNotMatch(bad, naming.RE.account);
});

test('gerador: nomes de campanha, conjuntos e anúncios saem no padrão e passam na própria conferência', () => {
  const r = naming.build({ product: 'PrimeHoney', geo: 'usa', adsets: 10, ads: 3, strategy: 'bidcap', bid: '180', phase: 'teste', page: 'ml02', creative_type: 'img', creative_numbers: '5, 1,3, 3', date: '18/11', account: 'ca07', age: '45+' });
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(r.campaign, GOOD); assert.equal(r.directads_template, '[PrimeHoney][USA][1-10-3][BIDCAP180][TESTE][ML02][IMG01-03-05][18/11]{{conta_apelido}}');
  assert.equal(r.adsets.length, 10); assert.deepEqual([r.adsets[0], r.adsets[9]], ['CJ01-BROAD-T-45+-AUTO', 'CJ10-BROAD-T-45+-AUTO']);
  assert.deepEqual(r.ads, ['PH-IMG01-V1', 'PH-IMG03-V1', 'PH-IMG05-V1']);
  assert.equal(naming.checkCampaign(r.campaign).ok, true); assert.ok(r.adsets.every((x) => naming.checkAdset(x).ok)); assert.ok(r.ads.every((x) => naming.checkCreative(x).ok));
  const x = naming.build({ product: 'CogniClear', geo: 'USA+CA', campaigns: 2, adsets: 'x', ads: 'X', strategy: 'CBO', bid: 999, phase: 'ESCALA', page: 'CC01', creative_type: 'VID', creative_numbers: [7, 2], version: 3, hook: 2, audience: 'lal 1', gender: 'm', age: '35-64', placement: 'reels', date: '01/12', account: 'CA02', product_code: 'cog' });
  assert.equal(x.campaign, '[CogniClear][USA+CA][2-x-x][CBO][ESCALA][CC01][VID02-07][01/12]CA02', 'CBO não leva lance, mesmo que venha um');
  assert.deepEqual(x.adsets, ['CJ01-LAL1-M-35-64-REELS']); assert.match(x.adsets_note, /variável/);
  assert.deepEqual(x.ads, ['COG-VID02-H2-V3', 'COG-VID07-H2-V3']); assert.equal(naming.checkCampaign(x.campaign).ok, true); assert.ok(x.ads.every((n) => naming.checkCreative(n).ok));
  const bad = naming.build({ product: 'Cogni Clear', geo: 'usa', adsets: 'x', ads: 0, strategy: 'BIDCAP', bid: '', phase: 'lançamento', page: 'IMG01', creative_type: 'gif', creative_numbers: '', date: '40/11', account: 'Tereza-CA01', version: 0, hook: 'a', audience: '!', gender: 'X', age: 'adultos', placement: 'tudo' });
  assert.equal(bad.ok, false); assert.equal(bad.campaign, undefined, 'com erro não devolve nome pela metade');
  for (const piece of ['Produto:', 'Anúncios por conjunto:', 'Lance:', 'Fase:', 'Página:', 'Tipo de criativo:', 'Criativos:', 'Data:', 'Conta:', 'Versão:', 'Gancho:', 'Público:', 'Gênero:', 'Idade:', 'Posicionamento:']) assert.ok(bad.issues.some((i) => i.startsWith(piece)), piece);
  assert.ok(naming.build({ product: 'Px', geo: 'USA', adsets: 1, ads: 1, strategy: 'XYZ', phase: 'TESTE', page: 'LP01', creative_type: 'IMG', creative_numbers: '1', date: '01/01', account: 'CA01' }).issues.some((i) => i.startsWith('Estratégia:')));
  assert.equal(naming.build({}).ok, false);
  assert.equal(naming.build({ product: 'Px', geo: 'USA', adsets: 500, ads: 1, strategy: 'ABO', phase: 'TESTE', page: 'LP01', creative_type: 'IMG', creative_numbers: '1', date: '01/01', account: 'CA01' }).adsets.length, 60, 'lista de conjuntos tem teto');
});

test('conferência: só campanhas criadas a partir da adoção (dia do painel), com conjuntos e contas', () => {
  assert.equal(audit.since(), '2026-11-19');
  const c = audit.campaigns();
  assert.deepEqual(c.map((x) => x.id), ['c2', 'c1', 'c5'], 'fora do padrão primeiro; c3 e c4 são anteriores à adoção e ficam de fora');
  assert.deepEqual(c.map((x) => x.ok), [false, true, true]);
  assert.equal(c.find((x) => x.id === 'c5').created, '2026-11-19', 'meia-noite de Los Angeles já é o dia da adoção');
  assert.match(c[0].issues.join(' '), /Falta fase, página\..*Estratégia \[BIDCAP\]: junte o lance.*Criativos \[IMG\].*Conta "Tereza-CA02"/);
  const s = audit.adsets(c);
  assert.deepEqual(s.map((x) => [x.campaign_id, x.total, x.out, x.examples]), [['c2', 2, 1, ['CJ01-BROAD']], ['c1', 2, 0, []]]);
  // contas: CA07 já está no padrão; as ativas ganham o próximo número livre; a desabilitada não ganha número sozinha
  let acc = audit.accounts(); let by = Object.fromEntries(acc.map((a) => [a.name, a]));
  assert.deepEqual(acc.map((a) => a.name), ['Kelly-CA01', 'LIA-CA03', 'Tereza-CA02', 'CA07'], 'histórica fica de fora; no padrão por último');
  assert.deepEqual([by.CA07.ok, by.CA07.suggestion], [true, null]);
  assert.deepEqual([by['LIA-CA03'].suggestion, by['LIA-CA03'].planned, by['Tereza-CA02'].suggestion], ['CA01', false, 'CA02']);
  assert.deepEqual([by['Kelly-CA01'].suggestion, by['Kelly-CA01'].status], [null, 'disabled']);
  assert.deepEqual(audit.summary().accounts, { total: 3, out: 2 }, 'a desabilitada sem código fica na lista, fora da contagem');
  // o código dado na Organização vale mais que a sugestão
  org.setAccount('meta:2', { code: 'CA15' }); org.setAccount('meta:3', { code: 'CA16' });
  acc = audit.accounts(); by = Object.fromEntries(acc.map((a) => [a.name, a]));
  assert.deepEqual([by['Tereza-CA02'].suggestion, by['Tereza-CA02'].planned, by['Kelly-CA01'].suggestion, by['LIA-CA03'].suggestion], ['CA15', true, 'CA16', 'CA01']);
  assert.deepEqual(audit.summary(), { since: '2026-11-19', campaigns: { total: 3, out: 1 }, accounts: { total: 4, out: 3 } });
  // mudar a data de adoção muda quem entra; valor inválido volta ao padrão
  store.setSetting('naming.since', '2026-11-16'); assert.equal(audit.campaigns().length, 5);
  store.setSetting('naming.since', 'ontem'); assert.equal(audit.since(), '2026-11-19');
  store.setSetting('naming.since', '2026-11-19');
});

test('nome fora do padrão não gera aviso nem selo: a dash não confere nomes e não renomeia nada', () => {
  const before = store.all('SELECT id, name FROM da_campaigns ORDER BY id');
  assert.deepEqual(metrics.alerts().filter((a) => a.id.startsWith('naming_')), []);
  const rows = metrics.breakdown({ from: '2026-11-01', to: '2026-11-30', dim: 'meta_campaign' }).rows;
  assert.ok(rows.every((r) => r.name_issues === undefined));
  assert.deepEqual(store.all('SELECT id, name FROM da_campaigns ORDER BY id'), before, 'nada é renomeado');
});

test('API: relatório, gerador e conferência de um nome avulso', async () => {
  const r = (await j('GET', '/api/naming')).data;
  assert.equal(r.format, naming.FORMAT); assert.equal(r.since, '2026-11-19');
  assert.deepEqual([r.campaigns.total, r.campaigns.out, r.adsets.total, r.adsets.out, r.accounts.total, r.accounts.out], [3, 1, 4, 1, 4, 3]);
  assert.deepEqual(r.vocabulary.strategies, ['BIDCAP', 'COSTCAP', 'CBO', 'ABO']); assert.deepEqual(r.vocabulary.with_bid, ['BIDCAP', 'COSTCAP']);
  assert.deepEqual(Object.keys(r.vocabulary.phases), ['TESTE', 'VALID', 'ESCALA']); assert.deepEqual(Object.keys(r.vocabulary.types), ['IMG', 'VID', 'CAR']);
  assert.deepEqual(r.vocabulary.products.map((p) => [p.name, p.code]).sort(), [['CogniClear', 'CC'], ['PrimeHoney', 'PH']]);
  assert.deepEqual(r.vocabulary.pages, ['ML01', 'ML02']);
  assert.deepEqual(r.creatives, { total: 0, out: 0, list: [] }, 'sem tráfego não há criativo para conferir');
  assert.equal(r.spec.conta.formato, 'CAnn');
  const b = await j('POST', '/api/naming/build', { product: 'PrimeHoney', geo: 'USA', adsets: 5, ads: 2, strategy: 'COSTCAP', bid: 120, phase: 'VALID', page: 'ML01', creative_type: 'VID', creative_numbers: '4', date: '20/11', account: 'CA07' });
  assert.equal(b.status, 200); assert.equal(b.data.campaign, '[PrimeHoney][USA][1-5-2][COSTCAP120][VALID][ML01][VID04][20/11]CA07');
  assert.equal((await j('POST', '/api/naming/build', {})).data.ok, false);
  const check = async (kind, name) => (await j('POST', '/api/naming/check', { kind, name })).data;
  assert.equal((await check('campaign', GOOD)).ok, true); assert.equal((await check('campaign', OLD)).ok, false);
  assert.equal((await check('adset', 'CJ03-BROAD-T-45+-AUTO')).ok, true); assert.equal((await check('adset', 'CJ03-BROAD')).ok, false);
  assert.equal((await check('creative', 'PH-IMG05-V1')).ok, true); assert.equal((await check('creative', 'limpa_AD05')).ok, false);
  assert.deepEqual(await check('account', 'Kelly-CA01'), { ok: false, issues: ['Conta: use CA e o número, como CA07. O código de cada conta fica na planilha de Organização.'] });
  assert.equal((await check('account', 'CA12')).ok, true);
  assert.equal((await check(undefined, 'x'.repeat(5000))).ok, false, 'nome enorme é cortado, não derruba');
});
