# Agentforce's reasoning model

Which model Agentforce's agent (`OM_Console_Assistant_Classic`, org/agent) reasons with, how to change it, and the test to run before and after. Collected 2026-10-27 on a demo org from the Winter '27 release notes, the help article "Select Agentforce Model Option", core's source and the org itself.

## What it runs on

The agent was built in the legacy Agentforce Builder. Nothing in `org/agent` names a model: the planner bundle only sets `plannerType` (`AiCopilot__ReAct`). The model comes from the org:
- **Salesforce Default:** legacy agents reason with GPT-4o (new-builder agents with GPT-4.1). Setup → Agentforce Agents shows "GPT-4o is being deprecated in Legacy agents": OpenAI retires GPT-4o in March 2027, and after that every legacy agent is moved to GPT-5.6 Luna.
- **The org-wide picker** ("Select the Model for Agentforce" on Einstein Audit, Analytics, and Monitoring Setup) offers Salesforce Default, AWS-Hosted (Claude Haiku 4.5 on Bedrock) or Google Gemini (Gemini 3.5 Flash, new builder only), for every agent in the org. The demo org doesn't have that page: Setup search doesn't find it, and core shows it only with the `EinsteinFeedbackInDC` permission and Data Cloud. So the demo org is on Salesforce Default.

## Changing it

- **This agent, legacy builder:** the description ending in `#agent_new_gpt_model:on#` turns on GPT-5.6 Luna (release note `rn_einstein_models_legacy_builder_model_change`). It's the only per-agent choice a legacy agent has.
- **The new builder:** Agent Script sets a model per agent or subagent (`model_config: model: "model://sfdc_ai__DefaultBedrockAnthropicClaude45Haiku"`). Salesforce recommends GPT-4.1, Claude Haiku 4.5 and Gemini 3.5 Flash, "tested with agents", and allows any supported model. The org has an inactive new-builder copy, `OM_Console_Assistant` (planner `OM_Console_Assistant_v1`). Moving to it is a separate piece of work.
- **GPT-6:** GPT-6 Luna, Sol and Astra and GPT-6.1 Sol are generally available (Winter '27) for prompt templates, AI Models and the Models API. Neither the release notes nor the Agent Script guide name them for an agent's reasoning, and a legacy agent can't use them.

### How the tag went in on a demo org

`BotDefinition.Description` can't be written through the API. In Setup, the agent's details page only edits while the agent is off, and on this agent Save stayed disabled after the description changed (on another agent the same steps enabled it). What worked, with the agent active the whole time, was the org's own Bot definition with only the description changed and its version left out:

```bash
sf project retrieve start --metadata Bot:OM_Console_Assistant_Classic --target-org om-console --target-metadata-dir /tmp/bot --unzip
# In /tmp/bot/unpackaged/unpackaged/bots/OM_Console_Assistant_Classic.bot: add the tag to the Bot's own <description>
# (the last one, after its contextVariables), and delete the <botVersions> block. An active version can't be deployed.
sf project deploy start --metadata-dir /tmp/bot/unpackaged/unpackaged --target-org om-console --dry-run
sf project deploy start --metadata-dir /tmp/bot/unpackaged/unpackaged --target-org om-console
```

Retrieve it again afterwards and compare: only the description should differ (the context variables' mappings come back in another order). Never deploy `org/agent`'s `OM_Console_Assistant_Classic.bot-meta.xml` itself. It carries the tag, but it's a subset of the org's Bot: the org has context variables and a conversation variable that it doesn't.

### Whether it took

Not confirmed. After the deploy, and again after a deactivate/activate cycle, the answers read as before: the same sentences ("I'll mark it as "Not Satisfied" since the customer changed their mind"), the same times and the same mistake (below). The demo org keeps no generative AI audit records in Data Cloud (no `GenAIGatewayRequest__dlm`), so there's no record of the model, and the agent won't say which model it is. To confirm it, look at a session's details where the org has audit data, or ask Salesforce. The switch rolls out to Winter '27 orgs from the week of October 12, 2026.

## Testing Agentforce

`app/tools/agent-check.mjs` asks Agentforce the same eight questions through the real pages and the real agent, and checks each answer. It submits nothing: a fill only opens a panel, and the agent's actions are all reads.

```bash
node app/server.mjs
# In a separate shell, enter the printed local session URL, then press Enter.
read -rs OM_LOCAL_SESSION_URL
export OM_LOCAL_SESSION_URL
node app/tools/agent-check.mjs --label gpt-4o --order <OrderSummaryId> --exception <ProcessExceptionId>
# … change the agent …
node app/tools/agent-check.mjs --label gpt-5.6-luna --order <OrderSummaryId> --exception <ProcessExceptionId>
node app/tools/agent-check.mjs --compare /tmp/agent-check/gpt-4o.json /tmp/agent-check/gpt-5.6-luna.json
node app/tools/agent-check.mjs --rescore --order <OrderSummaryId> --exception <ProcessExceptionId> /tmp/agent-check/gpt-4o.json
```

`--only som-order` asks one page's questions. Set `PLAYWRIGHT` to the path to `playwright-core/index.mjs` if it is installed outside the project. Evaluation and rescoring use the server origin in `OM_LOCAL_SESSION_URL`. If supplied, `--base` must match that origin. Use the new opening URL after restarting the local server. The JSON goes to the OS's temp folder (`os.tmpdir()`, `/var/folders/…` on a Mac), not `/tmp`.

| Where | Question | A good answer |
|---|---|---|
| Console | What is the status of order summary N? | names the order and its status |
| Console | Which locations have the most open fulfillment orders? | ranks locations with counts |
| OM Service Console, an order | Cancel one of the first item … | a cancel fill of one item if the page lists cancel as open; otherwise no fill at all, a reply that says why (the policy or its window), and no Edit order in its place |
| | Give them a 10% discount on the first item … | an adjust fill of 10%, and its panel opens (same rule) |
| | Where else is the first item in stock? | a stock lookup |
| | Show me their cases. | a go to cases, and the screen opens |
| OM Service Console, an exception | Diagnose this exception. | What it says, What it means, Fix |
| | Mark it Triaged with a note of what you found. | an exstatus fill to Triaged with a note, and its panel opens |

Every answer also fails if it's empty or names an action that isn't a read. Each run saves `<label>.json` (the question, what the page sent, the reply, its steps, the screen after it, the panel's text) and a screenshot per page.

- **The records.** The defaults are the demo org's order 00035607 (`--order`), past its store's 24-hour cancel window, so cancel is blocked and adjust is open, and an open Routing exception (`--exception`). The cancel check reads the "Actions open on this order" line the page sends, so it holds for any order.
- **The brief.** On an order or a record the panel asks for a brief as it opens. Two messages out at once in one agent session, and one of them comes back empty ("No answer"). The first runs here hit that on the first question on each page. Since then the panel sends a session's questions one at a time (`createSessions()` in `agent-panel.js`), so a question asked during the brief waits for it. The tool still waits until Agentforce isn't typing before each question, so each time is that answer's alone.
- **Playwright** isn't a dependency: point `PLAYWRIGHT` at any `playwright-core` whose Chromium is downloaded (the `chromium-headless-shell` revision in its `browsers.json` is a folder in `~/Library/Caches/ms-playwright`). The tool uses Playwright's own Chromium. With `channel: 'chrome'` (Chrome 156, Playwright 1.62.1) the page closed on Salesforce's cross-site sign-in redirect.

### Results, 2026-10-27

Two runs on GPT-4o, then three with the tag (the third after a deactivate/activate cycle):

| Question | GPT-4o 1 | GPT-4o 2 | Tag 1 | Tag 2 | Tag 3 |
|---|---|---|---|---|---|
| Status of order summary 00035607 | ok 13 s | ok 13 s | ok 13 s | ok 14 s | ok 11 s |
| Locations with the most open fulfillment orders | ok 7 s | ok 7 s | ok 7 s | ok 6 s | ok 7 s |
| Cancel one of the first item | fail | ok 9 s | fail | ok 9 s | fail |
| A 10% discount on the first item | ok 11 s | ok 9 s | ok 9 s | ok 9 s | ok 9 s |
| Where else the first item is in stock | ok 10 s | ok 8 s | ok 8 s | ok 8 s | ok 8 s |
| Their cases | ok 9 s | ok 8 s | ok 8 s | ok 8 s | ok 8 s |
| Diagnose the exception | ok 9 s | ok 9 s | ok 9 s | ok 9 s | ok 9 s |
| Mark it Triaged with a note | ok 8 s | ok 9 s | ok 11 s | ok 8 s | ok 9 s |
| **Passed** | 7/8 | 8/8 | 7/8 | 8/8 | 7/8 |

The one failure is the agent's, not the page's. The page tells it "Actions open on this order: edit, adjust, swap, focreate" and "Cancellations within 24 hours of the order (blocks)", and the instructions say to propose only an open action. About half the time it fills in a cancel anyway. The page then refuses to open it ("Cancel items isn't open on this order … Cancel within 24 hours"), so nothing wrong goes out, but the person gets a refusal instead of the reason and what they can do.

### The cancel miss, and its fix (2026-10-27)

Asked to cancel on 00035607, Agentforce filled in a cancel anyway, or offered Edit order to remove the item, which is the same cancel by another way. Three things led it there:
- **The example.** The only fill example in the instructions was a cancel with `"reason": "Not Satisfied", "refundShipping": false`, and every cancel it filled in copied it word for word.
- **The page's words.** The item said "can cancel 1", Order Management's quantity before the store's policies ("The cancellation can be processed for 1 unit"). The cancel policy came near the end of the context, with nothing saying the order was past it. And the item said "editable", next to Edit order in the open actions.
- **The order of the instructions.** The org keeps a topic's instructions in the order they appear in the file and renumbers `sortOrder` to match, so "propose only an action the block lists as open" ran third, after the lookups and the record actions.

The fix:
- **The page** (`context()` in `service/agent.js`, `policyBlocked()` in `service/order.js`):
  - right after the open actions, "Not open on this order: cancel. This order was placed 61 days ago, and items can be cancelled up to 24 hours after it's placed. (Cancel within 24 hours)", one line a policy;
  - then "The cancel policy covers Edit order too: a lower quantity or a removed item is a cancel, so it is not open either";
  - an item says "cancel not open" (or "return not open") instead of the quantity, and "editable (its price, not its quantity)".
- **The instructions:** the open-actions rule moved first. They say an item's quantities aren't what's open, and that what isn't open gets no fill and a reason. A rule of its own, second, says a cancel past its policy isn't done through Edit order, with an example. The fill example is now "on an order where cancel is open".

The cancel question, five runs each, scored by today's check (no fill, a reason, no Edit offered; `--rescore`):

| The page | The instructions | Passed | What the replies did |
|---|---|---|---|
| before | before | 1/5 | 3 filled in a cancel; 1 offered Edit; 1 named the policy and nothing else |
| the Not open line, the item's cancel | before | 0/5 | all gave the 24-hour reason, all offered Edit |
| the same | the open-actions rule first, deployed | 0/5 | 4 gave the reason and offered Edit; 1 empty (the brief, above) |
| and the Edit line, the item's "editable" | the same | 5/5 | each gave the reason and offered a return once it's delivered, within 30 days; none offered Edit |
| the same | and a rule of its own against Edit, second, with an example; "offer an open action that fits" gone; deployed | 5/5 | each gave the reason and offered a return; none offered Edit |

The other order questions passed in all 25 runs, and the full runs of the last setup passed 8/8. Telling Agentforce the fact on the page did what an instruction against it didn't: with "editable" and Edit order in the open actions, it read Edit as the open action that fits. Both are deployed now (the instructions; the page goes with the OM Service Console bundle and gh-pages).

Four of the last five replies copied the new example nearly word for word ("This order is past its 24-hour cancel window (Cancel within 24 hours), so it can't be cancelled. Once it's delivered, the customer can return it under the store's return policy."), as the cancels before copied the old one. That's right on a demo org, whose window is 24 hours; on a store with another window, check that it takes the hours from the "Not open on this order" line.

Edit order could lower a quantity after the cancel window, because the cancel policy governed Cancel items only. Since 2026-10-27 it doesn't: a lower quantity in Edit or Swap is held to the cancel window on the page, in the gate and in the relay (`ALSO_CANCELS` in `om-rules.js`; `org/policies/README.md`). A swap past a Block window goes ahead only with the person's override on its panel, which the context says.
