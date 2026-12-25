# 0010. Edit, Cancel and Adjust are panels like every other order action

- Status: Accepted
- Date: 2026-10-26

## Context

ADR 0008 left Edit, Cancel and Adjust as `order.js`'s own (`KIND`), not `PANELS` entries. So `order.js` had two panel
shapes, and branched on the kind in:

- `initForm`, `request()` and `missing()`;
- `linesTable()`, with Cancel's filter, selection and pages of lines;
- `panel()` and `result()`, and the money rows;
- the approval card, the action bar and `availableActions()`.

A reader had to follow both shapes, and a change to the shared path had to be made in both.

## Decision

- **`service/change.js`** holds `CHANGE_PANELS`: `edit`, `cancel` and `adjust`, in the shape every other entry has (`scope`,
  the words, `can`, `why`, `init`, `request`, `missing`, `controls`, `table`, `extras`, `money`, `result`). Their words keep
  their `order.*` keys, so the language packs don't change.
- **`service/lines-table.js`** holds the order's lines table, its search and its pages. A panel passes its columns: `head`,
  `row` and `more`, and for Cancel its filter and selection (`show`, `tools`, `above`). The order page's own table, for an
  order past 10 lines, is the same function with no columns.
- **Two flags** keep what these three did before:
  - `again`: the done card offers another of the same;
  - `alwaysOpens`: the form opens even where `can` is false (by its address, or another after the last), its lines table
    showing why each line can't. Every other panel shows its `why` instead.
- `discardCart()` moves to `panel-kit.js`, beside the carts it prices. Edit's product search is `panel-kit.js`'s
  `productSearch()`, which sends the same request.
- `order.js` keeps the page: the action bar, the frame, the policies, where the money goes, the estimate and the approval
  card, now over one panel shape. `PANELS` lists `CHANGE_PANELS` first, so `ACTIONS` keeps its order.

## Consequences

- Nothing changes for the person or the org. A harness drew Edit, Cancel and Adjust on every sample order (opened, filled
  in, previewed, approved on the agent's card, submitted, made again, and the 2,000-line order's search and selection), in
  English and Spanish. The page, the requests, the `missing()` messages, the approval rows and every call to
  `/api/cs/action` were byte-identical before and after.
- A new order action is a `PANELS` entry, and there's no other kind of panel.
- `estimateFor()` and `LINE_REASONS` in `order.js` still name kinds, every panel's alike. Moving each estimate into its
  panel is a separate change.
- `alwaysOpens` keeps an inconsistency on purpose: the other panels stop with their reason where `can` is false. Dropping
  it, so these three do the same, is a behaviour change to decide on its own.
