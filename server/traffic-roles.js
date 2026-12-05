'use strict';
const fields = { rt_campaign_id: 'cid', rt_campaign: 'rt_campaign', rt_adgroup_id: 'gid', rt_adgroup: 'rt_adgroup', rt_ad_id: 'aid', rt_ad: 'rt_ad' };
function clickDimensions(c, source = {}) {
  const alias = String(source.alias || '').toLowerCase();
  const defaults = alias === 'newsbreak' ? { cid: 1, rt_campaign: 2, gid: 3, rt_adgroup: 4, aid: 5, rt_ad: 6 }
    : !alias || ['meta', 'facebook'].includes(alias) ? { cid: 3, rt_campaign: 6, gid: 2, rt_adgroup: 5, aid: 1, rt_ad: 4 } : {};
  const out = {};
  for (const [field, role] of Object.entries(fields)) {
    const sub = source.roles?.[role] || (defaults[role] ? `sub${defaults[role]}` : '');
    out[field] = c[field] || (/^sub(?:[1-9]|1[0-9]|20)$/.test(sub) ? c[sub] : '') || '';
  }
  out.placement = c.rt_placement || (!alias || ['meta', 'facebook'].includes(alias) ? c.sub7 : '') || '';
  return out;
}
module.exports = { clickDimensions };
