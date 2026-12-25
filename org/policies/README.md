# Order policies

The org's return, cancel and adjustment policies, as custom objects an admin keeps from their tabs. OM Service Console holds every return, cancel and discount to them, and Salesforce Order Management Operations Console shows them (Dashboard → Policies).

## The objects

| Object | What it says | Its fields |
|---|---|---|
| `SOM_Return_Policy__c` | How long after delivery a return, return order or exchange can be made | `Return_Window_Days__c` (blank: no limit); `Return_Window_Starts__c`: **Delivery** (default) or **Order Date** |
| `SOM_Cancel_Policy__c` | How long after the order items can be cancelled | `Cancel_Window_Hours__c` (blank: until they ship) |
| `SOM_Adjustment_Policy__c` | The most agents can take off an order, all discounts together | `Max_Percent__c` of the order's products, `Max_Amount__c` (either blank: no limit of that kind; both set: whichever is less) |
| `SOM_Policy_Assignment__c` | Which policy of each kind a store uses | `Store__c` (WebStore), `Return_Policy__c`, `Cancel_Policy__c`, `Adjustment_Policy__c` |

Each policy object also has:
- `Active__c`: only active policies are read.
- `Default__c`: the policy for every store that doesn't have its own.
- `Enforcement__c`: **Block** or **Warn**.
- `Description__c`: the policy in plain words, shown to the agent on the action.

**Policies are reusable.** A policy doesn't name a store. A store's assignment points at one policy of each kind, and many stores can point at the same one. A kind left blank, or a store with no assignment, gets that kind's default. If there are several defaults, the first by name is used. If there is none, a store without an assignment has no policy of that kind. When a store has two assignments, the one modified last wins.

## The rules

- **Returns** (Return items, Return order, Exchange): each line's window starts when it was delivered, from its fulfillment orders' shipments (`ActualDeliveryDate`, the latest when it came in several parcels). A line with no delivery date counts from when it was fulfilled: the `ClosedDate` of its fulfillment orders that closed as fulfilled (not cancelled or rejected), the latest. A line with neither counts from the order date. A policy set to **Order Date** counts every line from the order date.
- **Cancels** (Cancel items, and Edit order's and Swap an item's lower quantities): the window is in hours from when each line came onto the order. That's the order date for the lines it was placed with, and the change's for a line Edit or Swap added (its `CreatedDate`, more than five minutes after the order summary's), so what a change added can come off again while it's new (Undo the change, after a declined card). Without the inputs, Cancel leaves the action bar once the order is past its window, unless a line a change added is still inside its own.
  - **Edit order:** each product line it takes down is a cancel, less what the same change adds of that product (moving items to a new ship-to lowers the line and adds the product there, so it isn't one). Past a Block window, Preview stays off and the gate and the relay refuse it. Edit stays on the bar for prices, addresses and added items.
  - **Swap an item** always takes the swapped item off. Past a Block window, the agent can override the policy with a tick on the panel (`overrideCancel`), because the customer gets the replacement. Agentforce never ticks it. The relay takes the override only on a change order that adds a replacement. A Warn policy only warns.
  - Undoing a raised quantity isn't covered. Order Management records the raise as a change, but nothing on the line says when its quantity went up, so lowering it again past the window is refused.
- **Discounts** (Adjust price, Give a credit, and Edit order's lower prices and new or bigger discounts): what this change takes off is added to what agents took off the order before, and the total is checked against the amount and against the share of the order's products.
  - **A product the order already has is held to its price on the order** (Edit order and Swap an item, any ship-to). Whatever a change adds of such a product below that price counts as a lower price: moving items to a new ship-to at a lower price, taking a line to 0 and adding the product again, or simply adding more of it cheaper.
    - The cheapest adds are matched first against the units the change takes off that product's lines, dearest line first. What's left of them is held to the product's price on the order: its dearest line with some quantity left, or its dearest line once every one is cancelled.
    - Units matched against a line the change takes down are held to that line's unit price now: they come off at that price, and its earlier discount is already counted in what was taken off before. What's added beyond them is held to the order's price at the higher of each line's unit price now and its original one, so lowering a line a little in one edit doesn't let the next add more of it at that price for nothing.
    - An added bundle's parts that are its real catalog components (`ProductRelatedComponent`: the bundle as parent, the part as child) never count, at any price: a real kit sells its parts at $0. A part that isn't one of them counts like any add, at its own price in the bundle (usually $0). The gate and the relay read the catalog for the bundles a change adds; where the object isn't there, or the read fails, every part counts in the relay, and the gate refuses.
    - A bundle moved whole counts nothing: its parts go down and come back as they were. A product the order doesn't have counts nothing. A delivery charge never counts; a new ship-to's charge is the store's fee, and a discount on it counts as a discount.
    - **A raised quantity** (Edit order, a line taken above its quantity now) counts like an add of the difference, at the higher of its new unit price and its price now (a lower price on the line is already counted on all of it). It's matched against the units the change takes off that product's lines like any add; what's left of it is held to that line's own price (the higher of now and its original), not the product's dearest line, so raising a bundle raises its $0 parts at $0.
    - So a store's lower price ("Reprice in store") on a product the order already has counts as a discount.

  Two things count as taken off before:
  - adjustments made more than five minutes after the order summary was created (its own promotions come with it);
  - unit prices lowered from the original order's.

  Known costs of the discount rules:
  - A bundle's real catalog component counts nothing, at any price and in any quantity: the catalog's quantity for it isn't checked, so a kit sent with more of a component than the catalog gives isn't held to the policy for the extra.
  - A move to a new ship-to loses the line's earlier discount from "taken off before": that reads each line's current quantity against its original price, the moved line's quantity goes down, and the new line's original price is the lowered one. This was so before the ship-to rules too.
- **Finish a refund** pays out a credit memo that already exists, so no policy applies to it.

## Where they're enforced

The same rules run in three places (`policyCheck()` in `app/public/om-rules.js`; `SomServicePolicy.cls` in-org):

1. **The page.** A **Block** policy takes an action off the bar when the order is past it (a cancel's window, or every returnable line past the return window). A request that breaks one keeps Preview off and says why. A **Warn** policy says so in the panel, and the agent can go on.
2. **The write gate** (`om-actions.js`). Before anything is sent, every return, cancel, discount, credit and edit is checked against `policyFacts()`, the order read fresh. What a Block policy forbids is refused (422), and so is anything when the order's policies can't be read (503).
3. **The in-org relay** (`SomServiceActions`). `SomServicePolicy` reads the order and its store's policies itself, in system mode, and refuses a forbidden call with `POLICY_REFUSED` before Order Management sees it. A user's own access can't switch it off. It reads the policy objects dynamically, so the relay still deploys to an org without them.

**Policies an agent can't read.** If the objects exist but the agent can't read them (no `SOM_Policies_Read`), OM Service Console says so on each governed action and refuses it, instead of checking nothing. Whether the objects exist comes from the Tooling API, or, inside Salesforce, from `SomConsoleRead`'s `/features` (`policies`). If that can't be told either (no Setup access), nothing is refused, and the console's Policies tab says why.

## Access

- **`SOM_Policies_Read`:** reads all four objects. Give it to everyone who uses OM Service Console or Salesforce Order Management Operations Console. Without it, the governed actions are refused.
- **`SOM_Policies_Manage`:** creates and edits policies and assignments, and shows the four tabs. It is for the admins who set policy, not for agents.

## Deploy (ask before each step if the org is shared)

Deploy this package before OM Service Console's new bundle. Assign `SOM_Policies_Read` to OM Service Console's users at the same time, or their returns, cancels and discounts are refused.

```bash
cd org/policies
sf project deploy validate --source-dir force-app --test-level RunRelevantTests --target-org om-console   # check-only
sf project deploy start    --source-dir force-app --test-level RunRelevantTests --target-org om-console
sf org assign permset --name SOM_Policies_Manage --target-org om-console
sf org assign permset --name SOM_Policies_Read --target-org om-console --on-behalf-of <agent>
sf data import tree --plan data/policies-plan.json --target-org om-console   # sample defaults: 30 days from delivery, 24-hour cancels, 20% or $50 an order
```
