# Salesforce Order Management Operations Console

[![Tests](https://github.com/salesforce/order-management-operations-console/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/salesforce/order-management-operations-console/actions/workflows/test.yml?query=branch%3Amain)

A read-only operations console for Salesforce **Order Management**. It shows live orders, fulfillment, exceptions, returns, payments and cases, with a world fulfillment map and a period dashboard. It has no npm dependencies and no build step.

It is built for the people who run an Order Management org day to day. An operations or fulfillment lead watches the Operations Console during the day: KPI tiles, a live map of where demand comes from and which locations ship it, the exception queue and an activity stream, with any order, fulfillment order, shipment or return a click away. A commerce or merchandising manager uses the Dashboard to compare a period with the one before it: channel mix, average basket, cancellations, top customers and returners, and why products come back. Finance follows payments from authorization to refund, and an admin or developer sees in **Data map** exactly which SOQL is behind every panel. It only reads, so it changes nothing in the org it connects to, and it runs on your machine with the sf CLI or as a static page that signs in with OAuth.

**Sample data:** add `?demo=1` to any URL.

| Operations Console | Dashboard |
|---|---|
| Live operations (turn on **Live** or press Space to refresh every minute): KPIs, fulfillment network map (demand, customers, fulfillment, exceptions, cases, inventory layers), exception queue, activity stream, status board. Click any record to drill in, and click an order's customer to see their value: spend, returns, and rank against other shoppers. | Performance for Today, MTD, QTD, YTD, 6 months, 1 year or All time, against the prior period. Tabs for Orders, Customers (top accounts by spend and orders vs top returners), Fulfillment, Payments, Service and Returns. Every panel exports CSV, and **Data map** lists the SOQL behind it. |

Full feature reference: [`app/README.md`](app/README.md).

### OM Service Console: the customer service app

A separate single-page app at **`/service/`** for customer service agents. Sample data: **`/service/?demo=1`**.

1. **Find the customer** with one field that recognises an email, phone, order or case number, or a name. It's built for orgs with millions of customers: emails and numbers are exact matches on indexed fields, and names and phones go to Salesforce's search index. A common name shows a count that the agent narrows with the ZIP code, city or email provider. Contact details stay masked until the agent checks two things the caller should know (billing ZIP and their last order), or skips the checks for back-office work.
2. **Understand them** on one page, at three distances: **Right now** (open cases, exceptions and every order still in progress, with where it is and the actions that deal with it), **the last 90 days** (orders, conversations, closed cases) and **all time** (lifetime value, spend by year, loyalty, rank, returns). Every order opens on its own page with Details, Activity and Timeline, and every case, exception and conversation leads to the order it's about.
3. **Act, with an in-screen preview first.** Order Management works out the money before anything changes, and Submit stays off until the agent confirms that preview with the customer.
   - **Edit order:** inline (quantity, unit price, add products, ship-to, delivery method), or **reprice through the cart**, where the store prices the edited order with today's prices and promotions.
   - **Cancel items** (the *Cancel Item* flow) and **Adjust price** (the *Discount Item* flow), with the refund and credit memo steps those flows run.
   - **New order on behalf** of the customer (the *Order on Behalf Of* flow): store → products → priced cart → ship-to and delivery → payment (card through the store's gateway, or paid outside the app) → place.

**Unlike the console, OM Service Console writes to the org.** Its writes all go through one file, `app/public/service-center/actions/om-actions.js`, which has an allowlist of calls. The console never loads it. It runs in all three modes:
- **Local and hosted:** it signs in through the console's OAuth callback, so the External Client App needs no new URL.
- **Inside Salesforce:** it runs as the `SOM_Service` app. The `SomServiceActions` Apex class relays the order actions, and access comes from its own permission set, `SOM_Service_Access`. See [org/service-app/README.md](org/service-app/README.md).

## Three ways to run it

| Mode | How | Auth | Use it for |
|---|---|---|---|
| **Hosted** (GitHub Pages for Operations Console) | Open the live URL | OAuth 2.0 + PKCE in the browser | Sharing with anyone who can log into the org |
| **Local** | `node app/server.mjs`, then open the local session URL printed in the terminal | `sf` CLI (its own `om-console` alias) | Any org you can reach with the CLI, including sandboxes |
| **Demo share** | `node app/share.mjs`, then open http://127.0.0.1:5179 | None | Showing sample data locally. Set `SHARE_HOST` to a network interface address to share it. |

Requirements: Node 18+ for the local modes, plus the [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli) for **Local**.

```bash
node app/server.mjs                                    # open the local session URL it prints
open "http://localhost:5178/?demo=1"                   # sample data, no org
open "http://localhost:5178/?auth=browser"             # test the hosted (PKCE) mode locally
```

Open the new local session URL after restarting the server. It authorizes your browser to use the local CLI-backed API.

## How it works

```
app/public/operations-console/index.html, service/index.html ── the two UIs (vanilla ES modules, SVG map, no framework)
        │  j('/api/…')
        ├─ local:     fetch → app/server.mjs ── sf CLI token ─────────────────────┐
        ├─ hosted:    app/public/composition/browser.js ── OAuth PKCE token ───────────────┤
        └─ in-org:    app/public/composition/platform.js ── the user's session ────────────┤
                         (reads through SomConsoleRead, writes through SomServiceActions)
                                                                                  ▼
                 app/public/composition/om-core.js + om-core-<area>.js + om-reads.js  (every SOQL query, one copy)
                                                                                  │
                                                                                  ▼
                                               Salesforce REST API  /services/data/vXX.X
```

[ARCHITECTURE.md](ARCHITECTURE.md) maps every module and how a request flows through them. [docs/adr/](docs/adr/README.md)
records why it's split the way it is.

- **One read model.** `om-core.js` and its area modules build every query and response, and the server, the browser and the in-org app all load them. The same URL returns the same JSON in every mode.
- **Schema-tolerant.** Each query only selects fields the org's `describe` reports, so optional objects (Shipment, Case, OCI, custom lookups) degrade one panel instead of breaking the page.
- **Read-only.** The only POSTs it sends are Omnichannel Inventory's `get-availability` lookup and Composite calls that bundle GET queries (so a refresh costs a handful of API calls, not dozens). A check in `om-core.js` enforces both. (OM Service Console, the separate customer service app, is the exception: its order actions go through `om-actions.js` only.)
- **Blocked orgs are refused.** Every sign-in path refuses the orgs `CONFIG.blocked` lists (`app/public/shared/transport/om-config.js`, empty by default).
- **Agentforce is the one exception.** Agentforce, bottom right (or <kbd>A</kbd>), opens a chat with Agentforce (the OM Console Assistant agent in Setup). Its questions go to the Agent API through `om-agent.js`, the only file allowed to make those calls, and the agent has read actions only. Each question carries the view's record Ids or filters, never customer names or contact details. See [org/agent/README.md](org/agent/README.md).

## Configure

Run it locally first: `node app/server.mjs`, then open http://localhost:5178 (or http://localhost:5178/?demo=1 for sample data). Local mode signs in through the `sf` CLI and needs nothing set up in the org.

To enable browser sign-in on a hosted copy or on localhost, an admin configures the org once:

1. **External Client App** (Setup → External Client App Manager):
   - OAuth on, scopes `api` and `refresh_token` (add `chatbot_api` and `sfap_api` for Agentforce)
   - **Permitted Users** set to **Admin approved users are pre-authorized**. Approve the app on a permission set and assign it only to the intended users. Set the session level for Service Console write users to **High Assurance**.
   - Enable refresh token rotation and use a short fixed refresh lifetime. The Service Console relay uses eight hours.
   - **Require PKCE** on, **Require secret** off
   - Callback URL: the hosted page's address (and `http://localhost:5178/` to try `?auth=browser` locally)
2. **CORS** (Setup → CORS):
   - Allowlist the hosted page's origin
   - Tick **Enable CORS for OAuth endpoints**

Then set your deployment's values in [`app/public/shared/transport/om-config.js`](app/public/shared/transport/om-config.js):

| Setting | What it does |
|---|---|
| `clientId` | Set the approved External Client App consumer key before building. A pinned key hides the input and takes precedence over any caller-supplied key. |
| `agentEnabled` | Defaults to false. Enable it for hosted deployments that use Agentforce and approve its two additional OAuth scopes. |
| `domain` | The org the sign-in screen signs in to when its My Domain field is empty (`https://login.salesforce.com` as shipped). Leave it empty and the screen asks. |
| `blocked` | Patterns of usernames and org addresses every sign-in path refuses. Empty refuses nothing. |

### API Access Control

Restrict API access to approved clients in Salesforce Setup. Assign the app access permission set to authorized users and use `SOM_Console_API_Access` or `SOM_Service_API_Access` only for users who need API access and lack **API Enabled** from their profile or another permission set. API access respects the user’s object, field, and record permissions.

For static hosting, generate the deployment files after setting these values:

```sh
node app/tools/shared/static-site.mjs app/artifact/site
```

Use an empty output directory, and upload **its contents** to your host. This preserves the existing
`/`, `/service/`, `/design/` and asset URLs, including when hosted under a subpath. `app/public/`
contains the organized sources and is not the upload directory. The command keeps your configuration,
leaves the sources untouched and needs no internal publishing setup. Generated files stay out of Git.

A hosted deployment that includes OM Service Console requires a dedicated HTTPS origin and a host
that can set response headers. See [Hosted Service Console and payments](org/service-app/README.md#hosted-service-console-and-payments).

The local server (sf CLI) also refuses the orgs in `OM_BLOCKED`: comma-separated regular expressions, matched like
`blocked`, for example `OM_BLOCKED='@example\.com$,//example[.-]' node app/server.mjs`. A pattern that isn't valid stops the server
from starting.

The in-org apps and the Apex relays are in `org/`; each folder's README says how to deploy it. Replace `yourdomain` in their metadata with your org's My Domain first.

The token is kept in `sessionStorage`, so it lasts for that browser tab only, and it's refreshed automatically. **Disconnect** revokes it. The consumer key is a public client ID, not a secret.

## Turn on Agentforce

The Agentforce panel is optional. The console works fully without it. When the page loads, it checks whether the org has the console's agent (`OM_Console_Assistant_Classic`) with an Active version. If not, the Agentforce button and the pages' Ask buttons don't show. That check only reads; it starts no session and uses no credits.

**Agentforce is billed.** Each conversation uses the org's Flex Credits (or Einstein Requests in older orgs). Check what your org has, and what it has used, in Setup → Digital Wallet before you turn the panel on. When an org runs out, the panel says so and links here.

In Setup → Agentforce Agents, look for **OM Console Assistant** (`OM_Console_Assistant_Classic`). If it's absent, follow the [first-install instructions](org/agent/README.md#first-install) to deploy its Apex actions, planner bundle, and bot. If it's already installed, use [Update an existing agent](org/agent/README.md#update-an-existing-agent).

After activation, [connect the API app and grant user access](org/agent/README.md#connect-the-app-and-grant-user-access). Then [verify a chat from the console](org/agent/README.md#verify-from-the-console) using an authorized user's sign-in.

If a question fails, the panel names what's missing:

| The panel says | Fix |
|---|---|
| Agentforce isn't available right now | Check that Agentforce is enabled and the agent is active. |
| This app isn't connected to the agent | Check the agent's API connection. |
| Sign in again to turn on Agentforce | For hosted sign-in, check the app's OAuth scopes and sign in again. |
| Agentforce has no credits left in this org | Setup → Digital Wallet: add Flex Credits, or wait for the next period. |

To turn the panel off again, deactivate the agent (or don't deploy it). The button then stays hidden.

## Repo layout

```
ARCHITECTURE.md     how the pieces fit together
app/
  server.mjs        local server: sf CLI auth (sf-conn.mjs), static files, /api/* → om-core
  share.mjs         demo-only server (sample data, no org access)
  public/
    index.html      the console: its markup, styles, and the page script (loading, modes, address bar, agent)
    console-*.js    the console's views (map, dashboard, drawers, service, limits), its shared state and its pure helpers
    om-core.js      the read model's base: read-only guard, /composite batching, describe, pick, the route table
    om-core-*.js    the read model's areas (console, dashboard, service, cs, find, records, facts, commerce, org)
    om-reads.js     reads: fixed query sets at /api/read/<name>, shared with skills built on them
    om-rules.js     rules the page, the write gate and the Apex relay share (policies, customer fields, status rules)
    om-config.js    this deployment's settings: the hosted sign-in's consumer key and org, and the orgs it refuses
    om-http.js      what every transport shares: the blocked-org check, timeouts, the read-only POST check
    om-mode.js      which mode a page runs in: demo, local, hosted or in-org
    om-browser.js   hosted mode: PKCE login, token refresh, runs om-core in the page
    om-platform.js  in-org mode: runs om-core over the read-only Apex endpoint and GraphQL
    om-actions*.js  OM Service Console's write layer: the allowlisted order actions (never loaded by the console)
    om-agent.js     the Agent API calls behind the Agentforce panel
    service/        OM Service Console, the customer service app (routes.js, ui.js, the screens, the panels, demo.js)
    tokens.css      design tokens for both apps
    geo.js          pre-projected US outline (generated)
    cities.js       US city coordinates for the Customers map layer (hand-maintained)
  test/             node --test suites, the fake org, the fake DOM, the Apex source reader
  tools/            builds (edit view, live artifact, in-org bundles), the map outline, the a11y audit
org/                Salesforce metadata: the in-org apps, the Apex relays, the policies, the agent
docs/
  adr/              architecture decision records
  gotchas/          what the org does, by area, found the hard way
```

## Testing

Run every test from the repository root:

```bash
node --test "app/test/**/*.test.mjs"
```

Browser UI tests (under a scoped `ui/` folder or importing `app/tools/browser-kit.mjs`) need [playwright-core](https://playwright.dev) and a browser; without them they skip. Public CI installs playwright-core at the exact version in `app/tools/playwright-core.version`, plus Chromium, and runs them on every pull request. To run them yourself, install that version outside the repo, which keeps no `package.json`, and point `PLAYWRIGHT` at it. [CONTRIBUTING](CONTRIBUTING.md#testing) has the details. New tests follow the ownership guidance in [app/test/README.md](app/test/README.md).

## Plugins

The internal development checkout also contains the `som-console` plugin sources in `som-plugins/`.
Its 27 skills cover Order Management lookups, operational briefings, customer service previews and
console setup and customization. App code and skill instructions can be maintained in the same PR.

See `som-plugins/README.md` for the skill layout, package build command and testing instructions.
CI builds a temporary plugin and runs its nine packaged test suites, including generated-console
checks. Installation and live Salesforce validation remain pending; existing installations still
use the previous plugin repository. Plugin sources are internal and excluded from public archives.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). To customize the console with an AI coding tool, start with
[Changing the Operations Console](docs/operations-console/changing-the-console.md). It links the existing interfaces, task recipes and
verification commands; the workflow does not require a private skill or a particular AI provider. Coding agents should
read [contributor guide](CONTRIBUTING.md) and the console rules in [contributor guide](CONTRIBUTING.md). Report security issues as
[SECURITY.md](SECURITY.md) says, not in a public issue. Everyone taking part follows the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Credits

The US map outline (`app/public/operations-console/geo.js`) is built from [world-atlas](https://github.com/topojson/world-atlas) (ISC) `countries-50m.json`, made with [Natural Earth](https://www.naturalearthdata.com/) (public domain). Third-party copyright and license notices are in [NOTICE](NOTICE).

The Operations Console world map supports country-level destinations globally and
region-level destinations in US, CA, MX, BR, GB, DE, FR, AU, IN and JP. Its offline
world geography is generated from Natural Earth v5.1.2 (public domain); see
[NOTICE](NOTICE) and the [regeneration instructions](CONTRIBUTING.md#world-map-data).
Use World, Americas, Europe and APAC to navigate, or Reset/0 to fit current data.
The Demand legend's unplaced-address buttons open delivery groups with blank
addresses or unrecognized US states. Unknown country text remains diagnostic.
