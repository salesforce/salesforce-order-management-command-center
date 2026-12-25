# 0008. One submit rule and one action catalog for OM Service Console

- Status: Accepted. Its deferred part (below) is done in 0010
- Date: 2026-10-26

## Context

OM Service Console has two kinds of action:

- the order page's panels (`order.js` and the panels files);
- a record page's actions (`record-actions.js`).

Each had its own Preview and Submit. They agreed on the safety rule, but it was written out seven times:

- a preview is kept with the inputs it was made for;
- it counts only while they still match;
- Submit sends only that, ticked, with nothing in flight, as the operation's `.submit` with `confirm: true`;
- a submit with no answer is never offered again.

An action's name and placement were also kept in several places:

- its panel's `label` and `scope`;
- Agentforce's `FILLS` / `RECORD_FILLS` (`agent-fill.js`, which must stay pure, so it couldn't import the panels);
- the action bar's `BAR`;
- the Shipping card's `TARGET_ACTIONS`.

Tests kept them equal, but a new action had to be named four times.

## Decision

- **`service/submit-rule.js`** (imports nothing) holds the rule: `keyOf`, `isFresh`, `canSubmit`, `submitOf`.
- **`runPreview()` and `runSubmit()`** in `panel-kit.js` are the one way both pages preview and submit. The caller still
  checks its own rules first (`missing()`, a panel's `block()`). It passes:
  - `done(r)`, what happens with the answer;
  - `failed(e)`, its own clean-up;
  - `reload()`, how to read the order or record again;
  - what to say when Salesforce didn't answer, in the person's language (`t('order.unsure')`, `t('recordActions.unsure')`).
- `submit-rule.test.mjs` checks the rule. It also checks that no service file compares a preview or builds a submit itself.
- **`service/action-catalog.js`** (imports nothing) names every action once:
  - `ORDER_ACTIONS`: its English name, its scope, and where its button is (`on`: a group of `BAR_GROUPS`, or `foOpen` /
    `foClosed` / `ro`);
  - `RECORD_ACTIONS_NAMED`: its English name and object.

  `BAR`, `TARGET_ACTIONS`, `FILLS` and `RECORD_FILLS` are derived from it. Before and after were compared and are
  identical.
- **The words are the language packs'.** OM Service Console shows every word in the person's language (`service/i18n.js`, merged
  from main at the same time). So a panel keeps its own `scope` and says its label through `t()`. The catalog's English
  names are the ones Agentforce reads, between `i18n:agent-english` markers. `service-actions-coverage.test.mjs` keeps the
  English pack's labels and scopes equal to the catalog's.
- The write gate (`om-actions.js`) is unchanged. It still checks every submit itself.

### Deferred: Edit, Cancel and Adjust as panels (done in 0010)

Edit, Cancel and Adjust are still `order.js`'s own (`KIND`), not entries in `PANELS`:

- they share `linesTable()`'s columns and the line search, which `order.js` special-cases by kind;
- Edit's cart repricing, extras and product search run through the same paths.

Turning them into `PANELS` entries means rewriting the busiest money-moving panels, and the Submit path the agent's approval
card shares with them. That needs its own change and its own review, so it wasn't folded into this one. Until then, a new
order action should be a `PANELS` entry (as Swap, Return and Give a credit are), not another `KIND`.

## Consequences

- The approval rule a reviewer has to read is twelve lines in one file, and every Submit button goes through it.
- A new order action is:
  - a catalog entry;
  - its panel, with its words in `i18n-en.js`;
  - its operation in `om-actions.js`, with `ALLOWED` and the relay;
  - its demo answer. `service-actions-coverage.test.mjs` checks that the catalog, the panels and the buttons agree.
- `service-panels-render.test.mjs` draws every open action on every sample order with a small fake DOM
  (`app/test/fake-dom.mjs`). It found that Return items and Return order threw on 877695c: `qtyTable()`'s `field` parameter
  hid the `field()` input. Main's translation change fixed the same bug at the same time.
