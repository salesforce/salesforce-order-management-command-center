# Architecture

How Salesforce Order Management Operations Console and OM Service Console are put together: the modules, how a request flows through them, and where each kind of
change goes.

- [README.md](README.md) says what the apps do.
- [CONTRIBUTING.md](CONTRIBUTING.md) has the rules and the checklists for adding things.
- [contributor guide](CONTRIBUTING.md) holds the invariants that must not break.
- [docs/console-interfaces.md](docs/operations-console/console-interfaces.md) describes the console's current component contracts, navigation,
  lifecycle and configuration, with source links. It introduces no new runtime interfaces.
- [docs/adr/](docs/adr/README.md) records why the structure is what it is.

## Two apps, one read model

Canonical sources live in `app/public/operations-console/`, `service-center/` and `shared/`.
Each app's `data/core.js` selects its read providers; its `transport/` composes the shared OAuth
or platform runtime. Service alone supplies the action adapter. The shared read runtime receives
providers and owns batching, schema caches and reset behavior.

Node hosts live in `app/node/`; `node app/server.mjs` remains the combined launcher.
Tests, guides and tools follow the same owners. Start at [docs/README.md](docs/README.md).
Root module and tool entry files are compatibility interfaces, except the shared classic
`app/tools/a11y-audit.js`, which remains directly pasteable. New application code imports canonical modules.

| | Salesforce Order Management Operations Console (`app/public/operations-console/index.html`) | OM Service Console (`app/public/service-center/`) |
|---|---|---|
| For | Operations: the network, the queues, the dashboard, org limits | Customer service: one customer, their orders, and changes to them |
| Writes | Never | Only through `om-actions.js` |
| Reads | `/api/console`, `/api/dashboard`, `/api/service/*`, `/api/order/*`, `/api/record/*`, `/api/limits` | `/api/cs/*`, plus the console's service and account routes |
| Agent | Agentforce panel (`agent-panel.js`) | The same panel as a view (`service/agent.js`), which can also navigate, fill in a form and look things up |

Both apps are plain ES modules, loaded by the browser as they are. There are no dependencies and no build step. The builds
in `app/tools/` only package the same files for other hosts.

```
   the page                        the transport                                the org
 ┌───────────────────────┐      ┌──────────────────────────────────────┐
 │ index.html            │ j()  │ local:   server.mjs + sf-conn.mjs    │
 │ service/index.html    │─────▶│ hosted:  om-browser.js (OAuth PKCE)  │      REST /services/data
 │                       │      │ in-org:  om-platform.js (session)    │─────▶ GraphQL (aggregates)
 │ ?demo=1: demo data,   │      │ Cowork:  tools/om-cowork.js          │       Apex REST (SomConsoleRead,
 │ nothing leaves        │      └──────────────────┬───────────────────┘        SomServiceActions)
 └───────────────────────┘                         │ every one runs
                                                   ▼
                       createCore({ request, instanceUrl, apiVersion })    om-core.js + om-core-<area>.js + om-reads.js
                       createActions({ send, policy, bundles })            om-actions.js + om-actions-*.js (OM Service Console only)
                       createAgent(…)                                      om-agent.js (Agentforce only)
```

## Modes and transports

`om-mode.js` decides, once per page, how it reaches the org. Both apps use it, and nothing else reads the address bar for
this.

| Mode | When | Transport | Notes |
|---|---|---|---|
| `DEMO` | `?demo=1`, or a build that forces it (the edit view) | none | `console-demo.js` and `service/demo.js` answer every route in the same shapes |
| local | localhost, no `?auth=browser` | `fetch('/api/…')` to `server.mjs` | The server gets a token from the `sf` CLI and runs `createCore` itself |
| `BROWSER` | any other host, `?auth=browser`, or a PKCE sign-in under way | `om-browser.js` | OAuth 2.0 + PKCE, token in `sessionStorage`, rotating refresh tokens |
| `PLATFORM` | `*.my.salesforce.app`, or a build that forces it (the live artifact) | `om-platform.js` | The user's own session. Reads go through `SomConsoleRead` and GraphQL (row reads and describes too with `?reads=graphql`, off by default), writes through `SomServiceActions` |

Every transport implements the same `request(path, post?)`. The shared parts live in
[`shared/transport/om-http.js`](app/public/shared/transport/om-http.js):

- the blocked-org check (`isBlocked`, over `CONFIG.blocked` from `om-config.js`);
- timeouts;
- error text;
- the read-only POST check (`readOnlyPost`);
- the request and answer helpers.

That's why the same URL gives the same JSON in every mode.

The request meter and GraphQL translator also live in `app/public/shared/transport/`.
Their original root filenames remain compatibility entry points to the same module exports.
[Shared-module ownership](app/public/shared/README.md) describes imports and packaging.

## The read model

`om-core.js` is the base (ADR 0002). `createCore()` builds:

- **`api()`**, the only door to `request`. It refuses any POST `readOnlyPost()` doesn't allow.
- **`get()` / `flush()` / `send()`**, which pack the GETs issued in one tick into `/composite` calls (5 queries and
  20 describes each).
- **`soql`, `allRows`** (paging past 2,000 rows), **`describe`, `has`, `pick`** (only fields the org has), **`safe`** (one
  failed panel, not a failed page) and **`read`** (the fixed query sets of `om-reads.js`).
- **The kit `k`**, handed to each area, and **`ROUTES`**, the table `route(url)` walks.

Each area is one module. It returns its reads and its routes:

| Module | Serves |
|---|---|
| `om-core-console.js` | `/api/console`: KPIs, the network map, exceptions, the activity stream; an order's drawer and history |
| `om-core-dashboard.js` | `/api/dashboard`: the period panels, product rates, the Data map's sources |
| `om-core-service.js` | `/api/service/*`: the team queue, customer search and the 360, chats |
| `om-core-cs.js` | `/api/cs/*`: a customer's conversations, cases, exceptions and spend; one order as OM Service Console's panels need it (`csOrder`) |
| `om-core-find.js` | `/api/cs/find`: customer search that holds up at millions of customers (`classifyQuery`, `csFind`) |
| `om-core-records.js` | `/api/record/*`, `/api/cs/record/*`: the record pages' allowlist (`CS_RECORDS`) |
| `om-core-facts.js` | What the write gate checks against: `policyFacts()`, `bundleFacts()`, the policies |
| `om-core-commerce.js` | Stores, products, carts, delivery estimates (`cartBreakdown`) |
| `om-core-org.js` | The agent's Id, which features are on, org limits |
| `om-reads.js` | `/api/read/<name>`: fixed query sets, shared with skills built on them (data, not code) |

Inside Salesforce, aggregate SOQL becomes UI API GraphQL aggregates (`om-graphql.js`), because Apex caps a transaction at
50,000 scanned rows (`docs/apex-limits.md`).

## The write path (OM Service Console only)

```
panel (service/change.js, returns.js, …)         record page (service/record-actions.js)
   │  request(p, d) → { op: 'x.preview', … }         │
   └──────────── runPreview / runSubmit (panel-kit.js), under submit-rule.js ──┘
                                   │  POST /api/cs/action
                                   ▼
        createActions (om-actions.js): ALLOWED / recordWrite(), input checks, confirm: true,
        policyCheck (om-rules.js) on core.policyFacts(), bundleCheck (om-bundles.js) on core.bundleFacts()
        operation modules: om-actions-returns.js, -fulfillment.js, -money.js, -payments.js, -records.js (import nothing)
                                   │
                 local / hosted: REST            in-org: SomServiceActions (Apex relay)
                                                  its own copy of the paths and fields,
                                                  SomServicePolicy, SomServicePayment,
                                                  kept equal by apex-sync.test.mjs
```

- **The submit rule** (`service/submit-rule.js`, ADR 0008): a preview counts only for the inputs it was made for. Submit
  sends that preview's request as `.submit` with `confirm: true`, only once it's ticked, and never twice after a timeout.
- **The gate** checks everything again: the calls, the fields, the policies, the bundles. The page's checks are for the
  person. The gate's are the safety property.
- **The relay** (`SomServiceActions`) runs each listed path through its typed `ConnectApi` method, as the user. It refuses
  anything else.
- **Rules shared** by the page, the gate and the relay live in leaf modules (ADR 0003):
  - `om-rules.js`: policies, customer fields, status rules, and `moneyState()` (what an order is paid, held, missing and
    owed back: the flags on the page, and the cap on a payment the gate holds; an exchange order's `returnCredit()` is never
    missing);
  - `om-bundles.js`: bundles.

  The Apex copy is checked by `apex-sync.test.mjs` (ADR 0004).

## The console page

`index.html` holds the markup, the styles (layout only: colours and scale come from `tokens.css`) and a
`<script type="module">` of about 330 lines (ADRs 0005, 0006). The page script owns:

- loading (`load()`, polling, the banner);
- the three modes and switching between them;
- the address bar;
- sign-in and the gate;
- the agent's wiring.

Everything else is a module:

| Module | What |
|---|---|
| `console-state.js` | `S`, the state two or more parts read: the loaded data, the picks and the focus |
| `console-map-view.js` | Operations Console: KPIs, the network map (layers, focus, zoom), product search, exceptions, the stream |
| `console-dash-view.js` | Dashboard: tiles, tabs, panels, CSV, the Data map, policies |
| `console-drawers.js` | The order drawer (Details, Activity, Timeline), the record drawers, a customer's value |
| `console-limits-view.js` | Limits: gauges, the call ledger, the meter, Live |
| `console-kit.js`, `-labels.js`, `-charts.js`, `-panels.js`, `-csv.js`, `-banner.js`, `-geo.js`, `-jcache.js`, `-limits.js` | Shared helpers: escaping and formatting, labels from the loaded payload, charts, panel and CSV stores, the request cache, the limits arithmetic; `panel()` and the request cache keep state |
| `console-demo.js` | The sample data |

A view is a factory, `createXView(page)`, called once by the page. It takes the page's functions it needs on `page`, and
returns what the page calls. A function from a view made later is passed as a wrapper. Each view paints through
`renderX()` → `keepFocus(paintX)`, so a redraw never drops focus.

For a customer change, follow the [customization walkthrough](docs/operations-console/changing-the-console.md) and its
[task recipes](docs/operations-console/console-customization-recipes.md). There is no general view registry, layout configuration schema or
mount/dispose API: the interface reference shows the existing functions an AI tool must inspect before proposing edits.

## OM Service Console

One page, routed by the address after `#` (ADR 0007).

| Layer | Modules |
|---|---|
| Shell | `app.js` (routing, sign-in, the shell), `routes.js` (`hashOf` and `route()`), `ui.js` (`S`, `h()`, formatting, the cards and steps every screen uses), `i18n.js` (`t()`, the language packs `i18n-en.js`, `-es.js`, `-fr.js`) |
| Screens | `find.js` and `new-customer.js`; `tracker.js`, `horizons.js` and `customer.js` (the customer's page); `records.js`, `history.js`, `record.js` |
| The order page | `order.js` (the work area, the action bar, `PANELS`, the panel frame), `order-view.js` (its read-only parts), `lines-table.js` (the lines table, its search and pages), `bundle-kit.js` |
| Panels | `change.js` (Edit, Cancel, Adjust), `returns.js`, `exchange.js` (with `exchange-figures.js`, pure figures; `exchange-view.js`, the Coming back and Going out cards; and `exchange-raise.js`, the raise after placing and its payment step), `fulfillment.js`, `money.js`, `pay.js` (Take the payment, and the card step Edit, Swap and Exchange share) (each a set of `PANELS` entries), `undo.js` (pure: the reverse of an Edit or Swap), `edit-view.js` (Edit's columns and a card per ship-to, with its totals), `edit-tax.js` (pure: the tax that follows an edit), `edit-extras.js` (Edit's change plan on the order's own lines: tax lines and discounts), `ship-tos.js` (Edit's new ship-tos: their state, what they send, and what Preview reads), `ship-cards.js` (their cards), `ship-checkout.js` (the store's checkout for one ship-to: one temporary cart, deleted as soon as it's read, never a pay or a place), `oobo.js` (New order), `record-actions.js` |
| Shared by panels | `panel-kit.js` (inputs, carts, stock, product search, `runPreview` / `runSubmit`), `submit-rule.js`, `action-catalog.js` |
| Agentforce | `agent.js` (the view, its context and suggestions), `agent-fill.js` (pure: reading `[[som:…]]` steps, filling a form), `agent-look.js` (lookups), `agent-demo.js` |
| Sample org | `demo.js`: answers every route and every operation, the operations through the real gate |

**An action** is named once in `action-catalog.js`: its English name (what Agentforce reads), its scope (the order, a fulfillment
order, a return order), and where its button goes. On screen, every word comes from the person's language pack through
`t()` (`i18n.js`, `i18n-en.js` and its translations). Its panel is a set of functions: `init`, `request`, `missing`, `controls`, `table`, `money`,
`result`, and `block` / `after` where needed. The frame, the preview box, the tick and Submit are the page's, the same for
every panel, and every order action is a `PANELS` entry, Edit, Cancel and Adjust included (ADR 0010).

## Builds

None of these is needed to run the apps.

| Build | Makes | How it changes the page |
|---|---|---|
| `build-artifact.mjs` | The edit view (`app/artifact/om-console.html`): one file, sample data, the element picker | Inlines every module through a small loader, and forces `DEMO` (`forceMode('demo')`) |
| `build-live-artifact.mjs` | The live Cowork artifact | Forces `PLATFORM` and swaps in `tools/om-cowork.js`, which reads through the viewer's connector (GETs only) |
| `build-ui-bundle.mjs` | The in-org UIBundles (`org/*/uiBundles`, git-ignored) | Moves inline scripts into files (the CSP allows only `'self'`) and adds `?v=` to every script |
| `build-geo.mjs` | `geo.js`, the map outline | |

A build that meets something it doesn't expect stops with its name and the reason. Fix the build, don't loosen it.

## Tests and CI

`node --test "app/test/**/*.test.mjs"` runs on Node alone. On each pull request `.github/workflows/test.yml` runs it, after a syntax
check of every file. A pipeline that runs the unit and browser tests apart tells them by their imports, not their folder
(`app/tools/ci-test-files.mjs`).

- **The read model:** routes against `fake-org.mjs`, a fake org where any POST fails.
- **The write layer:** every operation against fake transports that refuse calls outside `ALLOWED`. The transports are
  wrapped in `relayChecked()`, so every call is one the Apex relay would take too.
- **JavaScript ↔ Apex:** `apex-source.mjs` reads the `.cls` files, and `apex-sync.test.mjs` compares them with the gate.
- **The pages:**
  - the console's helpers imported directly;
  - `load()` run against stubs (`load-harness.mjs`);
  - every OM Service Console panel drawn on every sample order (`fake-dom.mjs`);
  - the agent's steps parsed and applied.
- **What the source shows:** accessibility, themes and contrast, leaf modules importing nothing, every action having one
  button and one demo answer.

What the tests can't see is checked by hand (CLAUDE.md, Verifying changes): a keyboard walk, `tools/a11y-audit.js` in all
three themes, the local and hosted sign-ins, and `sf project deploy validate` for the Apex.
