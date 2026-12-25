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
// Each action offers its own change reasons (REASONS_BY_ACTION in om-reads.js): the pickers in the panels, not just the lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

installDom();
const { hooks } = await import("../../../public/service-center/ui.js");
const { PANELS } = await import("../../../public/service-center/order.js");
const { createDemo } = await import("../../../public/service-center/demo.js");

const walk = (v, out = []) => { if (Array.isArray(v)) v.forEach((x) => walk(x, out)); else if (v && typeof v === 'object') { out.push(v); (v.children || v.childNodes || []).forEach((c) => walk(c, out)); } return out; };
const reasonsShown = (panel, d, p) => {
  const sel = walk(panel.controls(null, d, p)).find((e) => e.tagName === 'SELECT' && e.getAttribute?.('aria-label') === 'Reason');
  assert.ok(sel, 'a Reason picker');
  return walk(sel).filter((e) => e.tagName === 'OPTION').map((o) => o.value).filter(Boolean);
};

test('Cancel, Adjust, Edit and Return each show their own reasons', async () => {
  const demo = createDemo({ latency: false });
  hooks.j = (url, opts) => demo.route(url, opts);
  hooks.render = () => {};
  const acc = demo.customers()[0].accountId, svc = await demo.route(`/api/service/customer/${acc}`);
  const d = await demo.route(`/api/cs/order/${svc.orders.find((o) => /fulfilled/i.test(o.Status)).Id}`);
  for (const kind of ['cancel', 'adjust', 'edit', 'return']) {
    assert.deepEqual(reasonsShown(PANELS[kind], d, { kind, f: PANELS[kind].init(d) }), d.reasonsFor[kind], kind);
  }
  assert.notDeepEqual(d.reasonsFor.cancel, d.reasonsFor.adjust);
  assert.ok(d.reasonsFor.cancel.includes('Duplicate Order') && !d.reasonsFor.cancel.includes('Damaged'));
  assert.ok(d.reasonsFor.return.includes('Damaged') && !d.reasonsFor.return.includes('Unknown'));
});
