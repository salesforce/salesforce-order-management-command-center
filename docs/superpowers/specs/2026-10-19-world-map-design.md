# Plan: World fulfillment network map

The implemented technical specification and current staging evidence are in
[World network map implementation](../../operations-console/world-network-map-implementation.md).
The plan and dated progress below preserve the design history.

Status: revised November 12, 2026 against `origin/main` at `fde99de` on
`feature/world-map`. Implementation has started on
`t/cc-fast-and-furious/w-24893092/world-network-map` for GUS W-24893092.
It supersedes the October 19 design preserved in stash commit
`8d1ca34ff318c87e25cc2d3cbeb711d05de584ed`.

## Outcome and retained decisions

Replace the US-only fulfillment network with one world map using Equal Earth.
Open fitted to the available network and demand, with World, Americas, Europe and
APAC presets. Alaska and Hawaii appear at their geographic positions.

Use region bubbles for US, CA, MX, BR, GB, DE, FR, AU, IN and JP. Other countries
use country bubbles. Keep the existing layers, product overlay, location focus,
tooltips, full screen and keyboard controls. Keep the console read-only and the
map available offline in demo and bundled distributions. No runtime geocoding,
external tile service or new production dependency is required.

## Current ownership

All paths below are relative to the repository root. Edit canonical source files;
root compatibility entries are not implementation owners.

| Responsibility | Current owner |
| --- | --- |
| Projection, geography helpers and layer definitions | `app/public/operations-console/console-geo.js` |
| Derived geography, layers, product overlay, zoom and map interaction | `app/public/operations-console/console-map-view.js` |
| Page markup, module wiring and agent facts | `app/public/operations-console/index.html` |
| Shared drawer infrastructure | `app/public/operations-console/console-drawers.js` |
| Shared view state and sample payloads | `app/public/operations-console/console-state.js`, `console-demo.js` |
| Map panel queries and Operations routes | `app/public/operations-console/data/console-reads.js` |
| Inventory fallback queries shared by both apps | `app/public/shared/data/order-reads.js` |
| Read contracts and runtime helpers | `app/public/shared/data/om-reads.js`, `read-runtime.js` |
| Asset names and compatibility mapping | `app/public/source-layout.js` |
| Local HTTP serving and caching | `app/node/shared/host.mjs` |
| Geography generation | `app/tools/operations-console/build-geo.mjs` (existing), new sibling `build-world.mjs` |

Preserve the non-map `ringArc` consumers of `console-geo.js`, including Limits.
Follow current provider composition and import-direction rules; do not move
queries into the page or import Service actions.

## 1. Port the missing unplaced-order prerequisite

The stash also contains an earlier outside-US route, drawer wiring, demo data and
tests. Those changes are not on main. Extract them as reference and port their
behavior to current owners; do not apply the old monolithic patch wholesale.
Preserve the original stash until the implementation is separately reviewed.

Implement the read-only `/api/console/outside` route in `console-reads.js`, with a
drawer using the current drawer lifecycle, loading/error/empty states, focus trap
and focus restoration. Keep the route name for continuity, but label it
"Unplaced orders" in the world-map UI.

For the first release, support `blank` and `unknown` buckets. Validate range and
bucket inputs, use describes for optional fields and relationship leaves, retain
current scope filters, limit results and return a JSON-visible `capped` flag.
Define bucket predicates from the resolver rules below; the drawer and map must
describe the same delivery groups. Do not silently truncate candidate rows and
then claim the filtered list is complete. If normalization requires filtering
after reads, retain pagination/cap information and say the list is partial.

Do not add customer names, street addresses, email or phone to this route. Reuse
the existing order identifiers, status, total and city/state/country fields needed
for the drawer. Counts refer to delivery groups; avoid implying they are distinct
orders when several delivery groups belong to one order.

Unrecognized country text remains visible as a safely escaped diagnostic chip
without drilldown in this release. International places that resolve are no
longer outside/unplaced. Port route, injection/validation, missing-schema, scope,
cap, drawer and demo tests before changing the map.

## 2. Generated world geography and place resolution

Add `app/tools/operations-console/build-world.mjs` to generate
`app/public/operations-console/world.js` from local Natural Earth inputs. Record
input release, filenames, checksums, source locations and generation command so
the output is reproducible. The generator itself fetches nothing. Confirm actual
input property names and handle missing codes and duplicate aliases explicitly.

Use land and country boundaries, country metadata and admin-1 properties for the
ten detailed countries. Emit projected paths, dimensions and Equal Earth constants
plus country/region coordinates and aliases. Start with a canvas around 1600 by
780, round path coordinates and simplify conservatively. Fail above 450 KB or on
`<!--`; record provenance in the generated header and attribution documents.

Add a testable ES module, `operations-console/console-places.js`, exposing
`placeOf(stateText, countryText)`, place lookup data and projection helpers.
Keep map-specific resolution out of shared read providers. If the unplaced route
needs shared normalization, extract only the small pure rules/table it needs into
an appropriately owned shared module; never import browser globals into a provider.

Resolution contract:

- Match trimmed country ISO2, ISO3, names and explicit aliases without case.
- Resolve region codes, full ISO subdivision codes, postal abbreviations, names
  and explicit aliases within the resolved country only. Use country-qualified
  keys such as `US-TX`, `MX-ROO`, or country key `NL`.
- Blank country plus a recognized US state retains the existing US fallback.
  Do not infer another country from a bare ambiguous region code.
- Recognized country with no region resolves to that country, including US.
- Explicit US with an unrecognized nonblank state is `unknown`, retaining the
  original data-quality decision. A blank country with an unrecognized nonblank
  state is also `unknown`. A different recognized country with an unrecognized
  region falls back to its country bubble.
- Both fields blank resolves to `blank`. Normalize the legacy `(blank)` sentinel
  before resolution. An unrecognized nonblank country retains its raw text as an
  unplaced reason; a recognizable US state must not override it.
- Preserve raw fields for diagnostics. Never guess across countries or interpolate
  raw country text into SOQL. Resolve alias collisions deterministically or mark
  them unresolved; do not silently take whichever input record came last.

Retain `cities.js` for precise US city coordinates. Lookups include the country
and region key so international city/state names cannot hit the US city table.
International customer cities initially pool at their resolved region or country
center, marked as approximate. Location coordinates remain authoritative.

## 3. Country-safe query and response contracts

Introduce additive `country` fields while preserving existing response keys used
by other consumers. Describe optional country leaves before adding select/group
paths. When absent, retain today's valid query and document the resolver's US
fallback. Do not fail an entire GraphQL batch for an unavailable leaf.

| Panel | Required changes |
| --- | --- |
| Demand | Add `DeliverToCountry` to selection, grouping and rows; raise group limit from 60 to 500; mark truncation at the configured limit. |
| Flows | Add `FulfilledToCountry`; retain destination country when state is blank; preserve country through location/destination aggregation. |
| Exceptions | Add `OrderSummary.BillingCountry` beside billing state and retain both in the response. Label its billing basis accurately. |
| Customers | Add billing country to all state/city/top-customer queries, grouping keys, joins and output rows. |
| Cases | Describe paired state/country paths. Choose one relationship supplying a usable destination, retaining its matching country; allow country-only placement. Aggregate by the pair before producing case statistics. |
| Inventory fallback | Update `shared/data/order-reads.js` for FO and delivery-group country selection, grouping, in-memory `ship` keys and output rows; keep existing source precedence. |
| Network | Retain coordinate placement; add schema-guarded address country metadata where needed for city/region fallback. |

The country must survive every intermediate dictionary and join, not just the
query and final response. Use tuple serialization or nested maps rather than
ambiguous delimiter concatenation. Test identical state/city text in two countries.
Country-only destinations must not be dropped by existing `r.s` truthiness checks.

Preserve scope predicates on every new or changed read. Do not sum already
distinct customer counts into a country-wide "distinct customers" total: preserve
the documented regional metric or query the required distinct level explicitly.
Keep caps observable through `safe()` and JSON. Update the current generic
2,000-row warning if a panel has a different configured group limit.

Inventory is shared by both applications: add shared contract coverage for the
new country metadata and confirm Service consumers remain compatible. Audit the
declarative inventory/read contracts in `shared/data/om-reads.js` and their
distribution synchronization requirements; do not assume the old plan's blanket
"no shared read change" exception still applies.

## 4. Map rendering and interaction

Replace the US outline and inset frames with world land and faint country borders.
Use place keys consistently in derived layer totals, customer/case metadata,
flows, location focus, product overlays, legend rows, tooltips and agent facts.
Update "state" labels to "region" or "place" as appropriate, preserving the
actual billing versus ship-to basis of each metric. Agent context receives only
the existing approved fields plus appropriate geographic labels.

Compute the initial view from finite valid location coordinates and placed demand,
with padding and a minimum geographic extent. Empty data defaults to World; a
single point must not cause excessive zoom. Reset/`0` returns to the fitted view.
World and regional presets select explicit bounds and remain keyboard accessible.
Define whether fit is recalculated on range/filter refresh: recalculate until the
user pans/zooms, then preserve their view; explicit reset fits the current data.

Keep maximum zoom 32 initially and test its usefulness with the generated canvas.
Convert the intended 18 CSS-pixel clustering radius using the actual SVG screen
transform, including responsive layout and full screen, rather than zoom alone.
Recompute clusters after zoom settles and preserve location focus by stable
location identity when cluster membership changes. Labels choose sides from the
current viewport. Totals remain constant across clustering and zoom changes.

Handle the projection's date-line seam explicitly: flows must not draw misleading
arcs across the whole map and fit must not choose an unusable extent for nearby
points on opposite sides of the seam. Use conservative world fit where necessary.
Invalid coordinates are excluded visibly rather than rendered as NaN paths.

Reuse design tokens, existing focus preservation and drawer layering. Give every
new control an accessible name and selection state. Preserve keyboard zoom,
location selection, full screen, tooltip access, reduced motion and high contrast.

## 5. Asset, build and license integration

- Register world data and new modules in `app/public/source-layout.js`, including
  stable deployment names and required compatibility behavior. Inspect existing
  flat `geo.js` consumers before removing its mapping or compatibility file.
- Update page scripts/imports and the shared host's declared-asset and cache paths
  for combined and standalone Operations hosts. Service isolation must remain.
- Update canonical generation tooling and any root command wrappers following the
  existing tooling ownership pattern. Retire `build-geo.mjs` and `geo.js` only
  after all consumers and compatibility contracts are handled.
- Verify edit artifact, live artifact, UIBundle and console-only distributions;
  do not assume new script tags alone cover manifest-driven builds.
- Add Apache headers to authored code. Give generated data its source notice and
  narrowly update `app/tools/shared/license-headers.mjs`'s generated-file exception.
  Update `NOTICE`, README attribution, regeneration instructions and existing
  contributor-guidance/license tests. Preserve notices for any retained datasets.

## 6. Implementation sequence and acceptance gates

1. Port the unplaced route/drawer prerequisite and its regression coverage using
   current modules, keeping the existing US map functional.
2. Implement deterministic world generation, resolver/projection and unit tests.
3. Carry country through all panel and shared inventory contracts and tests.
4. Switch map derivation/rendering, fitted views, presets and interaction; add
   international demo data and browser coverage together.
5. Complete asset/distribution/license integration and documentation, then run
   the full verification below. Remove obsolete geography only at this point.

Demo fixtures include US, MX, CA, DE, GB, BR, AU, IN and JP regions, country-only
NL/CL, blank/unknown addresses, an unrecognized country and colliding region names.
Include an explicit US-tagged Mexican region to verify it remains a data issue.

## 7. Verification

New tests follow `app/test/README.md`; preserve architecture baselines and existing
case inventory. Add behavior coverage rather than rewriting baselines to hide
intentional feature changes.

- Unit tests under `app/test/operations-console/unit/`: aliases, country-qualified
  collisions, country-only/blank/unknown cases, ten-country region completeness,
  deterministic generation/size, finite projection and seam behavior.
- Operations integration and shared contracts: schema present/missing, paired
  case-path choice, no cross-country merging in any panel/intermediate join,
  country-only flow/inventory rows, scope filters and serialized truncation flags.
  Extend `integration/contracts/graphql-translate.test.mjs` for new query shapes.
- Extend `operations-console/ui/map-view/map-view.test.mjs`: international
  layers and product overlay, accurate labels/totals, presets, fitted reset,
  responsive/full-screen clustering and stable selection. Check Enter/Space,
  Tab reach, keyboard zoom/reset, drawer focus restoration and redraw focus.
  Audit every affected layer in all three themes and reduced motion.
- Distribution contracts: canonical/legacy assets, combined/Operations/Service
  hosts, artifacts, console-only packaging, licensing and read-only boundaries.
  Keep connector-versus-REST equivalence and shared Service regressions passing.

Run these from the repository root for implementation verification:

```sh
node --test "app/test/**/*.test.mjs"
npx eslint@10 .
node app/tools/build-artifact.mjs
node app/tools/build-live-artifact.mjs --console
node app/tools/build-ui-bundle.mjs
```

Check each changed `.mjs` separately with `node --check`; check each browser `.js`
with `node --input-type=module --check < path/to/file.js`. The old command that
passed several filenames to one `node --check` did not check them all.

Configure `PLAYWRIGHT` using the exact version in `app/tools/playwright-core.version`
and the existing browser harness setup, then require browser execution:

```sh
REQUIRE_UI=1 HEADLESS=1 node --test app/test/operations-console/ui/map-view/map-view.test.mjs
```

Skipped UI tests do not constitute browser validation. Exercise `?demo=1` in
combined and standalone Operations hosting, then local and hosted transports with
read-only data. Recheck the old your-staging-org.my.salesforce.com examples against current data rather
than assuming the October counts still hold. Check-only in-org validation, when
credentials/tooling are available:

```sh
cd org/console-app
sf project deploy validate --target-org your-staging-org.my.salesforce.com --test-level RunSpecifiedTests --tests SomConsoleReadTest
```

Real deployment and pushing remain separate user-authorized actions. This plan
does not authorize production implementation, org writes or publication.

## Review decisions and remaining evidence

No user clarification is required to revise this plan. Retain the ten-country
scope, projection and unplaced diagnostic behavior from the earlier design.
Implementation must verify actual dataset aliases/size, current read-contract
distribution requirements and the best usable preset/zoom extents before calling
the feature complete. Report unavailable browser or org validation explicitly.

## Implementation progress — November 13, 2026

Implemented in draft PR #140 for W-24893092:

- Offline Equal Earth world geography, country aliases and subdivision resolution
  for all ten detailed countries, with country-level destinations elsewhere.
- Country-qualified demand, flows, billing exceptions, customer city/top joins,
  paired case geography and shared inventory aggregation. Optional country leaves
  are described before selection; existing country-absent query shapes remain valid.
- International demo demand and orders including CA, MX, DE, FR, NL, ES and IT,
  plus GB, BR, AU, IN and JP, across all map layers.
- Fitted reset/0, World/Americas/Europe/APAC presets, responsive screen-pixel
  clustering, stable location selection, and conservative date-line flow handling.
- Unplaced-order drawer with loading, empty, error and partial-result states,
  order navigation and keyboard/focus restoration. Order drawers retain country,
  including addresses with no state. No personal details are added to agent facts.
- Explicit asset mappings, shared-host caching, reproducible generation/provenance,
  license notices, and edit/live/UIBundle builds. Legacy US assets remain for
  compatibility; the page now loads world.js.

The unplaced API reads at most 2,000 candidate delivery groups and displays at most
200 matches, with a partial-result flag at either boundary. Unknown country text
is diagnostic without drilldown. Approximate customer city pools and per-destination
customer counts are labeled; they are not globally distinct customer totals.

Verification includes resolver/generator tests, country-collision and country-only
query contracts, GraphQL mapping, international map/preset/keyboard coverage, all
three themes, drawer stale-response/error/cap coverage, and full existing browser
regression checks. The final browser-required run passed all 2,200 tests with
zero failures and zero skips; lint and edit/live/UIBundle builds passed. Real-org reads and check-only Apex validation remain unverified
in this session; no org metadata or records were changed.

The original refactor hashes stay immutable. Exact feature deltas are recorded in
`app/test/architecture/feature-compatibility-patches.json` with the work item and
regression coverage, following the existing exact-delta mechanism. Read parity
still compares complete responses and request multisets for Operations panels;
independent read scheduling may change after country-leaf describes.
