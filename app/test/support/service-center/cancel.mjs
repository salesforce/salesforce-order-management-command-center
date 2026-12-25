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
// Cancel-specific helpers, independent of the unmerged Navigation WI.
import assert from 'node:assert/strict';
import { createDemo } from '../../../public/service-center/demo.js';
import { T0 } from '../../../tools/browser-kit.mjs';
import { openServiceSession } from './session.mjs';

export const ACCOUNT = 'DACC00000000001', ORDER = 'DOS000000000007';
export const cancelCalls = (session, phase) => session.fixture.calls.filter((call) => call.body?.op === `cancel.${phase}`);
export const cancelMatch = (phase) => (call) => call.body?.op === `cancel.${phase}`;
export const sampleOrder = (id = ORDER) => createDemo({ now: T0, latency: false }).route(`/api/cs/order/${id}`);

export async function openCancelSession(pw, name, { account = ACCOUNT, order = ORDER, language = 'en', orderData, setup, ...options } = {}) {
  const session = await openServiceSession(pw, name, {
    path: `/service/?lang=${language}#/c/${account}/o/${order}/cancel`,
    operations: ['cancel.preview', 'cancel.submit'], ...options,
    setup: async (context) => {
      if (orderData) context.fixture.respondNext(`/api/cs/order/${order}`, { status: 200, json: orderData });
      if (setup) await setup(context);
    },
  });
  session.page.setDefaultTimeout(10000);
  return session;
}
export const quantity = (page, id) => page.locator(`input[data-key="c:${id}"]`);
export const reason = (page) => page.locator('select[data-key="reason"]');
export const previewButton = (page) => page.locator('.panel .pv-foot button').last();
export async function chooseCancel(session, { id = 'DOI000000000009', qty = '1', why = 'Other' } = {}) {
  await quantity(session.page, id).fill(qty);
  await reason(session.page).selectOption(why);
}
export async function previewCancel(session) {
  await previewButton(session.page).click();
  await session.page.locator('.pv-agree input').waitFor();
  assert.equal(await session.page.locator('.pv-agree input').isChecked(), false, 'a preview never supplies customer consent');
  assert.equal(await session.page.locator('.pv-foot button.primary').isDisabled(), true);
}
export async function approveCancel(session) {
  await session.page.locator('.pv-agree input').check();
  await session.page.locator('.pv-foot button.primary').click();
}
export function assertCancelOnly(session) {
  session.assertHealthy();
  for (const call of session.fixture.calls.filter((call) => call.method !== 'GET')) {
    assert.equal(call.path, '/api/cs/action');
    assert.equal(call.method, 'POST');
    assert.ok(['cancel.preview', 'cancel.submit'].includes(call.body.op));
  }
}
