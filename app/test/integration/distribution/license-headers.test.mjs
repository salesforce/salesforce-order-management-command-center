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
// The Apache-2.0 header OSPO asks for (app/tools/license-headers.mjs): every file a release carries that takes comments has it,
// in the place its format allows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { addHeader, hasHeader, missingHeaders, releaseFiles, styleFor } from '../../../tools/license-headers.mjs';

let git = true;
try { execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: import.meta.dirname, stdio: 'ignore' }); } catch { git = false; }

test('every release file that takes comments has the header', { skip: !git && 'not a git checkout' }, () => {
  assert.ok(releaseFiles().length > 300, 'the release file list looks too short');
  assert.deepEqual(missingHeaders(), [], 'run: node app/tools/license-headers.mjs --write');
});

test('each format gets its own comment style', () => {
  assert.equal(styleFor('app/public/om-core.js'), 'block');
  assert.equal(styleFor('app/tools/build-artifact.mjs'), 'block');
  assert.equal(styleFor('org/x/classes/A.cls'), 'block');
  assert.equal(styleFor('app/public/theme.css'), 'block');
  assert.equal(styleFor('.github/workflows/test.yml'), 'hash');
  assert.equal(styleFor('.gitignore'), 'hash');
  assert.equal(styleFor('app/public/index.html'), 'html');
  assert.equal(styleFor('org/x/lwc/frame/frame.html'), 'lwc');
  assert.equal(styleFor('org/x/classes/A.cls-meta.xml'), 'metadata-xml');
  assert.equal(styleFor('org/x/force-app/main/default/objects/A__c/fields/B__c.field-meta.xml'), 'metadata-xml');
  assert.equal(styleFor('org/x/manifest/package.xml'), 'xml');
  for (const f of ['package.json', 'README.md', 'NOTICE', 'LICENSE.txt', 'app/tools/playwright-core.version']) assert.equal(styleFor(f), null, f);
});

test('the header goes after a shebang, an XML declaration and a doctype, and inside an LWC template', () => {
  const js = addHeader('#!/usr/bin/env node\nconsole.log(1);\n', 'block');
  assert.match(js, /^#!\/usr\/bin\/env node\n\/\*\n \* Copyright \(c\) 2026, Salesforce, Inc\.\n/);
  assert.match(js, / \*\/\nconsole\.log\(1\);\n$/);

  const xml = addHeader('<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass/>\n', 'xml');
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<!--\n {2}Copyright/);
  assert.match(xml, /-->\n<ApexClass\/>\n$/);

  const html = addHeader('<!doctype html>\n<html lang="en">\n', 'html');
  assert.match(html, /^<!doctype html>\n<!--\n/);

  const lwc = addHeader('<template>\n    <div></div>\n</template>\n', 'lwc');
  assert.match(lwc, /^<template>\n {4}<!--\n {6}Copyright/);
  assert.match(lwc, / {4}-->\n {4}<div><\/div>\n<\/template>\n$/);

  const yml = addHeader('name: Tests\n', 'hash');
  assert.match(yml, /^# Copyright \(c\) 2026, Salesforce, Inc\.\n# SPDX-License-Identifier: Apache-2\.0\n#\n/);
  assert.match(yml, /# limitations under the License\.\nname: Tests\n$/);
});

test('Salesforce metadata headers go inside normal and self-closing roots', () => {
  const field = '<?xml version="1.0" encoding="UTF-8"?>\n<CustomField xmlns="http://soap.sforce.com/2006/04/metadata">\n    <fullName>Active__c</fullName>\n</CustomField>\n';
  const once = addHeader(field, 'metadata-xml');
  assert.match(once, /\?>\n<CustomField [^\n]+>\n {4}<!--\n/);
  assert.match(once, / {4}-->\n {4}<fullName>Active__c<\/fullName>\n<\/CustomField>\n$/);
  assert.equal(addHeader(once, 'metadata-xml'), once);

  const empty = addHeader('<?xml version="1.0"?>\r\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata" />\r\n', 'metadata-xml');
  assert.match(empty, /\?>\r\n<ApexClass [^\r\n]+>\r\n {4}<!--\r\n/);
  assert.match(empty, / {4}-->\r\n<\/ApexClass>\r\n$/);

  const opening = '<?xml version="1.0"?>\n<!-- existing note -->\n<CustomField sample="A>B" other=\'C>D\'>';
  const withAttributes = addHeader(`${opening}<fullName>Active__c</fullName></CustomField>`, 'metadata-xml');
  assert.ok(withAttributes.startsWith(`${opening}\n    <!--\n`));
  assert.ok(withAttributes.endsWith('-->\n<fullName>Active__c</fullName></CustomField>'));
});

test('metadata header checking and rewriting agree after a long XML preamble', () => {
  const style = 'metadata-xml';
  const before = `<?xml version="1.0"?>\n<!-- ${'x'.repeat(1600)} -->\n<CustomField>\n</CustomField>\n`;
  assert.equal(hasHeader(before, style), false);
  const once = addHeader(before, style);
  assert.ok(once.indexOf('SPDX-License-Identifier') > 1500);
  assert.ok(hasHeader(once, style));
  assert.equal(addHeader(once, style), once);
});

test('a file that already has the header is left alone', () => {
  const once = addHeader('const a = 1;\n', 'block');
  assert.ok(hasHeader(once));
  assert.equal(addHeader(once, 'block'), once);
});

test('the classic agent metadata keeps its license headers inside the XML roots after a refresh', () => {
  const repo = new URL('../../../../', import.meta.url);
  const directory = 'org/agent/force-app/main/default/bots/OM_Console_Assistant_Classic';
  for (const [file, root] of [
    ['OM_Console_Assistant_Classic.bot-meta.xml', 'Bot'],
    ['v1.botVersion-meta.xml', 'BotVersion'],
  ]) {
    const path = `${directory}/${file}`;
    const style = styleFor(path);
    const source = readFileSync(new URL(path, repo), 'utf8');
    const [declaration, openingTag, commentStart] = source.split('\n', 3);
    assert.match(declaration, /^<\?xml /, file);
    assert.ok(openingTag.startsWith(`<${root} `), file);
    assert.equal(commentStart, '    <!--', file);
    assert.ok(hasHeader(source, style), file);

    const refreshed = source.replace(/\n {4}<!--\n[\s\S]*?\n {4}-->\n/, '\n');
    assert.equal(hasHeader(refreshed, style), false, file);
    const regenerated = addHeader(refreshed, style);
    assert.ok(regenerated.startsWith(`${declaration}\n${openingTag}\n    <!--\n`), file);
    assert.ok(hasHeader(regenerated, style), file);
    assert.equal(addHeader(regenerated, style), regenerated, file);
  }
});
