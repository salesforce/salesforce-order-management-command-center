# 0007. OM Service Console's addresses are built and read in one module

- Status: Accepted
- Date: 2026-10-26

## Context

OM Service Console is one page: every screen is an address after `#`. Most service files built those addresses as template
literals (`` `#/c/${acc}/o/${order}/${action}` ``), and `app.js` read them with its own regular expressions. The record
page's list of objects it opens (`OPEN`) lived in `record.js`, which `record-actions.js` imported while `record.js` imported
it back: an import cycle.

## Decision

`service/routes.js` imports nothing and holds:

- `hashOf`: one builder per screen (`find`, `customer`, `tab`, `newOrder`, `order`, `action`, `record`);
- `route(hash, { actions, recordActions })`: what screen an address names;
- `ID`, `TABS`, `ORDER_VIEWS` and `OPEN`.

Every `#/c/…` in the service files goes through `hashOf`. The agent's `[[som:go]]` steps go through `goHash()` and the same
builders. The record helpers that both record files need (`recLink`, `loadRelated`, `dropRelated`) live in `ui.js`, which
broke the cycle.

## Consequences

- A new screen is a builder and a branch in `route()`, and a test can check that every builder's address routes back to its
  screen.
- `app/public` has no import cycles. A script check confirmed it, and the edit-view loader would fail on one.
