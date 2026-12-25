# Shared modules

Use this area only for code both apps need. Shared browser modules cannot import either app, Node, tests, tools or compatibility compositions.

| Area | Canonical source |
|---|---|
| Read runtime, domain reads and query definitions | `app/public/shared/data/` |
| Auth, HTTP, GraphQL and meter | `app/public/shared/transport/` |
| Tokens and design reference | `app/public/shared/ui/`, `shared/design/` |
| Agent client and panel | `app/public/shared/agent/` |
| Artwork | `app/public/shared/assets/` |
| Node HTTP infrastructure and CLI connection | `app/node/shared/` |
| Build, browser and regression tools | `app/tools/shared/` |

Tests follow the same owners under `app/test/shared/`. Cross-app contracts and distributions live under `app/test/integration/`; shared fixtures live under `app/test/support/`.

Read [design tokens](design-tokens.md), [agent model](agent-model.md), [Apex limits](apex-limits.md) and [in-org troubleshooting](gotchas/in-org.md).

`app/public/source-layout.js` declares source paths and stable legacy deployment names. Hosts serve
legacy JavaScript URLs as re-export facades, sharing the canonical module's live state. Builders
assemble the existing flat distributions. `app/public/composition/` and root facades support old
consumers and the combined host. App code must use its own profile.

The classic accessibility script keeps its implementation at `app/tools/a11y-audit.js`: users paste
it directly into a browser console, so an ES-module facade would change that contract. It is shared-owned
and has one implementation.
