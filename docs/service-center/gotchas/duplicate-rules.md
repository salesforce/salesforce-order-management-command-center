# Duplicate rules, as found against the org

How the org's duplicate rules see a new customer, for Find's Create a new customer (`service/new-customer.js`,
`/api/cs/duplicates`, `customer.preview` / `customer.submit`).

- **Duplicate rules** (probed in a demo org, 2026-10-22), for Find's Create a new customer:
  - `GET /ui-api/duplicates/{Account|Contact}?recordTypeId=` lists the active rules for a record type, each with `actionOnInsert` (Allow or Block) and `operationsOnInsert` (Alert, Report). Only a Block, or an Allow with Alert, counts: a Report-only rule warns no one, so the app checks email and phone itself (`csFind`'s lookups). The demo org: Business Account has the Standard Account Duplicate Rule (alert, on name, phone, website, billing address); Person Account has none; Contact's one rule (B2C Commerce, matching person accounts) is Report-only.
  - `POST /ui-api/predupe` with `{ apiName, fields }` runs the rules on unsaved values and saves nothing (`{ allowSave, duplicateRules, matches }`); with no active rule it answers `NO_ACTIVE_DUPLICATE_RULE`, as Apex's `Datacloud.FindDuplicates` throws. In-org the configuration can't be read (no Apex equivalent), so a Report-only rule counts as covering there.
  - Pick the person record type by `IsPersonType`, never by name: the demo org's `Person_Account` is a business type, and the admins' default type is `PersonAccount`, so a business sent without a `RecordTypeId` would be made a person.
  - An API save that matches a rule is refused even when the rule only alerts, unless `allowSave=true` (not yet confirmed with a save in the demo org).
