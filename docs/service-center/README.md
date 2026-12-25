# OM Service Center

The standalone OM Service Console provides customer and order screens, action forms, previews, confirmation, payments and write enforcement. The Operations Console Dashboard provides read-only Service analytics.

- Code: `app/public/service-center/`; reads in `data/`, write gates in `actions/`.
- Tests: `app/test/service-center/{unit,integration,ui}/`.
- Tools: `app/tools/service-center/` for localization and image diagnostics.
- [Large orders](large-orders.md), [Commerce](gotchas/commerce.md), [duplicate rules](gotchas/duplicate-rules.md), [Order Management](gotchas/order-management.md).

Import this app's modules or shared browser-safe modules. Keep previews, stale-preview checks, policy checks and confirmation in the existing action gate. Do not bypass it from a screen or agent handler.

In a local or hosted live session, the header shows the connected org's domain. Review it and choose **Enable live actions** before using the action forms. A new sign-in or page reload asks again. Sample data remains available without enabling live actions.

For local browser actions, `/api/status` reports the connection shown in the header and the Service Console sends its identifier in `X-OM-Connection`. If the shared local host changes connection, the action returns a conflict and the page reloads so the agent can review the new connection and opt in again. Fulfillment status updates advance through known steps and ask the agent to preview again if the record changes before the write.

The local server ties order and record submissions that have a preview to a one-use approval for the same signed-in user, org and inputs. The approval expires after five minutes. In hosted mode, the browser checks the preview and confirmation. The local and hosted checks are application guardrails. Salesforce permissions enforce access to org records in both modes.

Try `node app/server.mjs` and `http://localhost:5178/service/?demo=1`. The dedicated host is `node app/node/service-center/server.mjs`.

For a static deployment with its own OAuth callback, see [standalone Service hosting](standalone-hosting.md).
