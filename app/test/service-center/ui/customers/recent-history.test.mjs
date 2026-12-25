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
import { createDemo } from '../../../../public/service-center/demo.js';
import { loadPlaywright, T0, UI } from '../../../../tools/browser-kit.mjs';
import { ACCOUNT, customerPaths, demoOrder, healthy, openCustomerPage } from '../../../support/service-center/customers.mjs';

const pw = await loadPlaywright();
const options = { skip: UI.skip(pw), timeout: 60000 };
const paths = customerPaths();
const base = `#/c/${ACCOUNT}`;
const recent = (page) => page.getByRole('region', { name: 'Last 90 days', exact: true });

async function follow(page, link, hash, destination) {
  assert.equal(await link.getAttribute('href'), hash);
  await link.press('Enter');
  await page.waitForURL((url) => url.hash === hash);
  await destination.waitFor();
  await page.goBack();
  await recent(page).waitFor();
}

test('Recent history shows separate records and opens the order, return, closed case and linked order', options, async () => {
  const sample = createDemo({ now: T0, latency: false });
  const svc = await sample.route(paths.service);
  const orders = ['DOS000000000007', 'DOS000000000001', 'DOS000000000012', 'DOS000000000017'];
  svc.orders = orders.map((id) => demoOrder(svc.orders, id));
  const [lead, rail, finished] = svc.orders;
  const returned = svc.returns.list[0];
  assert.ok(returned, 'Missing demo return');
  const cases = await sample.route(paths.cases);
  const closed = cases.cases.find((item) => item.Id === 'DCS000000000002');
  assert.ok(closed, 'Missing demo closed case DCS000000000002');
  closed.order = { id: finished.Id, number: finished.OrderNumber };
  const chat = (await sample.route(paths.conversations)).items.find((item) => item.kind === 'chat');
  assert.ok(chat?.ref, 'Missing demo chat reference');
  const s = await openCustomerPage(pw, 'customer-recent-records', { setup: ({ fixture }) => {
    fixture.respondNext(paths.service, { status: 200, json: svc });
    fixture.respondNext(paths.cases, { status: 200, json: cases });
    fixture.respondNext(paths.conversations, { status: 200, json: { items: [chat] } });
  } });
  try {
    const { page } = s;
    const region = recent(page);
    await region.getByRole('heading', { name: 'Closed cases' }).waitFor();
    await region.getByRole('heading', { name: 'Other orders' }).waitFor();
    await page.locator('#tk-order').getByRole('link', { name: `Order ${lead.OrderNumber}` }).waitFor();
    await page.locator('.tk-rail').getByRole('button', { name: rail.OrderNumber }).waitFor();
    assert.deepEqual(await region.locator('a.log-main b').allTextContents(), [finished.OrderNumber, returned.ReturnOrderNumber, closed.Subject]);
    const chatRow = region.getByRole('button', { name: chat.ref });
    await chatRow.waitFor();
    assert.equal(await region.getByRole('button').count(), 1);
    await chatRow.press('Enter');
    const transcript = (await sample.route(`/api/cs/conversation/chat/${chat.id}`)).entries.find((entry) => entry.text);
    assert.ok(transcript, 'Missing demo chat transcript entry');
    await region.getByText(transcript.text, { exact: true }).waitFor();

    const orderHash = `${base}/o/${finished.Id}`;
    for (const [name, suffix] of [['Details', ''], ['Activity', '/activity'], ['Timeline', '/timeline']]) {
      await follow(page, region.getByRole('link', { name, exact: true }), orderHash + suffix,
        page.getByRole('tab', { name: new RegExp(`^${name}`), selected: true }));
    }
    await follow(page, region.getByRole('link', { name: returned.ReturnOrderNumber }), `${base}/r/ReturnOrder/${returned.Id}`,
      page.locator('.rec-page').getByRole('heading', { name: returned.ReturnOrderNumber }));
    await follow(page, region.getByRole('link', { name: closed.Subject }), `${base}/r/Case/${closed.Id}`,
      page.locator('.rec-page').getByRole('heading', { name: closed.CaseNumber }));
    await follow(page, region.getByRole('link', { name: `order ${finished.OrderNumber}`, exact: true }), orderHash,
      page.getByRole('heading', { name: `Order ${finished.OrderNumber}`, exact: true }));
    healthy(s);
  } finally { await s.close(); }
});

test('Recent history keeps full-list links usable when the conversation read fails', options, async () => {
  const svc = await createDemo({ now: T0, latency: false }).route(paths.service);
  const returnNumber = svc.returns.list[0]?.ReturnOrderNumber;
  assert.ok(returnNumber, 'Missing demo return number');
  const s = await openCustomerPage(pw, 'customer-recent-full-lists', { setup: ({ fixture }) => {
    fixture.respondNext(paths.service, { status: 200, json: svc });
    fixture.respondNext(paths.conversations, { status: 503, json: { error: 'Conversation history unavailable' } });
  } });
  try {
    const { page } = s;
    const region = recent(page);
    await region.getByText('Conversation history unavailable', { exact: true }).waitFor();
    await region.getByRole('link', { name: returnNumber }).waitFor();
    const nav = region.getByRole('navigation', { name: 'Everything' });
    for (const [name, tab] of [[/^All \d+ orders$/, 'orders'], [/^All \d+ cases$/, 'cases'], [/^All exceptions$/, 'exceptions'], [/^All conversations$/, 'conversations']]) {
      await follow(page, nav.getByRole('link', { name }), `${base}/${tab}`,
        page.getByRole('tab', { name: new RegExp(`^${tab}`, 'i'), selected: true }));
    }
    await follow(page, nav.getByRole('link', { name: 'All related records', exact: true }), `${base}/r/Account/${ACCOUNT}`,
      page.locator('.rec-page').getByRole('heading', { name: /Avery Chen/ }));
    healthy(s);
  } finally { await s.close(); }
});

test('Recent history transitions from loading to an empty message with full-list links', options, async () => {
  const svc = await createDemo({ now: T0, latency: false }).route(paths.service);
  let held;
  const s = await openCustomerPage(pw, 'customer-recent-empty', { setup: ({ fixture }) => {
    fixture.respondNext(paths.service, { status: 200, json: { ...svc, orders: [], returns: { list: [] } } });
    fixture.respondNext(paths.cases, { status: 200, json: { cases: [], open: 0 } });
    held = fixture.holdNext(paths.conversations);
  } });
  try {
    const region = recent(s.page);
    await held.started;
    await region.locator('.sk').waitFor();
    assert.equal(await region.getByText('Nothing else in the last 90 days.', { exact: true }).count(), 0);
    held.release({ status: 200, json: { items: [] } });
    await region.getByText('Nothing else in the last 90 days.', { exact: true }).waitFor();
    assert.equal(await region.locator('.bg-part, .sk').count(), 0);
    assert.equal(await region.getByRole('navigation', { name: 'Everything' }).getByRole('link').count(), 5);
    healthy(s);
  } finally { await s.close(); }
});
