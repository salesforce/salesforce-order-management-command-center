# Test ownership

Run the existing suite with `node --test "app/test/**/*.test.mjs"`.
Implementation changes still require the relevant browser and integration checks from CLAUDE.md.

New tests belong under `operations-console/`, `shared/`, `architecture/` or `integration/`. App suites use `unit/`, `integration/` and `ui/` as needed. Shared fixtures and
harnesses live in `support/`. Keep one assertion suite per behavior; source-path moves are recorded
in the baseline inventory.

CI treats tests under a `ui/` folder as browser tests even when they import a local harness.
Legacy tests importing `browser-kit.mjs` remain browser tests too. Other suites run in the unit
job; fake-browser unit tests need no Chrome. Both lists remain recursive and disjoint.

`architecture/refactor-baseline.json` records the pre-refactor test inventory, ownership and
legacy export/read names at its source commit. Keep that baseline intact. For a one-to-one move,
add an explicit old-to-new entry to `moves`, keep its owner and remove the old suite. New suites
go in an owner folder. Mixed-test splits need their own reviewed case mapping before moving.

`architecture/test-moves.json` records only the W-25129729 renames of the two Operations Console
browser folders (`ui/operation-console/` to `ui/map-view/`, `ui/service-console/` to
`ui/customer-service-view/`). It chains after `moves` (`chainMoves()` in
`tools/shared/test-moves.mjs`), and its test refuses any other source path.

`architecture/case-baseline.json` records the cases executed on main at `9ce36e5` plus explicit
work-item retirements for removed features. W-25181947 retires 44 embedded Service Console cases.
CI records actual executions with `support/case-reporter.mjs`; `tools/shared/check-case-parity.mjs`
rejects missing, failing or skipped baseline cases. New cases supplement the baseline.
Record case reports with `TZ=UTC`, as both CI jobs do: two existing names include timestamps
constructed from local calendar dates. Their UTC identities were captured from unchanged main;
the test fixtures and assertions remain unchanged.

Architecture checks enforce import direction, provider composition and unchanged implementation
bodies. Contracts compare recorded responses and requests, HTTP/assets, auth, coverage
and deployments. Browser tests execute in CI with `REQUIRE_UI=1`; a missing browser fails setup.

Visual parity uses `node app/tools/golden.mjs --base-ref <baseline> --pixels` with the console's
themes and viewports. SVG animation clocks are fixed; DOM, computed styles, focus and pixels are
compared without rewriting baselines. Intentionally excluded internal tests remain explicit in
the inventory and `.gitattributes`.

## Folder map

| Folder | Owns |
|---|---|
| `operations-console/` | Command Console (read-only). `unit/`, `integration/`, `ui/`. |
| `shared/unit/` | Code shared by the console's modules: agent panel, themes, tokens, money, bundles, currency, mode and HTTP. |
| `integration/` | Contracts, distribution, plugins and shared UI checks. |
| `architecture/` | Import direction, composition, baselines, case parity, discovery. |
| `support/` | Fixtures and harnesses (below). |

Two browser folders are easy to mix up:

- `operations-console/ui/customer-service-view/` tests the **read-only customer-service view
  inside Command Console** (conversations, customer, orders, queue, search).
- `operations-console/ui/map-view/` tests the Operations Console view, the map with its KPI row,
  status board, filters, activity stream and exception queue. Its sibling folders are
  `dashboard/`, `limits/`, `side-panel/` (shared record drawers), `agentforce/` and
  `authentication/`.

## Layers

- **Unit**: pure functions and modules, run in Node (`*.test.mjs` outside `ui/`). Arithmetic,
  policy and boundary combinations belong here, with every combination as its own case.
- **Fake-DOM**: panels and views run against `support/fake-dom.mjs` in Node, no browser. They
  check rendering and wiring from the source, not layout, focus or real events.
- **Mocked-route integration**: a real module graph with `fakeOrg()` (`support/fake-org.mjs`) or
  mocked `/api/...` routes. They check the queries, the request bodies
  and the gate's refusals, with no Salesforce.
- **Real browser** (`ui/` folders, or a suite importing `tools/browser-kit.mjs`): Playwright
  drives the page. User interactions, keyboard and focus, themes, localization, loading, empty,
  error and partial-data states are asserted here. Source-contract and fake-DOM tests are not
  substitutes for these.

### Support helpers

- `support/*.mjs` (top level) are shared: `fake-org`, `fake-dom`, `load-harness`, the source
  readers and `case-reporter`. Any suite may import them.
- `support/operations-console/` belongs to the console; a helper other suites need goes in the top level of `support/`.
- A kit used by one browser folder stays beside its suites (`dashboard/dashboard-kit.mjs`).

## Service browser fixtures

`support/service-center/session.mjs` opens the real Service page against a fresh in-memory
sample org. It uses `tools/browser-kit.mjs` for the server, browser, fixed clock, videos,
coverage and cleanup. Only loopback test servers are accepted; external requests are aborted.
Use `path: '/service/?demo=1...'` for page-owned demo data, or `/service/...` to exercise
actual fetch requests against the isolated sample API. Each session owns its own state.

```js
const session = await openServiceSession(pw, 'service-cancel', {
  path: '/service/#/c/DACC00000000001/o/DOS000000000007/cancel',
  operations: ['cancel.preview', 'cancel.submit'],
});
try {
  // Drive the actual UI with Playwright locators.
  // fixture.calls records { path, pathname, method, body } for exact payload assertions.
  const pending = session.fixture.holdNext('/api/cs/me?example=1');
  // Trigger that request, then await pending.started before releasing its answer.
  // pending.release({ status: 503, json: { error: 'Offline' } });
  // respondNext(pathOrPredicate, { status, json }) supplies a one-shot response instead.
  // waitForRequest(pathOrPredicate) observes an existing or future matching request.
  session.assertHealthy();
} finally {
  await session.close();
}
```

A held request released without an answer falls through to the sample API. Matchers are exact
path-plus-query strings or predicates over recorded calls. Fixture overrides cannot permit
writes: name each permitted `/api/cs/action` operation explicitly. Other writes fail closed.
Demo-mode sessions reject API requests entirely. The shared Command demo request guard is
unchanged. Setup failures and closing while a request is held release resources; never use a
fixed recording pause as evidence that an asynchronous operation finished. Request waiting
should be paired with the UI state being asserted, using Playwright's waits and test timeouts.
UI tests don't assert that a retry never happens later: a test ends when the fixture closes, so any
sleep, idle wait or request guard only covers a window. Pin "never sent again" in the unit layer
(`unit/unsure-submit-lifecycle.test.mjs`, `cancel-request-lifecycle.test.mjs`), and let the UI test claim only what it sees.
The existing reason-picker and Pay Now tests retain their case identities and assertions.

## Coverage by application and execution layer

SFCI retains its original `coverage/lcov.info` (unit) and `coverage/ui.lcov` (browser) reports
for Sonar. After browser conversion it also runs:

```sh
node app/tools/shared/coverage-report.mjs coverage/lcov.info coverage/ui.lcov coverage/by-app.json
```

The summary prints application and shared-code line coverage **separately for unit and
browser execution**. Its JSON includes every canonical application JavaScript file and entry
documents containing inline code, including files with no collected counters. Compatibility
facades and design prototypes are excluded. Composition modules belong to shared code.

The file denominator includes uncollected files. Line percentages explicitly describe recorded
lines only: uncollected line totals are unknown, not manufactured zeroes or assumed passes.
A missing input report fails rather than silently substituting a successful empty run. An empty
report remains visible as no collected files. Browser collection requires `UI_COVERAGE_DIR`;
sessions using the shared browser helper use it automatically.
