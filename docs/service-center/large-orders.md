# Large orders

A B2B restock can have thousands of lines. This page covers four things: how OM Service Console handles an order that big, what
the org's flows do with one, what we measured, and how to make a large test order. Everything here was found with a
2,000-line order in a demo org on 2026-10-22.

The test order is `SOMService-BigCancel-2000` (account "Test General"). It has
2,000 lines over 20 stockless test products, a delivery charge and a 5% tax line on each line. It has no payment, store or
sales channel. Only previews have been run against it: every line is still Ordered. Use it before making another one.

## How OM Service Console handles a big order

| What | How | Where |
|---|---|---|
| Reading the order | Lines, tax lines, adjustments, fulfillment order lines and return order lines are read page by page by Id (`… AND Id > '<last>' ORDER BY Id LIMIT 2000`), past the 2,000 rows one query returns. Each page is a plain query, so this works the same locally, hosted, in-org and in Cowork | `allRows()` and `csOrder()` in `om-core.js` |
| Orders past 10,000 lines | The read stops at 10,000 lines (30,000 tax and adjustment lines), sets `truncated`, and the page says only the first 10,000 are shown | `ORDER_LINES` in `om-core.js` |
| Finding lines | Past 10 lines, the lines table gets a search (name, SKU or code, every word must match) and pages of 100 rows, in the order details, Edit, Adjust and Cancel | `linesTable()` in `service/lines-table.js` |
| Choosing lines to cancel | A checkbox per line (checking it fills in all of the line that can be cancelled). The header checkbox selects every line the search shows, on every page, and shift-click selects a run of lines. A filter shows All, Can cancel or Selected. A bar that stays in view counts lines, units and roughly what they come to | `pick()`, `toggle()` and `pickedBar()` in `service/change.js` (Cancel's columns for `linesTable()`) |
| Sending the cancel | Up to 2,000 lines in one `preview-cancel` and one `submit-cancel`, so one change order and one refund. Every other action still takes 100 lines at most | `CANCEL_LINES` in `om-actions.js`. `CANCEL_MAX` in `service/change.js` is the same number, and a test keeps them equal |
| The request | The local server takes up to 512 KB per action (a 2,000-line cancel is about 100 KB). The Apex relay has no cap on cancel items | `server.mjs`, `SomServiceActions.changeInput()` |
| Rendering | Every page of 100 lines is rebuilt on each keystroke. `money()` and `num()` keep one `Intl.NumberFormat` per currency: `toLocaleString` with options builds a new one each call, which made typing take up to 186 ms | `service/ui.js` |

The sample data (`?demo=1`) has a 2,000-line order for Northwind Outfitters. Every 25th line has shipped and every
40th has partly shipped, so not every line can be cancelled. `app/test/service-big-order.test.mjs` cancels it end to end.

## What we measured (a demo org, local mode)

| Step | Result |
|---|---|
| Read the order in OM Service Console (`/api/cs/order/:id`, 2,000 lines and 2,000 tax lines) | About 6 seconds, 1.3 MB, two pages of each |
| `preview-cancel` with 2,000 change items | Accepted, about 3 seconds. Cancelling every product line took the delivery charge too, so the new total was $0.00 |
| `submit-cancel` with 2,000 items | Not tried |
| The org's flow creating the Order Summary | Failed: "Limit Exceeded". The activation rolled back |
| `POST /commerce/order-management/order-summaries` | Created the summary from the same order in about 23 seconds |

## The org's flows on a big order

The demo org has no Apex triggers and no validation rules on Order, OrderItem, OrderDeliveryGroup or OrderSummary. Only
Order `EffectiveDate`/`Status`, OrderItem `OrderId`/`Quantity` and OrderDeliveryGroup `OrderId` are required. These
flows act on a new order (read from their definitions, unless it says *seen*):

| Flow | When it runs | On a big order |
|---|---|---|
| `Create_Order_Summaries_Flow` | After an Order is saved with `Status = Activated` and a `SalesChannelId`. It calls `createOrderSummary` (Managed) in the same transaction | *Seen:* fails at 2,000 lines with "Limit Exceeded", and the Order stays Draft. An Order with no sales channel is skipped, so the summary can be made through the Connect API instead |
| `Approve_Order_Summary` | On `OrderSummaryCreatedEvent`. It sets the summary to Approved | *Seen:* ran, and the summary is Approved |
| `Routing_Step_1_Schedule_Routing` | On `OrderSummaryCreatedEvent`, for every summary. It looks up the product lines with something to fulfill. A line with no reserved location gets a process exception and no routing schedule, and the rest get an `OrderSummaryRoutingSchedule` | It loops with a query or DML per product, so on a big order it may fault and email the flow's error recipient. *Seen:* no process exception, routing schedule or fulfillment order was made |
| `Routing_Step_2…4` | When a routing schedule comes due. They route through the Delivery Routing Engine and Omnichannel Inventory, then create fulfillment orders | Allocates the lines, and `QuantityAvailableToCancel` drops to 0. Stockless products with no reserved location keep a test order out of it |
| `B2C_Order_Confirmation_Email_Notification_Flow` | On `OrderSummaryCreatedEvent`, only for one store Id (none of the 18 stores) and a billing email | Never ran. Leave `SalesStoreId` and `BillingEmailAddress` empty anyway |

The org also has its own "SOM Big Order" tooling: the Apex classes `SOMBigOrderUtility`, `CancelLargeOrderAction` and
`LargeOrderExecutionUtility`, and the custom object `OSProcessingSetting__c`. An `OSProcessingSetting__c` row with
`APIType__c = 'Cancel OS Item'` fires `CancelBigOrder__e`, and the `CancelBigOrderWhole` trigger handles that event.
The object had no rows, and `SOMBigOrderUtility.CreateBigOrder` builds an order but leaves its activation commented
out. OM Service Console doesn't use any of it.

## Making a large test order

Ask the user before making one if the org is shared. These steps make it in about five minutes. They work in any
org with Order Management. Swap in its Ids, and check its flows first (above).

**Rules that matter:**
- Leave the Order's sales channel empty, or the org's flow tries to make the summary and fails.
- Leave `ReservedAtLocationId` empty and use products with no stock, or routing may allocate the lines.
- Don't send `ListPrice`: Salesforce copies the price entry's, and refuses any other value.
- `OrderReferenceNumber` becomes the summary's `OrderNumber`, so name it clearly (`SOMService-…`). OM Service Console's search finds it by that number.
- Send records in sObject Collections of 200 with `allOrNone: true`, one call at a time, and stop at the first failure. A failed call writes nothing, so it can be sent again once it's fixed. Don't use the Bulk API: parallel batches on one Order can fail on its lock.

**1. Pick the products.** In the demo org, the 20 "Cheburashka" products have no stock. Run every step from a folder of
its own, such as `/tmp/big-order`:

```bash
sf data query --target-org om-console --json --query "SELECT Id, Product2Id, UnitPrice FROM PricebookEntry WHERE Pricebook2.IsStandard = true AND IsActive = true AND Product2.Name LIKE 'Cheburashka%' ORDER BY Product2.Name" > entries.json
```

The delivery charge needs a product with an entry in the same price book: in the demo org, that's USPS
(`<chargeProduct>`, entry `<chargeEntry>`).

**2. The Order (Draft) and its delivery group.** Note each Id the command prints:

```bash
sf data create record --target-org om-console --sobject Order --values "AccountId=<account> Pricebook2Id=<standardPricebook> EffectiveDate=2026-10-22 OrderedDate=2026-10-22T12:00:00.000Z Status=Draft CurrencyIsoCode=USD OrderReferenceNumber=SOMService-BigCancel-2000 Description='OM Service Console test order'"
```

```bash
sf data create record --target-org om-console --sobject OrderDeliveryGroup --values "OrderId=<order> OrderDeliveryMethodId=<deliveryMethod> DeliverToName='Test General' DeliverToStreet='1 Test Way' DeliverToCity=Chicago DeliverToState=IL DeliverToPostalCode=60606 DeliverToCountry=US"
```

**3. The lines.** Save the script below as `big-order.mjs`. Then write the order items (2,000 lines plus the delivery
charge) and send them:

```bash
node big-order.mjs items entries.json <order> <group> 2000 <chargeEntry> <chargeProduct>
```

```bash
for f in items-*.json; do sf api request rest /services/data/v66.0/composite/sobjects --method POST --body @$f --target-org om-console > res-$f; jq -e 'all(.success)' res-$f > /dev/null || { echo "failed: $f"; break; }; done
```

**4. A tax line per line.** Optional, but it makes the cancel's tax real and exercises the tax-line paging:

```bash
sf data query --target-org om-console --json --query "SELECT Id, Type, TotalLineAmount, Product2.StockKeepingUnit FROM OrderItem WHERE OrderId = '<order>' ORDER BY Id" > items.json && node big-order.mjs taxes items.json
```

```bash
for f in taxes-*.json; do sf api request rest /services/data/v66.0/composite/sobjects --method POST --body @$f --target-org om-console > res-$f; jq -e 'all(.success)' res-$f > /dev/null || { echo "failed: $f"; break; }; done
```

**5. Activate it, then make the Order Summary.** With no sales channel, activating the Order is quick and the flow skips it:

```bash
sf data update record --target-org om-console --sobject Order --record-id <order> --values "Status=Activated"
```

```bash
echo '{"orderId":"<order>","orderLifeCycleType":"MANAGED"}' > summary.json && sf api request rest /services/data/v66.0/commerce/order-management/order-summaries --method POST --body @summary.json --target-org om-console
```

**6. Check it.** Every line should be Ordered, with nothing allocated:

```bash
sf data query --target-org om-console --query "SELECT TypeCode, Status, COUNT(Id) n, SUM(QuantityAvailableToCancel) cancellable, SUM(QuantityAllocated) allocated FROM OrderItemSummary WHERE OrderSummaryId = '<summary>' GROUP BY TypeCode, Status"
```

Then open it in OM Service Console (`node app/server.mjs`, then `/service/#/c/<account>/o/<summary>/cancel`) and run previews.
A submit changes the order for good, so it needs the user's yes.

**The script** writes the request bodies only. The `sf` commands above send them:

```js
// big-order.mjs: the record bodies for a test order with many lines, as sObject Collections calls of 200 records each.
//   node big-order.mjs items <entries.json> <orderId> <groupId> <lines> <chargeEntryId> <chargeProductId>   → items-00.json …
//   node big-order.mjs taxes <items.json>                                                                 → taxes-00.json …
// entries.json and items.json are the `sf data query --json` output from steps 1 and 4.
import { readFileSync, writeFileSync } from 'node:fs';
const [kind, file, ...args] = process.argv.slice(2);
const rows = JSON.parse(readFileSync(file, 'utf8')).result.records, cents = (n) => Math.round(n * 100) / 100;
const write = (prefix, recs) => {
  for (let i = 0; i < recs.length; i += 200) writeFileSync(`${prefix}-${String(i / 200).padStart(2, '0')}.json`, JSON.stringify({ allOrNone: true, records: recs.slice(i, i + 200) }));
  console.log(`${recs.length} records in ${Math.ceil(recs.length / 200)} files`);
};
if (kind === 'items') {
  const [orderId, groupId, lines, chargeEntry, chargeProduct] = args, base = { attributes: { type: 'OrderItem' }, OrderId: orderId, OrderDeliveryGroupId: groupId };
  // No ListPrice: Salesforce copies the price entry's, and refuses any other.
  const recs = [{ ...base, Type: 'Delivery Charge', Product2Id: chargeProduct, PricebookEntryId: chargeEntry, Quantity: 1, UnitPrice: 9.99, TotalLineAmount: 9.99, Description: 'Delivery charge' }];
  for (let i = 0; i < Number(lines); i++) {
    const e = rows[i % rows.length], q = 1 + (i % 3);
    recs.push({ ...base, Type: 'Order Product', Product2Id: e.Product2Id, PricebookEntryId: e.Id, Quantity: q, UnitPrice: e.UnitPrice, TotalLineAmount: cents(q * e.UnitPrice), Description: `Test line ${i + 1}` });
  }
  write('items', recs);
} else if (kind === 'taxes') {
  write('taxes', rows.map((r) => ({ attributes: { type: 'OrderItemTaxLineItem' }, OrderItemId: r.Id, Name: `${r.Type === 'Delivery Charge' ? 'DeliveryCharge' : r.Product2?.StockKeepingUnit || 'Item'} - Tax`,
    Type: 'Estimated', Rate: 5, Amount: cents(r.TotalLineAmount * 0.05), TaxEffectiveDate: new Date().toISOString().slice(0, 10) })));
} else console.error('usage: node big-order.mjs items|taxes …');
```

We haven't tried removing a test order once its summary exists.

## Not checked yet

| What | Why it matters |
|---|---|
| `submit-cancel` with 2,000 items, and the refund after it | The preview worked; the submit does more (a change order, and `ensure-refunds` when money was captured) |
| Inside Salesforce | The relay runs the 2,000-item cancel in one Apex transaction (10 s of CPU, 6 MB of heap). The bundle deployed in the demo org still has the old 100-line cap in `om-actions.js` until it's rebuilt and deployed |
| Hosted mode (`?auth=browser`) | Same code as local, but not run against this order |
| Returns, exchanges and fulfillment panels | Their own tables show every line, with no search or pages, and they still take 100 lines |
| The order's Timeline and Activity views | Not opened on a 2,000-line order |
| The customer page's order cards | Their items come from one query capped at 500 lines across the customer's last 10 orders, so a big order's card lists only some of them |
