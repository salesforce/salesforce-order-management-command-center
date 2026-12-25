/*
 * Copyright (c) 2026, Salesforce, Inc.
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, readdirSync } from "../../support/source-view.mjs";
import { buildService, splitInlineScripts, versionRefs } from "../../../tools/build-ui-bundle.mjs";

test('inline scripts become files in order, and script tags with src stay as they are', () => {
  const { html, files } = splitInlineScripts('<head><script src="a.js"></script><script>one()</script></head><body><script>\ntwo()\n</script></body>');
  assert.equal(html, '<head><script src="a.js"></script><script src="inline-1.js"></script></head><body><script src="inline-2.js"></script></body>');
  assert.deepEqual(files, ['one()', '\ntwo()\n']);
});

test('the real page has no inline script left after the split, and no inline event handlers (the app domain blocks both)', () => {
  const page = readFileSync(new URL("../../../public/operations-console/index.html", import.meta.url), 'utf8');
  const { html } = splitInlineScripts(page);
  assert.doesNotMatch(html, /<script( type="module")?>(?!<)/);
  assert.match(html, /<script type="module" src="inline-\d\.js"><\/script>/);
  assert.doesNotMatch(page, /<[a-z][^>]*\son(click|change|input|load|error|submit|key\w+)="/i);
});

test('both pages take their mode from om-mode.js, where the in-org mode is the Salesforce app domain (mode.test.mjs)', () => {
  const read = (p) => readFileSync(new URL(p, new URL("../../", import.meta.url)), 'utf8');
  assert.match(read('../public/index.html'), /import \{ DEMO, PLATFORM, BROWSER \} from '\.\/om-mode\.js';/);
  assert.match(read('../public/service/app.js'), /import \{ DEMO, PLATFORM, BROWSER, SERVICE_ONLY \} from '\.\.\/om-mode\.js';/);
  assert.match(read('../public/om-mode.js'), /\/\\\.my\\\.salesforce\\\.app\$\/i\.test\(hostname\)/);
});

test('every local script reference gets the build version, so a redeploy never runs cached files', () => {
  const page = '<script src="geo.js"></script><script src="inline-1.js"></script><script src="https://x.example/a.js"></script>';
  assert.equal(versionRefs(page, 'abc'), '<script src="geo.js?v=abc"></script><script src="inline-1.js?v=abc"></script><script src="https://x.example/a.js"></script>');
  const mod = "import { createCore } from './om-core.js';\nconst m = await import('./om-platform.js');\nimport x from './support/source-view.mjs';";
  assert.equal(versionRefs(mod, 'abc'), "import { createCore } from './om-core.js?v=abc';\nconst m = await import('./om-platform.js?v=abc');\nimport x from './support/source-view.mjs';");
});

test('OM Service Console: no inline scripts or handlers, no innerHTML, and the bundle flattens its parent imports', async () => {
  const { flattenParents } = await import("../../../tools/build-ui-bundle.mjs");
  const dir = new URL("../../../public/service-center/", import.meta.url);
  const page = readFileSync(new URL('index.html', dir), 'utf8');
  assert.doesNotMatch(page, /<script>(?!<)/);
  assert.doesNotMatch(page, /<[a-z][^>]*\son(click|change|input|load|error|submit|key\w+)="/i);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) assert.doesNotMatch(readFileSync(new URL(f, dir), 'utf8'), /\.(inner|outer)HTML\s*=|insertAdjacentHTML/, f);
  assert.equal(flattenParents("import('../om-browser.js'); import { x } from '../om-core.js'; import y from './ui.js';"),
    "import('./om-browser.js'); import { x } from './om-core.js'; import y from './ui.js';");
});

test('the console never loads the write layer: only the service page turns actions on', () => {
  const read = (p) => readFileSync(new URL(p, new URL("../../", import.meta.url)), 'utf8');
  const imports = /(from\s*|import\s*\(\s*)['"][^'"]*om-actions\.js['"]/;
  // The read model is om-core.js and the modules it's made of (om-core-*.js, om-http.js, om-rules.js); none may load the write layer.
  const model = readdirSync(new URL("../../../public/", import.meta.url)).filter((f) => /^om-core(-[\w-]+)?\.js$|^om-(http|rules)\.js$/.test(f));
  assert.ok(model.length > 3, model.join());
  for (const f of model) assert.doesNotMatch(read(`../public/${f}`), imports, f);
  assert.doesNotMatch(read('../public/index.html'), imports);
  assert.doesNotMatch(read('../public/index.html'), /enableActions/);
  assert.match(read('../public/service/app.js'), /enableActions\(\)/);
});

test('OM Service Console: every module the in-org bundle imports is in the bundle (it is flat, so a missing shared file breaks the page)', async () => {
  const { SHARED, flattenParents } = await import("../../../tools/build-ui-bundle.mjs");
  const dir = new URL("../../../public/service-center/", import.meta.url), pub = new URL("../../../public/", import.meta.url);
  const own = readdirSync(dir).filter((f) => f.endsWith('.js')), ships = new Set([...own, ...SHARED]);
  for (const [f, base] of [...own.map((f) => [f, dir]), ...SHARED.map((f) => [f, pub])]) {
    const code = flattenParents(readFileSync(new URL(f, base), 'utf8'));
    for (const [, name] of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"]\.\/([\w.-]+\.js)['"]/g)) assert.ok(ships.has(name), `${f} imports ${name}, which the bundle doesn't ship`);
  }
});

test('the design tokens: versioned like the scripts, flattened for OM Service Console, and shipped in its bundle', async () => {
  const { SHARED_CSS, flattenParents } = await import("../../../tools/build-ui-bundle.mjs");
  assert.equal(versionRefs('<link rel="stylesheet" href="tokens.css"><link href="https://x.example/a.css" rel="stylesheet">', 'abc'),
    '<link rel="stylesheet" href="tokens.css?v=abc"><link href="https://x.example/a.css" rel="stylesheet">');
  assert.equal(flattenParents('<link rel="stylesheet" href="../tokens.css">'), '<link rel="stylesheet" href="tokens.css">');
  const page = readFileSync(new URL("../../../public/service-center/index.html", import.meta.url), 'utf8');
  for (const [, f] of page.matchAll(/<link rel="stylesheet" href="\.\.\/([\w.-]+\.css)">/g)) assert.ok(SHARED_CSS.includes(f), `the page links ${f}, which the bundle doesn't ship`);
});

test('the Service bundle includes its resource policy and self-hosted type and preserves Salesforce framing', (t) => {
  const bundle = mkdtempSync(join(tmpdir(), 'om-service-csp-'));
  t.after(() => rmSync(bundle, { recursive: true, force: true }));
  buildService({ bundle });
  const read = (name, encoding) => readFileSync(join(bundle, 'src', name), encoding);
  const page = read('index.html', 'utf8');
  const policy = page.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  assert.ok(policy && policy.index < page.indexOf('<script'));
  const directives = new Map(policy[1].split('; ').map((part) => {
    const [name, ...values] = part.split(' ');
    return [name, values];
  }));
  for (const name of ['default-src', 'base-uri', 'object-src', 'form-action']) assert.deepEqual(directives.get(name), ["'none'"], name);
  for (const name of ['script-src', 'font-src']) assert.deepEqual(directives.get(name), ["'self'"], name);
  const inline = [...page.matchAll(/<style>([\s\S]*?)<\/style>/g)];
  assert.equal(inline.length, 1);
  const digest = createHash('sha256').update(inline[0][1]).digest('base64');
  assert.deepEqual(directives.get('style-src'), ["'self'", `'sha256-${digest}'`]);
  assert.doesNotMatch(page, /\sstyle\s*=/i);
  assert.deepEqual(directives.get('connect-src'), ["'self'", 'https://*.salesforce.com/services/', 'https://api.salesforce.com/einstein/ai-agent/v1/']);
  assert.deepEqual(directives.get('img-src'), ["'self'", 'https://*.my.site.com', 'https://*.my.salesforce.com', 'https://*.file.force.com']);
  assert.equal(directives.has('frame-ancestors'), false);
  assert.match(page, /<meta name="referrer" content="no-referrer">/);
  assert.match(page, /<link rel="stylesheet" href="archivo\.css\?v=[a-f0-9]+">/);
  assert.doesNotMatch(page, /fonts\.(?:googleapis|gstatic)\.com/);
  const fontNames = [...read('archivo.css', 'utf8').matchAll(/url\("(archivo[^"]*\.woff2)"\)/g)].map(([, file]) => file);
  assert.deepEqual(fontNames, ['archivo-vietnamese.woff2', 'archivo-latin-ext.woff2', 'archivo.woff2']);
  for (const file of fontNames) assert.equal(read(file).subarray(0, 4).toString('ascii'), 'wOF2');
  assert.match(read('archivo-OFL.txt', 'utf8'), /SIL Open Font License/);
});
