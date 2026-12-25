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
// csAddresses gives each address a reference Agentforce may name, and a dropped duplicate's reference goes with the one kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg } from "../../support/fake-org.mjs";

const ref = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const f = (...names) => names.map((name) => ({ name }));
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const ACC = id18('001', 1), CPA = id18('0Eo', 1), G1 = id18('1Oq', 1), G2 = id18('1Oq', 2);
const schema = (withId) => ({
  ContactPointAddress: [...f('Id', 'Name', 'Street', 'City', 'State', 'PostalCode', 'Country', 'AddressType', 'IsDefault'), ref('ParentId', 'Parent', 'Account')],
  Account: [...f('Id', 'Name', 'ShippingStreet', 'ShippingCity', 'ShippingState', 'ShippingPostalCode', 'ShippingCountry', 'BillingStreet', 'BillingCity', 'BillingState', 'BillingPostalCode', 'BillingCountry', 'FirstName', 'LastName')],
  OrderDeliveryGroupSummary: [...f(...(withId ? ['Id'] : []), 'DeliverToName', 'DeliverToStreet', 'DeliverToCity', 'DeliverToState', 'DeliverToPostalCode', 'DeliverToCountry', 'CreatedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
  OrderSummary: [...f('Id'), ref('AccountId', 'Account', 'Account')],
});
const addr = (street, city = 'Austin') => ({ Street: street, City: city, State: 'TX', PostalCode: '78701', Country: 'US' });
const queries = (withId) => [
  [/FROM ContactPointAddress/, [{ Id: CPA, Name: 'Home', ...addr('1 Elm St'), AddressType: 'Shipping', IsDefault: true }]],
  [/FROM Account WHERE Id/, [{ Id: ACC, Name: 'Avery', ShippingStreet: '1 Elm St', ShippingCity: 'Austin', ShippingState: 'TX', ShippingPostalCode: '78701', ShippingCountry: 'US',
    BillingStreet: '9 Oak Ave', BillingCity: 'Austin', BillingState: 'TX', BillingPostalCode: '78701', BillingCountry: 'US' }]],
  [/FROM OrderDeliveryGroupSummary/, [{ ...(withId && { Id: G1 }), DeliverToName: 'A', DeliverToStreet: '9 Oak Ave', DeliverToCity: 'Austin', DeliverToState: 'TX', DeliverToPostalCode: '78701', DeliverToCountry: 'US' },
    { ...(withId && { Id: G2 }), DeliverToName: 'B', DeliverToStreet: '5 Pine Rd', DeliverToCity: 'Austin', DeliverToState: 'TX', DeliverToPostalCode: '78701', DeliverToCountry: 'US' }]],
];

test('each address has a reference, and a dropped duplicate’s goes with the one kept', async () => {
  const s = schema(true);
  const { core } = fakeOrg({ objects: Object.keys(s), schema: s, queries: queries(true) });
  const r = await core.route(`/api/cs/addresses/${ACC}`);
  assert.deepEqual(r.addresses.map((a) => a.refs), [[CPA, 'account:shipping'], ['account:billing', G1], [G2]]);
  assert.deepEqual([r.addresses[0].ref, r.addresses[1].ref], [CPA, 'account:billing']);
  assert.equal(r.addresses[2].id, G2);
  assert.equal(r.addresses[2].ref, G2);
});

test('an org without the fields reads as before', async () => {
  const s = schema(false);
  const { core } = fakeOrg({ objects: Object.keys(s), schema: s, queries: queries(false) });
  const r = await core.route(`/api/cs/addresses/${ACC}`);
  const past = r.addresses[2];
  assert.deepEqual([past.street, past.id, past.ref, past.refs], ['5 Pine Rd', null, null, []]);
});
