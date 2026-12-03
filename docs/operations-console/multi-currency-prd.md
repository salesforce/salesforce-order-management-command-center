# Product Requirements: Multi-Currency Support in Command Console

**Work item:** W-24930990

**Display-policy follow-up:** W-24978046

## Goal

Display monetary values accurately and make their currency clear everywhere in the console. Calculate monetary KPIs without combining different currencies.

Throughout these requirements, “orders” means **Order Summary records**.

## Currency detection and display

- On load, automatically determine whether the connected Salesforce org supports multiple currencies.
- **Every monetary field must display its currency**, including values in KPI cards, charts, tables, tooltips, record details, and available exports.
- In a multi-currency org, use the `CurrencyIsoCode` attached to the sObject whose monetary field is being displayed. For Order Summary amounts, use `OrderSummary.CurrencyIsoCode`.
- Do not assume that all records, or all orders in a sales channel, share a currency.
- In a single-currency org, use the org’s configured currency and work without the `CurrencyIsoCode` field.
- In a confirmed single-currency org, retain the currency symbol, such as **$100.00** for USD or **£100.00** for GBP, using the existing locale.
- In a multi-currency org, display explicit ISO codes, such as **USD 100.00** or **EUR 90.00**, even when the selected records contain only one currency. Determine this policy from the org setting, not the current results.
- When org mode is unknown, retain explicit codes for known record currencies; never assume single-currency mode or USD.
- If currency cannot be determined, mark the amount as “Currency unavailable.” Do not guess or include it in monetary totals and averages.

## KPI calculations

- The currencies shown must reflect the orders matching the current date range, sales channel, and other active filters.
- When matching orders use one currency, show monetary KPIs in that currency.
- When matching orders use multiple currencies, show monetary KPIs separately for each currency.
- **Total order value:** Sum Order Summary grand totals separately for each currency.
- **Average order value:** Divide each currency’s total Order Summary grand total by its Order Summary count.
- **Counts and non-monetary KPIs:** Continue combining currencies where the calculation does not depend on monetary amounts. Orders with unknown currency remain included in these counts.
- **Monetary trends, comparisons, and rankings:** Calculate and display them within the same currency. Show “No comparison available” when a matching comparison is missing.
- Recalculate results and currency groups whenever filters change.
- For an empty result, show “No orders found,” without inventing a currency or showing an undefined average as zero.

## Acceptance examples

- A single-currency org loads successfully without `CurrencyIsoCode`; monetary fields show the configured org currency with its locale-appropriate symbol. USD 100 displays as **$100.00**, and GBP 100 as **£100.00**, in en-US.
- A monetary field on an sObject with `CurrencyIsoCode = CAD` displays CAD, even when other records use USD.
- Two USD Order Summaries with grand totals of 100 and 200, and one EUR Order Summary with a grand total of 90, produce:
  - Order count: **3**
  - Total order value: **USD 300; EUR 90**
  - Average order value: **USD 150; EUR 90**
- A sales channel containing several currencies shows separate monetary KPIs for each.
- Charts, tooltips, and details follow the org-based symbol/code policy. Exports retain explicit currency codes independently of UI formatting.
- Amounts with unknown currency are clearly identified and excluded from monetary calculations, with an explanation.

## Boundaries

This release displays amounts in their original currencies. Currency conversion, exchange-rate management, and combined monetary KPIs across currencies are outside scope. The console remains read-only.
