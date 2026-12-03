# PRD: Currency Conversion in OMS Command Center

## Purpose

Help users understand the overall value of their business when orders use different currencies. Command Center should show monetary summaries in the org’s corporate currency, using the exchange rates configured in Salesforce.

## Problem

Command Center currently separates monetary summaries by currency. An org with five currencies can show five Order Values and five Average Order Values.

These values preserve the original currencies, but make it difficult to answer basic questions:

- What is the total value of our orders?
- What is the average order value across all orders?
- Which sales channel, product or customer contributes the most value?
- How does performance compare with the previous period?

## Desired experience

Users see one combined monetary value for each summary, clearly labeled with the corporate currency. They can see when conversion has occurred and access the original currency breakdown when needed.

Single-currency orgs keep their existing experience.

## Scope

This change applies only to OMS Command Center, including monetary summaries in its Operations and Dashboard views:

- Order Value and Average Order Value.
- Return and refund totals.
- Payment, invoice and outstanding balance summaries.
- Product revenue and customer spend.
- Monetary charts, rankings and period comparisons.

Service Console is outside the scope of this change.

## Requirements

### 1. Use the org’s corporate currency for monetary summaries

In a multi-currency org, Command Center must combine monetary amounts into the corporate currency configured in Salesforce.

Use the org’s configured Salesforce exchange rates. Users must not need to configure separate rates in Command Center.

Display the currency code with each summary, such as `USD 225.00` or `GBP 180.00`.

### 2. Show one Order Value and one Average Order Value

Order Value must represent the combined value of the matching OrderSummary records, expressed in corporate currency.

Average Order Value must equal the combined converted Order Value divided by the matching order count. It must not be calculated by averaging the separate averages for each currency.

Existing rules for which orders are included remain unchanged.

### 3. Provide a visual indication and hint for converted KPIs

When a KPI includes amounts converted into the org’s corporate currency, Command Center must provide a clear visual indication that conversion has occurred.

A hint must explain the currency used and that conversion follows the exchange rates configured in Salesforce.

The indication and hint must appear only when conversion has occurred. The exact wording and visual design will be decided during implementation.

Determine whether conversion has occurred from the records included by the current filters, rather than every currency enabled in the org. Do not show the indication or hint when all included amounts are already in corporate currency.

### 4. Keep original amounts available

Users must be able to view the original currency breakdown for converted summaries.

Individual order details must continue to show the original amount and currency. Conversion must not change amounts stored on Salesforce records.

### 5. Keep related summaries consistent

Monetary totals, charts, rankings and comparisons must use the same corporate currency and conversion basis.

For example, a ranking of customers by spend must compare their converted spend across currencies.

Current-period and previous-period values must use the same reporting basis.

### 6. Respect filters

Date, sales channel and other existing filters must apply consistently to the converted totals, averages, comparisons and original currency breakdown.

The conversion indication and hint must update when filters change.

### 7. Preserve single-currency behavior

Single-currency orgs must retain their existing monetary calculations and currency-symbol display, such as `$100.00` or `£100.00`.

They must not show a conversion indication or hint.

### 8. Handle unavailable results clearly

If Command Center cannot determine the corporate currency or obtain a reliable converted result, show that the monetary summary is unavailable.

Do not assume USD, add unconverted amounts together, or present a partial converted amount as a complete total. Nonmonetary metrics should remain available where possible.

### 9. Label exports clearly

Exported converted summaries must identify the reporting currency and indicate that the amounts are converted.

Original currency breakdown exports must retain their original currency codes.

## Example

Assume the corporate currency is USD and the configured exchange rate is GBP 1 = USD 1.25.

| Order | Original amount | Amount in corporate currency |
|---|---:|---:|
| Order A | USD 100.00 | USD 100.00 |
| Order B | GBP 100.00 | USD 125.00 |

Command Center shows:

- **Order Value:** USD 225.00
- **Average Order Value:** USD 112.50
- A visual indication and hint explaining that conversion into USD has occurred using Salesforce-configured exchange rates.

The original breakdown remains available: USD 100.00 and GBP 100.00.

If the user filters to Order A alone, Order Value becomes USD 100.00 and the conversion indication and hint disappear.

## Exchange-rate expectations

Converted summaries reflect the org’s current configured exchange rates when data is refreshed. Historical converted summaries may therefore change after an exchange-rate update.

Preserving the exchange rate from the date an order was placed is outside this scope.

## Acceptance criteria

- Orders in several currencies produce one combined Order Value and one Average Order Value.
- A non-USD corporate currency works without special configuration in Command Center.
- A visual indication and hint are provided whenever a displayed KPI includes converted amounts.
- The hint explains the reporting currency and use of Salesforce-configured exchange rates.
- No conversion indication or hint appears when all included amounts already use corporate currency.
- A multi-currency org with only one source currency still converts when that currency differs from corporate currency.
- Filters update the values, breakdown, conversion indication and hint consistently.
- Monetary charts, rankings and comparisons use the corporate-currency basis.
- Single-currency orgs retain their existing symbol-based experience.
- Users with the same record access and filters see the same reporting currency regardless of their personal currency.
- Service Console behavior remains unchanged.
