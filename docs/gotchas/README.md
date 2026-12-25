# What we found the hard way

The org-side findings behind Salesforce Order Management Operations Console and OM Service Console, by area. Each was hit building against a demo org,
and each file says when to read it. CLAUDE.md keeps the gotchas about the apps themselves (sign-in, the
browser pane) and points here for the rest.

| File | Covers |
|---|---|
| [order-management.md](../service-center/gotchas/order-management.md) | Order Management's signs, what a change order takes, returns and fulfillment orders, payment credits, bundles, big orders |
| [commerce.md](../service-center/gotchas/commerce.md) | Checkout on someone's behalf, Lightning and B2C Commerce stores, carts through `ConnectApi.CommerceCart`, products, delivery estimates, `SalesStore` |
| [in-org.md](../shared/gotchas/in-org.md) | The app domain's session, why it's limited, what Apex can and can't run, Apex name case, the apps inside Order Management |
| [duplicate-rules.md](../service-center/gotchas/duplicate-rules.md) | How duplicate rules see a new customer, and `predupe` |

A new finding goes in the file for its area, as a bullet with its date and org, or in a new file listed here.
