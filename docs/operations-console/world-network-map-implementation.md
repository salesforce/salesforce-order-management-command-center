# Operations Console: world network map implementation

Technical specification, updated November 17, 2026.
See the [original design and revised plan](../superpowers/specs/2026-10-19-world-map-design.md)
for the design history.

This document describes the implemented behavior, contracts, verification and
limitations. The original plan preserves the design history. Paths below are
relative to the repository root. The feature is read-only: viewing geography,
opening drawers and changing map controls do not modify Salesforce records.

## Scope and user behavior

The Fulfillment network panel renders an offline Equal Earth world map. All
recognized countries can receive country-level bubbles. Subdivision bubbles are
available for **US, CA, MX, BR, GB, DE, FR, AU, IN and JP**. Countries outside that
set, such as Latvia and New Zealand, resolve to country centers. This is country
coverage from the bundled dataset, rather than a promise of street-level geocoding.

Demand, Customers, Fulfillment, Exceptions, Cases and Inventory use the same
country-aware place identities. Existing flow visibility, location focus, product
selection, legends, tooltips, full screen and keyboard interaction remain in use.
World, Americas, Europe and APAC presets let users move between areas. Reset and
`0` fit the current placed demand and usable location coordinates.

A destination can appear when no fulfillment location has coordinates. Destination
fulfillment totals still count; a routed flow requires a drawable origin. Thus
`0 locations · 0 FOs routed` can coexist with nonzero demand and destination
fulfillment totals, as in the supplied staging screenshots.

## Modules and responsibilities

| Module | Responsibility |
| --- | --- |
| `app/public/operations-console/console-map-view.js` | Derives layer totals, customer pools, product overlays, clusters, flows, legends and tooltips; owns view bounds, presets, pan/zoom, full screen and selection. |
| `app/public/operations-console/console-geo.js` | Retains shared chart/geography helpers and layer definitions; existing non-map consumers such as Limits continue working. |
| `app/public/operations-console/console-places.js` | Browser adapter for generated place data; exports `PLACES`, `placeOf`, `placeLabel` and world projection helpers. |
| `app/public/shared/data/world-places.js` | Pure `createPlaces(data)` resolver and alias indexing; no browser global dependency. |
| `app/public/shared/data/world-projection.js` | Pure `projectWorld(lon, lat)`, `fitWorld(points, padding)` and canvas constants. |
| `app/public/shared/data/map-address.js` | Bounded US fallback/unplaced classification and schema-aware country-path detection. |
| `app/public/operations-console/data/console-reads.js` | Panel reads and `/api/console/outside`; optional field detection, scope and country-safe aggregation. |
| `app/public/shared/data/order-reads.js` | Shared inventory fallback aggregation and optional order/fulfillment address country fields. |
| `app/public/operations-console/console-drawers.js` | Unplaced results lifecycle and existing order details with country-preserving addresses. |
| `app/public/operations-console/console-state.js`, `console-demo.js` | Shared page state and international sample payloads. |
| `app/public/operations-console/index.html` | Page controls, generated asset loading and factory wiring. |
| `app/tools/operations-console/build-world.mjs` | Deterministic local-input geography generator. |
| `app/public/source-layout.js`, `app/node/shared/host.mjs` | Asset ownership/deployment mappings and shared-host serving/cache integration. |

Map derivation, SVG fragments, legends and input handlers are separate named
helpers within `console-map-view.js`. Console panel reads are named helpers within
`console-reads.js`; inventory source readers remain in `order-reads.js`. This keeps
control flow small while preserving the existing data contracts, query scheduling
and source precedence.

The page uses the existing read-runtime/provider composition. Local server reads,
browser OAuth reads and in-platform reads share the same contracts. Platform
aggregate translation to GraphQL remains covered by contract tests. Queries stay
in read providers; the map does not import Service write actions.

## Data flow and identities

1. Providers describe optional country fields and read the selected range/scope.
2. Queries return state **and** country; in-memory joins retain the same pair.
3. `placeOf(state, country)` resolves a country-qualified subdivision key, country
   key, or an unplaced reason.
4. The map sums by place key and projects each place's center. Valid Location
   coordinates are projected directly and clustered in screen space.
5. Layers, tooltips, legends and product overlays consume these derived totals.

Subdivision keys include their country: `US-CA`, `CA-ON`, `MX-OAX`, `DE-NW`,
`DE-BB`, `AU-WA`, `AU-NSW`. Country keys are two letters, such as `GB`, `LV`,
`ES` and `NZ`. The existing DOM attribute `data-state` now contains those place
keys; its legacy name does not imply that keys omit country.

### Address resolution

Normalization trims whitespace, ignores case and combining accents, collapses
internal whitespace, and treats `(blank)` as missing. Country lookup accepts
ISO2, ISO3, dataset names and explicit aliases. Region lookup happens only within
the selected country, using full subdivision codes, short codes, names and aliases.
ISO codes take precedence over canonical names, which take precedence over source
aliases. Collisions within a priority remain ambiguous instead of selecting
whichever input happened to arrive last. Dataset aliases cannot invalidate Berlin’s
`BE` code or Washington State’s name; DC uses `District of Columbia`.

| Input | Result |
| --- | --- |
| `ON`, `CA` | `CA-ON` (Ontario). |
| `WA`, `US` / `WA`, `AU` | Separate `US-WA` / `AU-WA` bubbles. |
| `CA`, missing country | `US-CA`, preserving the previous US fallback. |
| Missing state, recognized country | Country bubble, including explicit `US`. |
| Unknown nonblank region, recognized non-US country | Country bubble. |
| Unknown nonblank state with US or missing country | `unknown` address bucket. |
| Both fields missing | `blank` address bucket. |
| Unrecognized nonblank country | `country` reason with raw country text; diagnostic only. |

The map, live unplaced route and demo unplaced route share `usMapPlace` for US
classification, including Natural Earth postal/formal aliases such as `Wash.`
and `D.C.`. A contract checks every US alias in the generated data against the
shared classifier so dataset updates cannot silently make counts and drawers
disagree. The shared read provider needs no browser globals or geography asset.

An explicit unknown country cannot be overridden by a familiar US state code.
Raw address fields remain available for diagnostics. Address text is escaped for
HTML and is not interpolated into dynamic SOQL country predicates.

### Panel read contracts

Existing response shapes remain additive when optional country fields are available.
A missing country leaf retains the previous valid query shape and US fallback;
it does not add an invalid field to an entire GraphQL batch.

| Panel | Source / country propagation | Destination row shape |
| --- | --- | --- |
| Demand | `OrderDeliveryGroupSummary.DeliverToState/DeliverToCountry`, grouped together; 500 groups with country, legacy 60 without. | `{ key, country?, n }` |
| Fulfillment/flows | `FulfillmentOrder.FulfilledToState/FulfilledToCountry`, grouped with `FulfilledFromLocationId`; country-only destinations retained. | `{ loc, state, country?, n }` |
| Exceptions | Open `ProcessException`, grouped by matching `OrderSummary.BillingState/BillingCountry`. This is billing geography. | `{ key, country?, n }` |
| Customers | `OrderSummary` billing state/city/country retained through distinct-account aggregates, order/value totals and top-account joins. | `states: [{ key, country?, n, orders, spend }]`, `cities: [{ state, city, country?, n, orders, spend, top }]` |
| Cases | Described candidate state paths paired with their corresponding country leaves; first usable state **or country** wins. | `list: [{ key, country?, n, open, closed, origin, type }]` |
| Inventory fallback | Shared FO/delivery-group reads preserve country through selection, grouping and intermediate shipping keys; existing source precedence stays in place. | Existing quantities/locations/ship rows with additive country. |
| Network | Location coordinates are authoritative; optional address country retained when readable. | Existing location row with optional `country`. |

Use serialized tuples or equivalent country-aware keys for intermediate dictionaries
and joins. Selecting country in SOQL without retaining it in a city/top-account,
case or inventory join would merge countries before rendering. Regression tests
exercise identical region/city strings in different countries.

Caps remain visible in JSON and panel warnings. Demand/customer destination-cap
messages do not imply a fixed 2,000-row limit when their aggregate limit differs.
Customer counts are distinct at their queried billing destination; adding them
across destinations does **not** produce globally distinct customers.

## Projection, fit, clustering and interaction

The canvas is **1600 × 800**. `projectWorld` uses Equal Earth constants
`1.340264`, `-0.081106`, `0.000893`, `0.003796` with scale `286` and validates
finite longitude/latitude within ±180/±90. Invalid coordinates do not become SVG
paths. `fitWorld` ignores nonfinite points, defaults to World when empty, applies
15% padding, enforces a minimum width of 180 canvas units and bounds the view to
the canvas. Longitude discontinuities use conservative fitting/flow handling;
there is no wrapping tiled viewport.

Initial fit combines valid location positions with placed demand centers. Automatic
fit continues on refresh until the user moves the map. Pan/zoom or a preset marks
the view as user-controlled; explicit reset fits the current data again. Maximum
zoom is 32. Presets update `aria-pressed`. Button, wheel, drag and keyboard controls
use the existing event paths; full screen restores the prior panel layout.

Location clustering uses an 18 CSS-pixel radius converted using the SVG's screen
transform, with a 100 ms debounce after zoom/resize. Clusters use stable location
identities (`c-<locationId>`); selection is reconciled when membership changes.
Clustering and zoom change presentation, not the underlying destination totals.
Flows need both a placed destination and a drawable origin. Long seam-crossing
arcs are handled conservatively rather than implying a direct route across the
whole canvas.

US customer cities retain the bundled precise city table with country-qualified
lookup keys. Location addresses can supply additional city coordinates. Other
cities pool at their resolved region/country center and are marked approximate.
No runtime geocoder, tile server or third-party production dependency is added.

Map location nodes are controls; drawn land/bubbles/flows are hidden from assistive
technology because the neighboring legend provides the same facts. Legend focus
exposes tooltips. Presets and zoom controls have accessible names; drawers use
existing focus trapping/restoration. Standard, Salesforce Light and Salesforce
Dark themes and reduced motion use the existing design-token infrastructure.

## Unplaced delivery groups and order drawers

The prerequisite outside-US implementation was ported from the earlier stash into
current modules. Its stable route name is retained, while the visible feature is
called **Unplaced orders**.

```text
GET /api/console/outside?range=<supported-range>&country=blank|unknown&<existing-scope>
```

The `country` parameter here is a legacy **bucket selector**, not an ISO country
filter. Invalid range/bucket values return validation errors. Existing scope
predicates apply to the candidate query. The route starts independent strict delivery-group and Order Summary schema reads
together, preserving an empty fallback for a genuinely missing object (404).
Transient, API-limit and permission failures surface as retryable errors instead
of complete empty results. It checks required address fields and related order
leaves, scans at most **2,000** newest delivery groups,
normalizes locally and displays at most **200** matches.

```text
{
  range, country, scope, scanned, limit: 200, scanLimit: 2000, capped,
  rows: [{ deliveryGroupId, id, number, status, total, ordered,
           city, state, country }]
}
```

`id` identifies the Order Summary for existing order navigation. Rows represent
delivery groups and can repeat an order. `capped` is true when the source is capped,
the scan reaches 2,000, or matches exceed 200. A partial scan can return zero
matches even when the aggregate map bucket is nonzero. The drawer explicitly
warns that results are partial; this first release does not paginate all matches.
Unknown country text is escaped diagnostic content without drilldown.

Drawer reads handle loading, empty, error and partial results. A request sequence
guard rejects responses after close/replacement. Close/Escape restores focus to
the invoker. Order details preserve city/state/country in billing and available
fulfillment destinations, including addresses with no state. The new route does
not add customer names, street addresses, email or phone.

## Generated geography, packaging and licensing

`world.js` is generated from Natural Earth **v5.1.2** local GeoJSON inputs:

- `ne_50m_admin_0_countries.geojson`: country polygon paths and country metadata.
- `ne_10m_admin_1_states_provinces.geojson`: detailed-country subdivision metadata;
  admin-1 polygon geometry is discarded.

Source locations and terms are recorded in `NOTICE`; input SHA-256 hashes appear
in the generated file. The generator deduplicates country/subdivision identifiers, preferring canonical
ISO country metadata and mainland state/province metadata over dependent islands,
merges their aliases, sorts countries/regions, projects and
simplifies country rings, rounds coordinates to one decimal place, and emits:

```text
window.WORLD_GEO = { w: 1600, h: 800, land: <projected SVG path> }
window.WORLD_PLACES = {
  countries: [[iso2, iso3, name, latitude, longitude, aliases], ...],
  regions: [[countryQualifiedKey, name, latitude, longitude, aliases], ...]
}
```

The output must be at most **450 KiB** and contain no `<!--`. Missing subdivision
metadata for a detailed country fails generation. The generator fetches nothing.
Regenerate using the exact inputs documented in `CONTRIBUTING.md`:

```sh
node app/tools/operations-console/build-world.mjs \
  /path/to/ne_50m_admin_0_countries.geojson \
  /path/to/ne_10m_admin_1_states_provinces.geojson
```

Explicit `source-layout.js` mappings and shared-host caching include the new data
and modules. Edit artifacts, live console artifacts and the Salesforce UIBundle
include the offline data. Authored modules carry Apache headers; generated data
has a narrow license-check exception and provenance notice. Natural Earth is
public domain. Legacy `geo.js`/`build-geo.mjs` and their notices remain for existing
compatibility consumers. Do not hand-edit the generated file or remove the old
asset merely because the Operations page now loads `world.js`.

## Verification and reproduction

| Coverage | Test owner |
| --- | --- |
| Resolver aliases, country-only/unknown/blank cases, detailed-country data, collisions, projection and generation budget | `app/test/operations-console/unit/world-map.test.mjs` |
| Country-safe panel joins, paired case fields, optional schema, inventory | `app/test/operations-console/integration/world-countries.test.mjs` |
| Outside-route validation, scope, schema, classification and caps | `app/test/operations-console/integration/outside-us.test.mjs` |
| Shared US fallback rules | `app/test/shared/unit/map-address.test.mjs` |
| Layers, flows, product selection, focus, zoom/reset, full screen, international presets and unplaced keyboard entry | `app/test/operations-console/ui/operation-console/map-view.test.mjs` |
| Screenshot-based Canada/Mexico/Europe/Oceania placements without network coordinates; country collisions; Oaxaca tooltip; preset/reset totals | `app/test/operations-console/ui/operation-console/world-map-regressions.test.mjs` |
| Async drawer errors/empty/caps/stale reads, international order addresses, themes/accessibility | `app/test/operations-console/ui/side-panel/world-drawer.test.mjs` |

The screenshot-based suite substitutes controlled demo payloads before the page
loads. It runs the real view and events, makes no live Salesforce calls, and does
not depend on staging counts remaining fixed. Its synthetic 700-group distribution
reproduces Oaxaca's 21 groups / 3%, 21 fulfillment orders and 1 customer / $1,234.
Other synthetic regional totals are fixture values, not a transcription of the
entire staging dataset. Existing suites cover location clustering and drawers;
the new suite specifically covers international destinations without location nodes.

Start the demo from the repository root with `node app/server.mjs`; open
`http://localhost:5178/?demo=1`. For local org reads use the repository's configured
Salesforce alias/auth workflow; demo mode does not validate a live org.

Install the exact Playwright version in `app/tools/playwright-core.version` outside
the repository, install its Chromium, and set `PLAYWRIGHT` to its `index.mjs`.
Set `PLAYWRIGHT_BROWSERS_PATH` as well if browsers were installed in a custom path.
Run browser-required tests so a missing browser cannot silently count as coverage:

```sh
export PLAYWRIGHT=/path/to/node_modules/playwright-core/index.mjs
export PLAYWRIGHT_BROWSERS_PATH=/path/to/installed-browsers
REQUIRE_UI=1 HEADLESS=1 RECORD=0 node --test \
  app/test/operations-console/ui/operation-console/world-map-regressions.test.mjs \
  app/test/operations-console/ui/operation-console/map-view.test.mjs \
  app/test/operations-console/ui/side-panel/world-drawer.test.mjs
REQUIRE_UI=1 HEADLESS=1 RECORD=0 node --test --test-concurrency=4 "app/test/**/*.test.mjs"
npx eslint@10 .
node app/tools/build-artifact.mjs
node app/tools/build-live-artifact.mjs --console
node app/tools/build-ui-bundle.mjs
```

The full browser-required implementation run on November 13 passed **2,200 tests,
zero failures and zero skips**; lint and all three builds passed. That is historical
validation of the implementation before the additional November 17 regressions.
Current revision results are recorded in the PR. Immutable refactor baselines
remain unchanged; exact intentional feature deltas are documented in
`app/test/architecture/feature-compatibility-patches.json` with their work item
and regression-test references.

## Public distribution and operational limits

The generated geography, resolver/projection modules, country-safe reads, map UI,
drawers, automated tests and this technical specification are included in public
releases. The console-only export patch preserves the new world-map asset mappings
and country-aware compatibility checks while removing Service-only code. Its
contexts were refreshed after the implementation so export remains reproducible.

User-provided staging screenshots and deployment identifiers are internal PR
evidence and are excluded by `.gitattributes`. Public verification uses controlled
demo fixtures and requires no internal org, credentials or network service. The
public release scan checks for internal URLs, credentials, broken documentation
links and Service-only files. This specification links only to repository files.

Known limits:

- Region detail is limited to the ten named countries. Unknown foreign regions
  fall back to their country, and cities may use approximate centers.
- Aggregate/query caps can make displayed totals partial. Unplaced drilldown's
  bounded scan can miss older matches; it is not an exhaustive reconciliation.
- Missing location coordinates prevent location nodes and routed lines without
  preventing destination bubbles or fulfillment totals.
- Customer counts and money retain existing metric/currency semantics. This
  feature does not implement currency conversion or a global distinct-customer count.
- Unknown country text has no drilldown; geography depends on bundled dataset
  aliases. A new alias or boundary dataset requires regeneration and verification.
- Live counts depend on date range, filters, permissions and org data; deterministic
  browser fixtures verify behavior without depending on mutable staging records.
