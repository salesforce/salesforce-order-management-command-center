# Specification: Operations Console, OM Service Center and shared modules

- **Decision:** the application and plugin repositories remain separate.
- **Priority:** organize this application repository first.
- **Status:** accepted implementation target; work is in draft PR #127. **Date:** 2026-11-05.

Organize code, docs, tests and tools by owner. Preserve current behavior, appearance, URLs,
authentication, permissions and development commands. Prepare clear application boundaries for
later independent packaging; implement no new public-release workflow in this phase.

Quick links: [code layout](#2-final-code-structure), [test layout](#6-test-organization),
[extra tests](#7-existing-protection-and-additional-suites), [migration gates](#8-ci-gates-and-safe-migration).

Original proposal reviewed at `ed378969deb691bbfcad3643bb8de9115fb0e5ec`; implementation now integrates main at `9ce36e5bd630e35653a51181371923ce329301d2`, including its Store/Sales channel filters and license headers.
The refreshed baseline contains 181 test files and 1,809 executed test cases, all passing with no skips.
The ownership and case inventories record that commit; the implementation must retain every case.
The original proposal used 178 files and 1,790 cases before those main changes.

## 1. Scope and unchanged behavior

| In this phase | Deferred |
|---|---|
| Separate app-owned code from shared modules; make app composition explicit. | Merging repositories, public export automation and publishing releases. |
| Mirror ownership in docs, tests and tools; retain compatibility entry points. | Framework/package-manager migration, TypeScript conversion and new UI architecture. |
| Adapt existing server, hosted and Salesforce builds to the new paths. | Feature changes, redesign, login/logout changes and branding/license remediation. |
| Establish regression baselines and enforce dependency boundaries. | Removing old integration paths before consumers migrate. |

**Operations Console** includes all its current views, including the read-only Service Console tab.
**OM Service Center** owns the OM Service Console app, moving from `app/public/service/` to `app/public/service-center/`, including its write operations.
Nothing is removed here. Which read-only views/skills reach a future public release remains a
later scope decision; OM Service Center publication is not authorized.

The apps remain plain browser ES modules with no mandatory build or npm runtime dependencies.
Keep the existing named Salesforce components and deployment project paths.

## 2. Final code structure

Use the existing `app/`, `app/public/` and `app/test/` roots to limit disruption.
Browser-safe code stays under `public`; Node-only code has a separate tree.

```text
app/
  server.mjs                         # Existing combined launcher; delegates to app profiles
  share.mjs                          # Existing demo-only launcher
  sf-conn.mjs                        # Compatibility facade
  public/
    operations-console/
      index.html
      console-*.js                   # Views, state, helpers and demo data
      data/                          # Command profile, dashboard and map read areas
      transport/                     # Browser/platform composition for this app
    service-center/
      index.html
      app.js, ui.js, ...              # Existing Service screens and panels
      data/                          # Service profile and Service-specific reads/facts
      actions/                       # om-actions*.js, policies and submit enforcement
      transport/                     # Service action adapters and app composition
      designs/                       # Existing sample-only Service prototypes
    shared/
      data/                          # Read runtime, query engine and shared domain reads
      transport/                     # Mode, auth, read transport, GraphQL, HTTP, meter
      ui/                            # Tokens and genuinely shared UI primitives
      agent/                         # Agent client, panel and read-action guard
      assets/                        # Shared artwork/assets
      design/                        # Design-token reference page
    composition/                     # Explicitly allowed combined compatibility compositions
    source-layout.js                 # Source/deployment mapping; never served as an app asset
    om-core.js                       # Temporary compatibility facade at existing path
    om-reads.js                      # Compatibility exports for current consumers
  node/
    operations-console/server.mjs        # Dedicated read-only app host
    service-center/server.mjs        # Dedicated Service app host
    shared/                         # HTTP infrastructure, CLI connection, auth/agent sessions
  tools/
    operations-console/                 # Artifact, Cowork and map tools
    service-center/                 # Localization and Service-specific diagnostics
    shared/                        # Bundle infrastructure, coverage and regression tools
    internal/                      # Internal deployment/Headless 360 tools
    build-ui-bundle.mjs, ...        # Required legacy command facades
    a11y-audit.js                   # Single classic-script implementation; paste/eval path retained
  test/                            # Detailed layout in section 6
docs/
  README.md
  operations-console/
  service-center/
  shared/
  adr/                             # Historical decision records remain stable
  operations-console-service-center-release-proposal.md
org/
  console-app/                     # Existing Salesforce projects retain their paths
  service-app/
  service-api/
  policies/
  agent/
  oms-app/
```

File names inside each owner can initially stay unchanged. Separate responsibilities before
moving mixed files; avoid combining logic changes with mechanical moves.

### Dependency direction

```mermaid
flowchart TB
    Host["Existing combined launcher"] --> CC["Operations Console composition"]
    Host --> SC["OM Service Center composition"]
    CC --> Shared["Shared browser-safe code<br/>reads, auth, UI and agent"]
    SC --> Shared
    SC --> Actions["Service actions and policies"]
    Host --> Node["Shared Node-only infrastructure"]
    CC --> Node
    SC --> Node
```

The app composition nodes include their Node/browser entry points; browser modules never import
the Node branch.

**Rules:** apps may import their own code and shared code. Shared code imports neither app.
Operations Console cannot reach Service actions directly or indirectly. Production code cannot
depend on tests, internal deployment tools or legacy aggregate facades.
A combined launcher and explicitly listed compatibility facades may compose both apps.

## 3. Assign current modules by responsibility

| Baseline source | Canonical destination / required split |
|---|---|
| `console-*.js`, `geo.js`, `cities.js` | Operations Console; preserve all current views and demo behavior. Promote helpers only when both apps actually use them. |
| `service/*`, `om-actions*.js` | OM Service Center UI/actions, including form-fill directives, previews, confirmation and payment handling. |
| `om-core.js` | Shared read runtime plus two explicit app compositions. Preserve old exports through its compatibility facade. |
| `om-core-dashboard.js` | Operations Console data. |
| `om-core-console.js` | Command KPIs/map reads stay app-owned; extract order/history/inventory helpers used by both into shared domain modules. |
| `om-core-service.js` | Shared customer/conversation reads used by both apps; its read-only Command view remains app-owned. |
| `om-core-cs.js`, `om-core-find.js`, `om-core-commerce.js` | Service-owned reads; extract individual proven common reads, not entire files by convenience. |
| `om-core-records.js` | Shared read primitives; Service-only record catalogs/fields stay with Service. |
| `om-core-facts.js` | Split shared read-only money, policy-book and relation helpers from Service validation/payment facts. Command currently needs some of these reads. |
| `om-reads.js`, `om-rules.js`, `om-bundles.js` | Separate query runtime/constants and common display/domain rules from app-specific query catalogs and Service enforcement. Compatibility exports preserve existing names. |
| `om-browser.js`, `om-platform.js`, `om-http.js` | Shared auth/read infrastructure plus app-specific composition. Service write adapters stay Service-owned. |
| `om-mode.js`, `om-graphql.js`, `om-meter.js` | Shared transport infrastructure. |
| `om-agent.js`, `agent-panel.js`, artwork, tokens | Shared agent/UI/assets; Service navigation/form handlers remain in Service. |
| `server.mjs`, `sf-conn.mjs` | Shared Node infrastructure with explicit app handlers; preserve current launch/import facades. |

Determine ownership from imports, route consumers and the existing test inventory, not prefixes
such as `service` or `cs`. A read used by both belongs in shared data even if it supports a Service workflow.

### Composition contract

Keep the existing closure/kit pattern from ADR 0002. The shared runtime receives explicit
providers and query definitions; it must not import an all-app catalog automatically.

- Command composition selects its own providers plus required shared reads.
- Service composition selects its reads, validation facts and action adapter.
- Register shared routes once in the combined host. Reject duplicate routes, exports and missing
  provider dependencies; preserve existing route precedence.
- Preserve lazy cross-provider calls, cache ownership and reset behavior. For example,
  `serviceReads` calls `moneyFacts`, console/Commerce reads call `featureOff`, and the current
  `reset()` calls `resetPolicies()`. A Command-only composition must not require Service initialization.
- The combined host retains its connection/session lifecycle; standalone hosts have explicit
  lifecycles. Switching orgs or logging out clears all affected caches without leaking state.
- Keep `createCore({ request, instanceUrl, apiVersion })`, its exports and CLI JSON contracts
  compatible until the separate plugin consumer migrates.

## 4. URLs, builds, metadata and the plugin contract

Physical paths change; navigation contracts do not.

| Contract | Required outcome |
|---|---|
| Launchers | `node app/server.mjs`, `node app/share.mjs`, env variables, ports and CLI alias behavior continue working. |
| Navigation | `/`, `/index.html`, `/service/`, demo mode, deep links, embedded order pages, design pages and existing redirects behave as before. |
| API | Preserve methods, status codes, response shapes, headers, errors and read-only guarantees. Combined host keeps existing routes; dedicated Command host exposes no Service actions. |
| Browser auth | Preserve callback locations, return paths, storage keys and refresh/logout behavior across local, hosted and in-org modes. |
| Assets | Resolve nested imports/assets under root and hosted subpaths. Preserve needed legacy URLs via explicit aliases/redirects/facades without duplicate implementations. |
| Static serving | Serve only declared browser assets; deny traversal and access to Node, test, internal and credential paths. |
| Builds | Existing UIBundle/artifact commands remain facades over scoped builders; preserve CSP, cache versioning and single module identity. Reject flattened filename collisions. |
| Coverage/CI | Discover nested files, preserve source mapping and move internal export exclusions with their files. Missing coverage or silently excluded tests must fail checks. |

The local host serves scoped sources directly. Hosted/Salesforce publishers assemble a generated
deployment layout with the same URL/asset mapping; avoid HTML redirects that alter OAuth callbacks.
This is deployment packaging, not a new compilation requirement. Keep generated copies out of source control.
For a public static host, `node app/tools/shared/static-site.mjs <empty output directory>` assembles
the upload directory using the deployment's own configuration; see the root README's hosting instructions.

Retain Salesforce project paths and component identities in this phase. Ownership is:
`console-app` = Command deployment plus currently shared read/agent bridges;
`service-app`, `service-api`, `policies` = Service;
`agent` = shared agent metadata; `oms-app` = integration/record-page configuration.
Record actual prerequisites and permission sets; a read-only policy view must not gain Service write grants.
Split source/deployment projects later only if independently validated.

**Latest Agentforce baseline:** main adds `SomAgentQuery`, `SomAgentDescribe` and
`agent-query.test.mjs`. Preserve the object/field allowlists, user-mode reads, schemas and
no-DML protections. Folder moves must not broaden those capabilities.

**Plugin gate:** the separate repo's sync copies specific paths, including `app/public` and selected
root/tools files. Moving Node/tool dependencies outside that copy set can break it even when
old entry-file names remain. Before merging such a move, prove a complete legacy source view or
coordinate the minimum consumer copy-map/contract update in the plugin repo.
Do not remove facades or replace copies with a new package contract until that consumer is validated.
Public CI must not fetch private plugin code; use a trusted internal compatibility job for the actual pinned consumer.

## 5. Documentation and tooling ownership

| Area | Move / organize |
|---|---|
| `docs/operations-console/` | Customization walkthrough, interface/recipe docs, map/dashboard/limits guidance and live artifacts. |
| `docs/service-center/` | Service screens/actions, large-order behavior and Service-specific Commerce/duplicate-rule troubleshooting. |
| `docs/shared/` | Tokens, auth/modes, transports, Apex limits, common data and agent guidance. Split mixed troubleshooting by responsibility. |
| Root guidance | Keep README, ARCHITECTURE, CONTRIBUTING, AGENTS and CLAUDE as stable entry points linking to scoped docs. |
| Old doc paths | Use short pointers where consumers need them; keep one canonical explanation. Leave historical ADRs intact and add a decision record when implementation is approved. |
| Scoped tools | Command: artifacts/Cowork/maps. Service: i18n/image diagnostics. Shared: browser/coverage/build/golden infrastructure. Internal: deployment and Headless 360. |
| Mixed diagnostics | Separate shared harnesses from app scenarios; `agent-check.mjs` and `golden.mjs` currently span both apps. Preserve their old commands as needed. |

Update command examples, source links, test imports, AI instructions and builder paths in the
same move. Add scoped guidance stating ownership and allowed imports; keep future public-release
policy separate from customer customization instructions.

## 6. Test organization

Keep all suites under `app/test/`, so the existing recursive command still reaches them:

```bash
node --test "app/test/**/*.test.mjs"
```

```text
app/test/
  operations-console/
    unit/
    integration/
    ui/
      operation-console/
      dashboard/
      service-console/               # The read-only Command view
      limits/
      side-panel/
    fixtures/
  service-center/
    unit/                            # Panels, rules, action gates and calculations
    integration/                     # Service data/action composition
    ui/                              # Customer/order/action workflows
    fixtures/
  shared/
    unit/                            # Runtime, auth, transport, tokens, agent, domain reads
    integration/
    fixtures/
  architecture/                      # Ownership, imports, module assembly and discovery
  integration/
    contracts/                       # Before/after APIs, launchers, auth and legacy exports
    distribution/                    # Existing UIBundle/artifact/archive/plugin contracts
  support/                           # fake-org, fake-dom, browser fixtures, recorders
```

Tests follow the behavior's owner. Cross-app contracts/builds belong in `integration`;
shared fake transports/DOM/browser helpers belong in `support`.
Move mixed tests by their assertions, not just filenames. Splitting a test file must retain every case.

Maintain an explicit old-path → new-path ownership inventory, with every current test accounted for.
Compare full case identities through reporter output, not file/count totals alone.
Existing names/assertions remain unless a reviewed difference is part of the structural change.

Teach CI classification to recognize scoped `ui/` suites before moving them.
The current classifier detects imports of `browser-kit.mjs`; changing helper locations must not
turn browser suites into a skipped or misclassified job. Unknown suites fail classification.
Preserve one canonical browser harness with fixed time, seed, locale and viewport.

```mermaid
flowchart TB
    Runner["Existing recursive test command"]
    Runner --> CC["Operations Console<br/>unit, integration, UI"]
    Runner --> SC["OM Service Center<br/>unit, integration, UI"]
    Runner --> Shared["Shared modules<br/>unit and integration"]
    Runner --> Architecture["Architecture guards"]
    Runner --> Contracts["Cross-app contracts<br/>and distributions"]
```

## 7. Existing protection and additional suites

Existing tests cover query inputs/fallbacks, Service actions and fresh previews, modes/auth,
themes/accessibility, bundles, Apex/source consistency and app-specific browser journeys.
Source guards currently assume flat `app/public` paths; update their traversal before moving files.

Existing `golden.mjs` compares base/current DOM, focus, computed styles and layout and can
measure boot cost. It is dev-only today, not an automatic pixel-regression gate.
Existing Service browser coverage is much narrower than its unit/panel-render coverage.

The following are acceptance requirements, not a statement that every gate is complete.
Implementation evidence and any pending validation belong in PR #127.

| ID / suggested suite | Required new cases and acceptance |
|---|---|
| G01 `architecture/test-inventory` | Every old test maps to its new owner; reporter cases remain present; nested UI suites execute and missing browser setup fails. No unexplained skips or weaker assertions. |
| G02 `architecture/import-boundaries` | Check direct/transitive static and dynamic imports, re-exports and declared asset dependencies. Reject cross-app imports, shared→app/compat imports and Node code in browsers. Demonstrate each guard rejects a violating fixture. |
| G03 `architecture/composition` | Each app initializes alone with no missing kit helpers; shared routes register once; duplicate routes/exports and undeclared dependencies fail. Reset works without Service-only hooks; shared modules initialize once per intended lifetime. |
| G04 `contracts/read-parity` | Run old/new code on identical fixed fixtures and recording transports for every route family and meaningful parameter/error variant. Compare JSON/status/headers and outbound queries/call order. Normalize only declared nondeterministic fields. |
| G05 `contracts/service-action-parity` | Compare preview/submit calls, payloads and amounts through fake transports across the action catalog. Preserve policy/bundle checks, stale-preview refusal, confirmation, timeout and duplicate-submit behavior. |
| G06 `contracts/auth-and-cache` | Exercise both apps in CLI/OAuth/platform modes: callbacks, deep links, refresh, logout and org switches. Prove no stale cache/data crosses orgs and no extra CLI default-org changes, pollers or query calls appear. |
| G07 `contracts/http-and-assets` | Legacy/new modules, CSS/images, redirects, MIME and cache headers resolve under root and hosted prefixes. No missing/double-loaded modules. Preserve Host/origin/CSRF checks and reject traversal/private paths. The share host stays demo-only with no Salesforce connection. |
| G08 `integration/ui-parity` | Extend golden scenarios across both apps and three themes, wide/narrow views, empty/error/loading states, drawers and keyboard focus. Add stable screenshot comparisons; review differences rather than automatically blessing new baselines. |
| G09 `service-center/ui/action-workflows` | Navigate customer→order→Edit/Cancel/Return/Exchange/payment previews with real app wiring and fake Salesforce. Check fresh-preview/confirm/submit state, totals and keyboard flow; assert expected requests and no unintended writes. |
| G10 `distribution/build-profiles` | Build each existing UIBundle/artifact in a clean temp tree with the other app absent. Resolve all transitive assets, preserve CSP/versioning and reject filename collisions; builders leave source unchanged. |
| G11 `contracts/plugin-compatibility` | Preserve legacy exports/CLI JSON and run the supported pinned plugin against a complete reorganized source view in trusted CI. A facade whose dependencies are missing from sync must fail. |
| G12 `integration/metadata-and-agent` | Preserve JS/Apex parity and latest agent-query schemas/allowlists/user-mode/no-DML checks after path moves. Validate changed metadata in a test org; keep Command permissions free of Service writes. |
| G13 `architecture/docs-and-tool-paths` | Resolve root/scoped guides, examples, source links and tool entry points; preserve internal export exclusions and verify the declared archive inventory. No internal setup leaks through obsolete paths. |
| G14 `integration/coverage-and-cost` | Map moved source files into Node/browser LCOV; flag missing modules or unexplained coverage loss. Compare API calls, batch/cache behavior and repeated paired boot measurements against baseline budgets. |

Existing unit/browser suites remain the primary behavioral checks; these suites close gaps created
by extraction. New expectations must come from approved fixtures/baselines and real consumer
contracts, not merely from the same ownership manifest the implementation uses.

## 8. CI gates and safe migration

| Change | Required checks |
|---|---|
| Documentation-only | Links/anchors, examples/formatting and changed diagrams. No application suite. |
| Any structural code move during migration | Both apps' existing suites, shared suites and new architecture/contract gates. Require browser execution. |
| Shared runtime/auth/UI/data or build tooling | Both consumers and both build profiles, including cache/query-cost checks. |
| Salesforce metadata | Source consistency plus check-only deployment/Apex tests and authenticated smoke checks in a dedicated test org. |
| Plugin-facing paths/exports | The pinned consumer compatibility gate before merge. |
| After stabilization | App-owned changes may use validated scope selection; shared/cross-cutting changes always test both. |

Retain the existing supported Node and pinned browser matrix; path reorganization must not narrow it.

Use demo/fake transports for automated browser/action checks. Real Salesforce validation uses
controlled test data in a dedicated org. A pending integration gate is reported as pending, not passed.
No test suite can guarantee zero regression; no unexplained behavior or visual difference is accepted.

```mermaid
flowchart LR
    Base["Freeze baseline<br/>inventory and contracts"] --> Move["One bounded extraction"]
    Move --> Checks["Both apps + boundaries<br/>parity + UI + builds"]
    Checks -->|Pass| Review["Validated commit in draft PR #127"]
    Checks -->|Fail| Fix["Stop and correct"]
    Fix --> Checks
    Review --> Next["Next extraction"]
```

| Stage | Checkpoint condition |
|---|---|
| 0. Baseline | Rebase implementation onto current main; record file/test/route/export inventories, provider dependencies, fixtures, visual baselines and measured budgets. |
| 1. Prepare guards | Discovery, nested-path traversal and new boundary/parity checks run on the current layout before enforcing the target one. |
| 2. Extract shared leaves | Move tokens, pure helpers, query/HTTP primitives and agent infrastructure one concern at a time. Preserve facade exports and both apps' results. |
| 3. Split composition | Extract mixed read/fact/catalog and transport modules; introduce explicit profiles while preserving shared session/cache semantics and Service safeguards. |
| 4. Move app code | Relocate UI/data/actions and Node handlers, maintain URL/launcher aliases and prove plugin completeness before changing its copy inputs. |
| 5. Move docs/tests/tools | Apply the ownership inventory, update scoped guidance/coverage/build paths and retain the recursive test command and complete test set. |
| 6. Complete | Both apps work independently and together in supported modes; current builds and plugin contracts pass; only then retire unneeded compatibility paths through an agreed migration. |

## 9. Done criteria and later work

- Every source, test, fixture, doc, tool and asset has an owner; common code has one implementation.
- No forbidden dependency path; each app starts independently and the combined host stays compatible.
- All baseline cases survive with existing behavior, appearance, auth, permissions and API contracts.
- Source/build/discovery/coverage/plugin gates pass with no unexplained skips or differences.
- New contributors and AI tools can find app-owned, shared and cross-app work from scoped docs.
- Salesforce component identities and required legacy paths remain valid.
- Document the consumer versions, remaining facades and their removal conditions.

Next phase: versioned app source packages and a pinned app/plugin pair assembled into the public
Operations Console repo. Repository separation is settled; public exporters and release PR automation
are separate implementation work. Preserve the public-content and asset/license review before publishing.

The earlier proposal PR #122 changes documentation only. Implementation and its validation stay together in PR #127; no intermediate merge is required.
Exclude internal engineering guidance from future public manifests unless explicitly approved.

## References

- [Current architecture](../ARCHITECTURE.md)
- [Read-model composition decision](adr/0002-read-model-areas.md)
- [Leaf-module decision](adr/0003-pure-rule-modules.md)
- [Existing console interfaces](console-interfaces.md)
- [Design tokens](design-tokens.md)
- [Current implementation baseline](../app/test/architecture/implementation-baseline.json) (source commit `9ce36e5`)
