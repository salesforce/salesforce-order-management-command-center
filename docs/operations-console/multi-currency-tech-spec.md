# Technical Specification: Multi-Currency Support in Command Console

**Status:** Draft implementation specification
**PRD:** [Command Console Multi-Currency PRD](multi-currency-prd.md)
**GUS work item:** W-24930990

**Display-policy follow-up:** W-24978046
**Branch:** `t/cc-om-fast-and-furious/w-24930990/multi-currency-support`
**Pull request:** Draft, targeting `main`

## 1. Intent and design decisions

The console currently formats monetary values as USD. Its monetary queries return totals without retaining enough currency information for the PRD’s separate-by-currency display.

Implement currency support through small shared helpers and targeted changes to existing readers and views.

Decisions agreed for this release:

- Cover all monetary displays in Command Console, including its embedded Service view, drawers, charts, and exports.
- Make shared currency utilities reusable by standalone OM Service Console and other apps. Migrating the standalone app is a follow-up.
- Display original record currencies; do not introduce exchange-rate conversion.
- Use bounded, paginated record reads for multi-currency monetary calculations.
- Withhold incomplete monetary calculations when a read limit is exceeded. Keep independently calculated counts available.
- Preserve the console’s read-only behavior and existing filtering rules.

**Salesforce constraint:** Adding `GROUP BY CurrencyIsoCode` is insufficient. Salesforce documents that grouped currency aggregates return amounts in the org’s default currency. Do not label those results with the grouped record currency. Read original monetary fields and calculate their totals locally in the shared read layer. [Salesforce currency-query documentation](https://developer.salesforce.com/docs/platform/salesforce-soql-sosl/guide/sforce-api-calls-soql-querying-currency-fields.html)

## 2. Determine the org’s currency mode

### Authoritative source

Use `GET /connect/organization` through the existing authenticated read transport.

Normalize these response fields:

- `features.multiCurrency`
- `features.defaultCurrencyIsoCode`, applicable when multi-currency is disabled.

Salesforce exposes both settings explicitly. This avoids guessing from locale, the currencies in the current results, or an unsuccessful describe request. [Salesforce feature definitions](https://developer.salesforce.com/docs/platform/apex-ref/references/apex-ref/apex-connectapi-output-features.html)

Expose the normalized result through a new shared read:

```js
// GET /api/currency
{
  mode: "single",              // "single" | "multi" | "unknown"
  defaultCurrency: "GBP"        // null for multi or unavailable
}
```

### Transport implementation

| Runtime | Implementation |
|---|---|
| Local server and browser OAuth | Read `/connect/organization` using the existing authenticated transport. |
| Inside Salesforce | Extend the existing read-only Apex `/features` response with currency settings. Map `/connect/organization` to that response in the platform transport. |
| Live connector artifact | Forward the same GET through the existing connector. Extend the local live-preview allowlist for this exact endpoint. |
| Demo | Return explicit synthetic currency settings without calling Salesforce. |

In Apex, use `UserInfo.isMultiCurrencyOrganization()`. Only when it returns false, use `UserInfo.getDefaultCurrency()` as the org’s currency. In a multi-currency org, that second method returns the user’s default currency, which must not become the record-currency fallback. [Apex UserInfo documentation](https://developer.salesforce.com/docs/platform/apex-ref/references/apex-ref/apex-methods-system-userinfo.html)

### Loading and caching

- Start currency discovery during the existing authenticated page load.
- Share one in-flight discovery request across readers.
- Cache successful settings for five minutes per connected org, following the existing org-feature cache pattern.
- Clear the page’s currency state on sign-out or org change.
- Do not retain failed discovery requests as successful settings.
- Return `mode: "unknown"` on discovery failure and allow retry. Never interpret failure as single-currency mode.
- Counts and non-monetary panels must remain usable when currency discovery fails.

### Record currency

Use schema-aware field selection to request `CurrencyIsoCode` only when available on the source sObject.

Resolution rules:

1. A valid code attached to the source record identifies that record’s monetary fields.
2. In confirmed single-currency mode, use the configured org currency when the field is absent.
3. Otherwise, currency is unavailable.

Do not infer a record’s currency from its sales channel, account, another record, or the user’s personal settings. Salesforce defines monetary fields on a record as belonging to that record’s `CurrencyIsoCode`. [Salesforce field documentation](https://developer.salesforce.com/docs/platform/object-reference/guide/field-types.html)

## 3. Shared code and application boundaries

Use four focused modules, with no new dependency or general-purpose reporting framework. Paths below are relative to `app/public/`.

| Ownership | Module/change | Responsibility |
|---|---|---|
| Shared, pure code | `shared/currency.js` — new | Currency-code validation, record-currency resolution, decimal accumulation, same-currency division, and formatting. No requests, DOM, or app state. |
| Shared data | `shared/data/currency-reads.js` — new | Org settings discovery, cached context, and bounded monetary row reads using the existing runtime kit. |
| Command Console | `operations-console/console-currency.js` — new | Render currency groups, comparison states, and monetary warnings consistently across console views. |
| Command Console data | `operations-console/data/currency-reports.js` — new | Own fixed report definitions, dataset reuse, rankings, and removal of unqualified legacy monetary results. |

Register the shared provider in the existing compositions and app profiles. Import direction remains:

```text
Command Console views → Command Console currency renderer → shared currency helpers
Command Console readers → shared currency reader → existing read runtime
```

Shared code must not import Command Console or standalone Service Console code.

### Shared interfaces

Keep the shared surface focused:

```js
resolveCurrency(record, context)
formatMoney(amount, currency, options)
sumMoney(values)
averageMoney(total, count, currency)

currencyContext()
moneyRows({ object, fields, where })
```

- Formatting always receives an explicit currency; there is no mutable global “current currency.”
- Formatters are cached by locale, currency, and formatting options.
- Pass the normalized org mode as `formatMoney`’s `options.mode`. Only `single` selects `Intl.NumberFormat` symbol display; `multi`, `unknown`, and omitted mode retain ISO codes, including compact displays. The pure shared formatter owns this policy and keeps code output as its safe default.
- Include the resolved display style in the formatter-cache key. Retain the existing locale, compact formatting, and currency-specific minor units.
- Command Console’s ordinary and grouped money helpers pass the current org mode. Pure currency renderers receive context explicitly; shared code imports no app state. Filtering to one currency in a multi-currency org must not select symbols.
- Use currency-specific fraction digits rather than assuming every currency has two.
- Keep full source precision during accumulation; round averages and display values once at the output boundary.
- Implement decimal accumulation in one shared helper using scaled integers. Keep internal `BigInt` values out of JSON.
- Serialize calculated amounts as decimal strings; original sObject field values retain their existing wire representation.

### Protect standalone Service Console

Shared order, account, record, history, and customer routes also serve standalone Service Console, including through the combined local host.

Add an explicit `money=record` query option to these shared routes. Command Console supplies it; existing callers retain their current response contract.

The option enables currency-aware field selection and monetary summaries through an internal options argument. It must not duplicate whole reader implementations.

Update Command Console’s drawer cache to recognize these URLs and avoid caching monetary responses marked incomplete or unavailable. Standalone Service Console can adopt the same option later.

## 4. Data calculations and interface changes

### Bounded monetary reads

For multi-currency monetary calculations:

- Reuse `allRows()` with Id-based pagination and existing authenticated transport.
- Read only the fields required by the affected panels.
- Set a shared limit of **10,000 matching records per monetary dataset**.
- Request up to 10,001 records to distinguish an exact-limit result from an exceeded limit.
- If the limit is exceeded, discard that dataset’s calculated monetary results.
- Show: **“Monetary results unavailable for this range. Choose a shorter date range or narrower filter.”**
- Do not export or send incomplete monetary totals to the agent.

A dataset is a source object plus its effective time range and filter conditions. Current and previous periods are separate datasets.

For confirmed single-currency orgs, retain existing server aggregates where they already produce the required result; attach the configured org currency. This preserves the efficient path for existing single-currency customers.

### Reuse reads within a request

Within dashboard and map readers, use fixed field lists and request-scoped promises so several panels can reuse the same monetary dataset.

Examples:

- Current-period Order Summaries supply order value, AOV, customer spend, and geographic spend.
- Product lines supply product revenue, family revenue, discounts, and cancelled value.
- Invoice rows supply invoice totals, balances, and unpaid-order rankings.

Keep this planning inside the owning application reader. Do not build a generic query planner or cache record datasets across refreshes.

Retain existing date fields, status exclusions, store/channel scoping, and backlog snapshot semantics. Reusing rows must not change which records qualify for a metric.

### Monetary result contract

Keep independent count fields at the existing panel level. In dashboard responses, original-currency summaries live under `currencyMoney.tiles` and report tables under `currencyMoney.panels`. Each tile summary has this shape:

```js
// Abbreviated currencyMoney.tiles.orders
{
  status: "complete",        // complete | unavailable | limit-exceeded
  excludedCount: 0,
  groups: [
    { currency: "EUR", orders: 1, value: "90", averageOrderValue: "90" },
    { currency: "USD", orders: 2, value: "300", averageOrderValue: "150" }
  ],
  previous: null             // matching prior-period groups, or null if unavailable
}
```

Monetary report panels use `{ status, excludedCount, sections }`. Each section carries `currency`, column definitions, and rows. Individual record amounts remain paired with their source `CurrencyIsoCode` or a preserved `currency` on a derived row.

Legacy converted monetary fields are cleared in multi-currency dashboard responses. The existing independent count/quantity payloads remain available. Single-currency live responses retain their existing aggregate path with the authoritative root currency context.

Each monetary group uses the existing panel’s relevant measures; it does not carry unrelated fields.

- Sort currency groups alphabetically.
- Individual records retain their original amounts and receive their own currency code.
- Derived history events and flattened line models must retain the source record’s currency.
- Currency-aware responses must not expose an unlabelled combined monetary scalar for mixed currencies.
- Calculate current/prior comparisons by currency code, not array position.
- A currency absent from the prior period has no comparison; do not invent a prior zero.
- Zero matching orders produce no average.
- Missing amounts are not silently converted to zero. Exclude them from the calculation and disclose the exclusion.
- Unknown-currency records remain in independent counts but are excluded from monetary groups.

### Required reader changes

| Area | Changes |
|---|---|
| Map and activity | Currency-aware order/return values, geographic spend, customer spend, and record amounts. |
| Dashboard | Order value/AOV, returns/refunds, payment flow, invoice balances, settlement, basket values, discounts, customer spend, and product revenue. |
| Shared order/account readers | Opt-in currency-aware detail, lifetime spend, averages, related records, and monetary history events. |
| Shared customer reader | Opt-in currency-aware order lists, item totals, credited totals, and refunded totals for the embedded Service view. |
| Policies | Select the policy record’s currency for monetary fields where available. If no currency can be established, show “Currency unavailable”; do not label it using an unrelated order. |

For customer/product rankings, partition by currency before sorting and taking the top results. Do not fetch a combined top ten and then split it.

Monetary percentages—such as discounts or share of spend—must use numerator and denominator from the same currency. Count- and quantity-based rates remain combined where valid.

## 5. UI, exports, and file changes

### Presentation

Use one consistent treatment:

- Monetary KPI cards contain a labelled value for each currency.
- Monetary tables include a currency column.
- Monetary charts and rankings render separate currency groups using the existing chart components.
- Each chart label and tooltip containing an amount includes its currency.
- A chart’s monetary scale must not combine currencies.
- Single-currency results show one group without requiring a selector.
- Monetary warnings appear within the affected panel; valid count panels remain available.
- Keep the existing stale-data treatment after refresh failures and never relabel previous results using newly selected filters.

Use existing design tokens and components. Do not add a global currency selector, conversion setting, or new chart library.

Command Console delegates monetary formatting to the shared formatter with the resolved currency and org mode. A confirmed USD single-currency org displays $100.00, and a GBP org displays £100.00 in en-US; a multi-currency org displays USD 100.00 or GBP 100.00. Discovery failure keeps known currencies explicit and does not introduce a USD fallback. CSV and agent monetary exports retain explicit currency codes.

### Exports and agent context

- Add a `currency` column to every export containing monetary values.
- Export calculated decimal values without UI rounding or compact notation.
- For tables combining currencies, export separate rows per currency.
- Disable the affected monetary export when its dataset is incomplete.
- Include currency in monetary facts supplied to Agentforce through the existing panel/CSV registration.
- Preserve existing exclusions for personal information.

### Change inventory

| Files or subsystem | Planned change |
|---|---|
| Four new modules listed above | Shared currency behavior, shared reads, and console rendering. |
| Shared org/runtime composition and app providers | Register currency reads and reuse existing schema/paging infrastructure. |
| Shared order/customer readers | Add the opt-in contract and preserve currency through flattened models. |
| Command Console map/dashboard readers | Replace unsafe monetary aggregates in multi-currency mode; reuse datasets. |
| Console kit, map, dashboard, drawers, embedded Service view | Pass explicit currencies and render monetary groups. |
| Console page loader and drawer cache | Load/reset context; support currency-aware URLs and partial states. |
| Console demo generator | Add deterministic currency scenarios matching live contracts. |
| Platform transport and existing Apex `/features` handler | Adapt org currency settings without adding a new Apex endpoint. |
| Source-layout registry and artifact/live-preview tooling | Register new modules and support the exact new read; retain the immutable refactor baseline with explicit W-24930990 feature records. |
| Existing tests and new owner-folder suites | Verify changed contracts, calculations, presentation, and compatibility. |

The repository currently has temporary implementation-parity checks that freeze existing module bodies. Their affected assertions are updated narrowly in this PR alongside explicit feature behavior checks. Preserve historical baseline files, import-boundary checks, and existing case coverage; do not regenerate hashes to conceal changed behavior.

## 6. Demo data shape and scenario coverage

### Generation rules

Keep `?demo=1` as the existing USD single-currency scenario. Add explicit `demoCurrency` scenarios selected only in demo mode.

Today, some demo KPIs are generated separately from the displayed orders. For new currency scenarios, use a small deterministic synthetic record fixture and derive summaries from it so filters, drill-downs, and totals agree.

**Filter actual fixture records before calculating currency groups and KPIs. Do not multiply USD totals by channel percentages and then attach different currency labels.**

Use dates relative to a fixed test clock, and relative to the demo’s reference time during manual use, so current/prior-period behavior remains reproducible.

The examples below show internal demo fixtures, not a new raw-record API. IDs are illustrative; actual fixture IDs must follow existing harness conventions. Existing fields and date fields omitted below remain present.

### Single-currency fixture

```js
{
  currency: {
    mode: "single",
    defaultCurrency: "GBP"
  },
  orderSummaries: [
    {
      Id: "demo-order-1",
      GrandTotalAmount: 100
      // CurrencyIsoCode is deliberately absent.
    }
  ]
}
```

The GBP scenario proves that absence of `CurrencyIsoCode` does not mean USD.

### Multi-currency fixture

```js
{
  currency: {
    mode: "multi",
    defaultCurrency: null
  },
  orderSummaries: [
    {
      Id: "demo-order-1",
      GrandTotalAmount: 100,
      CurrencyIsoCode: "USD",
      SalesChannelId: "web",
      SalesStoreId: "store-a",
      AccountId: "customer-a"
    },
    {
      Id: "demo-order-2",
      GrandTotalAmount: 200,
      CurrencyIsoCode: "USD",
      SalesChannelId: "web",
      SalesStoreId: "store-a",
      AccountId: "customer-a"
    },
    {
      Id: "demo-order-3",
      GrandTotalAmount: 90,
      CurrencyIsoCode: "EUR",
      SalesChannelId: "web",
      SalesStoreId: "store-a",
      AccountId: "customer-a"
    }
  ]
}
```

One store, channel, and customer can contain several currencies. Related sObjects containing monetary fields carry their own `CurrencyIsoCode` in multi-currency scenarios.

### Derived summary

For those three orders:

```js
{
  orders: 3,
  money: {
    status: "complete",
    excludedCount: 0,
    groups: [
      {
        currency: "EUR",
        orders: 1,
        value: "90",
        averageOrderValue: "90"
      },
      {
        currency: "USD",
        orders: 2,
        value: "300",
        averageOrderValue: "150"
      }
    ]
  }
}
```

The order count is 3. There is no combined monetary total of 390. These are illustrative panel payloads; existing `ok/data` wrappers and period structures remain where applicable.

### Selectable scenarios

| Scenario | Org configuration and data | Expected behavior |
|---|---|---|
| Default `?demo=1` | Single currency, USD; records omit `CurrencyIsoCode`. | USD symbols (for example, $100.00 in en-US); familiar demo remains available. |
| `?demo=1&demoCurrency=single-gbp` | Single currency, GBP; records omit `CurrencyIsoCode`. | GBP symbols (for example, £100.00 in en-US) without assuming USD. |
| `?demo=1&demoCurrency=multi` | Multi-currency with USD, EUR, CAD, and JPY current-period records; GBP appears only in the previous period. | Separate monetary results per currency. |
| `?demo=1&demoCurrency=multi-one` | Multi-currency enabled; matching records contain EUR only. | EUR-only display while org mode remains multi. |
| `?demo=1&demoCurrency=unknown` | Multi-currency; valid codes mixed with missing/invalid codes. | Exclude unidentified amounts; retain independent counts and explain exclusions. |
| `?demo=1&demoCurrency=limit` | Synthetic limit-exceeded metadata. | Withhold affected monetary KPIs and exports; retain counts. No need to generate thousands of UI records. |
| `?demo=1&demoCurrency=empty` | No matching orders or monetary groups. | Empty state, without inventing a currency or average. |

Discovery failure is a separate fixture within unknown-state test coverage. It must not be conflated with a missing code on an individual record. UI tests inject that failure through the existing harness.

### Permutations and combinations

| Dimension | Combinations covered |
|---|---|
| Channels and stores | One currency per channel; several currencies in one channel; the same currency across several channels/stores. |
| Customers and products | The same customer/product in several currencies, producing separate spend/revenue rankings. |
| Time | Currency in both periods; current period only; prior period only; no matching records. |
| Amounts | Positive, zero, fractional, negative adjustment/refund, and missing amounts. |
| Formatting | USD versus CAD for ambiguous dollar symbols; JPY for zero decimals. |
| Related records | Own currency present; own currency missing; deliberately different related-record currency to catch incorrect inheritance. |
| Filtering | All currencies → one currency → no records → restored selection. |
| Completeness | Complete results; exclusions; failed read; limit exceeded; retry recovery. |

The fixture includes orders, lines, returns, payments, invoices, credit memos, account monetary fields, and monetary history events. The USD 100 + USD 200 and EUR 90 example must be available as an isolated test subset even when the main multi-currency scenario includes additional currencies.

Use representative combinations, not the full Cartesian product. Unit tests cover calculation and resolution edge cases; browser tests cover the combinations users need to see.

## 7. Test coverage

### Shared unit tests

Add suites under `app/test/shared/unit/` covering:

- Currency resolution in single, multi, and unknown modes.
- Source-record currency taking precedence over unrelated context.
- Missing/invalid codes and failed discovery.
- Single-currency symbols versus multi/unknown-mode ISO codes; safe omitted-mode defaults; alternating display modes for the same currency without stale cache output; locale changes, compact output, and JPY precision.
- Decimal accumulation, negatives, averages, and no premature rounding.
- No average for zero eligible orders.
- Context caching, concurrent discovery, expiry, retry, and org isolation.

### Reader and transport tests

Use the existing `app/test/support/fake-org.mjs` harness and add Command Console integration cases for:

- Single-currency queries never selecting an absent `CurrencyIsoCode`.
- Multi-currency queries selecting the source object’s currency field.
- Original row values driving monetary totals, with no conversion-rate queries.
- The PRD’s USD/EUR totals and averages.
- Identical filters applied to counts and monetary datasets.
- Count totals retaining unknown-currency orders.
- Same-currency period comparisons and rankings.
- Pagination beyond 2,000 records; exact 10,000 and 10,001 boundaries.
- Shared datasets being fetched once per request.
- One failed dataset withholding only its dependent monetary results.
- Existing shared-route responses remaining unchanged without `money=record`.
- Identical normalized behavior through local, browser, platform, and connector transports.

Add Apex tests asserting currency settings against `UserInfo` in the running test org. Verify single- and multi-currency response variants with JavaScript transport fixtures; do not attempt to toggle the org feature inside an Apex test.

### Additional browser UI tests

Use the existing Playwright harness and owner folders.

| UI suite | New scenarios |
|---|---|
| Dashboard currency | Separate values/AOV, per-currency comparisons, grouped monetary charts and rankings. |
| Dashboard filters | Period/store/channel changes remove stale currency groups and recalculate values. |
| Dashboard exports | Currency columns, exact amounts, separate rows, and unavailable-export behavior. |
| Map | Currency-aware KPIs, geographic spend, activity amounts, and tooltips. |
| Side panels | Order, account, fulfillment, return, line, and timeline values use their source currencies. |
| Embedded Service view | Mixed-currency order lists and refund/credit summaries. |
| Failure states | Discovery failure, missing codes, record limit, empty results, and retry recovery. |
| Accessibility/layout | Keyboard access, readable currency labels, narrow viewport, and all three themes. |

Expected monetary results must come from explicit fixture values—not from the production formatter or aggregation helper being tested.

Default single-currency UI expectations use symbols. Multi-currency UI expectations and CSV currency columns retain explicit codes. Cover GBP cards, charts, map KPIs, record drawers, and the embedded Service view; a multi-currency org with EUR-only results still displays EUR. Preserve standalone Service Console regression coverage. Every new `console-*.js` module must have a test importing it, as required by the repository guard.

## 8. Implementation and review notes

- Deliver all changes in one Draft PR against `main` for W-24930990.
- Keep standalone Service Console adoption out of scope; its profile only registers the lazy shared provider for future reuse. Shared detail routes opt in through `money=record`.
- Existing count and quantity panels remain the source for independent non-monetary measures. Their unneeded monetary totals are removed from currency-aware responses; no general SOQL parser or query-planning framework is introduced.
- Optional related fields are checked against the related object’s describe before including them in monetary datasets. Missing account/product attributes must not fail every financial KPI.
- Monetary tables, comparisons, and charts reuse existing UI components. Multi-currency KPI values and comparisons use one line per currency and existing design tokens.
- The shared accumulator retains decimal digits received from the transport; it cannot recover precision already lost by the existing JSON number parser.
- Apex assertions are included for the in-org adapter. Running them requires a Salesforce test org; local JavaScript/browser checks do not substitute for Apex execution.

## 9. Implementation sequence and acceptance

1. Address the temporary implementation-freeze constraint with targeted behavior coverage.
2. Add shared currency helpers and org-context discovery.
3. Add the platform adapter and transport tests.
4. Add bounded monetary reads and shared-route opt-in behavior.
5. Migrate map/dashboard calculations and shared detail projections.
6. Update console rendering, exports, agent facts, and caching.
7. Add demo scenarios and browser coverage.
8. Verify artifacts, deployment registration, and standalone compatibility.

Acceptance requires:

- Every monetary display identifies its currency.
- Multi-currency amounts use the source sObject’s code.
- No combined monetary total, average, comparison, or ranking crosses currencies.
- Single-currency orgs work without `CurrencyIsoCode`.
- Unknown or incomplete monetary results are clearly disclosed.
- Existing non-monetary functionality and standalone Service Console behavior remain intact.
- Demo records, filtered results, drill-downs, and calculated summaries agree.
- Targeted tests and artifact builds pass, followed by `node --test "app/test/**/*.test.mjs"`.

This document describes the implementation contract and verification requirements. Test results for the exact PR revision belong in the PR description.
