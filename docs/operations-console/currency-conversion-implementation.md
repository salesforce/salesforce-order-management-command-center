# Currency conversion in OMS Command Center

The Operations and Dashboard views report monetary summaries in the corporate currency configured in Salesforce. Single-currency orgs retain symbols and existing calculations. The standalone OM Service Console and individual record amounts retain their original currencies. Dashboard Service analytics follow the same corporate-currency reporting rules as the other Dashboard domains.

This extends the original-currency reporting delivered in PRs 142 and 145. The original-currency breakdown remains available through native disclosures on KPI cards, tables and the persistent map legend. A compact info bubble beside converted KPI amounts explains conversion on hover or keyboard focus; there is no conversion accordion and no bubble when conversion has not occurred. Hover tooltips contain plain text rather than unreachable interactive controls. The earlier multi-currency documents describe the original implementation; this document describes the corporate-currency reporting extension.

## Live reporting

- Detect the org mode through the existing authoritative currency context. Never infer mode from orders, locale or user currency.
- Only multi-currency Command Center reports read `CurrencyType.IsoCode`, `ConversionRate` and `IsCorporate`. Include inactive currencies because existing records can still use them.
- Read one fresh rate snapshot per report refresh through the existing authenticated, read-only SOQL transport. The platform transport can relay ordinary SOQL through the existing Apex reader; this change requires no Apex deployment or additional endpoint.
- Require exactly one corporate currency with a conversion rate of one. An inaccessible or incomplete configuration withholds converted monetary results; it never assumes USD or rate parity.
- Salesforce defines rates as units of the source currency per corporate currency unit. The shared reporting layer divides original amounts by their source rate. It retains exact rational values during conversion, aggregation, ranking and average calculation, then rounds final monetary results to the reporting currency precision. Public reports contain decimal strings; original records retain their original values.
- This implementation deliberately reuses the bounded original-row report definitions for both bases. It does not call `convertCurrency()`, which targets personal currency, or combine aggregate results labeled with record currency. Salesforce supplies the rates; the shared read layer performs conversion before aggregation and ranking. This refines the initial aggregate-query proposal to support the existing product, cancellation, customer and settlement calculations consistently with minimal duplication.
- A request-local source cache shares each dataset between original and converted reports. No extra order reads are made for the breakdown, and rate snapshots are never globally cached across orgs or users.
- Existing date/channel/store filters apply before conversion. Existing status rules and count definitions remain unchanged.
- Keep the 10,000-record completeness guard. A cap, unknown record currency, missing required amount or missing applicable rate cannot produce a partial headline total. Independent counts remain available. Raising reporting capacity through native aggregates is a separate change.

## Code ownership

- `shared/currency.js`: decimal division alongside existing decimal sums and averages.
- `shared/currency-conversion.js`: pure configuration validation and reporting-copy conversion. It has no app state or network requests.
- `shared/data/currency-conversion.js`: read corporate configuration only after confirming multi-currency mode.
- `operations-console/data/currency-reports.js`: reuse report definitions to calculate corporate totals, AOV, rankings, rates and comparisons, retaining the original report as a breakdown. Convert every period using the same snapshot.
- Command Center read models opt in. Shared record readers and Service readers are unchanged.
- Command Center renderers show a compact, keyboard-accessible conversion info bubble only when a displayed result includes conversion, including a converted comparison period. They show explicit corporate currency codes. Dashboard tables place a bubble beside each converted monetary amount, including balance summaries, and omit the redundant Currency column from corporate reporting tables; section and chart headings do not repeat that currency. Original-currency breakdown tables retain the Currency column and have no conversion bubbles. CSV exports retain their currency column in both views. Currencies with the same columns share one table header, followed by all currency rows. Converted bar charts stay directly after their main table and before the original-currency disclosure.
- Converted panel exports use a “CSV · converted” button and explicitly state “Converted to [currency]; corporate currency; current Salesforce exchange rates” in the CSV conversion_basis column. Reports requiring no conversion retain the “CSV” label and state that no currency conversion was applied. The original breakdown has a separate CSV retaining original currency codes and values.

Rates are the org's current standard rates, not historical order-date rates or market feeds. Historical KPIs can change after rates are updated. Salesforce record values are never written or changed.

## Demo URLs

Append `#orders-analytics` to open the Orders KPIs directly.

| Query | Scenario |
|---|---|
| `?demo=1` | Existing USD single-currency data and symbols |
| `?demo=1&demoCurrency=single-gbp` | GBP single currency; symbols, no conversion indication |
| `?demo=1&demoCurrency=multi` | USD corporate, five orders across USD/EUR/CAD/JPY; total USD 522.70 and AOV USD 104.54 |
| `?demo=1&demoCurrency=multi-one` | EUR-only records in a multi-currency org; converted to USD 112.50 |
| `?demo=1&demoCurrency=conversion-filter` | Mixed currencies; Web channel filter leaves USD-only records and removes the conversion indication |
| `?demo=1&demoCurrency=converted-returns` | USD orders with a GBP return; customer rankings indicate the converted returned amount |
| `?demo=1&demoCurrency=corporate-only` | Multi-currency org with USD-only records; no conversion indication |
| `?demo=1&demoCurrency=corporate-gbp` | Same mixed records reported as GBP 418.16 |
| `?demo=1&demoCurrency=rates-unavailable` | Configuration unavailable; counts retained, converted money/export withheld |
| `?demo=1&demoCurrency=unknown` | Missing/invalid source currencies; combined money withheld |
| `?demo=1&demoCurrency=limit` | Existing completeness limit exceeded |
| `?demo=1&demoCurrency=empty` | Empty selection; no invented AOV or conversion indication |

Demo data uses the same report and conversion functions as live data. Demo rates are synthetic: with USD corporate, EUR/GBP 0.8, CAD 1.25 and JPY 100 units per USD. The standalone OM Service Console and Operations Console order drawers display original-currency amounts in demo mode.

## Verification

Unit tests cover rate direction, exact decimal handling, negative/zero amounts, invalid configuration, missing rates and data, refresh, single/unknown modes, filtered totals and AOV, combined rankings and preservation of original records. Fake-org integration tests exercise real read routes, paging/limits, denied configuration, rate refresh, geography isolation and legacy/Service isolation.

Browser tests cover converted KPIs, original and converted CSVs, filter changes, foreign-only and corporate-only selections, GBP corporate currency, missing rates, hover/focus conversion tooltips, Escape dismissal, keyboard disclosures, original record drawers, both single-currency examples, and all three Operations Console themes. Dashboard coverage includes the Service analytics tab. Run the full suite and require browser execution separately as documented in `changing-the-console.md`.

A real multi-currency Salesforce org still needs a release smoke check for CurrencyType visibility and representative totals in each supported live transport. Fake-org tests and demo tests do not establish that org-specific permissions or configuration are correct.


## Dashboard review coverage

All 14 monetary report panels use the same currency table, original breakdown and CSV renderers. Conversion flags are tracked per monetary field, so a converted return does not mark corporate-currency spend as converted, and a converted prior period does not mark current product revenue. Monetary bar values carry the same indication as their table cells, with only the conversion tooltip visible when their info button is hovered. Conversion labels for ranked exports reflect the displayed rows, excluding foreign-currency records outside the top ten. Counts, percentages, original amounts and single-currency views do not gain conversion bubbles.

Unit coverage checks per-field conversion, original exports and every monetary report for mixed currencies, GBP corporate currency, corporate-only records, converted returns and outstanding balances. Browser coverage walks every Dashboard tab: each currency accordion starts collapsed, opens and closes with pointer, Enter and Space, preserves its original currency rows and keeps other accordions independent. It also covers both single-currency modes, table/chart/disclosure ordering, conversion tooltips, filters and CSV downloads. Policies retain their configured currency because they are policy limits rather than converted KPI summaries.

Use `?demo=1&demoCurrency=conversion-balances#dashboard/payments` to exercise nonempty unpaid invoice and refund balance tables. This supplements the existing mixed-currency, corporate-only, foreign-only, GBP corporate, converted-return, unavailable-rate and single-currency scenarios. A live-org verification is still required to confirm the target org's permissions and configured exchange rates; automated demo and fake-org coverage does not replace that check.


## Review regressions

- Validate conversion after selecting the rows and amount fallback a metric consumes. A failed refund or an unused null amount cannot invalidate another metric. A contributing amount with a missing rate remains unavailable, never a partial total.
- Build original customer and product ranking breakdowns from the entities displayed in the corporate ranking, using their untrimmed original aggregates. Their original CSV includes the same entities.
- Index customer returns once per report pass by account and currency, rather than scanning all returns for each account.
- Retain the combined Most frequent shoppers order-count ranking during rate/configuration failures. Mark monetary fields unavailable and withhold the main monetary CSV; original complete exports remain available.
- Keep current-period and comparison-period conversion flags separate. Place comparison help beside a displayed converted comparison; a zero/missing comparison does not put an icon on an unconverted current amount.

Additional demo queries: `demoCurrency=rounding-precision` (GBP 25.08 total from three EUR 10.03 orders), `metric-validation` (failed refund without a rate and null line-amount fallback), `ranking-breakdown` (a combined winner outside each source-currency top ten), `zero-comparison` and `converted-comparison`. Use these with `?demo=1&…#orders-analytics`. The `rates-unavailable` scenario also exercises retained shopper counts under Customers.


Geographic money groups carry JSON-safe exact-value metadata alongside their rounded display value. Shared pooling reconstructs the exact amounts from this metadata, so combining cities or regions does not add already-rounded display values. Metadata stays out of table columns and CSV exports. Invalid precision metadata withholds the pooled result. Payment capture/refund percentages require an available numerator and nonzero available denominator; an unavailable amount is never treated as zero, while genuine zero percentages remain visible.

Use `?demo=1&demoCurrency=geographic-precision` and the Customers map layer for the three unrecognized-city pooling regression (GBP 25.03), and `?demo=1&demoCurrency=payment-unavailable#dashboard/payments` for missing-rate capture/refund percentage checks.
