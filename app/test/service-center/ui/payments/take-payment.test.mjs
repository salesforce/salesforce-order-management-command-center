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
import { DECLINED_CARD, GOOD_CARD, YEAR, agreement, assertSingleSubmit, bodies, browser, isAction, openPayments, previewWithConsent, primary, short, variant } from './fixture.mjs';

const pay = (t, options = {}) => openPayments(t, options.name, { path: `#/c/${short.account}/o/${short.id}/pay`, ops: ['pay'], ...options });
const panelOf = (page) => page.getByRole('region', { name: 'Take the payment', exact: true });
const saved = { paymentSummaryId: short.card };
const orderPath = `/api/cs/order/${short.id}`;
const preview = (use, amount = short.missing) => ({ op: 'pay.preview', orderSummaryId: short.id, amount, use });
const submitOf = (body) => ({ ...body, op: 'pay.submit', confirm: true });
const newCard = (number = GOOD_CARD) => ({ holder: 'Avery Chen', number, month: '12', year: YEAR, cvv: '123' });

async function fillCard(panel, { holder, number, month, year, cvv }) {
  await panel.getByRole('radio', { name: 'A new card', exact: true }).check();
  await panel.getByRole('textbox', { name: 'Name on card', exact: true }).fill(holder);
  await panel.getByRole('textbox', { name: 'Card number', exact: true }).fill(number);
  await panel.getByRole('textbox', { name: 'MM', exact: true }).fill(month);
  await panel.getByRole('textbox', { name: 'YYYY', exact: true }).fill(year);
  await panel.getByLabel('CVV', { exact: true }).fill(cvv);
}
const heldText = (amount, on) => `${amount} held on ${on}. It’s charged when the item ships.`;
// No card number or CVV is left in a field, the page's text or its storage.
async function assertNoCardData({ page }, panel, number) {
  for (const name of ['Card number', 'CVV']) {
    const field = panel.getByLabel(name, { exact: true });
    if (await field.count()) assert.equal(await field.inputValue(), '', `${name} is cleared`);
  }
  const everywhere = await page.evaluate(() => JSON.stringify([document.body.innerText, [...document.querySelectorAll('input')].map((i) => i.value), { ...sessionStorage }, { ...localStorage }, location.href]));
  assert.equal(everywhere.includes(number), false, 'the card number is nowhere on the page');
  assert.equal(everywhere.includes(number.slice(0, 8)), false);
}

test('Take the payment is offered on an order that is short, and says what is owed', browser, async (t) => {
  const { page, assertHealthy } = await pay(t, { name: 'pay-offered' });
  const panel = panelOf(page);
  await panel.waitFor();
  for (const [label, amount] of [['Total', '$317.16'], ['Paid', '$0.00'], ['Held, not charged yet', '$290.76'], ['Still owed', '$26.40']]) {
    assert.equal(await panel.locator('dl.money > div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd').innerText(), amount);
  }
  assert.equal(await panel.getByRole('radio', { name: 'Visa - 4242, on this order', exact: true }).count(), 1);
  assert.equal(await panel.getByRole('radio', { name: 'A new card', exact: true }).count(), 1);
  assertHealthy();
});

test('Take the payment on the order’s card sends exactly what is missing, then shows the order paid up', browser, async (t) => {
  const session = await pay(t, { name: 'pay-saved-card' });
  const { page, fixture } = session;
  const panel = panelOf(page);
  await panel.waitFor();
  assert.equal(await panel.getByRole('radio', { name: 'Visa - 4242, on this order', exact: true }).isChecked(), true, 'the card on file is the default');
  await previewWithConsent(panel);
  const row = (label) => panel.locator('table tr, dl > div').filter({ has: page.getByText(label, { exact: true }) });
  for (const [label, value] of [['To take', '$26.40'], ['On', 'Visa - 4242'], ['When it’s charged', 'A hold now, charged when the item ships']]) {
    await row(label).getByText(value, { exact: true }).waitFor();
  }
  assert.deepEqual(bodies(fixture, 'pay.preview'), [preview(saved)]);
  assert.deepEqual(bodies(fixture, 'pay.submit'), [], 'a preview sends no payment');

  const reload = page.waitForResponse((r) => new URL(r.url()).pathname === orderPath && r.ok());
  await primary(panel).click();
  await page.getByText(heldText('$26.40', 'Visa - 4242'), { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'pay.submit'), [submitOf(preview(saved))]);
  const after = await (await reload).json();
  assert.equal(after.money.missing, 0, 'the order is read again and nothing is missing');
  assert.equal(after.can.pay, false);
  // What they paid lists the order's first hold and, now, the one just taken.
  await page.locator('.ov-paid tr').filter({ hasText: 'Held on Visa - 4242' }).filter({ hasText: '$26.40' }).waitFor();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'Take the payment', exact: true }).count(), 0, 'Take the payment is gone');
  session.assertHealthy();
});

test('Take the payment on a new card is held to the card, its billing address and the amount missing', browser, async (t) => {
  const order = await variant(orderPath, () => {});
  const session = await pay(t, { name: 'pay-new-card' });
  const { page, fixture } = session;
  const panel = panelOf(page);
  await panel.waitFor();
  await fillCard(panel, newCard());
  await panel.getByRole('checkbox', { name: 'Billing address is the ship-to', exact: true }).waitFor();
  const [g] = order.groups;
  const billing = { name: g.name ?? null, street: g.street ?? null, city: g.city ?? null, state: g.state ?? null, postalCode: g.postalCode ?? null, country: g.country ?? null };
  await previewWithConsent(panel);
  await panel.getByText('card ending 4242', { exact: true }).waitFor();
  const body = preview({ card: newCard(GOOD_CARD), billing });
  assert.deepEqual(bodies(fixture, 'pay.preview'), [body]);

  await primary(panel).click();
  await page.getByText(heldText('$26.40', 'card ending 4242'), { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'pay.submit'), [submitOf(body)]);
  await assertNoCardData(session, panel, GOOD_CARD);
  session.assertHealthy();
});

test('Take the payment on a new card asks for every card field and a billing address before it can be previewed', browser, async (t) => {
  const session = await pay(t, { name: 'pay-validation' });
  const { page, fixture } = session;
  const panel = panelOf(page);
  const previewButton = panel.getByRole('button', { name: 'Preview', exact: true });
  await panel.waitFor();
  await panel.getByRole('radio', { name: 'A new card', exact: true }).check();
  await panel.getByText('Fill in the card: name, number, expiry and CVV.', { exact: true }).waitFor();
  assert.equal(await previewButton.isDisabled(), true);

  const fields = { holder: 'Name on card', number: 'Card number', month: 'MM', year: 'YYYY', cvv: 'CVV' };
  const card = newCard();
  for (const [key, label] of Object.entries(fields)) {
    for (const [other, otherLabel] of Object.entries(fields)) if (other !== key) await panel.getByLabel(otherLabel, { exact: true }).fill(card[other]);
    await panel.getByLabel(label, { exact: true }).fill('');
    assert.equal(await previewButton.isDisabled(), true, `${label} is required`);
    await panel.getByText('Fill in the card: name, number, expiry and CVV.', { exact: true }).waitFor();
    await panel.getByLabel(label, { exact: true }).fill(card[key]);
  }
  assert.equal(await previewButton.isEnabled(), true, 'a whole card can be previewed');

  // Only digits are kept in the month and CVV.
  await panel.getByLabel('MM', { exact: true }).fill('1a');
  assert.equal(await panel.getByLabel('MM', { exact: true }).inputValue(), '1');
  await panel.getByLabel('CVV', { exact: true }).fill('1x234');
  assert.equal(await panel.getByLabel('CVV', { exact: true }).inputValue(), '123');
  await panel.getByLabel('CVV', { exact: true }).fill('123');
  await panel.getByLabel('MM', { exact: true }).fill('12');

  await panel.getByRole('checkbox', { name: 'Billing address is the ship-to', exact: true }).uncheck();
  await panel.getByText('Fill in the billing address: street, city and country.', { exact: true }).waitFor();
  assert.equal(await previewButton.isDisabled(), true, 'a typed billing address needs street, city and country');
  await panel.getByLabel('Street', { exact: true }).fill('1 Market St');
  await panel.getByLabel('City', { exact: true }).fill('San Francisco');
  assert.equal(await previewButton.isDisabled(), true);
  await panel.getByLabel('Country', { exact: true }).fill('US');
  assert.equal(await previewButton.isEnabled(), true);
  assert.deepEqual(bodies(fixture, 'pay.preview'), [], 'nothing was previewed while a field was missing');

  await previewWithConsent(panel);
  assert.deepEqual(bodies(fixture, 'pay.preview'), [preview({ card: newCard(GOOD_CARD), billing: { street: '1 Market St', city: 'San Francisco', state: '', postalCode: '', country: 'US' } })]);
  session.assertHealthy();
});

test('Changing the card after a preview takes the preview and the consent away', browser, async (t) => {
  const session = await pay(t, { name: 'pay-stale-preview' });
  const { page, fixture } = session;
  const panel = panelOf(page);
  await panel.waitFor();
  await previewWithConsent(panel);
  await panel.getByRole('radio', { name: 'A new card', exact: true }).check();
  await agreement(panel).waitFor({ state: 'detached' });
  assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).isDisabled(), true, 'the new card is not filled in yet');
  assert.deepEqual(bodies(fixture, 'pay.submit'), []);
  session.assertHealthy();
});

test('A declined card clears its number and CVV, sends nothing more and leaves another card possible', browser, async (t) => {
  const session = await pay(t, { name: 'pay-declined' });
  const { page, fixture } = session;
  const panel = panelOf(page);
  await panel.waitFor();
  await fillCard(panel, newCard(DECLINED_CARD));
  await previewWithConsent(panel);
  const declined = bodies(fixture, 'pay.preview').at(-1);
  await primary(panel).click();
  const alert = panel.getByRole('alert').filter({ hasText: 'The card was declined' });
  await alert.waitFor();
  await assertNoCardData(session, panel, DECLINED_CARD);
  assert.equal(await panel.getByLabel('Name on card', { exact: true }).inputValue(), 'Avery Chen', 'the rest of the form stays');
  assert.equal(await panel.getByRole('radio', { name: 'A new card', exact: true }).isChecked(), true);
  assert.equal(await agreement(panel).count(), 0, 'the consent is gone with the preview');
  assert.equal(await primary(panel).isDisabled(), true, 'it cannot be previewed again without a card number');
  assert.equal(bodies(fixture, 'pay.submit').length, 1, 'the decline was not retried');
  assert.deepEqual(bodies(fixture, 'pay.submit'), [submitOf(declined)]);

  // Another card goes the whole way again: new preview, new consent.
  await panel.getByLabel('Card number', { exact: true }).fill(GOOD_CARD);
  await panel.getByLabel('CVV', { exact: true }).fill('456');
  await previewWithConsent(panel);
  assert.equal(bodies(fixture, 'pay.preview').length, 2);
  await primary(panel).click();
  await page.getByText(heldText('$26.40', 'card ending 4242'), { exact: true }).waitFor();
  assert.equal(bodies(fixture, 'pay.submit').length, 2);
  assert.equal(bodies(fixture, 'pay.submit').at(-1).use.card.number, GOOD_CARD);
  assert.equal(bodies(fixture, 'pay.submit').at(-1).use.card.cvv, '456');
  session.assertHealthy();
});

test('Submitting a payment clears the card even when the page is told the card was declined by the gate', browser, async (t) => {
  const session = await pay(t, { name: 'pay-gate-declined' });
  const { page, fixture } = session;
  const panel = panelOf(page);
  await panel.waitFor();
  await fillCard(panel, newCard());
  await previewWithConsent(panel);
  fixture.respondNext(isAction('pay.submit'), { status: 402, json: { error: 'Insufficient funds', declined: true } });
  await primary(panel).click();
  await panel.getByRole('alert').filter({ hasText: 'Insufficient funds' }).waitFor();
  await assertNoCardData(session, panel, GOOD_CARD);
  assert.equal(await agreement(panel).count(), 0);
  session.assertHealthy();
});

test('Take the payment sends one submit however often Submit is clicked', browser, async (t) => {
  const session = await pay(t, { name: 'pay-double-click' });
  const panel = panelOf(session.page);
  await panel.waitFor();
  await previewWithConsent(panel);
  await assertSingleSubmit(session, panel, 'pay', () => session.page.getByText(heldText('$26.40', 'Visa - 4242'), { exact: true }).waitFor());
  session.assertHealthy();
});

test('A payment with no answer is unsure: nothing is sent again and the order is read before another try', browser, async (t) => {
  const session = await pay(t, { name: 'pay-unsure' });
  const { page, fixture } = session;
  const panel = panelOf(page);
  await panel.waitFor();
  await fillCard(panel, newCard());
  await previewWithConsent(panel);
  const reload = page.waitForResponse((r) => new URL(r.url()).pathname === orderPath && r.ok());
  fixture.respondNext(isAction('pay.submit'), { status: 504, json: { error: 'Gateway timed out', unsure: true } });
  await primary(panel).click();
  const unsure = 'Salesforce didn\'t answer, so the change may or may not have gone through. The order has been reloaded: check it before trying again.';
  await panel.getByRole('alert').filter({ hasText: unsure }).waitFor();
  await reload;
  await assertNoCardData(session, panel, GOOD_CARD);
  assert.equal(await agreement(panel).count(), 0, 'the same submit is not offered again');
  assert.equal(await primary(panel).innerText(), 'Preview');
  assert.equal(bodies(fixture, 'pay.submit').length, 1, 'one submit reached the gate');
  session.assertHealthy();
});

test('A payment refused with a plain failure is shown, changes nothing and needs a new preview', browser, async (t) => {
  const session = await pay(t, { name: 'pay-refused' });
  const { page, fixture } = session;
  const panel = panelOf(page);
  await panel.waitFor();
  await previewWithConsent(panel);
  fixture.respondNext(isAction('pay.submit'), { status: 422, json: { error: 'The order changed. Preview it again.' } });
  await primary(panel).click();
  await panel.getByRole('alert').filter({ hasText: 'The order changed. Preview it again.' }).waitFor();
  assert.equal(await panel.getByText('held on', { exact: false }).count(), 0, 'nothing was held');
  assert.equal(await agreement(panel).count(), 0);
  assert.equal(await primary(panel).innerText(), 'Preview');
  await previewWithConsent(panel);
  await primary(panel).click();
  await page.getByText(heldText('$26.40', 'Visa - 4242'), { exact: true }).waitFor();
  assert.equal(bodies(fixture, 'pay.submit').length, 2, 'the refused try and the person’s second try were each sent once, with no automatic retry');
  session.assertHealthy();
});

test('A rejected preview shows why and sends no payment', browser, async (t) => {
  const { page, fixture, assertHealthy } = await pay(t, { name: 'pay-preview-rejected' });
  const panel = panelOf(page);
  await panel.waitFor();
  fixture.respondNext(isAction('pay.preview'), { status: 422, json: { error: 'The customer already has a hold in the last 15 minutes.' } });
  await primary(panel).click();
  await panel.getByRole('alert').filter({ hasText: 'already has a hold' }).waitFor();
  assert.equal(await agreement(panel).count(), 0);
  assert.deepEqual(bodies(fixture, 'pay.submit'), []);
  assertHealthy();
});

test('Without a card on file or a gateway the panel says so and cannot be previewed', browser, async (t) => {
  const json = await variant(orderPath, (d) => { d.cards = []; d.payGateway = null; });
  const { page, fixture, assertHealthy } = await pay(t, { name: 'pay-no-way', setup: ({ fixture: f }) => f.respondAlways(orderPath, { status: 200, json }) });
  const panel = panelOf(page);
  await panel.waitFor();
  await panel.getByText('This store can’t take a card here, and the order has no card on file. Ask the customer to pay the difference through the store.', { exact: true }).waitFor();
  assert.equal(await panel.getByRole('radio').count(), 0);
  assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).isDisabled(), true);
  assert.deepEqual(bodies(fixture, 'pay.preview'), []);
  assertHealthy();
});

test('Without a card on file, a store gateway still takes a new card', browser, async (t) => {
  const json = await variant(orderPath, (d) => { d.cards = []; });
  const { page, assertHealthy } = await pay(t, { name: 'pay-gateway-only', setup: ({ fixture }) => fixture.respondAlways(orderPath, { status: 200, json }) });
  const panel = panelOf(page);
  await panel.waitFor();
  assert.equal(await panel.getByRole('radio').count(), 1);
  assert.equal(await panel.getByRole('radio', { name: 'A new card', exact: true }).isChecked(), true);
  assertHealthy();
});

test('Take the payment is off when nothing is missing, and a direct link opens no panel', browser, async (t) => {
  const json = await variant(orderPath, (d) => { d.money = { ...d.money, missing: 0, flags: [] }; d.can = { ...d.can, pay: false }; });
  const { page, fixture, assertHealthy } = await pay(t, { name: 'pay-not-short', setup: ({ fixture: f }) => f.respondAlways(orderPath, { status: 200, json }) });
  await page.getByText('Nothing is missing on this order.', { exact: true }).first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.deepEqual(bodies(fixture, 'pay.preview'), []);
  assertHealthy();
});

test('Take the payment waits for the order, then offers the card', browser, async (t) => {
  let loading;
  const { page, assertHealthy } = await pay(t, { name: 'pay-loading', setup: ({ fixture }) => { loading = fixture.holdNext(orderPath); } });
  await loading.started;
  await page.locator('#work .sk').first().waitFor();
  assert.equal(await panelOf(page).count(), 0, 'no card is offered while the order loads');
  loading.release();
  await panelOf(page).getByRole('radio', { name: 'A new card', exact: true }).waitFor();
  assertHealthy();
});

test('Take the payment works from the keyboard, in Spanish and the dark theme', browser, async (t) => {
  const session = await pay(t, { name: 'pay-spanish', query: '?lang=es', theme: 'slds-dark', path: `#/c/${short.account}/o/${short.id}` });
  const { page, fixture } = session;
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'slds-dark');
  const open = page.locator('.act', { hasText: 'Cobrar el pago' });
  await open.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('region', { name: 'Cobrar el pago', exact: true });
  const previewButton = panel.getByRole('button', { name: 'Vista previa', exact: true });
  await previewButton.waitFor();
  await previewButton.focus();
  await page.keyboard.press('Enter');
  const agree = agreement(panel);
  await agree.waitFor();
  await agree.focus();
  await page.keyboard.press('Space');
  assert.equal(await agree.isChecked(), true);
  const submit = primary(panel);
  await submit.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Listo', exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'pay.submit'), [submitOf(preview(saved))]);
  session.assertHealthy();
});
