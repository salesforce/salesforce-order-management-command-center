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
// Every order action's panel draws, on every sample order it's open on, the way the page draws it (renderWork in
// service/order.js): first as it opens, then with a quantity typed into its table. A panel that throws while drawing leaves
// the order page blank, and nothing else catches it (Return items once called a string, a parameter named like field()).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

const dom = installDom();
const { S, hooks } = await import("../../../public/service-center/ui.js");
const { renderWork, openPanel, availableActions } = await import("../../../public/service-center/order.js");
const { createDemo } = await import("../../../public/service-center/demo.js");

const ACCOUNTS = ['DACC00000000001', 'DACC00000000002', 'DACC00000000003'];

test('each open action draws, before and after a quantity is typed in', async () => {
  const demo = createDemo({ latency: false });
  hooks.j = (url, opts) => demo.route(url, opts);
  hooks.render = () => {};
  hooks.go = () => {};
  let drawn = 0;
  const seen = new Set();
  for (const acc of ACCOUNTS) {
    const svc = await demo.route(`/api/service/customer/${acc}`);
    S.cust = { id: acc, svc, err: {} };
    for (const o of svc.orders) {
      const d = await demo.route(`/api/cs/order/${o.Id}`);
      const a = availableActions(d);
      const open = [...a.order.map((k) => [k, null]), ...a.fo.flatMap(({ t, kinds }) => kinds.map((k) => [k, t.id])), ...a.ro.flatMap(({ t, kinds }) => kinds.map((k) => [k, t.id]))];
      for (const [kind, target] of open) {
        S.order = { id: d.order.Id, data: d, error: null };
        S.panel = null;
        openPanel(kind, target);
        const el = dom.root();
        assert.doesNotThrow(() => renderWork(el), `${kind} on ${d.order.OrderNumber}`);
        // A quantity in the first line that takes one: the table draws its inputs and what goes with them.
        const f = S.panel?.f;
        const line = d.lines.find((l) => l.qty > 0);
        if (f?.qty && line && typeof f.qty === 'object') { f.qty[line.id] = '1'; assert.doesNotThrow(() => renderWork(dom.root()), `${kind} on ${d.order.OrderNumber}, one picked`); }
        assert.ok(el.textContent.length > 0, `${kind} drew nothing`);
        drawn++; seen.add(kind);
      }
    }
  }
  S.order = null; S.panel = null;
  assert.ok(drawn > 20, `only ${drawn} panels drawn`);
  for (const k of ['edit', 'cancel', 'adjust', 'return', 'rma', 'receive', 'swap', 'exchange', 'focreate', 'focancel', 'fovoid', 'fomove', 'fofulfil', 'reship', 'credit', 'pay'])
    assert.ok(seen.has(k), `no sample order has ${k} open`);
});
