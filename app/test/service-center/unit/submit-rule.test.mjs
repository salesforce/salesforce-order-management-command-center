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
import { readFileSync, readdirSync } from "../../support/source-view.mjs";
import { keyOf, isFresh, canSubmit, submitOf } from "../../../public/service-center/submit-rule.js";
import { runSubmit } from "../../../public/service-center/panel-kit.js";
import { hooks } from "../../../public/service-center/ui.js";

// OM Service Console's one rule for what it sends (submit-rule.js), and that the pages go through it rather than their own copy.
const b = { op: 'cancel.preview', orderSummaryId: '1Os000000000001AAA', reason: 'Changed mind', lines: [{ id: 'x', quantity: 1 }] };

test('a preview counts only for the inputs it was made for', () => {
  const x = { preview: { key: keyOf(b) } };
  assert.equal(isFresh(x, b), true);
  assert.equal(isFresh(x, { ...b, reason: 'Other' }), false);
  assert.equal(isFresh(x, { ...b, lines: [{ id: 'x', quantity: 2 }] }), false);
  assert.equal(isFresh({ preview: null }, b), false);
  assert.equal(isFresh(null, b), false);
});

test('Submit needs a fresh preview, the tick, and nothing in flight', () => {
  const x = { preview: { key: keyOf(b) }, confirm: true, busy: false };
  assert.equal(canSubmit(x, b), true);
  assert.equal(canSubmit({ ...x, confirm: false }, b), false);
  assert.equal(canSubmit({ ...x, busy: 'preview' }, b), false);
  assert.equal(canSubmit({ ...x, busy: 'submit' }, b), false);
  assert.equal(canSubmit(x, { ...b, reason: 'Other' }), false);
});

test('the submit is the preview with its submit operation and confirm: true', () => {
  assert.deepEqual(submitOf(b), { ...b, op: 'cancel.submit', confirm: true });
  assert.equal(submitOf({ op: 'exstatus.preview' }).op, 'exstatus.submit');
  assert.equal(b.op, 'cancel.preview', 'the preview inputs are left as they were');
});

test('the shared runner sends a local approval when the preview supplied one', async (t) => {
  t.mock.method(hooks, 'render', () => null);
  const sent = [];
  const original = hooks.j, dom = globalThis.document;
  t.after(() => { hooks.j = original; if (dom === undefined) delete globalThis.document; });
  hooks.j = (url, opts) => { sent.push({ url, body: JSON.parse(opts.body) }); return { ok: true }; };
  globalThis.document ??= { activeElement: null };
  await runSubmit({ preview: { raw: { approvalToken: 'fixture-approval' } } }, b, { done: (r) => assert.deepEqual(r, { ok: true }) });
  assert.deepEqual(sent, [{ url: '/api/cs/action', body: { ...submitOf(b), approvalToken: 'fixture-approval' } }]);
});

test('the order page and the record pages send through the shared runner, not a copy of the rule', () => {
  const dir = new URL("../../../public/service-center/", import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.js') && x !== 'submit-rule.js' && x !== 'demo.js')) {
    const s = readFileSync(new URL(f, dir), 'utf8');
    assert.doesNotMatch(s, /op\.replace\(\/\\\.preview\$\//, `${f} builds its own submit`);
    assert.doesNotMatch(s, /preview\??\.key (?:===|!==) JSON\.stringify/, `${f} compares a preview itself`);
  }
  const kit = readFileSync(new URL('panel-kit.js', dir), 'utf8');
  assert.match(kit, /export async function runSubmit\(/);
  assert.match(kit, /await done\(await act\(\{ \.\.\.submitOf\(b\), .*approvalToken/);
  for (const f of ['order.js', 'record-actions.js']) {
    const s = readFileSync(new URL(f, dir), 'utf8');
    assert.match(s, /if \(!canSubmit\((p|x), b\) \|\|/, `${f} checks canSubmit before it sends`);
    assert.match(s, /await runSubmit\(/, f);
  }
});
