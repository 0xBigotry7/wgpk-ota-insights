import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRM, channelMix, RATE_PENDING, validateRateInsight } from '../src/rm-engine.js';
import { buildBrief, briefText, lighthouseBrief } from '../src/lighthouse-brief.js';
import { ingestLighthouse, agentLighthouse } from '../src/lighthouse.js';
import { operaForBrief } from '../src/opera-feeds.js';
import { db } from './helpers/sqlite.js';
const today = '2026-12-03';
const date = n => new Date(Date.parse(today) + n * 864e5).toISOString().slice(0, 10);
const row = (n, changes = {}) => ({ date: date(n), my_otb: .6, mkt_otb: .6, unavailable: .05, my_price: 4000, my_level: 'Normal', comp_level: 'Normal', m: 2, c: 2, d: 2, opera: { otb: 253.2, pickup_7d: 1 }, ...changes });
const run = (rows, opts = {}) => evaluateRM(rows, { today, ...opts });
const mix = [ ['X', 324, 324 * 1641], ['P', 15, 15 * 3535], ['Q', 15, 15 * 3535], ['R', 27, 27 * 4000] ].map(([market, rooms, room_revenue]) => ({ stay_date: today, market, rooms, room_revenue }));
const rate = { currency: 'THB', received_at: today + 'T00:00:00Z', daily: [{ stay_date: today, market_demand_pct: 82, compset_daily_rates: [{ hotel: 'Novotel', rate: 5000 }, { hotel: 'The Marin', rate: 3000 }, { hotel: 'Radisson', rate: null }] }] };
test('all four horizons include both boundaries, pickup triggers change with lead time', () => {
  assert.deepEqual(run([0,3,4,14,15,30,31,60].map(n => row(n))).map(r => r.horizon), ['T+0..3','T+0..3','T+4..14','T+4..14','T+15..30','T+15..30','T+31..60','T+31..60']);
  const out = run([0,4,15,31].map(n => row(n, { my_otb: .2, m: 1, c: 2, opera: { otb: 84.4, pickup_7d: 5 } })));
  assert.deepEqual(out.map(r => r.fast_pickup), [false,false,false,true]);
  assert.ok(out[3].signals.includes('Underpriced / Early Sell-Out Risk'));
});
test('exact mix, weighted ADR and high occupancy wholesale displacement', () => {
  const m = channelMix(mix);
  assert.equal(m.wholesale.share, 324 / 381); assert.equal(m.ota.adr, 3535); assert.equal(m.adr_spread, 1894);
  assert.equal(m.direct_other.rooms, 27);
  const r = run([row(0, { opera: { otb: 381, pickup_7d: 0 } })], { marketMix: { rows: mix } })[0];
  assert.equal(r.signals[0], 'Wholesale Displacement Risk'); assert.equal(r.score, 100);
  assert.equal(channelMix([{ market: 'X', rooms: 1, room_revenue: null }]).wholesale.adr, null);
  assert.ok(!run([row(0)], { marketMix: { rows: mix } })[0].signals.includes('Wholesale Displacement Risk'));
});
test('underpriced high OTB, compression MinLOS guard, soft demand and balanced', () => {
  assert.ok(run([row(0, { m: 1, c: 2, opera: { otb: 381, pickup_7d: 0 } })])[0].signals.includes('Underpriced / Early Sell-Out Risk'));
  const compression = n => row(n, { mkt_otb: .9, unavailable: .25, opera: { otb: 380, pickup_7d: 15 } });
  const rs = run([0,15,16,31].map(compression));
  assert.ok(rs.every(r => r.signals.includes('Compression Yield Opportunity')));
  assert.ok(!rs[0].actions.some(a => a.startsWith('Set MinLOS')));
  assert.ok(rs[1].actions.some(a => a.startsWith('Set MinLOS')));
  assert.ok(!rs[3].actions.some(a => a.startsWith('Set MinLOS')));
  assert.equal(run([row(0, { opera: { otb: 100, pickup_7d: -2 } })])[0].signals[0], 'Soft Demand / Hold & Stimulate');
  assert.equal(run([row(0)])[0].signals[0], 'Balanced');
  assert.equal(run([row(0, { opera: null })])[0].signals[0], 'Insufficient Data');
});
test('nullable Rate Insight and exact public-price ARI/RGI, stale/zero guards', () => {
  const absent = run([row(0)])[0]; assert.equal(absent.ari, null); assert.equal(absent.rgi, null); assert.equal(absent.rate_status, RATE_PENDING);
  const r = run([row(0, { my_otb: .9 })], { rateInsight: rate })[0];
  assert.equal(r.compset_avg_price, 4000); assert.equal(r.ari, 1); assert.equal(r.mpi, 1.5); assert.equal(r.rgi, 1.5); assert.equal(r.market_demand_pct, 82);
  assert.equal(run([row(0, { mkt_otb: 0 })], { rateInsight: rate })[0].rgi, null);
  assert.equal(run([row(0)], { rateInsight: { ...rate, received_at: '2026-10-01' } })[0].ari, null);
  assert.equal(run([row(0)], { received_at: '2026-10-01' })[0].signals[0], 'Insufficient Data');
  assert.ok(validateRateInsight({ ...rate, currency: 'USD' }));
  assert.ok(validateRateInsight({ ...rate, daily: [null] }));
  assert.ok(validateRateInsight({ ...rate, daily: [{ ...rate.daily[0], stay_date: '2026-02-30' }] }));
  assert.equal(run([row(0)], { inventory: [{ stay_date: today, effective_inventory: 400 }] })[0].occupancy, 253.2 / 400);
});
test('OPERA adapter and brief surface identical methodology and evidence', () => {
  const opera = operaForBrief({ market: { received_at: rate.received_at, metrics: { rows: mix.map(r => [r.stay_date,r.market,r.rooms,r.room_revenue,2]) } } });
  assert.equal(opera.market.rows.length, 4);
  const b = buildBrief({ today, market: { daily: [{ Date: today, 'My OTB': .9, 'Market OTB': .8 }] }, opera: { days: [{ stay_date: today, otb: 381, pickup_7d: 2 }] }, marketMix: opera.market });
  assert.equal(b.actions[0].kind, 'wholesale_displacement');
  assert.match(briefText(b), /RM Methodology/); assert.match(briefText(b), /Wholesale Displacement Risk/);
});
test('ingest storage seam automatically activates brief and agent rate view', async () => {
  const DB = db();
  try {
    const request = views => new Request('https://test', { method: 'POST', body: JSON.stringify({ views }) });
    assert.deepEqual((await ingestLighthouse(request({ rate_insight: rate }), DB)).stored, ['rate_insight']);
    const market = { received_at: rate.received_at, daily: [{ Date: today, 'My price': 4000, 'My OTB': .9, 'Market OTB': .6 }] };
    await ingestLighthouse(request({ market }), DB);
    const b = await lighthouseBrief(DB, {}, { now: Date.parse(today + 'T12:00:00Z') });
    assert.equal(b.rm.days[0].ari, 1); assert.equal(b.rm.days[0].rgi, 1.5);
    assert.equal((await agentLighthouse(DB, new URLSearchParams('view=rate_insight'))).data.daily[0].market_demand_pct, 82);
    assert.equal((await ingestLighthouse(request({ rate_insight: { ...rate, currency: 'USD' } }), DB)).status, 400);
  } finally { DB.close(); }
});

test('workbench rendering and daily agent endpoint retain the shared reasoning card', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const { dailyInputs } = await import('../src/agent.js');
  const b = buildBrief({ today, market: { daily: [{ Date: today, 'My OTB': .9028, 'Market OTB': .8 }] }, marketMix: { rows: mix }, opera: { days: [{ stay_date: today, otb: 381, pickup_7d: 0 }] } });
  assert.equal(b.rm.days[0].mpi, .9028 / .8);
  const box = { innerHTML: '' }, window = {};
  runInNewContext(readFileSync(new URL('../public/lighthouse-ui.js', import.meta.url), 'utf8'), { window, document: { getElementById: () => box } });
  window.LighthouseUI.render({ lighthouse: b });
  assert.match(box.innerHTML, /RM Methodology/); assert.match(box.innerHTML, /T\+31..60/);
  assert.match(box.innerHTML, /324 rooms/); assert.match(box.innerHTML, /pending Rate Insight/);
  const DB = db();
  try {
    const d = await dailyInputs(DB, { lighthouse: b, metrics: [], todos: [] }, Date.parse(today));
    assert.deepEqual(d.lighthouse.rm, b.rm);
  } finally { DB.close(); }
});

test('edge cases: out-of-horizon safety, mix zero-room/precision guards, rate validation and distinct statuses', () => {
  const ooh = run([row(-1), row(61)]);
  assert.deepEqual(ooh.map(r => r.horizon), [null, null]);
  assert.deepEqual(ooh.map(r => r.signals[0]), ['Insufficient Data', 'Insufficient Data']);

  const mZero = channelMix([{ market: ' p ', rooms: 10, room_revenue: 35000 }, { market: 'q', rooms: 0, room_revenue: null }]);
  assert.equal(mZero.ota.adr, 3500);
  assert.equal(channelMix([{ market: 'X', rooms: 5, room_revenue: -100 }]).wholesale.adr, null);
  const fpMix = [{ stay_date: today, market: 'X', rooms: 200, room_revenue: 200 * 725 }, { stay_date: today, market: 'P', rooms: 3, room_revenue: 2900 }];
  assert.equal(run([row(0, { opera: { otb: 380, pickup_7d: 0 } })], { marketMix: { rows: fpMix } })[0].signals[0], 'Wholesale Displacement Risk');

  assert.ok(validateRateInsight([]));
  assert.ok(validateRateInsight({ ...rate, received_at: 2026 }));
  assert.ok(validateRateInsight({ ...rate, daily: [{ ...rate.daily[0], compset_daily_rates: [{ hotel: 'Novotel', rate: 5000 }, { hotel: ' novotel ', rate: 4500 }] }] }));

  const soldWithRates = run([row(0, { my_price: null, sold_out: true, my_level: 'Sold out', m: null })], { rateInsight: rate })[0];
  assert.equal(soldWithRates.ari, null);
  assert.equal(soldWithRates.compset_avg_price, 4000);
  assert.match(soldWithRates.rate_status, /own public price missing or sold out/);

  assert.doesNotMatch(run([row(0)])[0].actions[0], /missing data/);
  assert.match(run([row(0, { opera: null })])[0].actions[0], /missing or stale/);
});

test('brief consolidates multi-day wholesale displacement, rounds indices, and UI stays structured & XSS-safe', async () => {
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const dates7 = [0, 1, 2, 3, 4, 5, 6].map(date);
  const daily = dates7.map(d => ({ Date: d, 'My price': 3000, 'My price level': 'Low', 'Smart Compset price level': 'High', 'Demand level': 'High', 'My OTB': .9, 'Market OTB': .7 }));
  const operaDays = dates7.map(d => ({ stay_date: d, otb: 381, pickup_7d: 2 }));
  const mixRows = dates7.flatMap(d => [
    { stay_date: d, market: 'X', rooms: 324, room_revenue: 324 * 1641 },
    { stay_date: d, market: 'P', rooms: 30, room_revenue: 30 * 3535 },
  ]);
  const b = buildBrief({ today, market: { daily }, opera: { days: operaDays }, marketMix: { received_at: rate.received_at, rows: mixRows }, rateInsight: rate });
  const dispActions = b.actions.filter(a => a.kind === 'wholesale_displacement');
  assert.equal(dispActions.length, 1);
  assert.equal(dispActions[0].dates.length, 7);
  assert.ok(b.actions.some(a => a.kind === 'underpriced'));
  const underEv = b.actions.find(a => a.kind === 'underpriced').evidence.join('\n');
  assert.doesNotMatch(underEv, /\d\.\d{5,}/);
  assert.match(underEv, /另有 2 天/);

  const xssBrief = structuredClone(b);
  xssBrief.rm.days[1].comp_level = '<img src=x onerror=alert(1)>';
  xssBrief.rm.days[0].actions = ['<script>alert(1)</script>'];
  const box = { innerHTML: '' }, window = {};
  runInNewContext(readFileSync(new URL('../public/lighthouse-ui.js', import.meta.url), 'utf8'), { window, document: { getElementById: () => box } });
  window.LighthouseUI.render({ lighthouse: xssBrief });
  assert.doesNotMatch(box.innerHTML, /<img src=x|<script>/);
  assert.match(box.innerHTML, /&lt;img src=x/);
  assert.match(box.innerHTML, /&lt;script&gt;/);
  assert.ok(box.innerHTML.indexOf('今天要做的事') < box.innerHTML.indexOf('RM Methodology'));
  assert.match(box.innerHTML, /竞品均价 4,000/);
  assert.match(box.innerHTML, /需求 82%/);
  assert.equal((box.innerHTML.match(/<details/g) || []).length, 2);
});
