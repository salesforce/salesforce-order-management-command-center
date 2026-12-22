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
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDeployMetadata } from '../../../../org/check-deploy-metadata.mjs';

const root = new URL('../../../../', import.meta.url);
const command = fileURLToPath(new URL('org/check-deploy-metadata.mjs', root));
const cspFile = 'org/console-app/force-app/main/default/cspTrustedSites/SOM_Console_App.cspTrustedSite-meta.xml';

test('deployment preflight fails for unresolved credentials, callbacks, trusted sites, tabs and frame defaults', (t) => {
  const fixtures = mkdtempSync(path.join(tmpdir(), 'om-deploy-metadata-'));
  t.after(() => rmSync(fixtures, { recursive: true, force: true }));
  const onlyClasses = path.join(fixtures, 'classes');
  mkdirSync(onlyClasses);
  writeFileSync(path.join(onlyClasses, 'Bridge.cls-meta.xml'), '<ApexClass/>');
  const files = {
    'Self.namedCredential-meta.xml': '<parameterValue>https://yourdomain.my.salesforce.com</parameterValue>',
    'Self.ecaGlblOauth-meta.xml': '<callbackUrl>https://YOUR_MY_DOMAIN.my.salesforce.com/services/authcallback/Self</callbackUrl>',
    'Console.cspTrustedSite-meta.xml': '<endpointUrl>https://yourdomain--c.my.salesforce.app</endpointUrl><isActive>false</isActive>',
    'Console.tab-meta.xml': '<url>https://yourdomain--c.my.salesforce.app/app/c__SOM_Console</url>',
    'console.js-meta.xml': '<property name="consoleUrl" default="https://yourdomain--c.my.salesforce.app/app/c__SOM_Console"/>',
  };
  for (const [file, value] of Object.entries(files)) writeFileSync(path.join(fixtures, file), value);
  const result = spawnSync(process.execPath, [command, fixtures], { encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Replace the My Domain placeholder before deploying/);
  for (const file of Object.keys(files)) assert.ok(result.stderr.includes(file), file);
  assert.doesNotMatch(result.stderr, /https?:\/\//);
  assert.equal(checkDeployMetadata([onlyClasses]), 1);

  const notes = '<description>Replace yourdomain with the target org</description>\n<!-- <url>https://yourdomain.my.salesforce.com</url> -->';
  for (const [file, value] of Object.entries(files)) {
    writeFileSync(path.join(fixtures, file), notes + value.replace(/yourdomain|your_my_domain/i, 'configured'));
  }
  const configured = spawnSync(process.execPath, [command, fixtures], { encoding: 'utf8' });
  assert.equal(configured.status, 0, configured.stderr);
  assert.match(configured.stdout, /Checked 6 Salesforce metadata files/);
});

test('the checked-in Console trusted site ships inactive and its placeholder blocks deployment', () => {
  const file = new URL(cspFile, root);
  assert.match(readFileSync(file, 'utf8'), /<isActive>false<\/isActive>/);
  assert.throws(() => checkDeployMetadata([fileURLToPath(file)]), /SOM_Console_App\.cspTrustedSite-meta\.xml/);
});

test('deployment preflight reads decoded XML values and skips prose, comments and unrelated attributes', (t) => {
  const fixtures = mkdtempSync(path.join(tmpdir(), 'om-deploy-xml-'));
  t.after(() => rmSync(fixtures, { recursive: true, force: true }));
  const file = path.join(fixtures, 'Console.tab-meta.xml');
  const write = (content) => writeFileSync(file, `<Metadata xmlns:m="urn:metadata">${content}</Metadata>`);
  for (const value of [
    '<m:url><![CDATA[https://yourdomain--c.my.salesforce.app]]></m:url>',
    '<url>http&#115;:&#47;&#x2f;your&#x64;omain.my.salesforce.com</url>',
    '<callbackUrl>https://your<!-- explanation -->domain.my.salesforce.com</callbackUrl>',
    "<property name='consoleUrl' default = 'https://your&#95;my&#95;domain.my.salesforce.com'/>",
  ]) {
    write(value);
    assert.throws(() => checkDeployMetadata([file]), /Replace the My Domain placeholder/, value);
  }

  write(`
    <description><![CDATA[<!-- <url>https://yourdomain.my.salesforce.com</url>]]></description>
    <!-- <url>https://yourdomain.my.salesforce.com</url> -->
    <property description="Documentation > default='https://yourdomain.my.salesforce.com'" default="https://configured.my.salesforce.com?x=1&amp;y=2"/>
    <url><![CDATA[https://configured.my.salesforce.com/start]]></url>
  `);
  assert.equal(checkDeployMetadata([file]), 1);
});

test('deployment preflight reports the relative file path for malformed comments and unsupported declarations', (t) => {
  const fixtures = mkdtempSync(path.join(tmpdir(), 'om-deploy-xml-'));
  t.after(() => rmSync(fixtures, { recursive: true, force: true }));
  const source = 'metadata';
  const relative = `${source}/Console.tab-meta.xml`;
  mkdirSync(path.join(fixtures, source));
  const run = (xml) => {
    writeFileSync(path.join(fixtures, relative), xml);
    return spawnSync(process.execPath, [command, source], { cwd: fixtures, encoding: 'utf8' });
  };
  const comment = run('<Metadata><!-- unfinished comment');
  assert.equal(comment.status, 1);
  assert.match(comment.stderr, /Unclosed metadata comment in metadata[\\/]Console\.tab-meta\.xml/);

  const declaration = run('<!DOCTYPE Metadata><Metadata/>');
  assert.equal(declaration.status, 1);
  assert.match(declaration.stderr, /Unsupported XML declaration in metadata[\\/]Console\.tab-meta\.xml/);
});

test('deployment preflight detects malformed scanned XML and accepts a closed processing instruction', (t) => {
  const fixtures = mkdtempSync(path.join(tmpdir(), 'om-deploy-xml-'));
  t.after(() => rmSync(fixtures, { recursive: true, force: true }));
  const file = path.join(fixtures, 'Console.tab-meta.xml');
  for (const [xml, error] of [
    ['<Metadata><![CDATA[still open', /Unclosed metadata CDATA section/],
    ['<?xml version="1.0"', /Unclosed metadata processing instruction/],
    ['<Metadata><property default="still open', /Malformed metadata tag/],
    ['<Metadata><property default="quoted"', /Malformed metadata tag/],
    ['<Metadata><property default=unquoted/>', /Malformed metadata tag/],
    ['<Metadata><property <another/>', /Malformed metadata tag/],
    ['<Metadata></other>', /Mismatched metadata element/],
    ['<Metadata>', /Unclosed metadata element/],
    ['<Metadata><url>&#x110000;</url></Metadata>', /Invalid XML character reference/],
  ]) {
    writeFileSync(file, xml);
    assert.throws(() => checkDeployMetadata([file]), error, xml);
  }

  writeFileSync(file, '<?xml version="1.0"?><Metadata><url>https://configured.my.salesforce.com</url></Metadata>');
  assert.equal(checkDeployMetadata([file]), 1);
});

test('deployment preflight scans long quoted values and recognizes tag boundaries', (t) => {
  const fixtures = mkdtempSync(path.join(tmpdir(), 'om-deploy-xml-'));
  t.after(() => rmSync(fixtures, { recursive: true, force: true }));
  const file = path.join(fixtures, 'Console.js-meta.xml');
  const notes = 'See the setup guide > app URL &quot;example&quot;. '.repeat(2000);
  const writeDefaults = (domain) => writeFileSync(file, `<Metadata>
    <property label='${notes}' default
      = "https://${domain}--c.my.salesforce.app/start?x=1&amp;y=2" />
    <url><![CDATA[https://configured.my.salesforce.com/path?a > b]]></url >
  </Metadata>`);

  writeDefaults('yourdomain');
  assert.throws(() => checkDeployMetadata([file]), /Replace the My Domain placeholder/);
  writeDefaults('configured');
  assert.equal(checkDeployMetadata([file]), 1);
});
