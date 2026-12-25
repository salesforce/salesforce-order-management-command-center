# Add a language to Command Console or OM Service Console

This guide is for open-source contributors and AI coding assistants adding a **new UI language**. It describes the current implementation, including the code changes a future language-support PR needs. It does not add a language itself. Start with [CONTRIBUTING.md](../CONTRIBUTING.md) and the repository's [contributor guide](../CONTRIBUTING.md).

## Current support and fallback

| Console | Pack languages shipped today | Scope |
| --- | --- | --- |
| Command / Operations Console | English plus Core standard-label packs: `da`, `de`, `es`, `es-MX`, `fi`, `fr`, `it`, `ja`, `ko`, `nl`, `no`, `pt`, `pt-BR`, `pt-PT`, `ru`, `sv`, `th`, `zh-CN`, `zh-TW` | Map, Dashboard (including Service analytics), Limits, drawers, Data map, sign-in and Agentforce controls |
| Standalone OM Service Console | The same English and Core standard-label packs | App-owned text in the customer, order and service workflows, including action forms and Agentforce controls |

Command Console and the standalone OM Service Console each have their own keys and translations. Add the language pack to each app you want to support.

The language comes from the **signed-in user's** Salesforce `LanguageLocaleKey`, rather than an org-wide default. `LocaleSidKey` supplies number, date and money formatting. The shared read-only [user settings provider](../app/public/shared/data/user-settings.js) supplies Command's `/api/me?username=…` and Service's compatible `/api/cs/me` path. Adding a pack does not require a Salesforce schema change, a new query, a write to the user record or a language picker.

Selection works as follows:

1. A nonempty `?lang=` overrides user settings for that session and bypasses the settings read. It is not saved. Reload after changing it.
2. Without the override, connected sessions use the Salesforce user's language and locale. Both apps remember language and locale in `omc.lang` local storage, display the remembered selection on return visits and refresh settings in the background. An initial settings read is awaited when no selection is remembered.
3. Demo mode uses the browser language; the browser is also the fallback when user settings are unavailable. A failed settings read leaves the current selection in place.

The shared engine normalizes Salesforce `_` keys and BCP-47 tags, then selects an exact registered locale before its base language: `es_MX` uses `es-MX`, while `fr_CA` and `fr-CA` use `fr`. `zh`, `zh-Hans` and `zh-Hant` map to Core's Simplified, Simplified and Traditional Chinese packs. If neither an exact nor base/default pack is registered, or its dynamic import fails, labels use English. A missing key in a loaded pack also falls back to that key's English text. This runtime safety net is not complete language support: the contribution must translate every English key.

Formatting can still follow an unsupported language's valid locale even when labels fall back to English. `?lang=fr-CA` selects French labels and Canadian French formats; a separate `?locale=` parameter is ignored by both pages. With no override, a user can have Spanish labels and US English formats from separate Salesforce settings. Formatting does not change currency selection, convert money or change existing time-zone behavior.

## Locate the files before editing

All paths below are relative to the repository root. Edit the owner files, rather than compatibility facades in `app/public/service/` or root-level `command-i18n-*.js`.

| Purpose | Command Console | Standalone Service Console |
| --- | --- | --- |
| English source of truth | `app/public/operations-console/i18n-en.js` | `app/public/service-center/i18n-en.js` |
| Runtime registration | `app/public/operations-console/console-i18n.js` | `app/public/service-center/i18n.js` |
| Generated translations | `app/public/operations-console/i18n-<code>.js` | `app/public/service-center/i18n-<code>.js` |
| Generated English-source record | `app/tools/operations-console/i18n-sources.json` | `app/tools/service-center/i18n-sources.json` |
| Translation CLI selector | `--app operations-console` | `--app service-center` |
| Main unit coverage | `app/test/operations-console/unit/i18n.test.mjs` | `app/test/service-center/unit/i18n.test.mjs` and `i18n-packs.test.mjs` in that folder |

Both use [the shared engine](../app/public/shared/ui/i18n.js) and [the shared translation tool](../app/tools/shared/i18n-sync.mjs). `app/tools/i18n-sync.mjs` is the supported CLI entry point. Always pass `--app`: the combined repository defaults to Service, while a Command-only release defaults to Command.

In the combined source repository, read the translate workflow and glossary at `.claude/skills/translate/SKILL.md` for translation conventions. See [Command localization](operations-console/localization.md) for rendering APIs and existing browser checks. Some older instructions name compatibility paths or suggest `?locale=`; the owner paths and actual selection behavior above apply to this source layout. A distribution that omits the translate skill can follow the CLI instructions below directly.

## 1. Choose the scope and language code

State which console(s) you will support, the base code, the intended regional coverage, terminology and reviewer. The example below uses German, `de`; it is **not shipped today**. Substitute your code and language name everywhere, including tests and URLs.

Use Core's canonical pack key for registration and filenames: a base key where Core has one (`de`), or a regional key where it ships a distinct resource tree (`es-MX`, `pt-BR`, `pt-PT`, `zh-CN`, `zh-TW`). The engine selects exact registered regional packs before base fallbacks. Add a new regional/script fallback only with an explicit mapping and tests; do not claim support from a filename alone.

For a right-to-left language, this is also a layout contribution. The engine sets the HTML `lang` attribute but does not set `dir` or mirror layouts. Plan direction handling, logical CSS properties, mixed-direction IDs/numbers and keyboard/screen-reader review, using design tokens. A translated pack alone does not prove right-to-left support.

## 2. Register the language in the tool and target app

These are implementation changes for a language-support PR, with tests. They are not steps an administrator must repeat for each user.

In each target app's runtime registration file, extend the existing map passed to `createI18n`, preserving existing entries:

```js
const i18n = createI18n(en, {
  es: () => import('./i18n-es.js'),
  fr: () => import('./i18n-fr.js'),
  de: () => import('./i18n-de.js'),
});
```

In `app/tools/shared/i18n-sync.mjs`, extend `TARGETS` with `de: 'German'`. Editing only this table does not register a browser pack, and editing only the browser map makes the CLI reject German input.

**Important scope constraint:** `TARGETS` is currently shared by both app selections. `status()` and `apply()` load every target pack for the selected app; `apply()` also rewrites every target pack and that app's source record. In the combined repository, adding `de` globally means both apps' validation expects a German pack. Choose explicitly:

- To support both apps, register and generate a complete pack for each, using its own English source and input JSON. Do not copy keys from one app into the other.
- To support just one app, make target selection app-specific in the shared tool as part of that implementation, with tests proving the other app's targets and packs remain unchanged. A global `TARGETS` edit plus one pack is incomplete. In a Command-only distribution the absent Service app need not be created.

Before invoking status or apply, create the new pack file for every selected target app as an **empty bootstrap module** with the same Apache-2.0 header as its neighboring packs, followed by `export default {};`. The tool imports the existing pack even on first apply, so a missing file causes a module-not-found failure. This bootstrap is the one-time setup; let the tool generate its final contents.

## 3. Translate and generate complete packs

Run these commands from the repository root after registration and bootstrap:

```sh
node app/tools/i18n-sync.mjs --app operations-console
node app/tools/i18n-sync.mjs --app service-center
```

Run only applicable commands for the scope chosen above. The initial report should list the new language's missing keys. Exit code 1 means work remains, not necessarily a broken tool. The report includes `missing`, `stale` (with current `en` and previous `was`), `extra` and `broken` entries.

Read every English entry in its UI context. Use a UTF-8 scratch JSON file outside the repository, keyed by language and **existing English keys**. For example, this is a valid-shaped fragment for Service's existing `order.cancelTitle` key:

```json
{
  "de": {
    "order.cancelTitle": "Artikel stornieren"
  }
}
```

This single entry is an illustration, not a complete pack. Supply every English key for the selected app. Keep separate input files for Command and Service. The same key spelling across apps does not guarantee the same meaning.

Translation rules:

- Use complete sentences as single keys. Preserve key names, named placeholders such as `{name}`, `{n}` and `{amount}`, and meaningful leading/trailing whitespace. Reorder placeholders to suit grammar; never rename them. Preserve literal IDs as strings at call sites.
- Keep plain strings as strings. Where English is a plural object, provide a plural object with `other` and the categories needed by the new language. Inspect `new Intl.PluralRules('de').resolvedOptions().pluralCategories` for your chosen code. Categories may include `zero`, `one`, `two`, `few`, `many`, `other`; do not assume English's two forms fit every language. Across the plural forms, retain the English placeholder set. Test actual counts; the validator permits omitted categories and the engine then falls back to `other`.
- Translate visible text, accessibility attributes, titles, placeholders, toasts and Agentforce suggestions in the same professional register. Suggestions are questions or instructions sent as the user's words. Establish consistent terminology and punctuation with a fluent reviewer; use the existing glossary as context, then add conventions for the new language.
- Packs contain text, not executable code or HTML. Preserve the existing escaping and trusted-fragment boundaries. Do not translate brand names, API identifiers, CSS classes, routes, storage keys, or values used in logic.
- Salesforce-supplied statuses, picklists, record names and messages remain as supplied. Shared-module errors, sample records and demo-agent replies are not all covered by app packs. Machine-facing Agentforce context remains English; Command's CSV filenames, column names and raw values remain stable. Do not silently expand a pack contribution into changing those contracts.

Validate and apply each app's input separately:

```sh
node app/tools/i18n-sync.mjs --app operations-console --check /tmp/command-de.json
node app/tools/i18n-sync.mjs --app operations-console --apply /tmp/command-de.json
node app/tools/i18n-sync.mjs --app operations-console

node app/tools/i18n-sync.mjs --app service-center --check /tmp/service-de.json
node app/tools/i18n-sync.mjs --app service-center --apply /tmp/service-de.json
node app/tools/i18n-sync.mjs --app service-center
```

`--check` writes nothing and rejects unknown languages/keys, invalid placeholders, incompatible plural categories and lost edge spaces. It checks only submitted entries: success does **not** prove completeness. After `--apply`, the status command must report `todo: 0` for each applicable app, with all four lists empty for every target language. Resolve existing missing/stale entries too; do not mark them translated without reviewing their text.

The tool writes packs in English-key order, includes the release license header and records the English behind each submitted translation. Source records may store shared English under `all`; this is provenance, not translated text. Do not hand-edit those records or copy English into a new pack to make the report green. Review generated changes to other languages, since apply rewrites all selected targets. Retain genuine provenance changes, and investigate unrelated translation changes.

## 4. Include the pack in hosted and exported copies

Local success is not sufficient for distribution. [Source layout](../app/public/source-layout.js) maps owner files to stable deployment names. For a new code, extend `PUBLIC_SOURCES` for each applicable app, following the existing `en`/`es`/`fr` mappings:

- `command-i18n-de.js` → `operations-console/i18n-de.js`.
- `service/i18n-de.js` → `service-center/i18n-de.js`.

Update `legacyModule()`'s pack-name matcher so the new facades re-export the **default** dictionary as existing packs do. Follow existing facade-generation/compatibility conventions rather than duplicating dictionaries. Add coverage that the new mappings and default exports work. Builders and hosts use the source view, so missing mappings can leave a local owner import working while an exported app fails to load its pack and quietly displays English.

Verify static hosting, Salesforce UIBundles and the Command artifact variants your distribution ships. Inspect their generated files/module graph for the new pack and open the output with `?lang=de`. Keep pack imports literal and in the existing style so builders can discover them. Follow the existing [artifact](operations-console/live-artifact.md) and app deployment documentation; do not commit generated build output merely to add a language.

For a Command-only release, check the resulting documentation links and app selection too. Service files and the translate skill may be absent; adapt the release documentation through its existing release process. This guide describes the combined source repository and does not itself change release packaging.

## 5. Test the implementation and review it on screen

A future language-support PR changes code and must add meaningful coverage under the existing owner test folders. This documentation-only guide does not require changing tests.

Extend coverage for:

- Selecting the new base code and regional/underscore variants, expected `LANGUAGES` where exported, and keeping an actually unsupported code on English. For German, replace the existing Service assertion that `de` is unsupported; retain another unsupported language case.
- Complete keys, current English provenance, placeholders, whitespace and the new language's plural categories/counts. Command's pack tests currently enumerate `{ es, fr }`; extend them so the new pack is actually checked. Service's status-driven checks iterate `TARGETS`, but its translator tests also have explicit pack/language lists.
- A failed pack import, a missing-key English fallback, independent app language state, user settings versus URL precedence, remembered settings and locale formatting. Preserve escaping, English agent context and stable CSV contracts.
- App-specific targets if supporting one app, plus deployment mappings/default exports and the shipped artifact/build paths.

Some source changes are also hash-checked by `app/test/architecture/implementation-parity.test.mjs`. Follow the repository's reviewed implementation-record convention for a legitimate language change, with its reason and regression coverage. Keep historical baseline hashes intact; do not delete guards or blindly regenerate baselines to suppress failures.

Run the relevant existing suites and the full suite after implementation:

```sh
node --test app/test/service-center/unit/i18n*.test.mjs app/test/operations-console/unit/i18n.test.mjs
node --test "app/test/**/*.test.mjs"
```

In a distribution with one app removed, use its available owner suites. See [test ownership and browser setup](../app/test/README.md) and [Command's localization browser command](operations-console/localization.md#verify). Extend browser coverage to the new language in each supported app; existing French/Spanish checks do not prove a new language works, and skipped browser tests are not acceptance evidence.

For manual review, run `node app/server.mjs` and open the applicable URLs:

| Check | Command | Standalone Service |
| --- | --- | --- |
| New language | `http://localhost:5178/?demo=1&lang=de` | `http://localhost:5178/service/?demo=1&lang=de` |
| Regional formatting | `http://localhost:5178/?demo=1&lang=de-DE` | `http://localhost:5178/service/?demo=1&lang=de-DE` |
| Unsupported fallback (while no Japanese pack exists) | `http://localhost:5178/?demo=1&lang=ja` | `http://localhost:5178/service/?demo=1&lang=ja` |

Demo mode needs no Salesforce sign-in. Check all screens and action previews, drawers, charts, empty/error states, plurals (including zero and large counts), dates/money, accessibility labels and Agentforce controls. Check wide and narrow screens in Standard, SLDS light and SLDS dark; have a fluent reviewer check wording and clipping. Demo actions must remain demo actions.

Finally, with an authorized test org, omit `?lang=` and confirm the signed-in user's supported `LanguageLocaleKey` automatically selects the new pack, including on a return visit. Use a separate locale to check label/format independence. If diagnosing cached results, clear only `omc.lang` in the test origin's local storage and reload. Preserve existing read-only and service-action approval boundaries.

## Contribution checklist for people and AI assistants

In the language-support PR, include the chosen code, console scope, regional/direction limitations, runtime and tool registrations, complete generated packs and provenance, deployment mappings, translation conventions, fluent-review status and exact validation results. Update supported-language lists and the translate workflow for future English changes. For every later English edit, rerun status/check/apply for each supported app and language.

An AI task can be phrased as:

> Add German (`de`) UI support to [Command / standalone Service / both] using `docs/adding-a-language.md`. Inspect current registrations and tool targets first. Keep existing English keys and machine contracts stable. Generate packs and provenance through the sync tool, include deployment mappings, add the new language to coverage, and report full-suite, browser, build and fluent-review evidence. Do not claim an unperformed review or widen support to another app without stating why the shared tool needs adjustment.

For a documentation-only request, edit Markdown outside production directories only. Describe implementation limitations rather than implementing them as part of the documentation change.
