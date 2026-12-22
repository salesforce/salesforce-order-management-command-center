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
import { applicationSources, coverageReport, lcovLines, writeCoverageReport } from '../../../tools/shared/coverage-report.mjs';

const root = '/fixture';
const command = 'app/public/operations-console/view.js', service = 'app/public/service-center/app.js', shared = 'app/public/shared/ui.js';
const lcov = (file, lines) => `SF:${file}\n${lines.map(([l, n]) => `DA:${l},${n}`).join('\n')}\nend_of_record\n`;
const pipeline = new URL('../../../../.strata.yml', import.meta.url);
if (fs.existsSync(pipeline)) test('CI gives the browser user ownership of the summary output before generating it', () => {
  const source = fs.readFileSync(pipeline, 'utf8');
  const generate = source.indexOf('node app/tools/shared/coverage-report.mjs coverage/lcov.info coverage/ui.lcov coverage/by-app.json');
  assert.ok(generate > 0, 'report consumes the original separate execution layers');
  for (const setup of [': > coverage/by-app.json', 'chown 7447:1001 coverage/by-app.json', 'chmod 0644 coverage/by-app.json']) {
    assert.ok(source.indexOf(setup) >= 0 && source.indexOf(setup) < generate, 'browser container must be able to write ' + setup);
  }
});
test('app coverage separates browser from unit execution and keeps uncollected files visible', () => {
  const r = coverageReport([command, service, shared], {
    unit: lcov(shared, [[1, 1], [2, 0]]), browser: lcov(service, [[3, 1], [4, 1]]) + lcov('app/test/test.mjs', [[1, 100]]),
  }, root);
  assert.equal(r.layers.unit.shared.linePercent, 50);
  assert.equal(r.layers.browser.service.linePercent, 100);
  assert.equal(r.layers.unit.service.linePercent, null);
  assert.equal(r.layers.browser.command.totalFiles, 1);
  assert.equal(r.layers.browser.command.uncollectedFiles, 1);
  assert.deepEqual(r.layers.browser.command.files[0], { file: command, collected: false, coveredLines: null, totalLines: null });
  assert.equal(r.layers.browser.shared.collectedFiles, 0, 'unit execution cannot inflate browser coverage');
  assert.equal(Object.values(r.layers.browser).reduce((n, g) => n + g.totalFiles, 0), 3, 'tool/test files cannot inflate application coverage');
});
test('coverage merging handles repeated records relative paths file URLs and uncovered counters', () => {
  const input = lcov(command, [[1, 0], [2, 0]]) + lcov('file:///fixture/' + command, [[1, 2], [3, 0]]);
  assert.deepEqual([...lcovLines(input, root).get(command)], [[1, 2], [2, 0], [3, 0]]);
  assert.equal(coverageReport([command, command], { unit: input }, root).layers.unit.command.linePercent, 33.33);
  for (const bad of ['DA:1,2', 'SF:x\nDA:0,1', 'SF:x\nDA:1,-1', 'SF:x\nDA:1,NaN']) assert.throws(() => lcovLines(bad, root), /Invalid LCOV/);
});
test('application inventory includes unloaded nested modules and inline entry points but excludes compatibility and design copies', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-owners-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = [command, service, shared, 'app/public/composition/core.js', 'app/public/source-layout.js', 'app/public/service/legacy.js', 'app/public/service-center/designs/study.js', 'app/public/service-center/index.html', 'app/public/operations-console/index.html'];
  for (const file of files) { const p = path.join(dir, file); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, ''); }
  fs.writeFileSync(path.join(dir, 'app/public/operations-console/index.html'), '<script type="module">const boot = true;</script>');
  fs.writeFileSync(path.join(dir, 'app/public/service-center/index.html'), '<script src="app.js"></script>');
  const inventory = applicationSources(dir);
  assert.equal(inventory.length, 6);
  assert.ok(inventory.includes('app/public/operations-console/index.html'));
  assert.ok(!inventory.includes('app/public/service-center/index.html'), 'documents without inline code have no JavaScript counters');
  assert.ok(!inventory.some((f) => /legacy|study/.test(f)));
  const unit = path.join(dir, 'unit.lcov'), browser = path.join(dir, 'browser.lcov'), output = path.join(dir, 'out/summary.json');
  fs.writeFileSync(unit, lcov(command, [[1, 1]])); fs.writeFileSync(browser, '');
  const r = writeCoverageReport(unit, browser, output, dir);
  assert.equal(r.layers.browser.service.uncollectedFiles, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), r);
  assert.throws(() => writeCoverageReport(path.join(dir, 'missing'), browser, output, dir), /ENOENT/);
});
