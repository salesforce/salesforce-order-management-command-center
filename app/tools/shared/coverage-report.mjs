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
// App-owned line coverage by execution layer. Uncollected files stay visible in the file denominator.
// A missing report is an error. An uncollected file has unknown line coverage, never invented hit counts.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_URL } from '../../public/source-layout.js';

const ROOT = fileURLToPath(new URL('..', APP_URL));
export function applicationSources(root = ROOT) {
  const files = [];
  function walk(relative) {
    const dir = path.join(root, relative);
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['design', 'designs'].includes(entry.name)) continue;
      const file = relative + '/' + entry.name;
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && (file.endsWith('.js') || entry.name === 'index.html' && /<script\b(?![^>]*\bsrc\s*=)[^>]*>\s*\S/i.test(fs.readFileSync(path.join(root, file), 'utf8')))) files.push(file);
    }
  }
  for (const dir of ['operations-console', 'service-center', 'shared', 'composition']) walk('app/public/' + dir);
  if (fs.existsSync(path.join(root, 'app/public/source-layout.js'))) files.push('app/public/source-layout.js');
  return files.sort();
}
const owner = (file) => file.startsWith('app/public/operations-console/') ? 'command' : file.startsWith('app/public/service-center/') ? 'service' : 'shared';
export function lcovLines(source, root = ROOT) {
  const files = new Map(); let lines;
  for (const row of source.split(/\r?\n/)) {
    if (row.startsWith('SF:')) {
      const name = row.slice(3), absolute = name.startsWith('file:') ? fileURLToPath(name) : path.resolve(root, name);
      const file = path.relative(root, absolute).split(path.sep).join('/');
      if (!files.has(file)) files.set(file, new Map());
      lines = files.get(file);
    } else if (row.startsWith('DA:')) {
      const [line, count] = row.slice(3).split(',').map(Number);
      if (!lines || !Number.isInteger(line) || line < 1 || !Number.isFinite(count) || count < 0) throw new Error('Invalid LCOV line: ' + row);
      lines.set(line, (lines.get(line) || 0) + count);
    } else if (row === 'end_of_record') lines = null;
  }
  return files;
}
export function coverageReport(inventory, layers, root = ROOT) {
  const report = { note: 'Line rates describe collected files only. Files without counters remain listed as uncollected; absence is not proof that code was never executed.', layers: {} };
  for (const [layer, source] of Object.entries(layers)) {
    const records = lcovLines(source, root);
    const groups = Object.fromEntries(['command', 'service', 'shared'].map((name) => [name, { files: [], totalFiles: 0, collectedFiles: 0, coveredLines: 0, totalLines: 0 }]));
    for (const file of [...new Set(inventory)].sort()) {
      const group = groups[owner(file)], lines = records.get(file);
      const collected = !!lines?.size;
      const covered = collected ? [...lines.values()].filter((n) => n > 0).length : null;
      group.files.push({ file, collected, coveredLines: covered, totalLines: collected ? lines.size : null });
      group.totalFiles++;
      if (collected) { group.collectedFiles++; group.coveredLines += covered; group.totalLines += lines.size; }
    }
    for (const group of Object.values(groups)) {
      group.uncollectedFiles = group.totalFiles - group.collectedFiles;
      group.linePercent = group.totalLines ? +(100 * group.coveredLines / group.totalLines).toFixed(2) : null;
    }
    report.layers[layer] = groups;
  }
  return report;
}
export function writeCoverageReport(unitFile, browserFile, destination, root = ROOT) {
  const report = coverageReport(applicationSources(root), { unit: fs.readFileSync(unitFile, 'utf8'), browser: fs.readFileSync(browserFile, 'utf8') }, root);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, JSON.stringify(report, null, 2) + '\n');
  for (const [layer, groups] of Object.entries(report.layers)) for (const [app, g] of Object.entries(groups)) {
    console.log(`${layer} / ${app}: ${g.collectedFiles}/${g.totalFiles} files collected, ${g.uncollectedFiles} uncollected; ${g.coveredLines}/${g.totalLines} recorded lines covered (${g.linePercent ?? 'n/a'}%)`);
  }
  console.log(report.note + ' Full file inventory: ' + destination);
  return report;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 5) throw new Error('Usage: coverage-report.mjs <unit.lcov> <browser.lcov> <summary.json>');
  writeCoverageReport(...process.argv.slice(2));
}
