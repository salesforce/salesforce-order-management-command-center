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
import assert from 'node:assert/strict';
import test from 'node:test';
import { CASE, ORDER, caseSubject, exceptionCategory, openAgent, options, privateCustomers, reply } from './fixture.mjs';
import { ready } from '../../../support/operations-console/authentication.mjs';
import { demoOrder } from '../../../../public/operations-console/console-demo.js';

function assertPrivateRowsOmitted(messages) {
  for (const body of messages) {
    assert.deepEqual(Object.keys(body).sort(), ['sessionId', 'text']);
    for (const { name, id, spend } of privateCustomers) {
      assert.ok(!body.text.includes(name), 'private customer name in Agentforce request');
      assert.ok(!body.text.includes(id), 'private customer ID in Agentforce request');
      assert.ok(!body.text.replaceAll(',', '').includes(String(spend)), 'private customer spend in Agentforce request');
    }
  }
}

async function askAboutCustomerRanks(s) {
  const { page } = s;
  await page.locator('#mode [data-m="customers"]').click();
  await page.locator('#period [data-v="qtd"]').click();
  await ready(page);
  const privatePanel = page.locator('#pTopSpend');
  for (const { name, spend } of privateCustomers) {
    const row = privatePanel.getByRole('row').filter({ hasText: name });
    await row.waitFor();
    assert.ok((await row.innerText()).replaceAll(',', '').includes(String(spend)));
  }
  await page.locator('[data-ask="pTopSpend"]').click();
  await s.ask('Customer ranks question');
  await s.waitForReply('Fixture reply 2');
  assert.equal(await s.panel.getByText('Fixture reply 1', { exact: true }).count(), 0);
  assert.match(s.messages[1].text, /^Customer ranks question\n\n\[Context: view=dashboard; tab=customers; period=qtd; panel=Top accounts by spend;/);
  assert.doesNotMatch(s.messages[1].text, /\[On screen: .*Orders:/);
}

test('Command Agentforce sends current view context and omits private Dashboard rows', options, async (t) => {
  const s = await openAgent(t, 'command-agent-context');
  const { page } = s;
  await page.locator('#range [data-v="30d"]').click();
  await ready(page);
  await page.locator('#layers [data-l="risk"]').click();
  await s.launcher.click();
  await s.ask('Map question');
  await s.waitForReply('Fixture reply 1');
  assert.match(s.messages[0].text, /^Map question\n\n\[Context: view=console; range=30d; layer=risk(?:;|\])/);
  assert.match(s.messages[0].text, /\[On screen: .*orders worth/);

  await askAboutCustomerRanks(s);

  await page.locator('#mode [data-m="service"]').click();
  await page.locator('#pExCat').getByText(exceptionCategory, { exact: true }).waitFor();
  await s.ask('Service analytics question');
  await s.waitForReply('Fixture reply 3');
  assert.match(s.messages[2].text, /^Service analytics question\n\n\[Context: view=dashboard; tab=service; period=qtd(?:;|\])/);
  assert.doesNotMatch(s.messages[2].text, /Top accounts by spend/);
  const facts = s.messages[2].text.match(/\[On screen: ([^\]]+)\]/)?.[1].split('; ');
  assert.ok(facts?.includes('Exceptions by category: ' + exceptionCategory + ' 47'));

  await page.locator('#mode [data-m="limits"]').click();
  await page.locator('#lGauges .lg').first().waitFor();
  await s.waitForReply('Fixture reply 1');
  await s.ask('Limits question');
  await s.waitForReply('Fixture reply 4');
  assert.equal(await s.panel.getByText('Fixture reply 3', { exact: true }).count(), 0);
  assert.match(s.messages[3].text, /^Limits question\n\n\[Context: view=limits; live=false\]/);
  assert.match(s.messages[3].text, /\[On screen: .*150 of 1,000/);
  await page.locator('#mode [data-m="console"]').click();
  await s.waitForReply('Fixture reply 1');
  await s.waitForReply('Fixture reply 4');
  for (const n of [2, 3]) {
    assert.equal(await s.panel.getByText('Fixture reply ' + n, { exact: true }).count(), 0);
  }
  await s.ask('Back to the map');
  await s.waitForReply('Fixture reply 5');
  assert.match(s.messages[4].text, /^Back to the map\n\n\[Context: view=console;/);
  assert.deepEqual(s.messages.map(({ sessionId }) => sessionId),
    ['fixture-1', 'fixture-2', 'fixture-2', 'fixture-1', 'fixture-1']);
  assert.deepEqual(s.sessions, [['start', 'fixture-1'], ['start', 'fixture-2']]);
  assertPrivateRowsOmitted(s.messages);
  s.healthy();
});

test('Command Agentforce includes KPI facts on sidebar Orders', options, async (t) => {
  const s = await openAgent(t, 'command-agent-orders-context');
  await s.page.locator('#mode [data-m="orders"]').click();
  await s.page.locator('#dTiles .kpi').first().waitFor();
  await s.launcher.click();
  await s.ask('Summarize this period');
  await s.waitForReply('Fixture reply 1');
  assert.match(s.messages[0].text, /\[Context: view=dashboard; tab=orders; period=mtd\]/);
  assert.match(s.messages[0].text, /\[On screen: .*Orders: .*Order value:/);
  s.healthy();
});

test('Command Agentforce renders safe replies and opens matching order and case drawers', options, async (t) => {
  const literal = '<img src="/fixture-unexpected.png" onerror="window.fixtureRan=true">';
  const s = await openAgent(t, 'command-agent-records', {
    message: () => reply(`${literal}\n\n**Fixture record links**\n\n- [Linked order](OrderSummary/${ORDER})\n- [Linked case](/lightning/r/Case/${CASE}/view)\n- [Outside link](https://fixture.invalid)\n- [Unsupported product](Product2/01t000000000001)`),
  });
  await s.launcher.click();
  await s.ask('Find the fixture records');
  await s.waitForReply('Fixture record links');
  await s.waitForReply(literal);
  assert.equal(await s.panel.locator('img').count(), 0);
  assert.equal(await s.panel.locator('a').count(), 0);
  for (const label of ['Outside link', 'Unsupported product']) {
    await s.waitForReply(label);
    assert.equal(await s.panel.getByRole('button', { name: label, exact: true }).count(), 0);
  }
  const drawer = s.page.locator('#drawer');
  await s.panel.getByRole('button', { name: 'Linked order' }).click();
  await drawer.getByText(demoOrder(ORDER).order.OrderNumber, { exact: true }).first().waitFor();
  await drawer.locator('#closeDrawer').click();
  await s.panel.getByRole('button', { name: 'Linked case' }).click();
  await drawer.getByText(caseSubject, { exact: true }).waitFor();
  const reads = s.calls.filter(({ path }) => path === '/api/order/' + ORDER || path.startsWith('/api/record/'));
  assert.deepEqual(reads.map(({ method, path }) => [method, path]),
    [['GET', '/api/order/' + ORDER], ['GET', '/api/record/Case/' + CASE]]);
  s.healthy();
});

test('Command Agentforce supports keyboard launch, multiline composition, Send and focus return', options, async (t) => {
  const s = await openAgent(t, 'command-agent-keyboard', { theme: 'slds-dark' });
  await s.launcher.waitFor();
  await s.page.keyboard.press('a');
  await s.panel.waitFor();
  assert.equal(await s.input.evaluate((node) => node === document.activeElement), true);
  assert.equal(await s.launcher.getAttribute('aria-expanded'), 'true');
  await s.input.fill('First line');
  await s.input.press('End');
  await s.input.press('Shift+Enter');
  await s.page.keyboard.insertText('Second line');
  assert.equal(await s.input.inputValue(), 'First line\nSecond line');
  assert.deepEqual(s.messages, []);
  await s.input.press('Tab');
  const send = s.panel.getByRole('button', { name: 'Send', exact: true });
  assert.equal(await send.evaluate((node) => node === document.activeElement), true);
  await send.press('Enter');
  await s.waitForReply('Fixture reply 1');
  assert.match(s.messages[0].text, /^First line\nSecond line\n\n\[Context:/);
  await s.page.keyboard.press('Escape');
  await s.panel.waitFor({ state: 'hidden' });
  assert.equal(await s.launcher.getAttribute('aria-expanded'), 'false');
  assert.equal(await s.launcher.evaluate((node) => node === document.activeElement), true);
  s.healthy();
});
