'use strict';
// Pausar/ativar direto na Meta (Graph), como reserva para quando o DirectAds não pode atender: chave bloqueada pelo
// limite de chamadas, DirectAds fora do ar ou sem resposta. O caminho normal continua sendo o DirectAds.
// Só muda o campo status, só para PAUSED ou ACTIVE, com o token já cadastrado em Configurações › Meta. Cada alvo é
// lido antes (tem de ser da conta esperada), alterado e relido; sem confirmação na releitura, conta como falha.
const store = require('./db');
const meta = require('./integrations/meta');

const FIELDS = { campaign: 'id,name,status,account_id', adset: 'id,name,status,account_id,campaign_id', ad: 'id,name,status,account_id,campaign_id,adset_id' };
const WHAT = { campaign: 'Campaign', adset: 'AdSet', ad: 'Ad' };

/**
 * @param {'campaign'|'adset'|'ad'} level
 * @param {string} daAccountId  id da conta no DirectAds (o painel guarda o id da Meta em da_accounts.fb_id)
 * @param {string[]} ids        ids da Meta
 * @param {'pause'|'activate'} action
 * @param {{campaignId?: string, adSetId?: string}} scope  quando informado, o alvo tem de pertencer a ele
 * @returns {{done: string[], failed: Map<string,string>}}  lança erro se a conta não puder ser gerenciada pelo token
 */
async function setStatus(level, daAccountId, ids, action, scope = {}) {
  if (!FIELDS[level]) throw new meta.MetaError('Nível inválido.', { status: 400 });
  const status = action === 'activate' ? 'ACTIVE' : 'PAUSED';
  const account = store.get('SELECT fb_id FROM da_accounts WHERE id = ?', String(daAccountId));
  const fb = meta.accountId(account && account.fb_id);
  // Token com ads_management e tarefa de gerenciar nesta conta; sem isso nada é enviado.
  const { token } = await meta.managementContext(fb);
  const done = []; const failed = new Map();
  for (const raw of ids) {
    const id = String(raw);
    try {
      if (!/^\d+$/.test(id)) throw new Error('identificador inválido para a Meta');
      const read = () => meta.graph('GET', id, { token, params: { fields: FIELDS[level] } });
      const before = await read();
      if (String(before.id) !== id || meta.accountId(before.account_id) !== fb) throw new Error('a Meta devolveu outro objeto ou outra conta');
      if (scope.campaignId && level !== 'campaign' && String(before.campaign_id) !== String(scope.campaignId)) throw new Error('o alvo não pertence à campanha informada');
      if (scope.adSetId && level === 'ad' && String(before.adset_id) !== String(scope.adSetId)) throw new Error('o anúncio não pertence ao conjunto informado');
      if (!['ACTIVE', 'PAUSED'].includes(before.status)) throw new Error(`status ${before.status || 'desconhecido'} na Meta não pode ser alterado pelo painel`);
      if (before.status !== status) {
        const r = await meta.graph('POST', id, { token, params: { status } });
        if (!r || r.success !== true) { const e = new Error('a Meta não confirmou a mudança'); e.uncertain = true; throw e; }
        let after;
        try { after = await read(); } catch (e) { e.uncertain = true; throw e; }
        if (after.status !== status) { const e = new Error(`a Meta aceitou o pedido, mas a releitura mostra ${after.status}`); e.uncertain = true; throw e; }
      }
      done.push(id);
    } catch (e) {
      failed.set(id, `${meta.safeError(e.message)}${e.uncertain ? '. Confira no Gerenciador de Anúncios antes de repetir' : ''}`);
    }
  }
  return { done, failed };
}

/** Mesmo formato que o DirectAds devolve num lote (summary/errors), para quem já sabe ler esse formato. */
function asBatch(level, ids, { done, failed }) {
  return { via: 'meta', summary: { total: ids.length, success: done.length, failed: failed.size }, errors: [...failed].map(([id, why]) => `${WHAT[level]} ${id}: ${why}`) };
}

module.exports = { setStatus, asBatch };
