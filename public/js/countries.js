// Bandeiras locais (flag-icons, MIT): funcionam também onde emojis de bandeira viram letras.
import { h } from './ui.js';

const CODES = new Set(('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CP CR CU CV CW CX CY CZ DE DG DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU IC ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PC PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW').split(' '));
const normalize = (value) => String(value || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
const aliases = new Map([['UK', 'GB'], ['USA', 'US'], ['GBR', 'GB'], ['BRA', 'BR'], ['UNITED STATES OF AMERICA', 'US']]);
let names = null;
try {
  names = new Intl.DisplayNames(['pt-BR'], { type: 'region' });
  const english = new Intl.DisplayNames(['en'], { type: 'region' });
  for (const code of CODES) for (const name of [names.of(code), english.of(code)]) if (name && name !== code) aliases.set(normalize(name), code);
} catch { /* O código e a bandeira continuam disponíveis sem Intl.DisplayNames. */ }

export function countryInfo(value) {
  const raw = String(value || '').trim();
  const key = normalize(raw);
  const code = CODES.has(key) ? key : aliases.get(key) || '';
  return { code, name: code ? names?.of(code) || code : raw, flag: code ? `/flags/${code.toLowerCase()}.svg` : null };
}

export function countryLabel(value, region = '') {
  const country = countryInfo(value);
  const text = [String(value || '').trim(), region].filter(Boolean).join(' · ') || '—';
  return h('span', { class: 'country-place', title: [country.name, region].filter(Boolean).join(' · ') || 'País não informado' },
    country.flag ? h('img', { class: 'country-flag', src: country.flag, alt: `Bandeira: ${country.name}`, width: 20, height: 15,
      onerror: (e) => { e.currentTarget.hidden = true; } }) : null,
    h('span', null, text));
}
