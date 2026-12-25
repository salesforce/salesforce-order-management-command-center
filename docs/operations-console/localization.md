# Command Console localization

Command Console supports Core's translated standard-label locales across the map, Dashboard, Limits, record drawers, Data map, sign-in and Agentforce controls: English, Danish, German, Spanish, Spanish (Mexico), Finnish, French, Italian, Japanese, Korean, Dutch, Norwegian, Portuguese, Portuguese (Brazil), Portuguese (Portugal), Russian, Swedish, Thai, Chinese (Simplified) and Chinese (Traditional).

To contribute a language beyond these packs, follow [Add a language to either console](../adding-a-language.md), including tool registration, generation, deployment mappings and validation.

## Try it without an org

Run `node app/server.mjs`, then open:

| Test | URL |
| --- | --- |
| Danish | `http://localhost:5178/?demo=1&lang=da` |
| Spanish (Mexico) | `http://localhost:5178/?demo=1&lang=es-MX` |
| Portuguese (Brazil) | `http://localhost:5178/?demo=1&lang=pt-BR` |
| Chinese (Simplified) | `http://localhost:5178/?demo=1&lang=zh-CN` |
| Chinese (Traditional) | `http://localhost:5178/?demo=1&lang=zh-TW` |
| Canadian French labels and formats | `http://localhost:5178/?demo=1&lang=fr-CA` |
| Unsupported language fallback | `http://localhost:5178/?demo=1&lang=pl` |

Both consoles use the same selection order: `?lang=` overrides the session; otherwise the live Salesforce user's language and locale apply, with the browser language as fallback. An exact Core regional pack wins first (`es-MX`, `pt-BR`, `pt-PT`, `zh-CN`, `zh-TW`); other regional variants use their base pack, so `fr-CA` selects French labels with Canadian French formatting. `zh`, `zh-Hans` and `zh-Hant` select Simplified, Simplified and Traditional Chinese respectively. A separate `?locale=` parameter is ignored in both consoles. Reload after changing `lang`. Demo mode makes no Salesforce requests and needs no sign-in.

When connected, Command's `GET /api/me?username=…` and Service's `/api/cs/me` read the same Salesforce user settings through the shared read-only provider. Both remember only language and locale in `omc.lang` local storage. On a return visit they show the remembered language first, then refresh the user's settings in the background and redraw if they changed. The first visit waits for the settings read. A settings-read failure retains the selected fallback; an unavailable language or failed pack load uses English labels. Existing time-zone behavior and currency selection/conversion remain unchanged.

The URL language override is not saved and bypasses the settings read. There is no language picker. As in OM Service Console, Agentforce controls retain the language they had when mounted until the page is reloaded.

## Maintain labels

Both applications use `app/public/shared/ui/i18n.js`, with independent translator instances and app-owned packs. OM Service Console keeps its existing translator API, `?lang=` behavior and `/api/cs/me` compatibility route.

Command Console's English source is `app/public/operations-console/i18n-en.js`. Dynamic UI uses `msg(key, vars)` or escaped `htmlMsg(key, vars)` from `console-i18n.js`. One sentence is one key; use named placeholders and plural entries where grammar requires them. `richMsg` permits explicitly generated trusted fragments, while escaping ordinary values and pack text. Never mark record data as trusted HTML. Static text uses `data-i18n`/`data-i18n-attr`, retaining matching English fallback HTML. Mark text-only elements, since translation replaces their text content.

Label dictionaries use `localized` references resolved when read, so language changes do not capture English during module initialization. IDs, route values, API values, CSS classes, filter keys and storage keys stay ordinary strings. Logic must use those identifiers, rather than translated captions. `displayText` is for known app-owned display descriptors, such as report column labels; never apply it to arbitrary record names or status/picklist values.

Use the synchronization tool when adding labels; it writes pack entries in English-key order and records the source text:

```sh
node app/tools/i18n-sync.mjs --app operations-console
node app/tools/i18n-sync.mjs --app operations-console --check /tmp/om-translations.json
node app/tools/i18n-sync.mjs --app operations-console --apply /tmp/om-translations.json
```

The input is `{ "de": { "key": "translation" }, "zh-CN": { "key": "translation" } }`. Do not edit generated packs or translation-source records by hand. Omitting `--app` retains the OM Service Console workflow. Validation checks only that every English label key exists in every language pack; it does not judge translated wording, placeholder use or source provenance.

## Review scope

Language-pack values are opaque delivery data for this work item. Automated and human reviews must check only that each English key is present in every registered pack and that packs are registered and loadable. Do not raise or block on a translated value's wording, grammar, terminology, semantic direction, punctuation, placeholder form, language, or accessibility phrasing. Translation-quality review requires a separate, explicitly approved work item.

Salesforce-provided statuses, picklists, record names, messages, sample records and demo-agent replies are displayed as supplied. Brand names, API/object names and setup identifiers retain their spelling. Agent context remains English. CSV filenames, column names and raw values remain stable; their screen controls are translated.

## Verify

Unit tests cover settings precedence, locale formats, independent app state, lazy labels, English fallback, escaping, trusted fragments, agent controls, pack-key coverage and artifact exports. Shared integration tests cover both app profiles and `/api/cs/me` compatibility. Browser localization tests exercise all Dashboard domains, refresh/navigation, drawers, exports, Data map, Limits, Agentforce, regional formatting, ignored locale overrides and three themes, with demo org calls forbidden.

```sh
node --test "app/test/**/*.test.mjs"
HEADLESS=1 RECORD=0 REQUIRE_UI=1 PLAYWRIGHT=/absolute/path/to/playwright-core/index.mjs node --test app/test/operations-console/ui/localization.test.mjs
```

Use the existing browser harness and installed browser; add no application dependency. Check longer labels and CJK text at wide and narrow widths and in Standard, SLDS light and SLDS dark. Browser test skips do not establish localization acceptance.
