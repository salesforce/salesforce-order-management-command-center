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
// The Pay Now link for OM Service Console's New order: a Salesforce Payments link the customer pays the cart's total on, in place of
// a card taken here. Create one for a cart that is ready to place, or disable one that's active; that is all. Both are record
// writes, each in the one shape recordWrite() in om-actions.js checks. What the org says about the cart (`paylinks`, from
// payLinkFacts and payLink in om-core-commerce.js) is read here, not taken from the page. This file imports nothing: it reaches
// the org only through the kit om-actions.js passes in.
export function paylinkOps(kit) {
  const { record, fail, paylinks, checks: { anId, quoteAmount, confirmed }, limits: { EXPIRES } } = kit;
  const needed = () => { if (!paylinks) throw fail('Pay Now links aren’t available here', 422); return paylinks; };

  async function create(b) {
    const store = anId(b.storeId, 'store'), account = anId(b.accountId, 'customer'), cart = anId(b.cartId, 'cart'), checkout = anId(b.checkoutId, 'checkout');
    if (!(b.expires in EXPIRES)) throw fail('Choose when the link expires: 24 hours, 3 days or 7 days');
    const total = quoteAmount(b.total, 'Total');
    if (typeof b.currency !== 'string' || !/^[A-Z]{3}$/.test(b.currency)) throw fail('Confirm the checkout currency first.');
    confirmed(b);
    const facts = await needed().facts(store, account, cart);
    if (!facts?.storeOffers) throw fail('This store doesn’t offer Pay Now links', 422);
    if (facts.cartAccountId !== account) throw fail('That cart isn’t this customer’s', 422);
    if (facts.active) throw fail('This cart already has an active link. Disable it first.', 422);
    if (total === 0 || facts.total !== total) throw fail('The cart’s total changed. Preview again.', 409);
    if (!/^[A-Z]{3}$/.test(facts.currency || '')) throw fail('The cart has no currency', 422);
    if (facts.currency !== b.currency) throw fail('The cart’s currency changed. Preview again.', 409);
    const body = { Type: 'CheckoutWithOrder', CartId: cart, AccountId: account, UsageType: 'SingleUse', Status: 'Active',
      ExpiryTime: new Date(Date.now() + EXPIRES[b.expires]).toISOString(), CurrencyIsoCode: facts.currency, IsBusinessAccountPayment: !!facts.business,
      ...(facts.paymentMethodSetId && { PaymentMethodSetId: facts.paymentMethodSetId }) };
    const scope = { store, account, ...(facts.paymentMethodSetId && { checkout, total }) };
    const made = await record('POST', '/sobjects/PaymentLink', body, scope);
    if (!made?.id) throw fail('Salesforce Payments made no link', 422);
    // The link exists now, so a read that fails must not lose its id: hand back what we know and the page reads its address on
    // its next look, keeping the cart protected and the link disableable meanwhile.
    const link = await paylinks.get(made.id).catch(() => null) ?? await paylinks.get(made.id).catch(() => null)
      ?? { id: made.id, number: null, status: 'Active', expires: body.ExpiryTime, created: null, cartId: cart, accountId: account, url: null };
    return { created: true, checkoutId: checkout, link };
  }

  // Active links only, so a link that's paid or past its time isn't "disabled" under the customer's feet. No tick: it only
  // stops money being taken.
  async function disable(b) {
    const id = anId(b.linkId, 'link');
    const link = await needed().get(id);
    if (!link) throw fail('That link isn’t there', 404);
    if (link.status !== 'Active') throw fail(`That link is ${String(link.status || 'not active').toLowerCase()}, so there's nothing to disable`, 422);
    await record('PATCH', `/sobjects/PaymentLink/${id}`, { Status: 'Disabled' });
    return { disabled: true, link: { ...link, status: 'Disabled' } };
  }

  return { 'paylink.create': create, 'paylink.disable': disable };
}
