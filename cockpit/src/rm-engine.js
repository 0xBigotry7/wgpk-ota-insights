// Decision support, not an unconstrained-demand forecast or a proprietary IDeaS model.
export const RM_HORIZONS = [
  { id: 'T+0..3', name: 'Tactical Close-Out', min: 0, max: 3, otb: .85, pickup: .04, market: .85, unavailable: .20 },
  { id: 'T+4..14', name: 'Short-Term Yield', min: 4, max: 14, otb: .75, pickup: .03, market: .80, unavailable: .15 },
  { id: 'T+15..30', name: 'Pace Yield', min: 15, max: 30, otb: .65, pickup: .02, market: .75, unavailable: .12 },
  { id: 'T+31..60', name: 'Early Compression & MinLOS Guard', min: 31, max: 60, otb: .50, pickup: .01, market: .70, unavailable: .10 },
];
export const RM_METHODOLOGY = {
  version: 1, horizons: RM_HORIZONS,
  basis: 'Hotel-calibratable heuristics informed by displacement and lead-time RM principles; not IDeaS/STR/Cornell certified thresholds.',
  formulas: [
    'Channel share = code-group OTB rooms / all market-code OTB rooms; ADR = summed room revenue / rooms. X=Wholesale; P+Q=OTA; all others=Direct/Other (includes groups, house use and comps, not pure direct).',
    'ADR spread = OTA ADR − Wholesale ADR; discount = 1 − Wholesale ADR / OTA ADR. Missing revenue makes ADR unknown, not zero.',
    'MPI = Lighthouse My OTB / Market OTB (1.0 parity, physical inventory basis). Operational occupancy = OPERA OTB / effective inventory when available, otherwise /422.',
    'ARI = My public price / arithmetic mean of valid comparable THB compset rates; RGI = MPI × ARI. These are forward public-price proxies, NOT STR actual ADR/RevPAR indices; high MPI alone is not revenue success.',
    'Pickup velocity = OPERA net 7d pickup / inventory; fast = velocity >= horizon pickup threshold. No linear extrapolation, STLY or unconstrained demand is invented.',
  ],
  rules: [
    'Wholesale Displacement Risk: operational OTB >80%, X share >=50%, and Wholesale ADR <=75% of OTA ADR. Priority 100; tighten future wholesale/promo availability, review contracts and block wash; do not cancel committed rooms.',
    'Underpriced / Early Sell-Out Risk: available public price below compset (ARI <0.95, else categorical gap >=1) AND (OTB >= horizon threshold OR fast pickup OR categorical gap >=2 with demand High/Very high). Priority 80; review Raise BAR and Tighten Wholesale/Promo.',
    'Compression Yield Opportunity: Market OTB >= horizon market threshold AND unavailable hotels >= horizon threshold AND (OTB >= horizon threshold OR fast pickup). Priority 70; review Raise BAR; Set MinLOS 2N only T+15..60 with adjacent compression dates after checking arrival patterns and shoulder-night displacement.',
    'Soft Demand / Hold & Stimulate: OTB < horizon threshold AND pickup <=0 AND Market OTB below threshold AND unavailable below threshold. Priority 30; Hold BAR, targeted fenced promotion after checking conversion.',
    'Balanced: no trigger with complete OTB, pickup, market, unavailable and pricing inputs. Priority 0; Hold. Missing/stale inputs: Insufficient Data, never silently Balanced.',
    'Signals may coexist; displacement takes precedence. Score is review priority, not expected revenue. Recheck pickup and conversion within 24–72h; all changes require Revenue Manager review.',
  ],
  limitations: 'Gross ADR, no commissions/costs, wash forecast, true STLY or unconstrained demand. Unavailable hotels may reflect restrictions, not physical sell-out. Validate comparable room type, LOS, taxes and cancellation terms before acting.',
  sources: ['https://www.costar.com/en-gb/gbr/products/str-benchmark/resources/glossary', 'https://ideas.com/meeting-space-revenue-management/'],
};
const finite = x => typeof x === 'number' && Number.isFinite(x);
const positive = x => finite(x) && x > 0;
export const RATE_PENDING = 'ARI: pending Rate Insight feed (using Market Insight Smart Compset level as proxy)';

// Optional view contract: {currency:'THB', received_at, daily:[{stay_date,
// compset_daily_rates:[{hotel,rate}], market_demand_pct:0..100|null}]}.
export function validateRateInsight(feed) {
  if (!feed || typeof feed !== 'object' || Array.isArray(feed)) return 'rate_insight must be an object';
  if (feed.currency !== 'THB' || !Array.isArray(feed.daily) || typeof feed.received_at !== 'string' || !Number.isFinite(Date.parse(feed.received_at))) return 'rate_insight requires THB, received_at and daily array';
  const seen = new Set();
  for (const d of feed.daily) {
    if (!d || typeof d !== 'object') return 'invalid daily row';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.stay_date) || !Number.isFinite(Date.parse(d.stay_date)) || new Date(d.stay_date).toISOString().slice(0, 10) !== d.stay_date || seen.has(d.stay_date)) return 'invalid or duplicate rate stay_date';
    seen.add(d.stay_date);
    if (d.market_demand_pct != null && (!finite(d.market_demand_pct) || d.market_demand_pct < 0 || d.market_demand_pct > 100)) return 'market_demand_pct must be 0..100 or null';
    if (!Array.isArray(d.compset_daily_rates)) return 'compset_daily_rates must be an array';
    const hotels = new Set();
    for (const r of d.compset_daily_rates) {
      if (!r || typeof r !== 'object') return 'invalid hotel rate';
      const hk = typeof r.hotel === 'string' ? r.hotel.trim().toLowerCase() : '';
      if (!hk || hotels.has(hk) || (r.rate != null && !positive(r.rate))) return 'invalid/duplicate hotel or rate';
      hotels.add(hk);
    }
  }
  return null;
}
export function channelMix(rows = []) {
  if (!rows.length) return null;
  const groups = Object.fromEntries(['wholesale', 'ota', 'direct_other'].map(k => [k, { rooms: 0, revenue: 0 }]));
  for (const r of rows) {
    if (!finite(r.rooms) || r.rooms < 0) return null;
    const code = String(r.market || '').trim().toUpperCase();
    const g = groups[code === 'X' ? 'wholesale' : ['P', 'Q'].includes(code) ? 'ota' : 'direct_other'];
    g.rooms += r.rooms;
    if (r.rooms === 0 && r.room_revenue == null) continue;
    g.revenue = g.revenue != null && finite(r.room_revenue) && r.room_revenue >= 0 ? g.revenue + r.room_revenue : null;
  }
  const total = Object.values(groups).reduce((s, g) => s + g.rooms, 0);
  for (const g of Object.values(groups)) Object.assign(g, { share: total > 0 ? g.rooms / total : null, adr: g.rooms > 0 && g.revenue != null ? g.revenue / g.rooms : null });
  const w = groups.wholesale.adr, o = groups.ota.adr;
  return { total_rooms: total, ...groups, adr_spread: w != null && o != null ? o - w : null, wholesale_discount: w != null && positive(o) ? 1 - w / o : null };
}
const stale = (at, today) => at && (!Number.isFinite(Date.parse(at)) || Date.parse(`${today}T23:59:59+07:00`) - Date.parse(at) > 72 * 3600e3);
export function evaluateRM(days, { today, marketMix = null, rateInsight = null, received_at = null, opera_received_at = null, inventory = [] } = {}) {
  const validRates = rateInsight && !validateRateInsight(rateInsight) && !stale(rateInsight.received_at, today);
  return days.map(d => {
    const lead = Math.round((Date.parse(d.date) - Date.parse(today)) / 864e5);
    const horizon = RM_HORIZONS.find(h => lead >= h.min && lead <= h.max) || null;
    const inv = inventory.find(x => x.stay_date === d.date)?.effective_inventory;
    const capacity = positive(inv) ? inv : 422;
    const hasOperaOtb = finite(d.opera?.otb) && d.opera.otb >= 0;
    const occ = hasOperaOtb ? d.opera.otb / capacity : (finite(d.my_otb) && d.my_otb >= 0 ? d.my_otb : null);
    const invBasis = hasOperaOtb && positive(inv) ? 'effective' : 'physical fallback';
    const pickup = finite(d.opera?.pickup_7d) ? d.opera.pickup_7d / capacity : null;
    const mix = !stale(marketMix?.received_at, today) ? channelMix(marketMix?.rows?.filter(x => x.stay_date === d.date)) : null;
    const rate = validRates ? rateInsight.daily.find(x => x.stay_date === d.date) : null;
    const rates = (rate?.compset_daily_rates || []).filter(r => positive(r.rate));
    const avg = rates.length ? rates.reduce((s, r) => s + r.rate, 0) / rates.length : null;
    const mpi = finite(d.my_otb) && d.my_otb >= 0 && positive(d.mkt_otb) ? d.my_otb / d.mkt_otb : null;
    const ari = positive(d.my_price) && avg ? d.my_price / avg : null;
    const rgi = mpi != null && ari != null ? mpi * ari : null;
    const rateStatus = ari != null ? 'Rate Insight public-price ARI/RGI proxy (1.0 parity)'
      : validRates && avg != null ? 'ARI unavailable — own public price missing or sold out (Rate Insight compset mean available)'
      : RATE_PENDING;
    if (!horizon) {
      return { date: d.date, lead_days: lead, horizon: null, thresholds: null, occupancy: occ, inventory: capacity, inventory_basis: invBasis, pickup_7d: d.opera?.pickup_7d ?? null, pickup_velocity: pickup, fast_pickup: false, market_otb: d.mkt_otb ?? null, unavailable: d.unavailable ?? null, my_price: d.my_price ?? null, my_level: d.my_level ?? null, comp_level: d.comp_level ?? null, channel_mix: mix, mpi, ari, rgi, compset_avg_price: avg, compset_daily_rates: rate?.compset_daily_rates || null, market_demand_pct: rate?.market_demand_pct ?? null, rate_status: rateStatus, signals: ['Insufficient Data'], score: 0, actions: ['Hold — stay date outside T+0..60 RM horizon'], compression: false };
    }
    const cheap = ari != null ? ari < .95 : d.m != null && d.c != null && d.c > d.m;
    const fast = pickup != null && pickup >= horizon.pickup;
    const compression = d.mkt_otb != null && d.unavailable != null && d.mkt_otb >= horizon.market && d.unavailable >= horizon.unavailable;
    const signals = [], actions = [];
    const fresh = !stale(received_at, today) && !stale(opera_received_at, today);
    if (fresh && occ != null && occ > .8 && mix?.wholesale.share >= .5 && mix?.wholesale_discount != null && mix.wholesale_discount >= .25 - 1e-9) {
      signals.push('Wholesale Displacement Risk'); actions.push('Tighten Wholesale/Promo — review contracts and block wash');
    }
    if (fresh && !d.sold_out && cheap && ((occ != null && occ >= horizon.otb) || fast || (d.c != null && d.m != null && d.c - d.m >= 2 && d.d >= 4))) {
      signals.push('Underpriced / Early Sell-Out Risk'); actions.push('Raise BAR — review comparable rates and monitor pickup', 'Tighten Wholesale/Promo');
    }
    if (fresh && !d.sold_out && compression && ((occ != null && occ >= horizon.otb) || fast)) {
      signals.push('Compression Yield Opportunity'); actions.push('Raise BAR — review compression and remaining inventory');
    }
    if (fresh && occ != null && occ < horizon.otb && pickup != null && pickup <= 0 && d.mkt_otb != null && d.mkt_otb < horizon.market && d.unavailable != null && d.unavailable < horizon.unavailable) {
      signals.push('Soft Demand / Hold & Stimulate'); actions.push('Hold — test fenced promotion after conversion review');
    }
    if (!signals.length) {
      const complete = fresh && [occ, pickup, d.mkt_otb, d.unavailable].every(x => x != null) && (ari != null || (d.m != null && d.c != null));
      signals.push(complete ? 'Balanced' : 'Insufficient Data');
      actions.push(complete ? 'Hold — monitor pickup and conversion within 24–72h' : 'Hold — validate missing or stale inputs before repricing');
    }
    const score = ({ 'Wholesale Displacement Risk': 100, 'Underpriced / Early Sell-Out Risk': 80, 'Compression Yield Opportunity': 70, 'Soft Demand / Hold & Stimulate': 30 })[signals[0]] || 0;
    return { date: d.date, lead_days: lead, horizon: horizon.id, thresholds: horizon, occupancy: occ, inventory: capacity, inventory_basis: invBasis, pickup_7d: d.opera?.pickup_7d ?? null, pickup_velocity: pickup, fast_pickup: fast, market_otb: d.mkt_otb, unavailable: d.unavailable, my_price: d.my_price, my_level: d.my_level, comp_level: d.comp_level, channel_mix: mix, mpi, ari, rgi, compset_avg_price: avg, compset_daily_rates: rate?.compset_daily_rates || null, market_demand_pct: rate?.market_demand_pct ?? null, rate_status: rateStatus, signals, score, actions, compression };
  }).map((r, _, all) => {
    if (r.lead_days >= 15 && r.lead_days <= 60 && r.signals.includes('Compression Yield Opportunity') && all.some(n => Math.abs(Date.parse(n.date) - Date.parse(r.date)) === 864e5 && n.compression)) r.actions.push('Set MinLOS 2N — only after arrival/shoulder-night displacement review');
    return r;
  });
}
