# 0011. Compose two applications over shared modules

- Status: Accepted
- Date: 2026-11-05

## Context

Operations Console and OM Service Console share reads, authentication and UI infrastructure. Mixed source folders make independent
packaging and customization difficult. The application and plugin repositories remain separate; existing consumers need
stable URLs, exports and launch commands during reorganization.

## Decision

Keep browser implementations in `app/public/operations-console/`, `service-center/` and `shared/`, with matching tests,
docs and tools. Shared code imports neither app. Each app selects explicit read providers and transport adapters.
Only Service supplies an action adapter. Node-only infrastructure lives under `app/node/`.

Keep the combined launcher and explicit `composition/` compatibility modules. Legacy JavaScript URLs serve re-export
facades so old and canonical imports share live objects. Builders and the existing hosted publisher assemble stable
navigation and callback URLs from the source mapping; generated deployment copies stay outside source control.
The classic accessibility audit remains at `app/tools/a11y-audit.js`, since a module facade cannot preserve paste/eval use.

Validate the pinned separate plugin through a generated internal compatibility view. Retire facades only after consumers
adopt a validated replacement contract. Public export/release automation remains separate work.

## Consequences

Both apps can compose and build independently while sharing one maintained implementation. Boundaries, case inventories,
recorded read parity, UI comparisons and distribution checks guard the move. Compatibility mappings and generated consumer
views add temporary maintenance; they must not become application dependencies.

See the [implementation specification](../operations-console-service-center-release-proposal.md) for acceptance requirements.
