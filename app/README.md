# Salesforce Order Management Operations Console — local app

A local, read-only console for an Order Management org. It uses the sf CLI for auth and has no npm dependencies.

```bash
node app/server.mjs          # → http://localhost:5178
```

- **Sign in:** open http://localhost:5178 and pick Production, Sandbox, or a My Domain URL. This runs `sf org login web --alias om-console` without `--set-default`, so your other orgs and defaults stay as they are.
- **Blocked-org guard:** the server refuses any org whose username or instance URL matches `CONFIG.blocked` in `public/om-config.js` (empty by default) or a pattern in the `OM_BLOCKED` environment variable (comma-separated regular expressions).
- **Sample data:** http://localhost:5178/?demo=1
- **Env vars:** `PORT` (default 5178), `OM_ORG_ALIAS` (default `om-console`).
- **Terminal alternative:** `sf org login web --alias om-console --instance-url https://test.salesforce.com`

## Browser-only mode (GitHub Pages)

`app/public/` also runs with no server, from any static host (for GitHub Pages, publish it as the `gh-pages` branch). Anywhere but localhost the page signs in with OAuth 2.0 + PKCE in the browser and runs the same queries itself; `?auth=browser` forces this mode on localhost and `?auth=server` forces the sf CLI mode. The queries live in `public/om-core.js` and `public/om-reads.js`, shared by `server.mjs` and `public/om-browser.js`.

- The token is kept in `sessionStorage` (this tab only) and refreshed with the refresh token when it expires. **Disconnect** revokes it.
- The target org needs:
  - an External Client App with PKCE required, no secret, scopes `api` and `refresh_token`, and this page's URL as a callback (`http://localhost:5178/` too, for local testing)
  - a CORS allowlist entry for this page's origin, with **Enable CORS for OAuth endpoints** on

  Put the consumer key and My Domain in `public/om-config.js` (`clientId`, `domain`), or leave them empty and enter them on the sign-in screen.
- To publish: `git subtree split --prefix app/public -b gh-pages && git push origin gh-pages`.

## Three views

Press <kbd>V</kbd> or use the **Operations Console / Dashboard / Limits** switch. The Dashboard lives at `#dashboard`, and each tab has its own link (`#dashboard/customers`).

- **Operations Console** is live operations, refreshed every minute once **Live** is on. The range is Today, 7 days, 30 days, 90 days, 6 months or 1 year. It shows:
  - KPI tiles, including Returns
  - the fulfillment map
  - the exception queue
  - the status board
  - the **Activity stream**, with tabs for Orders, Fulfillment, Shipments, Returns and Cases
  Clicking a row opens that record in the drawer: Order Summary, Case, Process Exception, Fulfillment Order, Shipment or Return Order. Each drawer shows its details, linked records (order, case, fulfillment order) and related lists (lines, shipments, exceptions). Click any of those to drill in, use **← Back** to return, or use **Open in Salesforce**. The order drawer also lists the order's returns and cases.
- **Dashboard** is performance for a period: Today, MTD, QTD, YTD, 6 months, 1 year or All time. Each tile compares against the prior period over the same elapsed time. Every panel has a CSV export, and **Data map** lists the object and SOQL behind each panel. The KPI tiles stay on top, and the panels are split into tabs (press <kbd>1</kbd>–<kbd>6</kbd> to switch):
  - **Orders:** orders per bucket, channel mix, average basket (items and lines per order, unit price, discount rate), cancellations (rate, value, reasons, before/after fulfillment, most-cancelled products), order changes by type
  - **Customers:** customers who ordered in the period (new, repeat, spend and orders per customer, top-10 share of spend, person vs business accounts), then the top 10 accounts by spend, the 10 most frequent shoppers and the top 10 returners. Every row shows orders, spend, returns and return rate, and clicking one opens the account's [customer value](#customer-value) drawer. Canceled orders don't count as spend.
  - **Fulfillment:** speed (order → routed, routed → closed, typical and p90), open backlog by age, location scorecard (volume, fulfilled / rejected / cancelled / open, routing time), status and ship-from mix, location groups, carrier performance
  - **Payments:** authorized → captured → invoiced → refunded, capture and refund rates, open invoice balance, failed payments
  - **Service:** exceptions by category, backlog age and time to resolve, Cases (volume, time to close, origin, status, type)
  - **Returns:** returns per bucket, drivers, most-returned products, days to return, return rate by channel and product, outcome (exchanges, refunds, repayment method)

  Duration panels (speed, time to resolve, days to return, carriers) compute percentiles from the newest 2,000 records in the period. Backlog-age panels are a snapshot of what's open now.

**Agentforce** is on every view: click Agentforce (bottom right) or press <kbd>A</kbd>; <kbd>Esc</kbd> closes it. Each view keeps its own chat and session, and Dashboard panels have an **Ask** button. Questions carry record Ids or view filters only. If a reply reports a non-read action, an amber banner says so. Hosted sign-ins from before this feature need to sign in again to turn it on.

## The map

The map is the real US outline (lower 48 plus Alaska and Hawaii insets), pre-projected into `public/geo.js`. Nothing loads at runtime. Layers: **Demand** (delivery groups by ship-to state), **Customers** (distinct accounts with an order in range, by `OrderSummary.BillingCity`/`BillingState`. Cities are placed from `public/cities.js` (about 1,250 US cities) and the org's Location addresses; unknown cities are pooled, dashed, at the state center. The tooltip lists each city's top three spenders), **Fulfillment** (FOs by ship-to state), **Exceptions** (open ProcessExceptions by bill-to state), **Cases** (Cases created in range, placed by the related OrderSummary/Order ship-to or bill-to state, else `Account.BillingState`, using whichever lookups the org has; the tooltip shows open vs closed and the top origin/type, and the legend says which path placed them). Arcs animate FulfillmentOrder flows from `FulfilledFromLocation` to `FulfilledToState`. Hover a state or location for details, click a location to focus it, and press <kbd>Space</kbd> to turn auto-refresh on or off. Scroll, double-click, the **+ / − / ⟲** buttons or <kbd>+</kbd> <kbd>−</kbd> <kbd>0</kbd> zoom the map (up to 32×, enough to separate neighbouring cities), **⛶** or <kbd>F</kbd> makes the map panel full screen (<kbd>Esc</kbd> exits), and dragging pans it. Markers and labels keep their screen size while zoomed, so crowded locations spread apart, and the zoom survives refreshes.

The **Inventory** layer shows a product search (top right of the map) that matches Product2 `Name`, `ProductCode` or `StockKeepingUnit` (`GET /api/products?q=`, LIKE input escaped server-side). Picking a product calls `GET /api/inventory?id=&range=` and shades states on the blue ramp, rings stocking locations by quantity and dims the rest; the legend names the source used and why earlier ones were skipped. Sources, first match wins:
1. `ProductItem` (QuantityOnHand by location)
2. Omnichannel Inventory availability for the SKU at OCI-synced locations and location groups (`ExternalReference`). This is the one allowlisted POST (`get-availability`), which is read-only.
3. Orders: FulfillmentOrderLineItem units by ship-from location and ship-to state in range, else OrderItemSummary units by delivery state

<kbd>Esc</kbd> or **Clear product** clears the product; any other layer chip leaves Inventory. A Case finds its order through the same OrderSummary lookup the map uses.

The outline is built from `countries-50m.json` in [world-atlas](https://github.com/topojson/world-atlas) 2.0.2 (ISC), made from [Natural Earth](https://www.naturalearthdata.com/) (public domain). To regenerate it: `node app/tools/build-geo.mjs countries-50m.json`.

## Customer value

The **Customer** name in an Order Summary, Return Order or Case drawer opens the account (`GET /api/account/:id`). Nothing is cached or stored: each time you open it, about four Composite calls work out these figures:
- **Spend and orders:** lifetime spend, number of orders, average order, last 12 months, first and last order, canceled orders. Canceled orders are left out of spend.
- **Returns:** how many, the amount, the return rate as a share of spend, units returned, and a "why they return" breakdown by `ReasonForReturn`.
- **Rank against every other shopper:** by spend and by number of orders, plus rank among everyone who has returned something. Ranks come from `GROUP BY AccountId HAVING` counts, so they're exact up to 2000 accounts ahead and shown as "2000+" past that.
- **Badges:** top spender, top by orders, top returner or high return rate, never returned, and active, cooling (no order in over 180 days) or lapsed (none in over 365 days).
- **Loyalty:** program, tier and points from `LoyaltyProgramMember`, `LoyaltyMemberTier` and `LoyaltyMemberCurrency`. If the org doesn't have Loyalty Management, the drawer says so.
- **Recent activity:** recent orders and returns, open and closed cases, and account details.

Panels query OrderSummary, FulfillmentOrder, Shipment, ReturnOrder / ReturnOrderLineItem, ProcessException, Location, OrderDeliveryGroupSummary, OrderItemSummary, OrderItemSummaryChange, PaymentAuthorization, Payment, Invoice, Refund, CreditMemo, Case, Account, LocationGroupAssignment, the Loyalty Management objects (if enabled), and `Agent_Proposal__c` (if deployed). Each query only selects fields the org actually has, With **Live** on, Console and Dashboard panels refresh once a minute, and not while the page is out of focus.

## OM Service Console (the customer service app)

`/service/` (sample data: `/service/?demo=1`). It's a standalone page that opens on Find a customer (<kbd>/</kbd> from anywhere). Hash routes:
- `#/`: Find a customer; `#/find/<accountId>`: check who you're talking to, then open them;
- `#/c/<accountId>`: the customer's page (right now, the last 90 days, all time);
- `#/c/<accountId>/orders|cases|exceptions|conversations`: everything of one kind;
- `#/c/<accountId>/o/<orderId>[/activity|/timeline]`: one order, its activity feed or its timeline;
- `#/c/<accountId>/o/<orderId>/edit|cancel|adjust`: one order, with an action open;
- `#/c/<accountId>/r/<object>/<id>`: any record around them, opened in the app (see **Record pages**);
- `#/c/<accountId>/new`: a new order on their behalf.

`?order=<Id>` or `?account=<Id>` opens straight to a record, for links from Case or Account pages.

- **Find a customer:** `GET /api/cs/find?q=&zip=&city=&domain=&recent=1&open=1` (or `?account=<Id>` for one). `classifyQuery()` in `om-core-find.js` reads what was typed:
  - an email is `Contact.Email = …`, and order and case numbers are `OrderNumber IN (…)` / `CaseNumber IN (…)`, padded and not: exact matches on indexed fields;
  - names, phones and partial emails go to the search index (SOSL `FIND … RETURNING Account(…), Contact(…)`), with the ZIP, city and email-domain clues in its `WHERE`;
  - five digits are tried as an order or case number; a ZIP code on its own isn't indexed, so the page asks for a name;
  - fewer than two characters run nothing.

  Up to 200 accounts come back (`more` says there were more), with order counts, last order, open cases and open exceptions; the newest 25 show. "Ordered in the last 90 days" and "has an open issue" filter those. One match also returns its newest order, for the identity check. `via` says which lookup ran: `exact`, `index`, or, where the search index is missing (inside Salesforce until `SomConsoleRead` with search is deployed), `prefix` for names (`Name LIKE 'text%'`, still indexed) and `scan` for the rest.
- **Identity check:** the agent types the billing ZIP the caller says and ticks that they described their last order. Until then contact details are masked. Checked or skipped is remembered for this tab only (Ids in `sessionStorage`) and shows in the identity bar.
- **The customer's page** (`tracker.js`, rules in `track.js`): one order fills the page as a parcel tracker, because most people get in touch to ask where their order is. Its five steps (Placed, Allocated, Shipped, In transit, Delivered) come from its fulfillment orders and shipments, not its status: each shipment is a package (carrier, tracking linked, what's in it from `ShipmentItem`, where from, due or delivered), as is a fulfillment order with nothing shipped and the lines no fulfillment order has. An order is in flight while a package isn't done or an exception or case on it is open; the card takes the one with an exception, else a late one, a case, the newest in flight, the newest. Its exceptions read their `Description` when `Message` is a template (`[SKU:  - ]`), late packages say how late, and its cases sit in the card. Beside it: other orders in flight (a click puts one in the card), exceptions on older orders, open cases not about an order (three or more alike folded into one row). Above the card, About: a few sentences that say what the figures don't (since when, standing, why they return, how their spending has gone, where they order, how they get in touch), the figures, and spend by year (`GET /api/cs/years/:id`, one `GROUP BY CALENDAR_YEAR`, cancelled orders left out). Below, the last 90 days (`horizons.js`), only the parts the page doesn't already show. OM Service Console has no Open in Salesforce links: the agent stays in the app.
- **The order page, reading it** (`order-view.js`): the items with a picture each (Order Management's product details for the order's store and customer, `GET /api/cs/product/:id`, cached for the visit; a broken or missing one shows a placeholder), what happened to each line, and each line's own money: quantity × price, every discount by name, every tax line with its rate, the total with tax. What they paid adds it up: items, discounts, shipping by method and its discounts, tax on items and on shipping, the total, and the payment (authorized, captured, refunded, left to capture). Shipping has the ship-to, each fulfillment order with its actions (cancel, move, reship), each shipment with tracking, and returns coming back (receive). Related records are one grouped table (Money, Fulfillment and returns), each payment record under the payment summary it belongs to (`OrderPaymentSummaryId`). An action, or an order past 10 lines, keeps the lines table.
- **Actions look the same everywhere** (`frame()` in `order.js`, controls in `panel-kit.js`). The action bar shows only what the order allows, grouped (Change, Fulfillment, After delivery); the rest fold into "Not available: …", which opens to say why. A panel takes the items' place while What they paid (with "After this …") and Shipping stay beside it. Every panel has the same parts: Choose items (each with its picture, − / + steppers up to what the line allows, quick picks such as "Cancel everything that can be"), Details (reason, note, options as switches, and "Different reason for some lines" where Order Management takes a reason per line: cancel, adjust, return items, return order, exchange), and a footer with an estimate from the order's lines, Close and Preview. Preview, the customer's agreement and Submit work as before. A per-line reason travels as `reason` on that line; `om-actions.js` checks it like the action's. The same card (`shell()` and `step()` in `ui.js`) holds what's done after a submit, an action that can't go on and why, the in-org hand-off (Allow access), New order (steps 1 to 5, Place order in the footer) and Find's Create a new customer (steps, Check for duplicates in the footer).
- **Record pages** (`record.js`, `GET /api/cs/record/<object>/<id>`): the customer's and the order's records open inside the app, not only as links to Salesforce. A page is the record's key fields, the records it links to, and its related lists, grouped by kind; each row opens in turn, so an agent can follow an order to its fulfillment order, its shipment and the items in it. A breadcrumb (customer, order, parent) and **Back** lead back, and **Salesforce ↗** sits beside every record and row. An order's page lists the records around it (fulfillment orders, shipments, returns, payment summaries, authorizations, payments, refunds, invoices, credit memos); the customer's page links its fulfillment, shipments and returns, and **All related records** (`#/c/<id>/r/Account/<id>`) lists their newest of every kind.
  - **What opens** is an allowlist, `CS_RECORDS` in `om-core-records.js`: Account (the customer), OrderSummary (the order's own page), OrderItemSummary, OrderItemSummaryChange, FulfillmentOrder, Shipment, ReturnOrder, Case, ProcessException, OrderPaymentSummary, PaymentAuthorization, Payment, Refund, Invoice and CreditMemo. Anything else, or an Id that isn't 15 or 18 characters, is a 400. Line items (fulfillment, shipment, return, invoice and credit memo lines) are rows, and open the order item they are for.
  - **Orgs differ:** fields go through `pick()` and objects through the describe cache, so an org without Shipments or Invoices has fewer lists, and a list that fails shows its own error. Each list is the newest 25 (10 on the customer's page); the page says when there are more.
  - **No personal data in the fields:** no emails, phones, IP addresses or street addresses. A record under another customer's address moves to its own customer.
  - **Sample data** (`?demo=1`) has every kind of record: open a customer, then an order, then its fulfillment order, shipment, payment and invoice.
- **Summary:** a few sentences built from `/api/account/:id` (value, rank, returns, loyalty), `/api/service/customer/:id` (orders, open cases and exceptions) and `/api/cs/conversations/:id`. **Copy** puts it on the clipboard for case notes.
- **Conversations:** cases, chats, messaging sessions, emails and calls, newest first, reached through the account, the person contact and their cases. Expanding one reads `/api/cs/conversation/<kind>/<id>`: a chat transcript, messaging entries (ConversationEntry), the email body, or a case's description and comments.
- **Order actions** (`/api/cs/order/:id` says what each line allows and what each action can do):
  - **Cancel:** quantity per line and a reason, optionally the delivery charge. `preview-cancel` → `submit-cancel` → `ensure-refunds-async` for excess funds.
  - **Adjust:** amount (before or after tax) or percent per line, with a reason and note. `adjust-item-preview` → `adjust-item-submit` → `create-credit-memo` for a post-fulfillment change order → `ensure-refunds-async`.
  - **Edit**, all in one change order (`preview-change` → `submit-change`):
    - lines in Ordered status: quantity (0 takes a line off) and unit price, and the delivery charge's price;
    - new lines from the order's price book, and **Add more** on a line a warehouse already has (that line can't change, so the extra is a new line in its delivery group);
    - the ship-to and delivery method of a delivery group (the agent picks which, when there are several);
    - **Taxes:** each tax line's amount and rate, or a new tax line. A change order doesn't work tax out again, so this is where tax changes;
    - **Discounts:** an adjustment's amount off, or a new one on a line;
    - **Ship some elsewhere:** a new delivery group. What goes there comes off its line and is added there as a new line at the same price, with its own delivery charge (the current one's price unless changed; 0 ships it free).
    - **Reprice through the cart:** the store prices the edited order. A Lightning store gets a copy (`orderToCartAction`, then `updateCartItem` and `addCartItem` to the edits). Where the store refuses a copy (a B2CE store always; some Lightning stores too), the cart is built from the lines. A price counts only where the cart holds the quantity asked for.
    - If the customer owes more, the app says how much.
  - **Swap an item** that hasn't shipped (the Even Exchange flow): one line, how many, and the replacement, at the line's price or the store's.
    - It's one change order: the line down by that many and the replacement added. `preview-change` → `submit-change`, then `ensure-refunds-async` for any excess.
    - Not a cancel and an add: cancelling an order's last line takes its delivery charge with it.
  - **Return items** (Return Item): what they have, refunded now. `preview-return` → `submit-return` → `create-credit-memo` → `ensure-refunds-async` for the credit memo. Order Management reports a return's refund as refundable, not as excess funds, so that's what the preview shows.
  - **Return order** (RMA Return): what they'll send back, with a return reason. `preview-return` says what it gives back once received; `POST /commerce/returns/return-orders` makes it Submitted. What's on a return order isn't returnable again until it's received.
  - **Receive** a return order (the org's "return order closed" flow): received and rejected per line, and why each rejection.
    - `return-items` gets returned = received − rejected, and the rejected quantity is cancelled off the line. Then `create-credit-memo` → `ensure-refunds-async`.
    - Order Management won't preview quantities a return order holds ("no returnable quantity"), so the preview is the panel's estimate from the lines' amounts.
    - Lines already returned have a change order item, and the org's flow skips them if the return order is closed later.
  - **Exchange** (Exchanges with RMA): what comes back, and replacements from the store (Order Management's product search), priced in a cart there.
    - Submit runs: the return order, Pending Exchange; `createInvRsvForCart` (a 40-minute hold); `previewCartToExchangeOrder`; `submitCartToExchangeOrder`; the return order to Submitted.
    - The org's flow takes a payment when the replacements cost more. This app doesn't, so it stops before the exchange order and undoes what it made: the return order goes to Canceled, and the hold and cart are dropped.
    - Up to $0.05 over is tax rounding (the return's tax and the cart's round separately). It's placed, and then the cents come off the exchange order through Adjust; the result says if they couldn't.
    - B2C and B2CE stores: the replacements' cart is built in the order's store.
  - **Fulfillment orders**, on the order page's Shipping card. Order Management has no preview for these, so each shows the panel's own: the lines, stock at the chosen location (OCI's read-only lookup, by the Location's external reference), and an estimate where money moves.
    - **Cancel here:** `cancel-item` on the fulfillment order, then Cancel on the order for the same quantities (the org hands the stock reservation back).
    - **Move:** `cancel-item`, then `POST /commerce/fulfillment/fulfillment-orders` at the new location.
    - **Fulfil** (Create Fulfillment Order): quantities no fulfillment order has yet, from a chosen location.
    - Move, Fulfil and Reship say in their preview when the chosen location doesn't have the stock. Order Management makes the fulfillment order anyway.
    - **Reship** (Create Reship Order), once shipped: one all-or-nothing `/composite` that makes a Draft fulfillment order marked as a reship (the delivery group's method, recipient and address), its lines at $0, then Allocated.
- **New order on behalf** (`oobo.js`), one screen: products on the left; store, ship-to, delivery, payment, totals and Place order on the right. The agent only picks; the rest runs as things change:
  - **Stores** (`/api/cs/stores`) that can work for this customer: a Lightning store needs a price book and a Live site (Commerce calls a store whose site is down "inactive"), and a B2CE store (a B2C Commerce site) needs no price book, because B2C Commerce prices it. A B2CE store has no on/off switch in the org, so it's offered when it took an order in the last 12 months (one indexed lookup per store) or it's where this customer last ordered; Order on Behalf Of itself lists them all. A business account only gets B2B stores where it's a buyer (Commerce can't make it a guest buyer). The default is the store they last ordered in, else one they buy in. When no store can work, it says so before anything else.
  - **The cart** is priced by the store a moment after the products change: `deleteCart` (the agent's leftover `current` cart, if Commerce says one exists), `registerGuestBuyer` when needed (B2B and B2C stores only, as the flow does; never for B2CE), `createCart`, `addCartItem`, read back from `/api/cs/cart/:id`.
  - **The checkout** starts once there's a priced cart and a ship-to (saved addresses from `/api/cs/addresses/:id`, the default preselected). Every checkout call names the customer as `effectiveAccountId`. For a B2CE store the ship-to goes with a contact (`contactInfo`: name, email, phone, filled in from the account and editable), which B2C Commerce takes the order for; a Lightning store refuses `contactInfo` from an agent. The app reads it again until delivery methods arrive (Commerce answers 202 while working, and 422 with the checkout when an integration failed; both are shown, not thrown).
  - **Products** (`/api/cs/products?store=&account=&q=`) come from Order Management's product search for the store, as the customer (`GET /commerce/order-management/webstores/{id}/products`, what Order on Behalf Of's product picker calls; OM searches a B2B or B2C store's Commerce search, and a B2CE store in B2C Commerce). Each hit is priced by its details (`…/products/{sku}`). A variation family shows once with its options (Pack Size: 6 pack, 12 pack, 60 pack) and its price range. A B2C Commerce master (OM's search calls it Simple) defaults to its first variant that can be ordered. A product the customer can't buy shows why ("Price not found.") and can't be added. If the search isn't working, the store's catalog is searched for what the customer is entitled to, and a note says so. On a line, the option menus switch the line to another variant, at that variant's price and quantity rule. **Details** (`/api/cs/product/:id?store=&account=`): image, description, their price and list price, the purchase quantity rule (the quantity buttons follow it), and for a variation every option with its SKU and price. A product the store won't sell them is marked on its line, and the checkout waits until it's removed.
  - **What it costs, line by line** (`breakdown` on `/api/cs/cart/:id`, from the cart's `CartTax`, `CartItemPriceAdjustment` and charge rows): each product's list price when theirs is lower, its own promotions by name, its share of any order-level promotion, each tax with its rate; shipping as a line of its own with its promotion and tax. Each line is one row (price, discounts, tax, what they pay), with a row under it for each promotion that touched it, edged by where it applies: green for the item's own, violet for its share of a promotion on the whole order (with how big a part it got), blue for shipping's. Under the lines the order reads as a receipt: products at their prices (and how much below list), the item promotions, each promotion on the whole order once with the lines it reached, shipping, tax at its rate, and the total, then a sentence with what the customer saves. Picking a promotion on the order, or any share of it, lights up every share and says how it was shared out. A line folds to its totals, and "Only the lines" folds them all. In a narrow pane the tax moves under what they pay. The summary gives the totals as list price, savings, products, product promotions, order-level promotions (with their coupon code), shipping and its promotions, tax and total. The cart is read again after each checkout step, because tax and shipping land on it then. A cart that doesn't hold what's entered (another quantity, or a product nobody added) is called out and blocks Place order until it's rebuilt.
  - **Delivery estimates** (`/api/cs/estimates?cart=&store=&methods=`) from Order Management's Estimate Delivery Date API, where Delivery Estimations are set up: the store's setup (by `ChannelId`, else by name, else the only enabled one), delivery methods linked to Shipping Carrier Methods, the cart's SKUs and the checkout's ship-to. Each delivery method shows the plan where everything arrives soonest: when it arrives, when and where it ships from, and each shipment with its products when it splits. A method with no date says why (not in stock, not offered by the setup's locations, not linked to a carrier method).
  - **Payment:** a store with a payment gateway takes the card (tokenized with `payments/token`, then authorized); Commerce won't place an order there without it. A store without a gateway is paid outside the app.
  - `/api/cs/placed?ref=` finds the order and its Order Summary once the org's flow has created it, with links to its Activity and Timeline.

Every action previews first; changing an input clears the preview, and Submit needs the agent to tick "The customer has agreed". Writes are `POST /api/cs/action` with `{ op, … }`, run by `public/om-actions.js`.

## Reads (`/api/read/<name>`)

`public/om-reads.js` defines reads: fixed sets of queries written as data, where no query depends on another's rows. `GET /api/read/<name>?…` runs one in all three modes and returns `{ read, params, instanceUrl, results }`. Each result is `{ rows, capped? }`, `{ data }` (a Connect GET), `{ skipped }` (the org lacks the object, a key field or a lookup) or `{ error }`. Fields the org doesn't have are dropped, as everywhere else.

| Read | Parameters | What it covers |
|---|---|---|
| `whoami` | `user` (username or Id) | profile, role, permission sets |
| `capabilities` | none | what the org has (counts of orders, OCI locations, delivery setups, stores, entitlements, agents, policies, recent admins), for the plugin's setup |
| `briefing` | — | today vs yesterday, open backlog, stuck FOs (total, by location, oldest and newly stuck), latest exceptions |
| `exceptions` | `range` | open exceptions by category, status and order; oldest and newest; closed in the window |
| `performance` | `period` (`today`, `week`, `lastweek`, `month`, `lastmonth`, `quarter`, `year`) | the period vs the one before: orders, units, fulfillment, shipments, returns, exceptions, cases |
| `order` | `order` (number or Id) | the order timeline's queries, plus its customer and delivery groups |
| `customer-search` | `q` | accounts, contacts and orders matching a name, email, phone or order number |
| `customer` | `account` (Id) | orders, spend, open fulfillment, shipments, returns, refunds, cases, exceptions, chats |
| `case` | `case` (number or Id) | the case and its order, exceptions, returns, chats, emails, comments |
| `service-queue` | `range` | open cases and exceptions by age, priority and owner |
| `service-performance` | `period` | cases opened and closed against the prior period, by owner, channel and type; closed cases for time to close; missed milestones; returns and refunds |
| `fulfillment-backlog` | `range`, `location` (optional, name or Id) | open FOs by location, status and delivery method; aging; stuck; FO exceptions |
| `locations` | `q` (optional) | locations and their open FOs |
| `location` | `location`, `period` | one location vs the prior period |
| `routing` | `fo` (Id; a number finds the FO but not the explanation) | the FO and its routing explanation |
| `product-search` | `q` | products by name, code or SKU |
| `inventory` | `product` (SKU, code or Id), `range` | on hand, shipped (fulfilled or picked up) and in flight by location, demand by state |

Order and case numbers match with or without leading zeros. Search text is escaped and capped at 80 characters. "Open" and "stuck" are defined once in `om-reads.js` (`OPEN_PE`, `OPEN_FO`, `STUCK`). Skills built on these reads copy the same queries, so changing a read changes what those skills ask.

### World network map

`?demo=1` includes destinations in Canada, Mexico, France, Germany, the Netherlands,
Spain and Italy, plus GB, BR, AU, IN and JP. World/Americas/Europe/APAC select views;
Reset (0) fits the network and demand. Zooming splits nearby location clusters while
keeping location selection. Demand's Blank address and US state not recognized
chips open the unplaced-order drawer; its order buttons open existing order details.
Live queries preserve countries through every map layer and inventory fallback.
Country-only destinations are plotted at country centers; countries outside the ten
detailed datasets use country bubbles. Geography is bundled offline.
