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
import { existsSync, readdirSync, readFileSync } from "../../support/source-view.mjs";
import { frameUrl, frameHeight } from "../../../../org/service-app/force-app/main/default/lwc/orderConsole/frame.js";

// Order Console: OM Service Console's order page, with Agentforce, on an Order Summary record page (org/service-app's LWC orderConsole).
const read = (p) => readFileSync(new URL(`../../../../${p}`, import.meta.url), 'utf8');
const LWC = 'org/service-app/force-app/main/default/lwc/orderConsole';
const APP = 'https://acme--c.my.salesforce.app/app/c__SOM_Service';
const ID = '1Os000000000003CAA';

test('the frame opens OM Service Console at the record page\'s order, without its own top bar', () => {
  assert.equal(frameUrl(APP, ID), `${APP}?order=${ID}&embed=1`);
  assert.equal(frameUrl(APP, '1Os000000000003'), `${APP}?order=1Os000000000003&embed=1`);
  // No usable Id (App Builder's preview has none): OM Service Console's own start page, still framed.
  assert.equal(frameUrl(APP, undefined), `${APP}?embed=1`);
  assert.equal(frameUrl(APP, 'x"><script>'), `${APP}?embed=1`);
  // A pasted address keeps none of its own query or hash.
  assert.equal(frameUrl(`${APP}?order=001000000000000AAA&demo=1#/c/001000000000000AAA`, ID), `${APP}?order=${ID}&embed=1`);
});

test('the frame shows only a Multi-Framework app address', () => {
  for (const bad of [undefined, '', 'not a url', 'http://acme--c.my.salesforce.app/app/c__SOM_Service',
    'https://example.com/app/c__SOM_Service', 'https://acme--c.my.salesforce.app.example.com/app/c__SOM_Service',
    'https://acme--c.my.salesforce.app/services/apexrest/somservice/call', 'javascript:alert(1)']) {
    assert.equal(frameUrl(bad, ID), null, String(bad));
  }
});

test('the frame fills the window below it, unless the page sets a height', () => {
  // Agentforce's button sits at the bottom of the frame, so a frame taller than the window would hide it.
  assert.equal(frameHeight(0, 180, 1000), 1000 - 180 - 12);
  assert.equal(frameHeight(undefined, 180, 1000), 1000 - 180 - 12);
  assert.equal(frameHeight(null, -300, 900), 900 - 12, 'scrolled past: as tall as the window');
  assert.equal(frameHeight(0, 700, 800), 480, 'never squeezed below 480 px');
  assert.equal(frameHeight(900, 180, 1000), 900);
  assert.equal(frameHeight('1200', 180, 1000), 1200);
  assert.equal(frameHeight(200, 180, 1000), 480);
});

test('the component, the web tab and the trusted URL name the same app', () => {
  const meta = read(`${LWC}/orderConsole.js-meta.xml`);
  assert.match(meta, /<masterLabel>Order Console<\/masterLabel>/);
  assert.match(meta, /<target>lightning__RecordPage<\/target>/);
  assert.match(meta, /<object>OrderSummary<\/object>/);
  const fallback = meta.match(/name="serviceUrl"[^>]*default="([^"]+)"/)[1];
  assert.equal(read('org/service-app/force-app/main/default/tabs/SOM_Service_Web.tab-meta.xml').match(/<url>([^<]+)<\/url>/)[1], fallback);
  // Lightning frames only trusted URLs. Both apps are on one app domain, so the console's frames-only trusted URL covers this one.
  const site = read('org/console-app/force-app/main/default/cspTrustedSites/SOM_Console_App.cspTrustedSite-meta.xml');
  assert.equal(site.match(/<endpointUrl>([^<]+)<\/endpointUrl>/)[1], new URL(fallback).origin);
  assert.match(site, /<isApplicableToFrameSrc>true</);
  const description = site.match(/<description>([^<]+)<\/description>/)?.[1];
  assert.ok(description && description.length <= 255, 'Salesforce limits Trusted URL descriptions to 255 characters');
});

test('a page that carries Order Console sets every property', () => {
  // App Builder's defaults come from the page, not from the component. No page in the repo carries it yet.
  const fallback = read(`${LWC}/orderConsole.js-meta.xml`).match(/name="serviceUrl"[^>]*default="([^"]+)"/)[1];
  for (const dir of ['console-app', 'oms-app', 'service-app']) {
    const at = new URL(`../../../../org/${dir}/force-app/main/default/flexipages/`, import.meta.url);
    if (!existsSync(at)) continue;
    for (const f of readdirSync(at)) {
      const page = readFileSync(new URL(f, at), 'utf8');
      for (const inst of page.match(/<componentInstance>(?:(?!<\/componentInstance>)[\s\S])*<componentName>orderConsole<\/componentName>[\s\S]*?<\/componentInstance>/g) || []) {
        const prop = (n) => inst.match(new RegExp(`<name>${n}</name>\\s*<value>([^<]+)</value>`))?.[1];
        assert.equal(prop('serviceUrl'), fallback, f);
        assert.ok(Number(prop('height')) >= 0, f);
      }
    }
  }
});

test('the component frames OM Service Console as its own page, named for a screen reader', () => {
  const html = read(`${LWC}/orderConsole.html`), js = read(`${LWC}/orderConsole.js`);
  assert.match(html, /<iframe[^>]*src=\{src\}[^>]*title="Order Console"/);
  assert.match(js, /from '\.\/frame'/);
  // The resize listener goes when the component does.
  assert.match(js, /addEventListener\('resize'/);
  assert.match(js, /removeEventListener\('resize'/);
});

test('OM Service Console drops its top bar when it\'s framed with ?embed=1', () => {
  const app = read('app/public/service/app.js'), page = read('app/public/service/index.html');
  assert.match(app, /P\.get\('embed'\) === '1'/);
  assert.match(app, /document\.documentElement\.classList\.add\('embed'\)/);
  assert.match(page, /\.embed \.top\{display:none\}/);
  // It still opens the order from ?order= (start() in app.js): the customer comes from the order.
  assert.match(app, /const order = P\.get\('order'\)/);
  assert.match(app, /hashOf\.order\(d\.order\.AccountId, order\)/);
});
