# OM Service Console inside Salesforce

OM Service Console (the customer service app in `app/public/service-center/`) as a Multi-Framework app, opened from the App Launcher.
- **What gets deployed:**
  - the UIBundle `SOM_Service` (built, not committed);
  - the CustomApplication `SOM_Service`;
  - the Apex REST class `SomServiceActions` and its Pay Now, payment and policy helpers, with their tests;
  - the `SOM_Pay_Now_Store__mdt` custom metadata type for native Pay Now store configuration;
  - the web tab `SOM_Service_Web`, for the Order Management app (`org/oms-app`);
  - the LWC `orderConsole` (Order Console), for Order Summary record pages ([below](#order-console-on-an-order-summary-record-page));
  - the permission set `SOM_Service_Access` and the optional Agentforce relay permission set `SOM_Service_Agentforce_Access`.
- **Prerequisite:** [deploy the base Apex from `org/console-app`](../console-app/README.md#4-deploy-the-base-apex) for the shared `SomConsoleRead` and `SomConsoleAgent` classes. For features that call Connect REST, set up the [Service relay credential](../service-api/README.md) before deploying `SOM_Service_Access`. For a base install, see [Deploy without the relay credential](#deploy-without-the-relay-credential).

## How it works in-org

- **Reads:** `om-core.js` sends its SOQL to `SomConsoleRead`, exactly as the console does.
- **Writes:** `om-actions.js` runs in the page, the same code as in the local and hosted modes, and sends each call it would make over REST to `POST /services/apexrest/somservice/call` as `{ method, path, body }`.
  - `SomServiceActions` makes that one call as the user, through the typed `ConnectApi` methods: Order Management actions and change orders, return and fulfillment orders, carts (`CommerceCart`) and exchanges (`Exchanges`). Apex can't run those standard actions as `Invocable.Action` ("isn't a valid action type"); only `registerGuestBuyer` runs that way. It refuses any other path or input.
  - **Record writes** run in user mode. They include reship records, an exchange's return order status, and the cart template and link writes for native Pay Now.
  - **Order policies:** before a return, cancel, discount or change order, `SomServicePolicy` reads the order, its shipments and its store's policies (`org/policies`) in system mode, and refuses what a Block policy forbids (`POLICY_REFUSED`). It deploys without the policy objects, and then checks nothing.
  - **Nothing goes to Connect REST from the page.** The app domain's session answers `INVALID_SESSION_ID` there (2026-10-14), and Apex gets the same session. Product search goes through `SomConsoleRead` (`ConnectApi.Repricing`).
  - **What has no Apex method** (Commerce checkout, `payments/token`, and the REST `priceCart`, the only one that taxes a B2C Commerce cart) goes through the `SOM_Service_Self` named credential, as the agent (`org/service-api`). Each agent allows it once. Two reads go the same way (`CONNECT_READS`): Agentforce's pickup estimate and a fulfillment order's routing explanation. Until they have, New order, an exchange in a B2C Commerce store, and those two lookups hand off to the full app (`app/server.mjs`). See `org/oms-app/README.md`.
  - **Its only callouts** go to that named credential, for the calls in `CONNECT`, the reads in `CONNECT_READS` and `priceCart`, with only their fields.
- **Access:** each action runs with the user's own permissions.
  - `SOM_Service_Access` grants the app, the two Apex classes, and the named credential's principal (with `UserExternalCredential`, where each agent's own token is kept), nothing else.
  - Users also need what the *Cancel Item*, *Discount Item* and *Order on Behalf Of* flows need.
  - Keep this separate from `SOM_Console_Access`, so read-only console users never get write actions.

## Order Console on an Order Summary record page

**Order Console** (the LWC `orderConsole`) is OM Service Console's order page, with Agentforce, as a component for Order Summary record pages. In Lightning App Builder it goes on any Order Summary page: as a tab, or as the whole page.
- **In a demo org:** deployed 2026-10-27 with a bundle built for `?embed=1`, and on no page: Order Management's Order Summary page stays as it is for now. No page in the repo carries it either.
- **What it frames:** OM Service Console's app at `?order=<recordId>&embed=1` (`frame.js`). It frames only `https://…my.salesforce.app/app/…` addresses, and drops an Id that isn't one.
  - `?order=` is the deep link `start()` in `service/app.js` already had: it reads the order and opens `#/c/<account>/o/<order>`.
  - `?embed=1` puts `embed` on `<html>`, and the page drops its top bar (its search, the console's link, Disconnect and the platform's session banner docked there). The record page has a header of its own.
  - Everything else is OM Service Console as it is: moving to another order or the customer stays inside the frame, and every write goes through the same gate and relay.
- **Height:** `0` (the default) fills the window below the component, so Agentforce's button, bottom right of the frame, stays in view. A number sets it. Never under 480 px.
- **The frame needs a trusted URL:** Lightning's `frame-src` doesn't list the app domain. Both apps are on one app domain, so `SOM_Console_App` (`org/console-app`, frames only) covers this one too; `org/console-app` is already this project's prerequisite. The app domain allows the frame (`frame-ancestors` for the org's Lightning domain), as it does for the web tabs.
- **Set every property on the page.** App Builder writes `serviceUrl` and `height` into the page; the component's defaults apply only there. Without `serviceUrl`, the component says the address isn't set. `order-console.test.mjs` checks every page in the repo that carries it.
- **Who can use it:** everyone who opens the page sees the component. Only users with `SOM_Service_Access` can open OM Service Console inside it.
- **Who can override a Block cancel window:** assign `SOM_Override_Cancel_Policy` separately to the agents who can authorize late swaps. The relay requires an active change reason and verifies a single source unit against its replacement, including stored and catalog bundle quantities. Accepted submit checks log the user, order, reason and request ID at WARN when Apex debug logging is enabled. The change order receives the same reason.
- **Releasing a fulfillment order line:** the relay checks the store’s cancel window for each released line. Cancel and Move currently use the same release call. With a Block policy, neither can release a line outside its window. In-window releases and stores without a Block window continue to work.
- **Receiving a return:** the relay verifies the return order and each recorded line belongs to it. Accepted items are held to the store return window at their return line creation date. This allows a timely return to arrive after the window closes.
- **What the embed needs:** the frame works with any deployed bundle, but the top bar goes only with a bundle built after `?embed=1` was added.

## Deploy (ask before each step if the org is shared)

Replace the My Domain placeholders in the web tab URL and the Order Console component's default URL before deploying.

```bash
node app/tools/build-ui-bundle.mjs --service          # writes force-app/main/default/uiBundles/SOM_Service
cd org/service-app
node ../check-deploy-metadata.mjs force-app && \
  sf project deploy validate --source-dir force-app --test-level RunSpecifiedTests --tests SomServiceActionsTest SomServicePayNowTest SomServicePaymentTest SomServicePolicyTest --target-org om-console   # check-only
node ../check-deploy-metadata.mjs force-app && \
  sf project deploy start --source-dir force-app --test-level RunSpecifiedTests --tests SomServiceActionsTest SomServicePayNowTest SomServicePaymentTest SomServicePolicyTest --target-org om-console
sf org assign permset --name SOM_Service_Access --target-org om-console --on-behalf-of <user>
sf data query --target-org om-console --query "SELECT StartUrl FROM AppMenuItem WHERE Name = 'SOM_Service'"
```

A validation of the classes alone ran on 2026-10-12. The classes compiled, 4 of 4 test methods passed, and coverage was 96%. Nothing was deployed.

### Deploy without the relay credential

For a base OMS install where the relay credential is unavailable, deploy from a temporary copy of `org/service-app` after building the Service bundle. Copy `org/check-deploy-metadata.mjs` alongside the project. In the copy of `SOM_Service_Access.permissionset-meta.xml`, remove the `externalCredentialPrincipalAccesses` block for `SOM_Service_Self-Agent` and the `objectPermissions` block for `UserExternalCredential`. Configure both My Domain URLs in the copy, then run the same validation and deployment commands against the staged project. The app can open and read OMS data using the installed `SomConsoleRead` relay. Features that need the per-user credential continue to hand off as described above. To enable those features later, install the Service relay credential and deploy the standard permission set.

## Enable Agentforce for Service Console users

After the base Apex and Service Console deployments, [install and activate the agent](../agent/README.md). For an existing Service Console install, deploy the new relay permission set from `org/service-app` before assigning it.

```bash
sf project deploy start --metadata PermissionSet:SOM_Service_Agentforce_Access --target-org om-console
```

For a Service Console user who needs Agentforce, assign both permission sets alongside their existing `SOM_Service_Access`.

- `SOM_Service_Agentforce_Access` permits that user to call the `SomConsoleAgent` relay.
- `SOM_Agent_Access` permits the agent's Run Query and Describe Object actions, which run under the user's record and field access.

```bash
sf org assign permset --name SOM_Service_Agentforce_Access --name SOM_Agent_Access --target-org om-console --on-behalf-of <user>
```

Agentforce also requires access to the specific agent. In Salesforce Setup, open a permission set assigned to the Service Console users or their profile. Edit **Enabled Agent Access**, enable **OM Console Assistant** (`OM_Console_Assistant_Classic`), and save. [Manage Employee Agent Access](https://help.salesforce.com/s/articleView?id=ai.agent_manage_aea_access.htm&language=en_US)

Verify with a Service-only user who has the two permission sets and agent access, without `SOM_Console_Access`. Open OM Service Console from Salesforce, ask Agentforce about an order the user can see, and check that the panel returns an answer. Ask a follow-up in the same panel to verify that the conversation continues.

## Hosted Service Console and payments

Serve a hosted copy from a dedicated HTTPS origin reserved for this deployment. Keep the Service
page and the Operations Console OAuth callback on that origin and register the callback and CORS
origin in Salesforce. Serve unrelated sites and user-uploaded content from separate origins.
A path on a shared domain provides no origin isolation.

The Service page's Content Security Policy allows scripts and fonts from its own origin. It allows
browser API calls to its own origin, Salesforce services and the Agent API. Product pictures load
from the same origin and supported Salesforce commerce and file domains. For a store that serves
images from a custom CDN, add its exact HTTPS origin to the Service page's deployed
`img-src` after verifying that it serves your store's images. The app displays placeholders for
pictures the policy blocks.

Configure the host or its reverse proxy to return `Content-Security-Policy: frame-ancestors 'none'`
on the Service document, including both `/service/` and `/service/index.html`. Set
`Referrer-Policy: no-referrer` on the hosted deployment, including the OAuth callback. The standalone
Node host supplies these headers for the Service document. Use Salesforce's app-domain framing policy
for the in-org bundle so Order Management web tabs and the Order Console component can embed it.

The console's direct card-entry flows handle the card number and security code before
tokenization. Include the app, its hosting and the card-data path in your PCI DSS scope review
before enabling direct card entry. Prefer an approved payment-provider-hosted page, such as a
supported Pay Now link, so customers enter their card details on the provider's page.
Confirm the applicable PCI DSS controls with the organization responsible for your payment
processing. [PCI SSC scoping guidance](https://www.pcisecuritystandards.org/faqs/1579/)

## Configure native Stripe Pay Now

Native Pay Now link creation is off by default. Deploying the custom metadata type installs the configuration fields. Each participating store also needs Salesforce Payments set up for Stripe, a merchant account in **Test** mode with status **Complete** and payment status **Enabled**, and a payment method set for that merchant. Use a store with working Commerce checkout and delivery selection. The relay accepts Test merchants only.

1. In Setup, open **Custom Metadata Types**, find **SOM Native Pay Now Store**, then choose **Manage Records** and **New**. Use one record per web store.
2. Set **Web Store ID** to the store's Salesforce record ID and **Payment Method Set ID** to its merchant payment method set record ID. Leave **Enable Link Creation** unchecked for any store available to service agents.
3. Enable the switch temporarily on an isolated Test store for hosted checkout verification. Confirm that a paid single-use URL cannot start another payment and that a disabled URL cannot proceed, including from a checkout session opened before revocation. Keep the switch off for service-agent use until Checkout and Payments confirm both behaviors.
4. After that verification, select **Enable Link Creation** for each approved store. To stop new native links, clear the checkbox. Agents with access to existing qualifying links can still set their records to Disabled.

For an OMS-only org, leave the store configuration empty. After deployment, complete the basic and order preview checks below and confirm that the app does not offer native Stripe Pay Now.

Deploy the updated `SomConsoleRead` alongside the Service relay. App-controlled cart and checkout changes check for an active link before forwarding a write. Direct relay requests with multiple cart mutations use explicit cart IDs so the relay can check scope and link state for the whole batch before dispatch. The relay returns a result per input and skips refused rows. An org without Payments can continue after the schema read confirms that `PaymentLink` is absent. If the app cannot read the link state or confirm its absence, cart changes wait for access or a successful read.

Card authorization and order placement re-read the checkout and compare its exact total and currency with the approved quote. These preflight checks and Commerce's payment or order requests run in separate transactions. Apex releases record locks during callouts. The relay checks link existence on a cart after authorizing the user's access to that cart. The current Service relay exposes a fresh, cart-scoped GET at `/services/apexrest/somservice/paynow/active/{cartId}` to authenticated agents who can read the cart. It returns `{ "active": true | false }` and never returns link details. When the relay is absent or is too old to support the read, local and hosted modes fall back to Salesforce REST as the connected user. That standalone configuration requires visibility of all relevant PaymentLink records because a user-mode query cannot verify hidden rows. A relay access failure or read error prevents the write. The Salesforce-hosted Pay Now page and its cloned checkout run outside the app, and the app cannot hold a cart lock across that payment. Keep native link creation limited to the isolated Test stores described above until Salesforce Payments confirms that the hosted checkout holds the approved amount and currency through capture.

## Policy access refusals

For policy-governed order actions, the relay verifies access to the order before loading policy settings or order facts. A
missing or inaccessible order returns `422 POLICY_REFUSED` with “The order could not be accessed.” This also applies when no
policy objects are deployed. Clients should show the message as an action refusal and ask the user to check access to the
order. The relay uses the same response in both cases to protect order details.

## Check after a deploy

1. **Basics:** open the app from the App Launcher, search a customer, open the summary and a conversation.
2. **Order actions:** on an order in Ordered status, preview a cancel, an adjust and an edit without submitting. The edit preview is the check that the app domain allows Connect REST for change orders.
3. **Submits:** submit only on an order the org's owner says is safe to change.
4. **Removing it:**
   1. Unassign `SOM_Service_Access` and `SOM_Service_Agentforce_Access` from Service Console users.
   2. Delete the Service Console components with `sf project delete source`.
