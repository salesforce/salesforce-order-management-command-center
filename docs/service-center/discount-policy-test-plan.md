# W-25199714 · Service Console discount policy

## Local regression tests

Run the repository suite from the project root.

```sh
node --test "app/test/**/*.test.mjs"
```

| Scenario | Expected result |
| --- | --- |
| Preview and submit an Edit with a zero line total, unchanged positive price and positive quantity | The gate refuses the edit before it sends a change order or starts settlement. The same check covers new lines. |
| Reprice an item with a store promotion | The preview preserves the exact store total. Any residual cents appear in an explicit adjustment alongside the rounded unit price. |
| Apply an agreed increase to a promoted exchange line | For an unchanged quantity, the gate verifies the stored line and requires the unit-price increase and total increase to agree in cents. The original promotion stays in place. |
| Lower a unit price and its corresponding line total together | The policy counts the principal reduction once. Removing units at the same effective price does not create a discount on the remaining units. |
| Reduce a tax row, including an amount that crosses zero | The policy includes the tax reduction alongside any principal reduction and previous discounts. Check the exact cap, one cent above it, and a subsequent edit. |
| Move tax between rows | Replacing tax on the same order line preserves its net tax. Increasing tax on another line does not offset a discount on the first line. |
| Read incomplete principal, tax or adjustment history for a capped discount | Block refuses further discounts with unreadable history. Warn reports the missing history and allows an otherwise valid request. Missing amounts on records being changed are validation errors for both. A successful empty adjustment or tax read counts as complete history. |
| Check an order with 2,000 lines, 6,000 adjustment rows or 6,000 tax rows | Both gates agree at the limit and detect an extra row. The order display can still read larger orders. |
| Swap at the existing price, then reprice the replacement to the same odd-cent quote | The replacement retains the rounding marker and gets a single rounding adjustment. The displayed subtotal and tax match the preview and submit results. An even quote clears the adjustment. |
| Reprice a EUR order | A newly built cart requests EUR and the quote must confirm it. An absolute cap in EUR can be compared with the order amounts. With a cap in a different or unknown currency, Block refuses and Warn reports that the cap cannot be evaluated. A percentage cap uses the order’s own amounts. |
| Preview rounding on a regular order or submit a different amount from the exchange balance | The gate refuses the request before sending an adjustment. |
| Place an exchange with a one-cent rounding difference | Preview may repeat. The session that placed the exchange retains the verified amount. A confirmed submission claims it until the response. A proven validation refusal permits a corrected attempt. Success or an ambiguous response consumes it. The exchange order’s discount policy still applies. |

The action tests use a fake Salesforce transport and check which writes were sent. The sample-data exchange test also checks the order balance after the adjustment.

Line amount validation and store repricing use two decimal places. Store quotes for currencies with a different ISO minor-unit scale, such as JPY or KWD, are refused. Discount policy enforcement uses the order currency and does not use reporting exchange rates. A single-currency org can omit both ISO codes when neither object exposes them.

## Salesforce validation

In a disposable Order Management sandbox, validate the Apex changes using the service app’s check-only deployment. Replace `TEST_SANDBOX` with the sandbox alias.

```sh
cd org/service-app
sf project deploy validate --source-dir force-app --target-org TEST_SANDBOX \
  --test-level RunSpecifiedTests \
  --tests SomServiceActionsTest SomServicePolicyTest SomServicePayNowTest SomServicePaymentTest
```

Use a sandbox fixture with an adjustment policy for an in-org preview. Check that Edit and the Apex relay agree on the exact-cap and over-cap cases, including an order with an existing discount and a signed tax row. Compare the displayed product subtotal and tax with the expected amounts separately.
