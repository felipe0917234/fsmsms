'use strict';
// Lista positiva: tabelas novas não entram automaticamente na consulta livre.
const TABLES = [
  'fx_rates', 'rt_entities', 'rt_names', 'rt_daily', 'rt_ad_daily', 'rt_hourly', 'rt_conversions', 'rt_clicks',
  'da_accounts', 'da_account_daily', 'da_campaigns', 'da_campaign_daily', 'da_adsets', 'spend_adj',
  'meta_spend_accounts', 'meta_spend_campaigns', 'meta_spend_days', 'meta_spend_hourly', 'meta_spend_checks', 'meta_spend_country', 'meta_spend_breakdown', 'meta_delivery_daily', 'meta_ad_review',
  'nb_spend_hourly', 'nb_spend_days', 'nb_campaigns', 'nb_adsets', 'nb_ads',
  'meta_account_health', 'meta_account_health_history', 'account_scope', 'account_scope_log', 'account_limits',
  'org_assets', 'account_org', 'meta_account_funding', 'meta_account_funding_log', 'creative_library',
  'studio_products', 'studio_avatars', 'studio_angles', 'studio_images', 'studio_validated', 'studio_transcripts', 'studio_swipes', 'studio_links', 'studio_texts', 'meta_texts', 'meta_ad_texts', 'meta_text_daily', 'meta_adsets', 'meta_ad_images', 'meta_images', 'direct_events',
  'hw_orders', 'hw_finance', 'hw_attrib', 'hw_failed', 'vsl_page_attrib', 'vt_players', 'vt_daily', 'vt_origin_daily', 'vt_clicks',
  'expenses', 'goals', 'annotations', 'guard_samples',
  // Páginas (coletor Ao vivo e Saúde das páginas), avisos do H&W sem o conteúdo, e os registros do próprio painel.
  'page_visits', 'page_checkouts', 'page_taps', 'page_checks', 'page_changes', 'hw_events', 'actions_log', 'guard_log', 'push_log', 'sync_log', 'campaign_rules', 'campaign_rule_log',
];
// JSON bruto de entidades pode incluir URLs com tokens; respostas externas não são dados de análise.
const HIDDEN_COLUMNS = { rt_entities: ['extra'], hw_orders: ['customer'], hw_events: ['payload'], hw_attrib: ['response'], meta_spend_accounts: ['error'], meta_account_health: ['checks','checks_error','error'], meta_account_health_history: ['checks'], meta_account_funding: ['error'] };
const quote = (name) => '"' + String(name).replace(/"/g, '""') + '"';
function columns(db, table) {
  return db.prepare(`PRAGMA table_info(${quote(table)})`).all().filter((c) => !(HIDDEN_COLUMNS[table] || []).includes(c.name));
}
function tables(db) {
  return TABLES.filter((name) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}
/** Tabelas liberadas que a consulta cita: só essas têm os dados copiados (as demais ficam vazias na cópia). */
function referenced(sql, names) {
  const text = String(sql || '').toLowerCase();
  return names.filter((name) => new RegExp('(^|[^a-z0-9_])' + name + '([^a-z0-9_]|$)').test(text));
}
module.exports = { TABLES, HIDDEN_COLUMNS, columns, tables, quote, referenced };
