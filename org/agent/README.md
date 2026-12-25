# OM Console Assistant (agent source)

The Agentforce agent behind the console's Agentforce panel: `OM_Console_Assistant_Classic`, a classic topic-based employee agent. It has three topics, and every action in them only **reads**: the standard read actions, plus two of its own in `classes/`:
- **Order Lookup** and **Analysis**, for the console;
- **Service Desk**, for OM Service Console.

Its own two actions are in every topic:
- **Run Query** (`SomAgentQuery`) runs one SOQL `SELECT` as the user (`AccessLevel.USER_MODE`) and returns up to 200 rows as JSON. Use **Describe Object** to find the approved readable fields and relationships for each object. A field can be refused even when its object is approved. Every lookup hop must remain within approved objects, and queries must name their fields explicitly. The action rejects `FIELDS()`, `TYPEOF`, SELECT-level access-mode clauses such as `WITH USER_MODE`, and options that lock, track, or include deleted records. Fiscal date functions are available where Salesforce supports them for the org’s fiscal calendar.
- **Describe Object** (`SomAgentDescribe`) lists those objects or one object's approved readable fields, lookups, active picklist values and child relationships. Use its output to choose columns.

`SOM_Agent_Access` grants the two classes and nothing else. Every user who asks Agentforce needs it. `app/test/agent-query.test.mjs` checks that every action in the bundle is a read, that each action's schema matches its class, that the classes have no DML and query only in user mode, and that the instructions name only objects in `OBJECTS`.

The panel's read-only promise depends on that, so never add Update Record Fields or any other write action.

In OM Service Console (the context says `view=som`), Service Desk does three things:
- writes steps at the end of its answer, `[[som:go {…}]]` and `[[som:fill {…}]]`, that take the person to a screen or open an order action filled in;
- leaves the preview and Submit to the person;
- diagnoses process exceptions.

The page reads these steps in `app/public/service/agent-fill.js`. A test checks that the instructions name every action and screen it knows.

In every topic the agent names records (an order by its number, a store or channel by its name) and links each as `[name](ObjectApiName/Id)`. The panel turns a link to a record its page can open into a button that opens it (`renderText()` and `recordRef()` in `app/public/agent-panel.js`). Any other link shows only its label. Analysis also has a guide to Order Management's objects and fields: the webstore is `SalesStore.Name`, the sales channel is `SalesChannel.SalesChannelName`, and a fulfillment order's location is `FulfilledFromLocation.Name`. A breakdown groups by those names, never by Id.

The org keeps a topic's instructions in the order they appear in the file and renumbers their `sortOrder` to match (a demo org, 2026-10-27), so put an instruction where it should come. To compare with what's deployed, retrieve the bundle with `--api-version 66.0` into a folder of its own (`--target-metadata-dir`); at the org's 68.0 the CLI retrieves nothing.

## First install

Use this path when **OM Console Assistant** (`OM_Console_Assistant_Classic`) is absent from Setup → Agentforce Agents. Confirm that the target org has Order Management and Agentforce Employee agent access. Enable Einstein and Agentforce Agents in Setup, and make sure the org has credits for a test conversation. Use a named Salesforce CLI alias for the target. Coordinate deployment with the org owner if the org is shared. For an in-org console, install the [Operations Console app and Apex relays](../console-app/README.md) before trying the panel.

From the repository root, run the following in order. Replace `agent-test-sandbox` with your target alias. The classic agent metadata uses Metadata API 66.0.

```bash
cd org/agent
agent_org=agent-test-sandbox
sf project deploy start --source-dir force-app/main/default/classes --source-dir force-app/main/default/permissionsets --test-level RunSpecifiedTests --tests SomAgentQueryTest --target-org "$agent_org"
sf project deploy start --source-dir force-app/main/default/genAiPlannerBundles --api-version 66.0 --target-org "$agent_org"
sf project deploy start --source-dir force-app/main/default/bots --api-version 66.0 --target-org "$agent_org"
sf agent activate --api-name OM_Console_Assistant_Classic --target-org "$agent_org"
```

The Apex actions and permission set go in first. The planner bundle adds the topics and actions the bot version references. Deploying `bots/` creates the agent definition and version `v1`. Salesforce documents the [planner dependency](https://help.salesforce.com/s/articleView?id=004810932&language=en_US&type=1) and the [legacy agent metadata](https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-api-v67-earlier.html). If you encounter `AgentNotFound` during activation, confirm that the bot deployment succeeded in the same org.

## Update an existing agent

Run these commands from `org/agent` against the alias where the agent is already installed. Deploy Apex and permission set changes before switching off the agent. After deactivating it, reactivate it even if the planner deployment fails so users can resume using the agent.

```bash
agent_org=agent-test-sandbox
sf project deploy start --source-dir force-app/main/default/classes --source-dir force-app/main/default/permissionsets --test-level RunSpecifiedTests --tests SomAgentQueryTest --target-org "$agent_org"
sf agent deactivate --api-name OM_Console_Assistant_Classic --target-org "$agent_org"
sf project deploy start --source-dir force-app/main/default/genAiPlannerBundles --api-version 66.0 --target-org "$agent_org"
sf agent activate --api-name OM_Console_Assistant_Classic --target-org "$agent_org"
```

For a topic or action update, deploy only the planner bundle while the agent is inactive. The org's full bot definition can include additional context and conversation variables. `BotVersion.Status` can still read Active after deactivation. Check the activation state in Setup.

## Connect the app and grant user access

In Setup → Agentforce Agents → **OM Console Assistant** → **Connections**, add **Salesforce Order Management Operations Console** under **API** if the connection is missing. Confirm the agent is active.

Assign `SOM_Agent_Access` to each user who will use the panel. Replace `console-user@example.com` with that user's Salesforce username.

```bash
sf org assign permset --name SOM_Agent_Access --on-behalf-of console-user@example.com --target-org "$agent_org"
```

In the user's profile or permission set, add **OM Console Assistant** to **Enabled Agent Access**. Give the user read access to the Order Management data they need. For the in-org app, also assign `SOM_Console_Access` as described in the [console installation guide](../console-app/README.md#6-give-people-access). For OM Service Console, follow its [Agentforce permission setup](../service-app/README.md#enable-agentforce-for-service-console-users). See Salesforce's [employee agent access instructions](https://help.salesforce.com/s/articleView?id=ai.agent_manage_aea_access.htm&language=en_US).

For hosted browser sign-in, enable the `chatbot_api` and `sfap_api` OAuth scopes in the console's External Client App, then sign in again. The local Salesforce CLI mode needs no change to that app. See [Configure the console](../../README.md#configure).

## Verify from the console

Sign in as an authorized console user in the target org. Open the Operations Console with org data and select **Agentforce** at the bottom right. Ask a read-only question about a sample order the user can access. Confirm that the panel shows a response to the question and can receive a follow-up. Record the deployment stages and chat result when validating a first install.

## Its model, and testing it

The agent reasons with the org's Salesforce Default model, GPT-4o for a legacy-builder agent. Its description ends in `#agent_new_gpt_model:on#`, which asks for GPT-5.6 Luna instead; on a demo org that went in on 2026-10-27, not yet confirmed to take effect. [docs/agent-model.md](../../docs/agent-model.md) has the choices, how the tag was deployed, and the results.

After changing the agent (its instructions or its model), run `app/tools/agent-check.mjs` before and after, and compare. It asks the console and OM Service Console the same questions through the real pages and checks each answer's steps. It submits nothing.
