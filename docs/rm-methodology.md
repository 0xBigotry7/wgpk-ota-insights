# RM decision support v2

The workbench, `/api/agent/lighthouse?view=brief`, `/api/agent/daily` and copilot share `rm.methodology` and dated `rm.days`. These are transparent hotel-calibratable heuristics, not a reproduction or certification of IDeaS, STR or Cornell algorithms. [STR definitions](https://www.costar.com/en-gb/gbr/products/str-benchmark/resources/glossary) motivate occupancy versus rate/revenue separation; [IDeaS displacement principles](https://ideas.com/meeting-space-revenue-management/) motivate protecting higher-contribution demand. No automatic pricing or restrictions are executed.

## Threshold matrix

Dates include today through T+60 (61 dates if complete). Velocity is net OPERA 7d pickup divided by effective inventory when available, otherwise 422 physical rooms. A negative pickup is retained.

| Horizon | Occupancy trigger | Fast pickup / inventory | Market OTB compression | Unavailable hotels |
| --- | --- | --- | --- | --- |
| T+0..3 Tactical Close-Out | 85% | 4% | 85% | 20% |
| T+4..14 Short-Term Yield | 75% | 3% | 80% | 15% |
| T+15..30 Pace Yield | 65% | 2% | 75% | 12% |
| T+31..60 Early Compression & MinLOS Guard | 50% | 1% | 70% | 10% |

Signals can coexist. Review priority is 100 displacement, 80 underpricing, 70 compression, 30 soft demand, 0 balanced/insufficient data; these scores do not estimate money. Existing distribution-closure and channel/source diagnostics retain their own operational ranking.

- **Wholesale Displacement Risk:** operational OTB >80%, X share >=50%, and X ADR <=75% of OTA ADR. Review future wholesale/promo availability and block wash; never cancel contracted rooms automatically.
- **Underpriced / Early Sell-Out Risk:** ARI <0.95, or own categorical price at least one band below compset when ARI is unavailable; plus occupancy trigger, fast pickup, or at least two categorical bands below with High/Very high demand. Review BAR increase and promo restrictions.
- **Compression Yield Opportunity:** both compression thresholds met, plus occupancy trigger or fast pickup. Review BAR. Review MinLOS 2N only for T+15..60 with an adjacent compression date, subject to arrival/shoulder-night displacement checks.
- **Soft Demand / Hold & Stimulate:** occupancy below trigger, pickup <=0, and both market compression inputs below thresholds. Hold BAR, investigate conversion and fenced promotions.
- **Balanced:** no trigger with complete occupancy, pickup, compression and price-position inputs. Missing/stale inputs produce Insufficient Data if no supported risk can be diagnosed.

Channel share uses all OPERA market-code rooms as denominator. X is Wholesale; P+Q are OTA; everything else is Direct/Other, including groups, HOUSE and COMP. ADR is summed room revenue / summed rooms, never an unweighted mean of code ADRs. ADR spread is OTA minus Wholesale; discount is 1 − Wholesale ADR / OTA ADR. Missing revenue is unknown. Live `los_market_forecast` is passed through `operaForBrief`; optional fresh `pms_daily_details.effective_inventory` is joined from the latest snapshot.

MPI = Lighthouse My OTB / Market OTB on consistent physical-room basis. ARI = public My Price / arithmetic mean of supplied comparable positive competitor rates. RGI = MPI × ARI. Ratios use 1.0 parity, not 100. Public scraped rates are not realized ADR, and market/compset populations may differ: ARI/RGI here are forward proxies, not STR realized performance indices. Missing/zero denominators produce null. Numeric market demand is optional and never fabricated from a category.

Known delivery timestamps older than 72h suppress affected matrix signals or exclude Rate Insight/mix data; source timestamps are returned for inspection. Undated direct fixtures can be evaluated, so callers must supply real delivery timestamps. Unknown timestamps remain visible as null. No unconstrained-demand, wash or STLY estimates are invented; room types, commission and cancellation terms remain manual checks.

## Optional Rate Insight contract

Authenticated existing `POST /api/ingest/lighthouse` accepts `views.rate_insight`, stored in the existing schemaless `lighthouse_views.body`. No D1 migration is needed. `GET /api/agent/lighthouse?view=rate_insight` reads the same view. Example:

```json
{
  "views": {
    "rate_insight": {
      "currency": "THB",
      "received_at": "2026-12-03T00:00:00Z",
      "daily": [{
        "stay_date": "2026-12-03",
        "market_demand_pct": 82,
        "compset_daily_rates": [
          {"hotel": "Novotel Phuket Kamala Beach", "rate": 5000},
          {"hotel": "The Marin Phuket Kamala Beach", "rate": 4500},
          {"hotel": "Radisson Resort and Suites Phuket", "rate": null},
          {"hotel": "Wyndham Garden Naithon Phuket", "rate": 4000}
        ]
      }]
    }
  }
}
```

Hotel names must be unique per date; rates must be positive finite numbers or null for unavailable observations. Currency must be THB; numeric demand is 0..100 or null. The collector must ensure comparable room/LOS/tax/cancellation conditions. An empty/absent/stale rate feed preserves null ARI/RGI and the explicit label `ARI: pending Rate Insight feed (using Market Insight Smart Compset level as proxy)`. Connecting a collector to this contract activates calculations without changing the engine. Collector implementation and subscription verification are outside this seam; no production account was changed.
