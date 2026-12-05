'use strict';
// Banco SQLite embutido do Node (node:sqlite) — sem dependências externas.
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

const db = new DatabaseSync(config.DB_FILE);
// DELETE (e não WAL) porque a pasta fica dentro do OneDrive: um arquivo só, sem -wal/-shm.
db.exec('PRAGMA journal_mode = DELETE; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');

const MIGRATIONS = [
  // v1
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE secrets  (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE sync_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, integration TEXT NOT NULL, job TEXT NOT NULL,
    started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL, rows INTEGER DEFAULT 0, message TEXT
  );
  CREATE INDEX idx_sync_log_started ON sync_log(started_at);
  CREATE TABLE fx_rates (
    date TEXT NOT NULL, base TEXT NOT NULL, quote TEXT NOT NULL, rate REAL NOT NULL, source TEXT,
    PRIMARY KEY (date, base, quote)
  );

  -- RedTrack ---------------------------------------------------------------
  CREATE TABLE rt_entities (
    kind TEXT NOT NULL, id TEXT NOT NULL, title TEXT, status TEXT, extra TEXT, updated_at TEXT,
    PRIMARY KEY (kind, id)
  );
  CREATE TABLE rt_names (
    kind TEXT NOT NULL, id TEXT NOT NULL, name TEXT, parent_id TEXT, updated_at TEXT,
    PRIMARY KEY (kind, id)
  );
  CREATE TABLE rt_daily (
    date TEXT NOT NULL, campaign_id TEXT NOT NULL, offer_id TEXT NOT NULL, source_id TEXT NOT NULL,
    rt_campaign_id TEXT NOT NULL,
    clicks INTEGER DEFAULT 0, unique_clicks INTEGER DEFAULT 0, lp_views INTEGER DEFAULT 0, lp_clicks INTEGER DEFAULT 0,
    impressions INTEGER DEFAULT 0, purchases INTEGER DEFAULT 0, ic INTEGER DEFAULT 0, payinfo INTEGER DEFAULT 0,
    total_conversions INTEGER DEFAULT 0, revenue REAL DEFAULT 0, cost REAL DEFAULT 0, synced_at TEXT,
    PRIMARY KEY (date, campaign_id, offer_id, source_id, rt_campaign_id)
  );
  CREATE TABLE rt_ad_daily (
    date TEXT NOT NULL, rt_campaign_id TEXT NOT NULL, rt_adgroup_id TEXT NOT NULL, rt_ad_id TEXT NOT NULL,
    clicks INTEGER DEFAULT 0, unique_clicks INTEGER DEFAULT 0, lp_views INTEGER DEFAULT 0, lp_clicks INTEGER DEFAULT 0,
    purchases INTEGER DEFAULT 0, ic INTEGER DEFAULT 0, payinfo INTEGER DEFAULT 0,
    revenue REAL DEFAULT 0, cost REAL DEFAULT 0, synced_at TEXT,
    PRIMARY KEY (date, rt_campaign_id, rt_adgroup_id, rt_ad_id)
  );
  CREATE TABLE rt_hourly (
    date TEXT NOT NULL, hour INTEGER NOT NULL,
    clicks INTEGER DEFAULT 0, lp_clicks INTEGER DEFAULT 0, ic INTEGER DEFAULT 0, purchases INTEGER DEFAULT 0,
    revenue REAL DEFAULT 0, cost REAL DEFAULT 0, synced_at TEXT,
    PRIMARY KEY (date, hour)
  );
  CREATE TABLE rt_conversions (
    id TEXT PRIMARY KEY, conv_time TEXT, track_time TEXT, date TEXT, type TEXT, is_purchase INTEGER DEFAULT 0,
    status TEXT, payout REAL DEFAULT 0, cost REAL DEFAULT 0,
    campaign_id TEXT, campaign TEXT, offer_id TEXT, offer TEXT, source_id TEXT, source TEXT, network TEXT, landing TEXT,
    rt_campaign_id TEXT, rt_campaign TEXT, rt_adgroup_id TEXT, rt_adgroup TEXT, rt_ad_id TEXT, rt_ad TEXT,
    placement TEXT, country TEXT, region TEXT, city TEXT, device TEXT, os TEXT, browser TEXT,
    clickid TEXT, order_id TEXT, synced_at TEXT
  );
  CREATE INDEX idx_rt_conv_date ON rt_conversions(date);
  CREATE INDEX idx_rt_conv_click ON rt_conversions(clickid);

  -- DirectAds (via MCP) ----------------------------------------------------
  CREATE TABLE da_accounts (
    id TEXT PRIMARY KEY, fb_id TEXT, name TEXT, business TEXT, currency TEXT, timezone TEXT, status TEXT,
    enabled INTEGER, payment_state TEXT, has_payment INTEGER, spend_cap REAL, amount_spent REAL, balance REAL,
    archived INTEGER DEFAULT 0, parent TEXT, last_sync_at TEXT, listed INTEGER DEFAULT 1, updated_at TEXT
  );
  CREATE TABLE da_account_daily (
    account_id TEXT NOT NULL, date TEXT NOT NULL, spend REAL DEFAULT 0, updated_at TEXT,
    PRIMARY KEY (account_id, date)
  );
  CREATE TABLE da_campaigns (
    id TEXT PRIMARY KEY, account_id TEXT, fb_account_id TEXT, name TEXT, status TEXT, objective TEXT, bid_strategy TEXT,
    daily_budget REAL, lifetime_budget REAL, budget_remaining REAL, start_time TEXT, created_time TEXT, updated_time TEXT,
    currency TEXT, updated_at TEXT
  );
  CREATE INDEX idx_da_campaigns_account ON da_campaigns(account_id);
  CREATE TABLE da_campaign_daily (
    campaign_id TEXT NOT NULL, date TEXT NOT NULL, spend REAL DEFAULT 0, impressions INTEGER DEFAULT 0,
    clicks INTEGER DEFAULT 0, link_clicks INTEGER DEFAULT 0, lpv INTEGER DEFAULT 0, ic INTEGER DEFAULT 0,
    purchases INTEGER DEFAULT 0, reach INTEGER DEFAULT 0, updated_at TEXT,
    PRIMARY KEY (campaign_id, date)
  );
  CREATE TABLE snapshots (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);

  -- H&W Hub ----------------------------------------------------------------
  CREATE TABLE hw_orders (
    id TEXT PRIMARY KEY, order_number TEXT, status TEXT, type TEXT, currency TEXT, is_test INTEGER DEFAULT 0,
    paid_at TEXT, created_at TEXT, updated_at TEXT, date TEXT, product TEXT, sku TEXT, offer_code TEXT, customer TEXT,
    gross REAL DEFAULT 0, net REAL DEFAULT 0, fee REAL DEFAULT 0, commission_type TEXT,
    clickid TEXT, utm_source TEXT, utm_campaign TEXT, utm_content TEXT, utm_term TEXT, utm_id TEXT, synced_at TEXT
  );
  CREATE INDEX idx_hw_orders_date ON hw_orders(date);
  CREATE INDEX idx_hw_orders_click ON hw_orders(clickid);
  CREATE TABLE hw_finance (
    id TEXT PRIMARY KEY, code TEXT, category TEXT, type TEXT, status TEXT, currency TEXT,
    gross REAL DEFAULT 0, net REAL DEFAULT 0, fee REAL DEFAULT 0, order_id TEXT,
    created_at TEXT, paid_at TEXT, release_at TEXT, canceled_at TEXT, is_retention INTEGER DEFAULT 0, synced_at TEXT
  );
  CREATE TABLE hw_events (id INTEGER PRIMARY KEY AUTOINCREMENT, received_at TEXT NOT NULL, source TEXT, payload TEXT);

  -- Lançamentos manuais ----------------------------------------------------
  CREATE TABLE expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, category TEXT NOT NULL, description TEXT,
    amount REAL NOT NULL, currency TEXT NOT NULL DEFAULT 'USD',
    recurrence TEXT NOT NULL DEFAULT 'none', recur_until TEXT, spread INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1, notes TEXT, created_at TEXT, updated_at TEXT
  );
  CREATE TABLE goals (month TEXT PRIMARY KEY, profit_target REAL, revenue_target REAL, spend_limit REAL);
  CREATE TABLE annotations (id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT);
  CREATE TABLE sessions (token TEXT PRIMARY KEY, created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
  `,
  // v2 — a meta guarda a moeda em que foi definida
  `ALTER TABLE goals ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';`,
  // v3 — horas por fonte de tráfego (a estimativa de custo atrasado só olha fontes pagas)
  `
  DROP TABLE rt_hourly;
  CREATE TABLE rt_hourly (
    date TEXT NOT NULL, hour INTEGER NOT NULL, source_id TEXT NOT NULL DEFAULT '',
    clicks INTEGER DEFAULT 0, lp_clicks INTEGER DEFAULT 0, ic INTEGER DEFAULT 0, purchases INTEGER DEFAULT 0,
    revenue REAL DEFAULT 0, cost REAL DEFAULT 0, synced_at TEXT,
    PRIMARY KEY (date, hour, source_id)
  );
  `,
  // v4 — gasto do Meta vindo do DirectAds: horas do RedTrack por campanha (para repartir o gasto do dia da conta
  //      de anúncio pelos dias do fuso do painel), marca de "dia fechado" e a tabela com o gasto já mesclado.
  `
  DROP TABLE rt_hourly;
  CREATE TABLE rt_hourly (
    date TEXT NOT NULL, hour INTEGER NOT NULL, source_id TEXT NOT NULL DEFAULT '', rt_campaign_id TEXT NOT NULL DEFAULT '',
    clicks INTEGER DEFAULT 0, lp_clicks INTEGER DEFAULT 0, ic INTEGER DEFAULT 0, purchases INTEGER DEFAULT 0,
    revenue REAL DEFAULT 0, cost REAL DEFAULT 0, synced_at TEXT,
    PRIMARY KEY (date, hour, source_id, rt_campaign_id)
  );
  CREATE INDEX idx_rt_hourly_campaign ON rt_hourly(rt_campaign_id, date);
  ALTER TABLE da_campaign_daily ADD COLUMN final INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE spend_adj (
    date TEXT NOT NULL, rt_campaign_id TEXT NOT NULL, spend REAL NOT NULL, rt_cost REAL NOT NULL DEFAULT 0,
    untracked INTEGER NOT NULL DEFAULT 0, open INTEGER NOT NULL DEFAULT 0, account_id TEXT, updated_at TEXT,
    PRIMARY KEY (date, rt_campaign_id)
  );
  CREATE INDEX IF NOT EXISTS idx_rt_daily_meta ON rt_daily(rt_campaign_id, date);
  `,
  // v5 — o dia do painel passa a seguir o fuso da conta de anúncio (antes copiava o fuso da conta do RedTrack).
  //      Os dados por dia são regravados no novo fuso na primeira sincronização (server/timezone.js).
  `UPDATE settings SET value = '"America/Los_Angeles"' WHERE key = 'general.timezone';`,
  // v6 — os dias passam a ser convertidos hora a hora aqui no painel (o parâmetro de fuso da API do RedTrack não é
  //      confiável): o que foi gravado antes é relido (server/timezone.js refaz tudo na próxima sincronização).
  `DELETE FROM settings WHERE key = 'general.timezone_applied';`,
  // v7 — vendas do H&W em tempo real (webhook/postback) e notificações push do próprio painel
  `
  ALTER TABLE hw_events ADD COLUMN event TEXT;
  ALTER TABLE hw_events ADD COLUMN kind TEXT;
  ALTER TABLE hw_events ADD COLUMN order_id TEXT;
  ALTER TABLE hw_events ADD COLUMN result TEXT;
  CREATE TABLE hw_notified (key TEXT PRIMARY KEY, at TEXT NOT NULL);
  CREATE TABLE push_subs (
    endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, label TEXT,
    created_at TEXT NOT NULL, last_ok TEXT, last_error TEXT, fails INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE push_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, kind TEXT, title TEXT, body TEXT, sent INTEGER DEFAULT 0, failed INTEGER DEFAULT 0);
  `,
  // v8 — VTurb (player da VSL): vídeos, números por dia e por origem de tráfego (UTM)
  `
  CREATE TABLE vt_players (
    id TEXT PRIMARY KEY, name TEXT, pitch_time INTEGER DEFAULT 0, duration INTEGER DEFAULT 0, created_at TEXT,
    product TEXT, product_manual INTEGER NOT NULL DEFAULT 0, updated_at TEXT
  );
  CREATE TABLE vt_daily (
    date TEXT NOT NULL, player_id TEXT NOT NULL,
    views INTEGER DEFAULT 0, visitors INTEGER DEFAULT 0, plays INTEGER DEFAULT 0, players INTEGER DEFAULT 0,
    finished INTEGER DEFAULT 0, clicks INTEGER DEFAULT 0, clickers INTEGER DEFAULT 0,
    over_pitch INTEGER DEFAULT 0, under_pitch INTEGER DEFAULT 0, conversions INTEGER DEFAULT 0, amount_usd REAL DEFAULT 0,
    engagement REAL DEFAULT 0, synced_at TEXT,
    PRIMARY KEY (date, player_id)
  );
  CREATE TABLE vt_origin_daily (
    date TEXT NOT NULL, player_id TEXT NOT NULL, qkey TEXT NOT NULL, qvalue TEXT NOT NULL,
    views INTEGER DEFAULT 0, visitors INTEGER DEFAULT 0, plays INTEGER DEFAULT 0, players INTEGER DEFAULT 0,
    finished INTEGER DEFAULT 0, clicks INTEGER DEFAULT 0, clickers INTEGER DEFAULT 0,
    over_pitch INTEGER DEFAULT 0, under_pitch INTEGER DEFAULT 0, conversions INTEGER DEFAULT 0, amount_usd REAL DEFAULT 0,
    engagement REAL DEFAULT 0, synced_at TEXT,
    PRIMARY KEY (date, player_id, qkey, qvalue)
  );
  CREATE INDEX idx_vt_origin_key ON vt_origin_daily(qkey, date);
  `,
  // v9 — VSL por clique: cada clique do RedTrack (anúncio, conjunto, campanha, posicionamento, país, aparelho) e o
  //      que aquele mesmo clique fez na VSL segundo o VTurb (o click ID do RedTrack viaja na URL como "rtkcid").
  `
  CREATE TABLE rt_clicks (
    id TEXT PRIMARY KEY, t TEXT NOT NULL, date TEXT NOT NULL, hour INTEGER NOT NULL DEFAULT 0, campaign_id TEXT,
    rt_campaign_id TEXT, rt_adgroup_id TEXT, rt_ad_id TEXT, rt_campaign TEXT, rt_adgroup TEXT, rt_ad TEXT,
    placement TEXT, country TEXT, os TEXT, device TEXT, browser TEXT
  );
  CREATE INDEX idx_rt_clicks_date ON rt_clicks(date);
  CREATE TABLE vt_clicks (
    clickid TEXT NOT NULL, player_id TEXT NOT NULL, date TEXT NOT NULL,
    viewed INTEGER DEFAULT 0, started INTEGER DEFAULT 0, finished INTEGER DEFAULT 0, clicked INTEGER DEFAULT 0,
    over_pitch INTEGER DEFAULT 0, conversions INTEGER DEFAULT 0, amount_usd REAL DEFAULT 0, watched REAL DEFAULT 0, synced_at TEXT,
    PRIMARY KEY (clickid, player_id, date)
  );
  CREATE INDEX idx_vt_clicks_player ON vt_clicks(player_id, date);
  UPDATE vt_daily SET amount_usd = amount_usd / 100.0;
  UPDATE vt_origin_daily SET amount_usd = amount_usd / 100.0;
  `,
  // v10 — conjuntos de anúncios do Meta (via DirectAds): é no conjunto que fica o lance (bid cap / cost cap).
  `
  CREATE TABLE da_adsets (
    id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, account_id TEXT, name TEXT, status TEXT, bid_amount REAL,
    daily_budget REAL, lifetime_budget REAL, optimization_goal TEXT, roas_floor REAL, currency TEXT, updated_at TEXT
  );
  CREATE INDEX idx_da_adsets_campaign ON da_adsets(campaign_id);
  `,
  // v11 — gatilhos de segurança: o que foi avisado/pausado, o estado de cada alerta e amostras do dia (gasto e cliques).
  `
  CREATE TABLE guard_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, rule TEXT NOT NULL, kind TEXT NOT NULL, mode TEXT NOT NULL,
    title TEXT, detail TEXT, level TEXT, target_id TEXT, target_name TEXT, account_id TEXT, campaign_id TEXT,
    result TEXT NOT NULL, error TEXT, numbers TEXT, undone_at TEXT
  );
  CREATE INDEX idx_guard_log_target ON guard_log(target_id, at);
  CREATE TABLE guard_state (key TEXT PRIMARY KEY, first_at TEXT, last_at TEXT, alerted_at TEXT, acted_at TEXT);
  CREATE TABLE guard_samples (at TEXT PRIMARY KEY, date TEXT NOT NULL, spend REAL DEFAULT 0, meta_clicks INTEGER DEFAULT 0, rt_clicks INTEGER DEFAULT 0);
  `,
  // v12 — alertas que você tirou da visão geral (continuam na aba Alertas até se resolverem).
  `
  CREATE TABLE alert_dismissed (id TEXT PRIMARY KEY, at TEXT NOT NULL, title TEXT);
  `,
  // v13 — ações feitas no Meta pelo Claude (conector MCP) ou pelo painel: status, orçamento e lance, com o valor
  // de antes para poder desfazer.
  `
  CREATE TABLE actions_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, origin TEXT NOT NULL, kind TEXT NOT NULL, level TEXT NOT NULL,
    target_id TEXT NOT NULL, target_name TEXT, account_id TEXT, campaign_id TEXT, adset_id TEXT,
    before TEXT, after TEXT, result TEXT NOT NULL, error TEXT, reason TEXT, undo_of INTEGER, undone_at TEXT, undone_by INTEGER
  );
  CREATE INDEX idx_actions_log_target ON actions_log(target_id, at);
  `,
  // v14 — vendas do H&W que chegaram sem o clique do RedTrack (checkout de terceiros, ex.: BuyGoods): o clique que o
  // painel achou pelo checkout e o postback que ele mandou ao RedTrack (ver attrib.js).
  `
  CREATE TABLE hw_attrib (
    order_id TEXT PRIMARY KEY, first_at TEXT NOT NULL, at TEXT NOT NULL, status TEXT NOT NULL, clickid TEXT, method TEXT,
    conv_type TEXT, conv_time TEXT, gap_s INTEGER, candidates INTEGER DEFAULT 0, amount REAL, response TEXT, tries INTEGER DEFAULT 0
  );
  CREATE INDEX idx_hw_attrib_click ON hw_attrib(clickid);
  `,
  // v15 — tela "Ao vivo": provedor de internet e tipo de conexão de cada conversão (para separar checkouts de servidores/
  // robôs dos de gente) e a marca de duplicada do RedTrack. Só o provedor — o IP da pessoa não é guardado.
  `
  ALTER TABLE rt_conversions ADD COLUMN isp TEXT;
  ALTER TABLE rt_conversions ADD COLUMN conn TEXT;
  ALTER TABLE rt_conversions ADD COLUMN dup TEXT;
  `,
  // v16 — identificação direta do player pela chave VTurb recebida em sub12 no RedTrack.
  // 'pending' distingue histórico ainda não relido de conversões realmente sem chave.
  `
  ALTER TABLE rt_conversions ADD COLUMN vsl_player_id TEXT NOT NULL DEFAULT '';
  ALTER TABLE rt_conversions ADD COLUMN vsl_key_status TEXT NOT NULL DEFAULT 'pending';
  CREATE INDEX idx_rt_conv_vsl_date ON rt_conversions(vsl_player_id, date);
  `,
  // v17 — exclusão da aba Alertas, sem apagar o histórico nem desativar os gatilhos.
  `
  CREATE TABLE alert_deleted (
    source TEXT NOT NULL CHECK (source IN ('alert', 'guard')), id TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (source, id)
  );
  `,
  // v18 — uma linha por abertura de página; sinais periódicos atualizam a mesma linha.
  `
  CREATE TABLE page_visits (
    id TEXT PRIMARY KEY, site TEXT NOT NULL, page TEXT NOT NULL, referrer TEXT NOT NULL,
    source TEXT NOT NULL, medium TEXT NOT NULL, campaign TEXT NOT NULL, content TEXT NOT NULL,
    clickid TEXT NOT NULL, device TEXT NOT NULL, browser TEXT NOT NULL,
    first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, seq INTEGER NOT NULL,
    elapsed_ms INTEGER NOT NULL DEFAULT 0, visible_ms INTEGER NOT NULL DEFAULT 0,
    active_ms INTEGER NOT NULL DEFAULT 0, raw_elapsed INTEGER NOT NULL DEFAULT 0,
    raw_visible INTEGER NOT NULL DEFAULT 0, raw_active INTEGER NOT NULL DEFAULT 0,
    visible INTEGER NOT NULL, active INTEGER NOT NULL, closed INTEGER NOT NULL,
    scroll INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0,
    last_action_at INTEGER, clarity INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX idx_page_visits_last ON page_visits(last_at);
  CREATE INDEX idx_page_visits_first ON page_visits(first_at);
  `,
  // v19 — origem da entrada e evidência durável de saída para checkout (sem query/PII).
  `
  ALTER TABLE page_visits ADD COLUMN from_page TEXT NOT NULL DEFAULT '';
  CREATE INDEX idx_page_visits_page_first ON page_visits(page, first_at);
  CREATE TABLE page_checkouts (
    visit_id TEXT NOT NULL, n INTEGER NOT NULL, site TEXT NOT NULL,
    page TEXT NOT NULL, kind TEXT NOT NULL, from_page TEXT NOT NULL,
    clickid TEXT NOT NULL, kit TEXT NOT NULL, at INTEGER NOT NULL, entry_at INTEGER NOT NULL,
    PRIMARY KEY (visit_id, n)
  );
  CREATE INDEX idx_page_checkouts_click_at ON page_checkouts(clickid, at);
  CREATE INDEX idx_page_checkouts_kind_at ON page_checkouts(kind, at);
  `,
  // v20 — saída durável de push por aparelho e recibos do coletor independente.
  `
  CREATE TABLE push_queue (
    key TEXT PRIMARY KEY, kind TEXT NOT NULL, order_id TEXT NOT NULL,
    message TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, log_id INTEGER
  );
  CREATE TABLE push_deliveries (
    notice_key TEXT NOT NULL REFERENCES push_queue(key) ON DELETE CASCADE,
    device_id TEXT NOT NULL, label TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, lease_until INTEGER NOT NULL DEFAULT 0,
    last_error TEXT, accepted_at TEXT, PRIMARY KEY(notice_key, device_id)
  );
  CREATE INDEX idx_push_delivery_due ON push_deliveries(state, next_at);
  CREATE TABLE hw_receipts (id TEXT PRIMARY KEY, received_at TEXT NOT NULL);
  `,
  // v21 — une o clique da página ao LP click distinto gerado pelo RedTrack em listicles.
  `
  ALTER TABLE page_checkouts ADD COLUMN checkout_key TEXT NOT NULL DEFAULT '';
  CREATE UNIQUE INDEX idx_page_checkouts_key ON page_checkouts(checkout_key) WHERE checkout_key != '';
  ALTER TABLE rt_conversions ADD COLUMN checkout_key TEXT NOT NULL DEFAULT '';
  ALTER TABLE rt_conversions ADD COLUMN checkout_key_status TEXT NOT NULL DEFAULT 'missing';
  CREATE INDEX idx_rt_conv_checkout_key ON rt_conversions(checkout_key) WHERE checkout_key != '';
  `,
  // v22 — gastos oficiais Meta, isolados do tracking e das leituras DirectAds.
  `
  CREATE TABLE meta_spend_accounts (
    id TEXT PRIMARY KEY, da_id TEXT, name TEXT, timezone TEXT, currency TEXT,
    attempted_at TEXT, succeeded_at TEXT, error TEXT
  );
  CREATE TABLE meta_spend_campaigns (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, name TEXT);
  CREATE TABLE meta_spend_days (
    account_id TEXT NOT NULL, date TEXT NOT NULL, panel_tz TEXT NOT NULL, fetched_at TEXT NOT NULL,
    PRIMARY KEY (account_id, date, panel_tz)
  );
  CREATE TABLE meta_spend_hourly (
    account_id TEXT NOT NULL, date TEXT NOT NULL, hour INTEGER NOT NULL, panel_tz TEXT NOT NULL,
    campaign_id TEXT NOT NULL, spend REAL NOT NULL,
    PRIMARY KEY (account_id, date, hour, panel_tz, campaign_id)
  );
  CREATE INDEX idx_meta_spend_period ON meta_spend_hourly(panel_tz, date);
  CREATE TABLE meta_spend_checks (
    account_id TEXT NOT NULL, date TEXT NOT NULL, hourly_spend REAL NOT NULL, daily_spend REAL NOT NULL,
    fetched_at TEXT NOT NULL, closed INTEGER NOT NULL,
    PRIMARY KEY (account_id, date)
  );
  `,
  // v23 — estado atual das contas Meta e mudanças efetivamente observadas.
  `
  CREATE TABLE meta_account_health (
    account_id TEXT PRIMARY KEY, da_id TEXT, name TEXT,
    account_status INTEGER, disable_reason INTEGER, checks TEXT NOT NULL DEFAULT '[]',
    checked_at TEXT, attempted_at TEXT, checks_at TEXT, checks_error TEXT,
    error TEXT, error_code INTEGER, changed_at TEXT, occurrence INTEGER
  );
  CREATE TABLE meta_account_health_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, name TEXT,
    observed_at TEXT NOT NULL, kind TEXT NOT NULL, account_status INTEGER,
    disable_reason INTEGER, checks TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX idx_meta_health_history ON meta_account_health_history(account_id, id);
  `,
  // v24 — Mesa Meta: observações, decisões e resultados preservados para o histórico.
  `
  CREATE TABLE mesa_state (campaign_id TEXT PRIMARY KEY, observed_at TEXT NOT NULL, snapshot TEXT NOT NULL);
  CREATE TABLE mesa_campaigns(campaign_id TEXT PRIMARY KEY,lane TEXT NOT NULL DEFAULT '',batch TEXT NOT NULL DEFAULT '');
  CREATE TABLE mesa_trials(id TEXT PRIMARY KEY,name TEXT NOT NULL,at TEXT NOT NULL,timezone TEXT NOT NULL,arms TEXT NOT NULL,outcome TEXT);
  CREATE TABLE mesa_events (
    id INTEGER PRIMARY KEY, event_key TEXT NOT NULL UNIQUE, campaign_id TEXT NOT NULL,
    at TEXT NOT NULL, date TEXT NOT NULL, timezone TEXT NOT NULL, kind TEXT NOT NULL,
    name TEXT NOT NULL, snapshot TEXT, action_id INTEGER, outcome TEXT
  );
  CREATE INDEX idx_mesa_history ON mesa_events(date,id);
  CREATE INDEX idx_mesa_campaign ON mesa_events(campaign_id,at);
  CREATE INDEX idx_mesa_open ON mesa_events(at) WHERE outcome IS NULL;
  CREATE INDEX idx_action_campaign_time ON actions_log(campaign_id,at);
  CREATE INDEX idx_mesa_hourly ON meta_spend_hourly(campaign_id,panel_tz,date,hour);
  CREATE INDEX idx_mesa_sales ON rt_conversions(rt_campaign_id,conv_time) WHERE is_purchase=1;
  CREATE INDEX idx_mesa_click_time ON rt_clicks(rt_campaign_id,t);
  CREATE TABLE mesa_action_queue(action_id INTEGER PRIMARY KEY,snapshot TEXT);
  CREATE TRIGGER mesa_action_added AFTER INSERT ON actions_log WHEN NEW.result='ok' BEGIN
    INSERT OR IGNORE INTO mesa_action_queue VALUES(NEW.id,(SELECT snapshot FROM mesa_state WHERE campaign_id=NEW.campaign_id));
  END;
  CREATE TRIGGER mesa_action_confirmed AFTER UPDATE OF result ON actions_log WHEN NEW.result='ok' AND OLD.result!='ok' BEGIN
    INSERT OR IGNORE INTO mesa_action_queue VALUES(NEW.id,(SELECT snapshot FROM mesa_state WHERE campaign_id=NEW.campaign_id));
  END;
  `,
  // v25 — histórico de faturamento oficial, isolado das tabelas de gasto.
  `
  CREATE TABLE meta_billing_accounts (
    account_id TEXT PRIMARY KEY, name TEXT NOT NULL, last_attempt INTEGER, access TEXT, retry_at INTEGER
  );
  CREATE TABLE meta_billing_periods (start INTEGER PRIMARY KEY, end INTEGER NOT NULL);
  CREATE TABLE meta_billing_windows (
    account_id TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, covered INTEGER,
    query_end INTEGER, cursor TEXT, PRIMARY KEY(account_id,start)
  );
  CREATE TABLE meta_billing_events (
    id INTEGER PRIMARY KEY, account_id TEXT NOT NULL, event_key TEXT NOT NULL, at INTEGER NOT NULL,
    kind TEXT NOT NULL, reference TEXT, currency TEXT, minor INTEGER, UNIQUE(account_id,event_key)
  );
  CREATE INDEX idx_billing_recent ON meta_billing_events(at DESC,id DESC);
  CREATE INDEX idx_billing_account ON meta_billing_events(account_id,at DESC,id DESC);
  `,
  // v26 — organização interna das contas: sem linha = em operação. Não espelha nem altera status da Meta.
  `
  CREATE TABLE account_scope (
    account_key TEXT PRIMARY KEY, scope TEXT NOT NULL CHECK (scope = 'historical'),
    set_at TEXT NOT NULL, origin TEXT NOT NULL, note TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE account_scope_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, account_key TEXT NOT NULL, name TEXT, scope TEXT NOT NULL,
    at TEXT NOT NULL, origin TEXT NOT NULL, note TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX idx_account_scope_log ON account_scope_log(account_key, id);
  `,
  // v27 — limite diário de gasto informado por conta. A Meta não entrega esse limite pela API; o valor é digitado no painel.
  `
  CREATE TABLE account_limits (
    account_key TEXT PRIMARY KEY, daily_limit REAL NOT NULL CHECK (daily_limit > 0),
    set_at TEXT NOT NULL, origin TEXT NOT NULL, note TEXT NOT NULL DEFAULT ''
  );
  `,
  // v28 — gasto oficial da Meta por país, por campanha e dia da conta (Detalhamento › País). Usado no Explorador.
  `
  CREATE TABLE meta_spend_country (
    account_id TEXT NOT NULL, campaign_id TEXT NOT NULL, date TEXT NOT NULL, country TEXT NOT NULL,
    spend REAL NOT NULL DEFAULT 0, impressions INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
    PRIMARY KEY (campaign_id, date, country)
  );
  CREATE INDEX idx_meta_spend_country_date ON meta_spend_country(date);
  CREATE INDEX idx_meta_spend_country_account ON meta_spend_country(account_id, date);
  `,
  // v29 — Meta: entrega por anúncio e dia da conta (impressões, cliques, visualizações da página) e gasto por
  // posicionamento e região. Alimenta as colunas de entrega em Campanhas e os recortes do Explorador.
  `
  CREATE TABLE meta_delivery_daily (
    account_id TEXT NOT NULL, campaign_id TEXT NOT NULL, adset_id TEXT NOT NULL, ad_id TEXT NOT NULL, date TEXT NOT NULL,
    spend REAL NOT NULL DEFAULT 0, impressions INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0,
    link_clicks INTEGER NOT NULL DEFAULT 0, lpv INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
    PRIMARY KEY (ad_id, date)
  );
  CREATE INDEX idx_meta_delivery_date ON meta_delivery_daily(date);
  CREATE INDEX idx_meta_delivery_account ON meta_delivery_daily(account_id, date);
  CREATE TABLE meta_spend_breakdown (
    account_id TEXT NOT NULL, campaign_id TEXT NOT NULL, date TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL,
    spend REAL NOT NULL DEFAULT 0, impressions INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
    PRIMARY KEY (campaign_id, date, kind, key)
  );
  CREATE INDEX idx_meta_spend_breakdown_kind ON meta_spend_breakdown(kind, date);
  CREATE INDEX idx_meta_spend_breakdown_account ON meta_spend_breakdown(account_id, kind, date);
  `,
  // v30 — Meta: situação de cada anúncio (rejeitado, com problema, ativo), motivo, problemas de veiculação e domínio.
  `
  CREATE TABLE meta_ad_review (
    ad_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, campaign_id TEXT NOT NULL, adset_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL, domain TEXT NOT NULL DEFAULT '', reasons TEXT NOT NULL DEFAULT '[]', reason_text TEXT NOT NULL DEFAULT '',
    issues TEXT NOT NULL DEFAULT '[]', updated_time TEXT, rejected_at TEXT, checked_at TEXT NOT NULL
  );
  CREATE INDEX idx_meta_ad_review_campaign ON meta_ad_review(campaign_id);
  CREATE INDEX idx_meta_ad_review_account ON meta_ad_review(account_id);
  CREATE INDEX idx_meta_ad_review_rejected ON meta_ad_review(status, rejected_at);
  `,
  // v31 — organização da contingência: planilhas de cartões, BMs, perfis, páginas e domínios (org_assets), dados
  // administrativos de cada conta (account_org) e o cartão e a BM dona lidos da Meta (meta_account_funding).
  // Do cartão só se guarda a bandeira e os 4 últimos dígitos, como a Meta informa. Nada aqui é enviado à Meta.
  `
  CREATE TABLE org_assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', external_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '', data TEXT NOT NULL DEFAULT '{}', note TEXT NOT NULL DEFAULT '', origin TEXT NOT NULL DEFAULT 'painel',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_org_assets_kind ON org_assets(kind, external_id);
  CREATE TABLE account_org (
    account_key TEXT PRIMARY KEY, code TEXT NOT NULL DEFAULT '', card_id INTEGER, stage TEXT NOT NULL DEFAULT '', supplier TEXT NOT NULL DEFAULT '',
    acquired_at TEXT NOT NULL DEFAULT '', cost REAL, shared_main INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
  );
  CREATE TABLE meta_account_funding (
    account_id TEXT PRIMARY KEY, display TEXT NOT NULL DEFAULT '', informed INTEGER NOT NULL DEFAULT 0, business_id TEXT NOT NULL DEFAULT '',
    business_name TEXT NOT NULL DEFAULT '', created_time TEXT, checked_at TEXT, seen_at TEXT, error TEXT
  );
  CREATE TABLE meta_account_funding_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, display TEXT NOT NULL, observed_at TEXT NOT NULL
  );
  CREATE INDEX idx_meta_account_funding_log ON meta_account_funding_log(account_id, id);
  `,
  // v32 — biblioteca de criativos (o que não cabe no nome: ângulo, gancho, formato, editor, origem, situação) e
  // início da segunda versão do padrão de nomes: vale para campanhas criadas a partir de 19/11/2026.
  `
  CREATE TABLE creative_library (
    code TEXT PRIMARY KEY, angle TEXT NOT NULL DEFAULT '', hook TEXT NOT NULL DEFAULT '', format TEXT NOT NULL DEFAULT '', editor TEXT NOT NULL DEFAULT '',
    origin TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_on TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
  );
  INSERT OR REPLACE INTO settings (key, value) VALUES ('naming.since', '"2026-11-19"');
  `,
  // v33 — Ao vivo: página exibida dentro de outro domínio (o endereço do anúncio mostra a VSL sem redirecionar).
  // page continua sendo a página original; shown guarda o endereço em que ela apareceu ('' = no próprio endereço).
  `
  ALTER TABLE page_visits ADD COLUMN shown TEXT NOT NULL DEFAULT '';
  ALTER TABLE page_checkouts ADD COLUMN shown TEXT NOT NULL DEFAULT '';
  CREATE INDEX idx_page_visits_clickid ON page_visits(clickid) WHERE clickid != '';
  `,
  // v34 — Saúde das páginas. O script da página passa a informar tempos de carregamento, erros, player do vídeo e
  // toques (mapa de calor); o servidor confere as páginas de tempos em tempos (page_checks) e guarda quando o arquivo
  // de uma página muda (page_changes). sv = versão do script que mediu a visita (0 = visita anterior a estas medidas).
  `
  ALTER TABLE page_visits ADD COLUMN sv INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE page_visits ADD COLUMN ttfb_ms INTEGER;
  ALTER TABLE page_visits ADD COLUMN fcp_ms INTEGER;
  ALTER TABLE page_visits ADD COLUMN lcp_ms INTEGER;
  ALTER TABLE page_visits ADD COLUMN dcl_ms INTEGER;
  ALTER TABLE page_visits ADD COLUMN load_ms INTEGER;
  ALTER TABLE page_visits ADD COLUMN cls INTEGER;
  ALTER TABLE page_visits ADD COLUMN vw INTEGER;
  ALTER TABLE page_visits ADD COLUMN vh INTEGER;
  ALTER TABLE page_visits ADD COLUMN doc_h INTEGER;
  ALTER TABLE page_visits ADD COLUMN net TEXT NOT NULL DEFAULT '';
  ALTER TABLE page_visits ADD COLUMN js_errors INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE page_visits ADD COLUMN res_errors INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE page_visits ADD COLUMN err_sample TEXT NOT NULL DEFAULT '';
  ALTER TABLE page_visits ADD COLUMN has_player INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE page_visits ADD COLUMN buttons INTEGER;
  ALTER TABLE page_visits ADD COLUMN player_ms INTEGER;
  ALTER TABLE page_visits ADD COLUMN play_ms INTEGER;
  ALTER TABLE page_visits ADD COLUMN offer_ms INTEGER;
  ALTER TABLE page_visits ADD COLUMN video_max INTEGER;
  ALTER TABLE page_visits ADD COLUMN video_dur INTEGER;
  ALTER TABLE page_visits ADD COLUMN pitch_s INTEGER;
  ALTER TABLE page_visits ADD COLUMN player_ratio INTEGER;
  CREATE TABLE page_taps (
    visit_id TEXT NOT NULL, n INTEGER NOT NULL, at INTEGER NOT NULL, page TEXT NOT NULL, vw INTEGER NOT NULL DEFAULT 0,
    x INTEGER NOT NULL, y INTEGER NOT NULL, doc_h INTEGER NOT NULL DEFAULT 0, anchor TEXT NOT NULL DEFAULT '', rx INTEGER, ry INTEGER,
    kind TEXT NOT NULL DEFAULT '', label TEXT NOT NULL DEFAULT '', rage INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (visit_id, n)
  );
  CREATE INDEX idx_page_taps_page_at ON page_taps(page, at);
  CREATE TABLE page_checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, target TEXT NOT NULL, kind TEXT NOT NULL, ok INTEGER NOT NULL,
    status INTEGER, ms INTEGER, ttfb_ms INTEGER, bytes INTEGER, detail TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX idx_page_checks_kind_target_at ON page_checks(kind, target, at);
  CREATE INDEX idx_page_checks_at ON page_checks(at);
  CREATE TABLE page_changes (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, page TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '');
  CREATE INDEX idx_page_changes_at ON page_changes(at);
  `,
  // 35 — pagamentos que falharam no checkout (aviso ORDER_FAILED do webhook do H&W) e o que só o webhook completo traz
  //      de cada pedido: plataforma de pagamento, kit comprado e data de liberação da comissão. Sem dados do comprador.
  `
  ALTER TABLE hw_orders ADD COLUMN platform TEXT NOT NULL DEFAULT '';
  ALTER TABLE hw_orders ADD COLUMN kit TEXT NOT NULL DEFAULT '';
  ALTER TABLE hw_orders ADD COLUMN release_at TEXT NOT NULL DEFAULT '';
  CREATE TABLE hw_failed (
    order_id TEXT PRIMARY KEY, order_number TEXT NOT NULL DEFAULT '', failed_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT '', date TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT '', product TEXT NOT NULL DEFAULT '', currency TEXT NOT NULL DEFAULT 'USD', is_test INTEGER NOT NULL DEFAULT 0,
    clickid TEXT NOT NULL DEFAULT '', utm_source TEXT NOT NULL DEFAULT '', utm_campaign TEXT NOT NULL DEFAULT '', utm_term TEXT NOT NULL DEFAULT '',
    utm_content TEXT NOT NULL DEFAULT '', utm_id TEXT NOT NULL DEFAULT '', referrer TEXT NOT NULL DEFAULT '',
    event TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', tries INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX idx_hw_failed_date ON hw_failed(date);
  CREATE INDEX idx_hw_failed_click ON hw_failed(clickid);
  `,
  // 36 — VSL da conversão quando a chave da VTurb (sub12) não veio: vínculo pelo clique da página (ver vsl-page.js).
  `
  CREATE TABLE vsl_page_attrib (conv_id TEXT PRIMARY KEY, player_id TEXT NOT NULL, clickid TEXT NOT NULL DEFAULT '', at TEXT NOT NULL);
  CREATE INDEX idx_vsl_page_attrib_player ON vsl_page_attrib(player_id);
  `,
  // 37 — regras do Gerenciador de campanhas (ativar/pausar por horário ou por resultado) e o registro do que fizeram.
  `
  CREATE TABLE campaign_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, action TEXT NOT NULL, kind TEXT NOT NULL,
    spec TEXT NOT NULL, targets TEXT NOT NULL, state TEXT NOT NULL DEFAULT '{}', origin TEXT NOT NULL DEFAULT 'painel',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_run_at TEXT, last_result TEXT
  );
  CREATE TABLE campaign_rule_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, rule_id INTEGER NOT NULL, rule_name TEXT NOT NULL DEFAULT '', campaign_id TEXT NOT NULL DEFAULT '',
    campaign_name TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, result TEXT NOT NULL, detail TEXT
  );
  CREATE INDEX idx_campaign_rule_log_at ON campaign_rule_log(at);
  `,
  // 38 — gasto oficial do NewsBreak lido da API de anúncios: por hora, conta e campanha (dia do painel), e os dias lidos.
  `
  CREATE TABLE nb_spend_hourly (
    panel_tz TEXT NOT NULL, date TEXT NOT NULL, hour INTEGER NOT NULL, account_id TEXT NOT NULL DEFAULT '', campaign_id TEXT NOT NULL DEFAULT '',
    campaign TEXT NOT NULL DEFAULT '', spend REAL NOT NULL DEFAULT 0, impressions INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (panel_tz, date, hour, account_id, campaign_id)
  );
  CREATE TABLE nb_spend_days (
    panel_tz TEXT NOT NULL, date TEXT NOT NULL, spend REAL NOT NULL DEFAULT 0, rows INTEGER NOT NULL DEFAULT 0, data_source TEXT NOT NULL DEFAULT '',
    fetched_at TEXT NOT NULL, PRIMARY KEY (panel_tz, date)
  );
  `,
  // 39 — campanhas, conjuntos e anúncios do NewsBreak (status, orçamento, lance e revisão), lidos da API de anúncios.
  `
  CREATE TABLE nb_campaigns (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', objective TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '',
    online_status TEXT NOT NULL DEFAULT '', budget REAL, created_at TEXT, updated_at TEXT, checked_at TEXT NOT NULL
  );
  CREATE TABLE nb_adsets (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL DEFAULT '', campaign_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '',
    online_status TEXT NOT NULL DEFAULT '', budget REAL, budget_type TEXT NOT NULL DEFAULT '', bid_type TEXT NOT NULL DEFAULT '', bid REAL, delivery_rate TEXT NOT NULL DEFAULT '',
    created_at TEXT, updated_at TEXT, checked_at TEXT NOT NULL
  );
  CREATE TABLE nb_ads (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL DEFAULT '', campaign_id TEXT NOT NULL DEFAULT '', adset_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '', audit_status TEXT NOT NULL DEFAULT '', online_status TEXT NOT NULL DEFAULT '', status_txt TEXT NOT NULL DEFAULT '', domain TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL DEFAULT '', created_at TEXT, updated_at TEXT, rejected_at TEXT, checked_at TEXT NOT NULL
  );
  CREATE INDEX idx_nb_ads_campaign ON nb_ads(campaign_id);
  CREATE INDEX idx_nb_adsets_campaign ON nb_adsets(campaign_id);
  `,
  // 40 — Estúdio de criativos: produtos (resumo da oferta), avatares, ângulos e imagens geradas pela API da OpenAI.
  `
  CREATE TABLE studio_products (
    code TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', context TEXT NOT NULL DEFAULT '', brief TEXT NOT NULL DEFAULT '{}', ref_file TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
  );
  CREATE TABLE studio_avatars (
    id INTEGER PRIMARY KEY AUTOINCREMENT, product TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', data TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
  );
  CREATE TABLE studio_angles (
    id INTEGER PRIMARY KEY AUTOINCREMENT, product TEXT NOT NULL, avatar_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', hook TEXT NOT NULL DEFAULT '', primary_text TEXT NOT NULL DEFAULT '',
    headline TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );
  CREATE TABLE studio_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT, product TEXT NOT NULL, avatar_id INTEGER NOT NULL DEFAULT 0, angle_id INTEGER NOT NULL DEFAULT 0, format TEXT NOT NULL DEFAULT '', variation INTEGER NOT NULL DEFAULT 1,
    prompt TEXT NOT NULL DEFAULT '', size TEXT NOT NULL DEFAULT '', ratio TEXT NOT NULL DEFAULT '', quality TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'queued',
    error TEXT NOT NULL DEFAULT '', file TEXT NOT NULL DEFAULT '', bytes INTEGER NOT NULL DEFAULT 0, cost REAL, rating TEXT NOT NULL DEFAULT '', code TEXT NOT NULL DEFAULT '', batch TEXT NOT NULL DEFAULT '',
    day TEXT NOT NULL DEFAULT '', origin TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, finished_at TEXT
  );
  CREATE INDEX idx_studio_images_product ON studio_images(product, id);
  CREATE INDEX idx_studio_images_status ON studio_images(status);
  CREATE INDEX idx_studio_angles_avatar ON studio_angles(avatar_id);
  `,
  // 41 — Estúdio: criativos validados enviados pelo usuário (para variações e como referência) e a origem de cada imagem.
  `
  CREATE TABLE studio_validated (
    id INTEGER PRIMARY KEY AUTOINCREMENT, product TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', code TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', file TEXT NOT NULL DEFAULT '',
    bytes INTEGER NOT NULL DEFAULT 0, analysis TEXT NOT NULL DEFAULT '{}', analyzed_at TEXT, learn INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
  );
  CREATE INDEX idx_studio_validated_product ON studio_validated(product, id);
  ALTER TABLE studio_images ADD COLUMN ref_id INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE studio_images ADD COLUMN use_ref INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE studio_images ADD COLUMN label TEXT NOT NULL DEFAULT '';
  `,
  // 42 — Estúdio: transcrições de áudio e vídeo (VSL, criativos) feitas pela AssemblyAI.
  `
  CREATE TABLE studio_transcripts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, product TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'file', url TEXT NOT NULL DEFAULT '', send_url TEXT NOT NULL DEFAULT '',
    bytes INTEGER NOT NULL DEFAULT 0, language TEXT NOT NULL DEFAULT 'auto', detected TEXT NOT NULL DEFAULT '', aai_id TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'uploading',
    error TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '', duration REAL, created_at TEXT NOT NULL, finished_at TEXT
  );
  CREATE INDEX idx_studio_transcripts_product ON studio_transcripts(product, id);
  `,
  // 43 — Avisos diretos de vendas e eventos de ofertas fora do H&W (postback da Everflow para o painel). Sem dados do comprador.
  `
  CREATE TABLE direct_events (
    key TEXT PRIMARY KEY, received_at TEXT NOT NULL, date TEXT NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL, event TEXT NOT NULL DEFAULT '', clickid TEXT NOT NULL DEFAULT '',
    transaction_id TEXT NOT NULL DEFAULT '', conversion_id TEXT NOT NULL DEFAULT '', payout REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD', offer_id TEXT NOT NULL DEFAULT '',
    offer TEXT NOT NULL DEFAULT '', url_id TEXT NOT NULL DEFAULT '', order_id TEXT NOT NULL DEFAULT '', country TEXT NOT NULL DEFAULT '', os TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX idx_direct_events_click ON direct_events(clickid);
  CREATE INDEX idx_direct_events_date ON direct_events(date, kind);
  `,
  // 44 — Estúdio: arquivo de referências do mercado (anúncios da biblioteca do GetHookd guardados pelo usuário). product vazio = vale para todos.
  `
  CREATE TABLE studio_swipes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ad_id INTEGER NOT NULL, product TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'vsl', brand TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '', landing TEXT NOT NULL DEFAULT '', page_type TEXT NOT NULL DEFAULT '', cta TEXT NOT NULL DEFAULT '', format TEXT NOT NULL DEFAULT '', start_date TEXT NOT NULL DEFAULT '',
    days_active INTEGER, active INTEGER NOT NULL DEFAULT 0, used_count INTEGER, score TEXT NOT NULL DEFAULT '', spend TEXT NOT NULL DEFAULT '', share_url TEXT NOT NULL DEFAULT '', media_url TEXT NOT NULL DEFAULT '',
    file TEXT NOT NULL DEFAULT '', analysis TEXT NOT NULL DEFAULT '{}', analyzed_at TEXT, note TEXT NOT NULL DEFAULT '', learn INTEGER NOT NULL DEFAULT 1, query TEXT NOT NULL DEFAULT '', added_at TEXT NOT NULL,
    UNIQUE(ad_id, product)
  );
  CREATE INDEX idx_studio_swipes_product ON studio_swipes(product, category, id);
  `,
  // 45 — Estúdio: cada criativo validado diz o formato, o ângulo e o avatar (as três peças do conceito).
  `
  ALTER TABLE studio_validated ADD COLUMN format TEXT NOT NULL DEFAULT '';
  ALTER TABLE studio_validated ADD COLUMN angle TEXT NOT NULL DEFAULT '';
  ALTER TABLE studio_validated ADD COLUMN avatar TEXT NOT NULL DEFAULT '';
  `,
  // 46 — Rastreio de criativos: imagem de cada anúncio (código da Meta), cópia da imagem e o vínculo com o criativo do Estúdio.
  `
  CREATE TABLE meta_ad_images (
    ad_id TEXT NOT NULL, hash TEXT NOT NULL, pos INTEGER NOT NULL DEFAULT 0, account_id TEXT NOT NULL DEFAULT '', seen_at TEXT NOT NULL,
    PRIMARY KEY (ad_id, hash)
  );
  CREATE INDEX idx_meta_ad_images_hash ON meta_ad_images(hash);
  CREATE TABLE meta_images (
    hash TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', width INTEGER, height INTEGER, created_time TEXT, account_id TEXT,
    file TEXT NOT NULL DEFAULT '', tried_at TEXT, seen_at TEXT NOT NULL
  );
  CREATE TABLE studio_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT, creative TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL,
    origin TEXT NOT NULL DEFAULT 'manual', created_at TEXT NOT NULL, UNIQUE(kind, value)
  );
  CREATE INDEX idx_studio_links_creative ON studio_links(creative);
  `,
  // 47 — Estúdio: textos principais (primary text) validados e criados, ligados ao criativo e ao ângulo.
  `
  CREATE TABLE studio_texts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, product TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'validated',
    body TEXT NOT NULL, headline TEXT NOT NULL DEFAULT '', body_pt TEXT NOT NULL DEFAULT '', angle TEXT NOT NULL DEFAULT '', avatar TEXT NOT NULL DEFAULT '',
    creative TEXT NOT NULL DEFAULT '', parent_id INTEGER NOT NULL DEFAULT 0, vtype TEXT NOT NULL DEFAULT '', change_note TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
    learn INTEGER NOT NULL DEFAULT 0, origin TEXT NOT NULL DEFAULT 'painel', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_studio_texts_product ON studio_texts(product, id);
  `,
  // 48 — Rastreio do texto principal: os textos de cada anúncio da Meta e a entrega por texto (quebra body_asset).
  `
  CREATE TABLE meta_texts (hash TEXT PRIMARY KEY, body TEXT NOT NULL, chars INTEGER NOT NULL DEFAULT 0, seen_at TEXT NOT NULL);
  CREATE TABLE meta_ad_texts (
    ad_id TEXT NOT NULL, hash TEXT NOT NULL, pos INTEGER NOT NULL DEFAULT 0, account_id TEXT NOT NULL DEFAULT '', seen_at TEXT NOT NULL,
    PRIMARY KEY (ad_id, hash)
  );
  CREATE INDEX idx_meta_ad_texts_hash ON meta_ad_texts(hash);
  CREATE TABLE meta_text_daily (
    account_id TEXT NOT NULL, ad_id TEXT NOT NULL, date TEXT NOT NULL, hash TEXT NOT NULL, spend REAL NOT NULL DEFAULT 0, impressions INTEGER NOT NULL DEFAULT 0,
    link_clicks INTEGER NOT NULL DEFAULT 0, purchases INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
    PRIMARY KEY (ad_id, date, hash)
  );
  CREATE INDEX idx_meta_text_daily_account ON meta_text_daily(account_id, date);
  `,
  // 49 — Gerenciador: status próprio de cada anúncio (ligado/pausado) e os conjuntos lidos da Meta, para pausar e ativar nos três níveis.
  `
  ALTER TABLE meta_ad_review ADD COLUMN own_status TEXT NOT NULL DEFAULT '';
  CREATE TABLE meta_adsets (
    adset_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, campaign_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '', effective_status TEXT NOT NULL DEFAULT '', checked_at TEXT NOT NULL
  );
  CREATE INDEX idx_meta_adsets_campaign ON meta_adsets(campaign_id);
  CREATE INDEX idx_meta_adsets_account ON meta_adsets(account_id);
  `,
  // 50 — Estúdio: criativo validado em vídeo (arquivo do vídeo em media, capa em file) e o nome que o arquivo tinha antes de ser padronizado.
  `
  ALTER TABLE studio_validated ADD COLUMN kind TEXT NOT NULL DEFAULT 'image';
  ALTER TABLE studio_validated ADD COLUMN status TEXT NOT NULL DEFAULT 'ready';
  ALTER TABLE studio_validated ADD COLUMN media TEXT NOT NULL DEFAULT '';
  ALTER TABLE studio_validated ADD COLUMN duration REAL NOT NULL DEFAULT 0;
  ALTER TABLE studio_validated ADD COLUMN width INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE studio_validated ADD COLUMN height INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE studio_validated ADD COLUMN orig TEXT NOT NULL DEFAULT '';
  `,
  // 51 — Vendas da Explodely avisadas direto ao painel (sem RedTrack), com a campanha, o conjunto e o anúncio do NewsBreak. Sem dados do comprador.
  `
  CREATE TABLE explodely_sales (
    tid TEXT PRIMARY KEY, received_at TEXT NOT NULL, date TEXT NOT NULL, payout REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD',
    nb_campaign_id TEXT NOT NULL DEFAULT '', nb_adset_id TEXT NOT NULL DEFAULT '', nb_ad_id TEXT NOT NULL DEFAULT '', ref TEXT NOT NULL DEFAULT '',
    product TEXT NOT NULL DEFAULT '', refunded_at TEXT
  );
  CREATE INDEX idx_explodely_sales_date ON explodely_sales(date);
  CREATE INDEX idx_explodely_sales_campaign ON explodely_sales(nb_campaign_id, date);
  `,
];

function migrate() {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get();
  let current = row && row.v ? row.v : 0;
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[i]);
      db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(i + 1);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`Falha na migração ${i + 1} do banco: ${e.message}`);
    }
  }
}
migrate();

const stmtCache = new Map();
function prep(sql) {
  let s = stmtCache.get(sql);
  if (!s) { s = db.prepare(sql); stmtCache.set(sql, s); }
  return s;
}
const clean = (params) => params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p));
const all = (sql, ...params) => prep(sql).all(...clean(params)).map((r) => ({ ...r }));
const get = (sql, ...params) => { const r = prep(sql).get(...clean(params)); return r ? { ...r } : undefined; };
const run = (sql, ...params) => prep(sql).run(...clean(params));

let txDepth = 0;
function tx(fn) {
  if (txDepth > 0) return fn();
  db.exec('BEGIN');
  txDepth++;
  try { const out = fn(); db.exec('COMMIT'); return out; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
  finally { txDepth--; }
}

/** INSERT OR REPLACE em lote. `rows` = objetos com as mesmas colunas. */
function upsert(table, rows) {
  if (!rows.length) return 0;
  const cols = Object.keys(rows[0]);
  const sql = `INSERT OR REPLACE INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
  tx(() => { for (const r of rows) run(sql, ...cols.map((c) => r[c])); });
  return rows.length;
}

// ---- settings / secrets -----------------------------------------------------
const DEFAULTS = {
  'general.timezone': 'America/Los_Angeles', // fuso do painel = fuso da conta de anúncio (ver server/timezone.js)
  'general.timezone_applied': null,           // fuso em que os dados guardados por dia foram gravados
  'general.currency': 'USD',            // moeda de exibição padrão (USD ou BRL)
  'general.fx_manual': null,            // cotação fixa USD->BRL (null = automática)
  'sync.interval_minutes': 15,
  'sync.backfill_days': 60,
  'sync.enabled': true,
  'spend.source': 'directads',          // directads = gasto do Meta lido do DirectAds; redtrack = custo do RedTrack
  'meta.spend_interval_minutes': 5,
  'redtrack.account_timezone': null,    // fuso configurado na conta do RedTrack (lido da API a cada sincronização)
  'redtrack.tz_changes': [],            // trocas de fuso da conta do RedTrack: [{ date, hour, from }] (ver integrations/redtrack.js)
  'redtrack.backfill_pending': false,   // true enquanto a carga completa (banco novo / fuso trocado) não terminou
  'redtrack.transport': 'auto',         // auto | mcp | rest
  'redtrack.mcp_state': null,           // {enabled, message, checked_at}
  'redtrack.conversion_types': { default_type: 'Purchase', type1: 'InitiateCheckout', type2: 'AddPaymentInfo' },
  'redtrack.ic_type': 'type1',
  'redtrack.payinfo_type': 'type2',
  'fees.ad_spend_pct': 0,               // % sobre o gasto de anúncios (IOF/cartão/spread)
  'fees.revenue_pct': 0,                // % sobre a receita (saque, câmbio, plataforma)
  'fees.tax_pct': 0,                    // imposto
  'fees.tax_base': 'profit',            // profit | revenue
  'naming.pattern': 'product,strategy,structure,creative',
  'vturb.query_keys': ['utm_id', 'utm_content', 'utm_term', 'utm_campaign', 'utm_source'], // parâmetros da URL que o painel acompanha na VSL
  'ui.skin': 'aurora',                   // visual do painel: aurora | studio | carbono | brasa | ciano
  // Gatilhos de segurança. Modos: 'off' (desligado), 'alert' (só avisa no celular), 'act' (pausa no Meta e avisa).
  'guard.enabled': true,
  'guard.nosale.mode': 'alert',          // campanha/conjunto que gastou o bastante para provar prejuízo (veredito "Cortar")
  'guard.nosale.adsets': true,           // olhar também os conjuntos dentro das campanhas
  'guard.dayloss.mode': 'off',           // prejuízo do dia acima do limite: fica desligado até o limite ser definido
  'guard.dayloss.limit': 0,              // em dólares
  'guard.tracking.mode': 'alert',        // tracking, página, checkout ou vendas pararam
  'guard.tracking.stall_sales': 5,       // "vendas pararam": gasto equivalente a quantas vendas sem nenhuma venda
  'decisions.target_roas': 1.3,          // ROAS a partir do qual vale escalar
  'naming.since': '2026-11-19',          // primeiro dia (fuso do painel) em que o padrão de nomes (2ª versão) vale para campanhas novas
  'decisions.confidence': 0.1,           // chance máxima de ser "sorte/azar" para o painel dar um veredito
  'notify.enabled': true,                // avisar os aparelhos cadastrados a cada venda do H&W
  'notify.kinds': { sale: true, upsell: true, renewal: true, refund: true },
  'notify.title': 'Venda Aprovada!',
  'notify.body': 'Valor: {moeda} ${valor_num}',
  // Liberação das comissões no H&W (comunicado de 08/10/2026): D+5 dias úteis, pagamentos seg/qua/sex mediante pedido de saque.
  'hwhub.release_business_days': 5,
  'hwhub.release_rule_since': '2026-10-08', // vendas antes disso seguem a regra antiga (D+7 corridos)
  'hwhub.timezone': 'America/Sao_Paulo',    // fuso em que o H&W conta o dia da venda e os dias úteis
  'hwhub.br_holidays': false,               // pular feriados nacionais do Brasil na contagem
  'hwhub.holidays': [],                     // outros dias sem liberação (AAAA-MM-DD)
  'hwhub.payout_weekdays': [1, 3, 5],       // dias de pagamento dos saques (0 = domingo)
  // Venda do H&W sem o clique (sub1): casar com o checkout da mesma oferta no RedTrack e lançar a compra lá (attrib.js).
  'hwhub.auto_postback': true,
  'meta.api_version': 'v25.0',            // versão da Graph API do Meta usada para mudar lances (integrations/meta.js)
  // Travas das ações pelo Claude/painel: mudança máxima de uma vez (em %) sem "forcar".
  'actions.max_budget_change_pct': 50,
  'actions.max_bid_change_pct': 30,
  'actions.max_targets': 25,
  'alerts.roas_min': 1,
  'alerts.min_spend': 30,
  'expenses.categories': ['Ferramentas', 'Contas/BM/Perfis', 'Proxy/Contingência', 'Criativos/Edição', 'Equipe', 'Taxas/Bancos', 'Impostos', 'Outros'],
};

function getSetting(key) {
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  if (!row) return key in DEFAULTS ? DEFAULTS[key] : null;
  try { return JSON.parse(row.value); } catch { return row.value; }
}
function setSetting(key, value) {
  run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', key, JSON.stringify(value));
}
function allSettings() {
  const out = { ...DEFAULTS };
  for (const r of all('SELECT key, value FROM settings')) {
    try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = r.value; }
  }
  return out;
}
function getSecret(key) { const r = get('SELECT value FROM secrets WHERE key = ?', key); return r ? r.value : (process.env[key.toUpperCase().replace(/\W/g, '_')] || ''); }
function setSecret(key, value) {
  if (value === '' || value === null || value === undefined) run('DELETE FROM secrets WHERE key = ?', key);
  else run('INSERT OR REPLACE INTO secrets (key, value) VALUES (?, ?)', key, String(value).trim());
}
function snapshot(key, value) {
  if (value === undefined) {
    const r = get('SELECT value, updated_at FROM snapshots WHERE key = ?', key);
    if (!r) return null;
    try { return { value: JSON.parse(r.value), updated_at: r.updated_at }; } catch { return null; }
  }
  run('INSERT OR REPLACE INTO snapshots (key, value, updated_at) VALUES (?, ?, ?)', key, JSON.stringify(value), new Date().toISOString());
  return null;
}

/**
 * Primeira execução: se existir data/chaves-iniciais.json, importa as chaves para o banco e apaga o arquivo
 * (assim as chaves não ficam soltas num arquivo de texto).
 */
function importInitialKeys() {
  const fs = require('node:fs'); const path = require('node:path');
  const file = path.join(config.DATA_DIR, 'chaves-iniciais.json');
  if (!fs.existsSync(file)) return;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const map = { redtrack_api_key: 'redtrack.api_key', directads_api_key: 'directads.api_key' };
    let n = 0;
    for (const [k, key] of Object.entries(map)) if (j[k] && typeof j[k] === 'string') { setSecret(key, j[k]); n++; }
    try { fs.unlinkSync(file); } catch { console.warn('  Aviso: não consegui apagar data/chaves-iniciais.json — apague manualmente.'); }
    if (n) console.log(`  ${n} chave(s) de integração importada(s) do arquivo inicial.`);
  } catch (e) { console.warn(`  Aviso: data/chaves-iniciais.json inválido (${e.message}).`); }
}
importInitialKeys();

module.exports = { db, all, get, run, tx, upsert, getSetting, setSetting, allSettings, getSecret, setSecret, snapshot, DEFAULTS, close: () => db.close() };
