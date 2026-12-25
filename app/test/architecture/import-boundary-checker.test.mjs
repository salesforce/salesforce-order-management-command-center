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
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkImportBoundaries, moduleDependencies } from '../../tools/shared/check-import-boundaries.mjs';

const checker = fileURLToPath(new URL('../../tools/shared/check-import-boundaries.mjs', import.meta.url));
function fixture(t, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'om-boundaries-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const area of ['public', 'node']) for (const owner of ['operations-console', 'service-center', 'shared']) {
    fs.mkdirSync(path.join(root, 'app', area, owner), { recursive: true });
  }
  const put = (file, source) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, source);
  };
  for (const [file, source] of Object.entries(files)) put(file, source);
  return { root, put, check: () => checkImportBoundaries(root) };
}
const errors = (f) => f.check().failures.join('\n');

test('all current browser, HTML/CSS, Node and composition sources satisfy the standalone gate', () => {
  const result = checkImportBoundaries();
  assert.ok(result.checked > 100);
  assert.deepEqual(result.failures, []);
});

test('boundary checker accepts each app using its own modules, shared modules and Node built-ins', (t) => {
  const f = fixture(t, {
    'app/public/operations-console/view.js': "import './helper.mjs'; import '../shared/data.js';",
    'app/public/operations-console/helper.mjs': 'export {};',
    'app/public/service-center/app.js': "export * from '../shared/data.js';",
    'app/public/shared/data.js': 'export {};',
    'app/node/operations-console/server.mjs': "import 'node:http'; import '../../public/operations-console/view.js'; import '../shared/host.mjs';",
    'app/node/service-center/server.mjs': "import '../../public/service-center/app.js';",
    'app/node/shared/host.mjs': "import 'path'; import '../../public/shared/data.js'; import '../../public/source-layout.js';",
    'app/public/source-layout.js': 'export {};',
  });
  assert.equal(f.check().checked, 8);
  assert.deepEqual(f.check().failures, []);
});

test('both cross-app directions fail for static, side-effect, dynamic and re-export dependencies, even in unused modules', (t) => {
  const f = fixture(t, {
    'app/public/operations-console/view.js': 'export {};',
    'app/public/service-center/app.js': 'export {};',
  });
  for (const [owner, target] of [['operations-console', 'service-center/app.js'], ['service-center', 'operations-console/view.js']]) {
    for (const source of [`import { x } from '../${target}';`, `import '../${target}';`, `import('../${target}');`, `export * from '../${target}';`, `export { x } from '../${target}';`]) {
      f.put(`app/public/${owner}/unused.mjs`, source);
      assert.ok(errors(f).includes(`app/public/${owner}/unused.mjs -> app/public/${target}`), source);
    }
  }
});

test('indirect dependencies report the app-to-shared-to-forbidden chain', (t) => {
  const f = fixture(t, {
    'app/public/operations-console/index.html': '<script type="module" src="view.js"></script>',
    'app/public/operations-console/view.js': "import '../shared/helper.js';",
    'app/public/shared/helper.js': "export * from '../service-center/actions.js';",
    'app/public/service-center/actions.js': 'export {};',
  });
  assert.match(errors(f), /operations-console\/index.html -> app\/public\/operations-console\/view.js -> app\/public\/shared\/helper.js -> app\/public\/service-center\/actions.js/);
  assert.match(errors(f), /shared code may only depend on shared code/);
});

test('computed paths cannot masquerade as literal dynamic imports', () => {
  for (const source of ["import('./safe.js' + target)", "import('./safe.js'.concat(target))", "import('./safe.js', options)", 'import(`./${name}.js`)', 'import(target)', 'import(("./safe.js"))']) {
    assert.throws(() => moduleDependencies(source), /literal/);
  }
  assert.deepEqual(moduleDependencies("import('./safe.js'); import(`./other.js`); import.meta.url;"), ['./safe.js', './other.js']);
});

test('HTML inline scripts, script assets, stylesheets, images and CSS imports enforce ownership', (t) => {
  const f = fixture(t, {
    'app/public/service-center/app.js': 'export {};',
    'app/public/service-center/theme.css': '',
    'app/public/service-center/picture.svg': '<svg/>',
    'app/public/operations-console/own.css': '',
  });
  for (const html of [
    '<script type="module">import "../service-center/app.js";</script>',
    "<script src='../service-center/app.js'></script>",
    '<script src=../service-center/app.js></script>',
    '<link href="../service-center/theme.css" rel="stylesheet">',
    '<img src="../service-center/picture.svg">',
    '<style>body { background: url(../service-center/picture.svg) }</style>',
    '<div style="background:url(../service-center/picture.svg)"></div>',
    '<button onclick="import(\'../service-center/app.js\')">Open</button>',
  ]) {
    f.put('app/public/operations-console/index.html', html);
    assert.match(errors(f), /forbidden dependency/, html);
  }
  f.put('app/public/operations-console/index.html', '<link rel="stylesheet" href="own.css">');
  for (const css of ["@import '../service-center/theme.css';", '@import url("../service-center/theme.css");', 'body { background: url(../service-center/picture.svg) }']) {
    f.put('app/public/operations-console/own.css', css);
    assert.match(errors(f), /forbidden dependency/, css);
  }
});

test('legacy HTML asset names and query/fragment references resolve to canonical shared sources', (t) => {
  const f = fixture(t, {
    'app/public/operations-console/index.html': '<link rel="stylesheet" href="tokens.css?v=1"><script type="module">import "./om-mode.js?v=1#mode";</script>',
    'app/public/shared/transport/om-mode.js': 'export {};',
    'app/public/shared/ui/tokens.css': 'body { background: url(#gradient) }',
  });
  assert.deepEqual(f.check().failures, []);
  f.put('app/public/operations-console/index.html', '<script type="module">import "./service/app.js?v=2";</script>');
  f.put('app/public/service-center/app.js', 'export {};');
  assert.match(errors(f), /forbidden dependency/);
});

test('comments, navigation, API requests, font resources and data images are not module dependencies', (t) => {
  const f = fixture(t, {
    'app/public/operations-console/index.html': `<!-- <script src="../service-center/app.js"></script> -->
      <a href="/service/">Service</a><link rel="preconnect" href="https://fonts.googleapis.com">
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo">
      <img src="data:image/svg+xml;base64,PHN2Zy8+"><script>fetch('/api/orders');</script>
      <style>/* @import '../service-center/no.css'; */ body { font-family: "url(fake.png)" }</style>`,
  });
  assert.deepEqual(f.check().failures, []);
});

test('browser code cannot use Node, packages, tools, tests or compatibility facades', (t) => {
  const f = fixture(t, {
    'app/public/composition/om-core.js': 'export {};',
    'app/public/om-core.js': "export * from './composition/om-core.js';",
    'app/tools/internal/deploy.mjs': 'export {};',
    'app/test/fake.mjs': 'export {};',
    'app/node/shared/host.mjs': 'export {};',
  });
  for (const spec of ['node:fs', 'some-package', '../composition/om-core.js', '../om-core.js', '../../tools/internal/deploy.mjs', '../../test/fake.mjs', '../../node/shared/host.mjs']) {
    f.put('app/public/operations-console/view.js', `import '${spec}';`);
    assert.match(errors(f), /forbidden dependency/, spec);
  }
});

test('Node app boundaries and shared Node dependencies cannot reach another app', (t) => {
  const f = fixture(t, {
    'app/public/service-center/app.js': 'export {};',
    'app/node/service-center/server.mjs': 'export {};',
  });
  for (const [from, spec] of [
    ['app/node/operations-console/server.mjs', '../service-center/server.mjs'],
    ['app/node/operations-console/server.mjs', '../../public/service-center/app.js'],
    ['app/node/shared/host.mjs', '../../public/service-center/app.js'],
  ]) {
    f.put(from, `import '${spec}';`);
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
    assert.ok(errors(f).includes(`${from} -> ${target}`), from);
  }
});

test('only explicit composition files may compose declared app dependencies', (t) => {
  const f = fixture(t, {
    'app/server.mjs': "import './node/shared/host.mjs'; import './public/composition/om-core.js'; import './public/service-center/actions/om-actions.js';",
    'app/node/shared/host.mjs': 'export {};',
    'app/public/composition/om-core.js': "import '../service-center/data/om-core-cs.js'; import '../operations-console/data/currency-reports.js';",
    'app/public/operations-console/data/currency-reports.js': 'export {};',
    'app/public/service-center/actions/om-actions.js': 'export {};',
    'app/public/service-center/data/om-core-cs.js': 'export {};',
  });
  assert.deepEqual(f.check().failures, []);
  f.put('app/public/composition/new-facade.js', "import '../service-center/actions/om-actions.js';");
  assert.match(errors(f), /unapproved composition/);
  f.put('app/public/composition/new-facade.js', 'export {};');
  f.put('app/public/composition/om-core.js', "import '../service-center/actions/om-actions.js';");
  assert.match(errors(f), /forbidden dependency/);
});

test('unresolved, encoded cross-app and symlink dependencies fail closed', (t) => {
  const f = fixture(t, { 'app/public/service-center/app.js': 'export {};' });
  f.put('app/public/operations-console/view.js', "import './missing.js';");
  assert.match(errors(f), /missing local dependency/);
  f.put('app/public/operations-console/view.js', "import '../%73ervice-center/app.js?x=1';");
  assert.match(errors(f), /forbidden dependency/);
  f.put('app/public/operations-console/view.js', "import './..%2fservice-center/app.js';");
  assert.match(errors(f), /forbidden dependency/);
  f.put('app/public/operations-console/view.js', "import './alias.js';");
  fs.symlinkSync('../service-center/app.js', path.join(f.root, 'app/public/operations-console/alias.js'));
  assert.match(errors(f), /symlink/);
});

test('escaped CSS dependency keywords and entity-encoded inline styles fail inspection', (t) => {
  const f = fixture(t, { 'app/public/operations-console/view.css': '@\\69mport "../service-center/theme.css";' });
  assert.match(errors(f), /does not support escapes/);
  f.put('app/public/operations-console/view.css', '');
  f.put('app/public/operations-console/index.html', '<div style="background:&#117;rl(../service-center/picture.svg)"></div>');
  assert.match(errors(f), /must not use HTML entities/);
  f.put('app/public/operations-console/index.html', '<script type="mod&#117;le">import "../service-center/app.js";</script>');
  assert.match(errors(f), /must not use HTML entities/);
});

test('CommonJS and other uninspected executable dependencies cannot hide cross-app imports', (t) => {
  const f = fixture(t, {
    'app/node/operations-console/server.mjs': "import './helper.cjs';",
    'app/node/operations-console/helper.cjs': "import('../service-center/other.mjs');",
    'app/node/service-center/other.mjs': 'export {};',
  });
  assert.match(errors(f), /unsupported executable dependency.*helper\.cjs/);
  for (const name of ['helper', 'helper.txt', 'helper.node', 'helper.CJS']) {
    f.put('app/node/operations-console/server.mjs', `import './${name}';`);
    f.put(`app/node/operations-console/${name}`, "import('../service-center/other.mjs');");
    assert.ok(errors(f).includes(`unsupported executable dependency ./${name}`), name);
  }
  f.put('app/public/operations-console/index.html', '<script src="helper.txt"></script>');
  f.put('app/public/operations-console/helper.txt', "import('../service-center/other.js');");
  assert.match(errors(f), /unsupported executable dependency helper\.txt/);
});

test('script and style tags inspect their event and style attributes before consuming the raw body', (t) => {
  const f = fixture(t, {
    'app/public/operations-console/own.js': 'export {};',
    'app/public/service-center/other.js': 'export {};',
    'app/public/service-center/picture.svg': '<svg/>',
  });
  for (const source of [
    '<script type="module" src="./own.js" onload="import(\'../service-center/other.js\')"></script>',
    '<script onerror="import(\'../service-center/other.js\')">const x = 1;</script>',
    '<style onload="import(\'../service-center/other.js\')">body {}</style>',
    '<script src="own.js" style="background:url(../service-center/picture.svg)"></script>',
    '<style style="background:url(../service-center/picture.svg)">body {}</style>',
  ]) {
    f.put('app/public/operations-console/index.html', source);
    assert.match(errors(f), /forbidden dependency/, source);
  }
  f.put('app/public/operations-console/index.html', '<script src="own.js" onload="import(\'./own.js\')"></script>');
  assert.deepEqual(f.check().failures, []);
});

test('CSS dependency parsing preserves quoted content, whitespace, comments and literal URLs', (t) => {
  const f = fixture(t, {
    'app/public/operations-console/style.css': `/* url(missing.png) */
      @import "own.css"; @import url( 'own.css' ) screen;
      body { background: URL( picture.svg ); content: "escaped\\" url(missing.png)"; }
      a { background: url("picture.svg"); } b { background: url('picture.svg'); }`,
    'app/public/operations-console/own.css': '',
    'app/public/operations-console/picture.svg': '<svg/>',
  });
  assert.deepEqual(f.check().failures, []);
  for (const source of ['body { background: url("picture.svg" extra) }', 'body { background: url(picture.svg extra) }', '@import;', '/* unclosed', 'body { content: "unclosed; }']) {
    f.put('app/public/operations-console/style.css', source);
    assert.notDeepEqual(f.check().failures, [], source);
  }
});

test('HTML attributes preserve quoting, booleans and the first duplicate dependency value', (t) => {
  const f = fixture(t, {
    'app/public/operations-console/own.js': 'export {};',
    'app/public/service-center/other.js': 'export {};',
  });
  for (const source of [
    '<script defer type=module src=own.js data-label="a > b"></script>',
    "<script async data-label='a = b' SRC = 'own.js'></script>",
  ]) {
    f.put('app/public/operations-console/index.html', source);
    assert.deepEqual(f.check().failures, [], source);
  }
  f.put('app/public/operations-console/index.html', '<script src="../service-center/other.js" src="own.js"></script>');
  assert.match(errors(f), /forbidden dependency/);
});

test('long malformed CSS URLs and HTML attributes terminate without regex backtracking', (t) => {
  const f = fixture(t, { 'app/public/operations-console/style.css': 'body { background:url(' + ' '.repeat(200000) });
  const run = () => spawnSync(process.execPath, [checker, f.root], { encoding: 'utf8', timeout: 5000 });
  const css = run();
  assert.equal(css.error, undefined, css.error?.message);
  assert.equal(css.status, 1);
  assert.match(css.stderr, /CSS dependenc/);
  f.put('app/public/operations-console/style.css', '');
  f.put('app/public/operations-console/index.html', '<div ' + 'x'.repeat(200000) + '></div><script src="../service-center/other.js"></script>');
  f.put('app/public/service-center/other.js', 'export {};');
  const html = run();
  assert.equal(html.error, undefined, html.error?.message);
  assert.equal(html.status, 1);
  assert.match(html.stderr, /forbidden dependency/);
});

test('checker CLI succeeds, rejects a real violating fixture, and rejects an invalid source root', (t) => {
  const f = fixture(t, { 'app/public/operations-console/view.js': 'export {};' });
  const run = (root) => spawnSync(process.execPath, [checker, root], { encoding: 'utf8' });
  assert.equal(run(f.root).status, 0);
  f.put('app/public/operations-console/view.js', "import '../service-center/app.js';");
  f.put('app/public/service-center/app.js', 'export {};');
  const failed = run(f.root);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /operations-console\/view.js -> app\/public\/service-center\/app.js/);
  assert.match(failed.stderr, /own app or shared code/);
  assert.equal(run(path.join(f.root, 'missing')).status, 1);
});

test('both pipelines run the standalone gate before dependency/browser installation', () => {
  const command = 'node app/tools/shared/check-import-boundaries.mjs';
  const workflow = fs.readFileSync(new URL('../../../.github/workflows/test.yml', import.meta.url), 'utf8');
  assert.ok(workflow.includes('- name: Import boundaries'));
  assert.ok(workflow.indexOf(command) > workflow.indexOf('node app/tools/check-syntax.mjs'));
  assert.ok(workflow.indexOf(command) < workflow.indexOf('npx -y eslint'));
  const strataURL = new URL('../../../.strata.yml', import.meta.url);
  // The internal pipeline is intentionally absent from public release archives.
  if (fs.existsSync(strataURL)) {
    const pipeline = fs.readFileSync(strataURL, 'utf8');
    assert.ok(pipeline.includes(command));
    assert.ok(pipeline.indexOf(command) > pipeline.indexOf('node app/tools/check-syntax.mjs'));
    assert.ok(pipeline.indexOf(command) < pipeline.indexOf('npm install --prefix coverage'));
    assert.match(pipeline.slice(pipeline.indexOf(command), pipeline.indexOf(command) + 190), /exit 1/);
  }
});
