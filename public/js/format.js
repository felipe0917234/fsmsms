// Formatação pt-BR.
const nf = (opts) => new Intl.NumberFormat('pt-BR', opts);
const cache = new Map();
const fmt = (key, opts) => { let f = cache.get(key); if (!f) { f = nf(opts); cache.set(key, f); } return f; };
const ok = (v) => typeof v === 'number' && Number.isFinite(v);

export function money(v, currency = 'USD', digits) {
  if (!ok(v)) return '—';
  const d = digits ?? (Math.abs(v) >= 10000 ? 0 : 2);
  return fmt(`m${currency}${d}`, { style: 'currency', currency, minimumFractionDigits: d, maximumFractionDigits: d }).format(Math.abs(v) < 0.005 ? 0 : v);
}
export function moneyCompact(v, currency = 'USD') {
  if (!ok(v)) return '—';
  if (Math.abs(v) < 10000) return money(v, currency, Math.abs(v) < 100 ? 2 : 0);
  return fmt(`mc${currency}`, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(v);
}
export const int = (v) => (ok(v) ? fmt('int', { maximumFractionDigits: 0 }).format(v) : '—');
export const dec = (v, d = 2) => (ok(v) ? fmt(`dec${d}`, { minimumFractionDigits: d, maximumFractionDigits: d }).format(v) : '—');
export const pct = (v, d = 1) => (ok(v) ? fmt(`pct${d}`, { style: 'percent', minimumFractionDigits: d, maximumFractionDigits: d }).format(v) : '—');
export const roas = (v) => (ok(v) ? `${dec(v, 2)}x` : '—');
export function compact(v) { return ok(v) ? fmt('cmp', { notation: 'compact', maximumFractionDigits: 1 }).format(v) : '—'; }

const WD = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
export function dateShort(s) { if (!s) return '—'; const [, m, d] = s.split('-'); return `${d}/${m}`; }
export function dateLong(s) { if (!s) return '—'; const [y, m, d] = s.split('-'); const wd = WD[new Date(`${s}T12:00:00Z`).getUTCDay()]; return `${wd}, ${d}/${m}/${y}`; }
export function dateBr(s) { if (!s) return '—'; const [y, m, d] = s.slice(0, 10).split('-'); return `${d}/${m}/${y}`; }
// Fuso do painel (o da conta de anúncio). Todo horário mostrado na tela é convertido para ele, para o relógio
// do painel ser o mesmo do Gerenciador de Anúncios — não o do seu computador.
let panelTz = null; const dtf = new Map();
export function setTimeZone(tz) { panelTz = tz || null; }
const inTz = (key, opts) => {
  const k = `${panelTz}|${key}`;
  if (!dtf.has(k)) { try { dtf.set(k, new Intl.DateTimeFormat('pt-BR', { ...(panelTz ? { timeZone: panelTz } : {}), ...opts })); } catch { dtf.set(k, new Intl.DateTimeFormat('pt-BR', opts)); } }
  return dtf.get(k);
};
export function dateTime(iso) {
  if (!iso) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  // Sem fuso no texto: já é hora local de quem gravou; mostra como está.
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(iso)) return m ? `${m[3]}/${m[2]} ${m[4]}:${m[5]}` : String(iso);
  const d = new Date(iso); if (Number.isNaN(d.getTime())) return String(iso);
  return inTz('dt', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(d).replace(', ', ' ');
}
/** Só a hora, no fuso do painel: "16:23" (ou "16:23:31" com segundos). */
export function timeOf(iso, seconds = false) {
  if (!iso) return '—';
  const d = new Date(iso); if (Number.isNaN(d.getTime())) return String(iso);
  return inTz(seconds ? 'hms' : 'hm', seconds ? { hour: '2-digit', minute: '2-digit', second: '2-digit' } : { hour: '2-digit', minute: '2-digit' }).format(d);
}
/** Duração em texto curto: "45 s", "12 min", "1h 20min", "2h". */
export function duration(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  const hh = Math.floor(s / 3600); const mm = Math.floor((s % 3600) / 60);
  return mm ? `${hh}h ${String(mm).padStart(2, '0')}min` : `${hh}h`;
}
/** Nome curto de um fuso, com a diferença para o UTC neste momento. Ex.: "Los Angeles (UTC−7)". */
export function tzName(tz) {
  if (!tz) return '';
  const city = tz.split('/').pop().replace(/_/g, ' ');
  let off = '';
  try { off = (new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName') || {}).value || ''; } catch { /* fuso desconhecido do navegador */ }
  off = off.replace('GMT', 'UTC').replace('-', '−');
  return off ? `${city} (${off === 'UTC' ? 'UTC±0' : off})` : city;
}
/** Hora atual no fuso do painel, "13:24". */
export const nowInPanelTz = () => inTz('clock', { hour: '2-digit', minute: '2-digit' }).format(new Date());
export function ago(iso) {
  if (!iso) return 'nunca';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'agora há pouco';
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
  return `há ${Math.floor(s / 86400)} d`;
}
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
export const monthLabel = (ym) => { const [y, m] = ym.split('-'); return `${MONTHS[Number(m) - 1]}/${y.slice(2)}`; };
export function addDays(s, n) { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
/** Número digitado no padrão brasileiro: "1.234,56", "10.000", "197", "5,41". */
export function parseNum(s) {
  if (typeof s === 'number') return s;
  let t = String(s ?? '').trim().replace(/[^\d,.\-]/g, '');
  if (t === '' || t === '-') return NaN;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  return Number(t);
}
