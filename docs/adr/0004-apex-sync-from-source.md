# 0004. JavaScript and Apex are kept in step by tests that read the Apex source

- Status: Accepted
- Date: 2026-10-26

## Context

In-org, OM Service Console's writes go through the `SomServiceActions` Apex relay, which keeps its own copy of the write gate:

- the paths it runs (`ORDER_ACTIONS`, `CART_ACTIONS`, `CONNECT`);
- the fields each call may carry, and a change order's parts (`CHANGE_PARTS`);
- the record writes' field sets;
- the policy kinds (`SomServicePolicy.KINDS`).

`SomConsoleRead` has its own batch limit and duplicate-check fields. The two copies agreed, but nothing made them: a path
added to `ALLOWED` in `om-actions.js` would fail only in the org, with a refusal from the relay.

Running Apex needs an org. The tests run on Node alone (no dependencies, no org).

## Decision

`app/test/apex-source.mjs` reads the `.cls` files as text. It:

1. strips comments;
2. evaluates string literals, `+` concatenation and the `new Set<String>{…}` / `new Map<…>{…}` initialisers the classes use;
3. exports the relay's lists and a small model of the relay's own check: `relayRefuses(method, path, body)` and
   `relayChecked(send)`.

`app/test/apex-sync.test.mjs` then checks, in both directions:

- every call `ALLOWED` takes is one the relay runs, and the relay runs nothing `ALLOWED` doesn't take;
- the record writes' fields; `CUSTOMER_FIELDS` against the relay's person, business and contact fields and against
  `SomConsoleRead.DUPLICATE_FIELDS`;
- `STATUS_RE`, `WAREHOUSE_STATUS`, `RETURN_NOT_SET`, the record Id pattern (by what it accepts and refuses), the policy kinds,
  and the read batch limit.

The write-layer tests' fake transports are wrapped in `relayChecked()`, so every call a test makes is also one the relay
would take. A refused call fails the file.

## Consequences

- A change to either side that the other doesn't make fails `node --test`, before anything is deployed.
- The parser handles only the forms these classes use. A new form (a constant built in a static block, say) needs the parser
  taught, not the test loosened.
- This checks lists and shapes, not Apex behaviour. `sf project deploy validate` with the Apex tests stays the check of that
  (CLAUDE.md, Verifying changes).
