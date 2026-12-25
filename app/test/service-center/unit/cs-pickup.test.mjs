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
// Stores near the customer that can hand the items over (csPickup, GET /api/cs/pickup): Order Management's pickup estimate,
// asked from a postal code and country read on the server, never a street or coordinates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg } from "../../support/fake-org.mjs";
import { countryCode, PICKUP } from "../../../public/service-center/data/om-core-commerce.js";

const ref = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const f = (...names) => names.map((name) => ({ name }));
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const ACC = id18('001', 1), OS = id18('1Os', 1), WS = id18('0ZE', 1);

const schema = {
  OrderSummary: [...f('Id', 'CreatedDate'), ref('SalesStoreId', 'SalesStore', 'WebStore'), ref('AccountId', 'Account', 'Account')],
  OrderDeliveryGroupSummary: [...f('Id', 'DeliverToStreet', 'DeliverToCity', 'DeliverToState', 'DeliverToPostalCode', 'DeliverToCountry', 'DeliverToLatitude', 'DeliverToLongitude', 'CreatedDate'),
    ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
  ContactPointAddress: [...f('Id', 'Street', 'City', 'State', 'PostalCode', 'Country', 'IsDefault'), ref('ParentId', 'Parent', 'Account')],
  Account: [...f('Id', 'ShippingStreet', 'ShippingCity', 'ShippingState', 'ShippingPostalCode', 'ShippingCountry')],
  DeliveryEstimationSetup: [...f('Id', 'Name', 'ExternalReference', 'IsEnabled'), ref('ChannelId', 'Channel', 'SalesChannel', 'WebStore')],
  WebStore: [...f('Id', 'Name')], Location: [...f('Id', 'Name', 'ExternalReference')],
};
const CHICAGO = { Id: id18('0ag', 1), DeliverToStreet: '1 Main St', DeliverToCity: 'Chicago', DeliverToState: 'IL', DeliverToPostalCode: '60611', DeliverToCountry: 'United States', DeliverToLatitude: 41.9, DeliverToLongitude: -87.6 };
const STORES = [{ Id: id18('131', 43), Name: 'Chicago Michigan Ave 0043', ExternalReference: '0043' }, { Id: id18('131', 85), Name: 'Downtown Boulder 0085', ExternalReference: '0085' }];
const ANSWER = { success: true, errors: [], results: [
  { location: '0043', stockKeepingUnit: 'A', distance: 1.5, unit: 'mi', inStore: { earliestPickupTime: '2026-10-28T15:00:00Z', orderCutoffTime: '2026-10-28T13:00:00Z' }, inventory: { availableToOrder: 4 } },
  { location: '0043', stockKeepingUnit: 'B', distance: 1.5, unit: 'mi', inStore: null, inventory: { availableToOrder: 0 } },
  { location: '0085', stockKeepingUnit: 'A', distance: 926.07, unit: 'mi', inStore: null, inventory: { availableToOrder: 0 } }] };

// An org whose order ships to `ship` (null: no order group), whose latest order ships to `latest`, with saved addresses `saved`
// and the account's own address `account`. `post` answers the estimate.
function org({ ship = CHICAGO, latest = [], saved = [], account = {}, post = () => ANSWER } = {}) {
  return fakeOrg({ schema, objects: Object.keys(schema), queries: [
    [/FROM OrderSummary WHERE Id = /, [{ Id: OS, SalesStoreId: WS, AccountId: ACC }]],
    [/FROM OrderSummary WHERE AccountId = /, [{ SalesStoreId: WS }]],
    [/FROM OrderDeliveryGroupSummary WHERE OrderSummaryId = /, ship ? [ship] : []],
    [/FROM OrderDeliveryGroupSummary WHERE OrderSummary\.AccountId = /, latest],
    [/FROM ContactPointAddress WHERE ParentId = /, saved],
    [/FROM Account WHERE Id = /, [{ Id: ACC, ...account }]],
    [/FROM DeliveryEstimationSetup WHERE IsEnabled = true/, [{ Name: 'Alpine', ExternalReference: 'alpine', IsEnabled: true, ChannelId: WS }]], [/FROM WebStore WHERE Id/, [{ Name: 'Alpine' }]],
    [/FROM Location WHERE ExternalReference IN/, STORES]],
    posts: [[/\/estimate\/bopis$/, post]] });
}
const pickup = (o, q) => o.core.route(`/api/cs/pickup?${new URLSearchParams(q)}`);

test('country names become codes', () => {
  assert.equal(countryCode('US'), 'US');
  assert.equal(countryCode('us'), 'US');
  assert.equal(countryCode('United States'), 'US');
  assert.equal(countryCode('USA'), 'US');
  assert.equal(countryCode('United Kingdom'), 'GB');
  assert.equal(countryCode('Deutschland'), 'DE');
  assert.equal(countryCode('', '60611'), 'US');
  assert.equal(countryCode(null, '60611-1234'), 'US');
  assert.equal(countryCode('', 'SW1A 1AA'), null);
  assert.equal(countryCode('Narnia'), null);
});

test('the estimate gets the ship-to’s postal code and country, nothing else', async () => {
  const o = org();
  const r = await pickup(o, { account: ACC, order: OS, skus: 'A:2' });
  assert.deepEqual(o.calls.filter((c) => c.startsWith('POST')), ['POST /commerce/delivery/estimation-setup/alpine/estimate/bopis']);
  assert.deepEqual(o.bodies[0], { products: [{ stockKeepingUnit: 'A', quantity: 2 }], address: { countryCode: 'US', postalCode: '60611' }, unit: 'mi', radius: PICKUP.radius, maxReturnedLocations: PICKUP.max });
  assert.deepEqual(r.from, { kind: 'order', city: 'Chicago', state: 'IL' });
  assert.equal(r.radius, 25);
  assert.equal(PICKUP.max, 5);
  assert.ok(!o.soql().some((q) => /Street|Latitude|Longitude/.test(q)), 'no street or coordinates are even read');
});

test('origin falls through to a saved address', async () => {
  const o = org({ ship: null, latest: [{ ...CHICAGO, DeliverToPostalCode: null }], saved: [{ City: 'Austin', State: 'TX', PostalCode: '73301', Country: 'US', IsDefault: true }] });
  const r = await pickup(o, { account: ACC, skus: 'A:1' });
  assert.equal(o.bodies[0].address.postalCode, '73301');
  assert.equal(r.from.kind, 'saved');
});

test('the latest order’s ship-to comes before a saved address', async () => {
  const o = org({ ship: null, latest: [CHICAGO], saved: [{ City: 'Austin', State: 'TX', PostalCode: '73301', Country: 'US', IsDefault: true }] });
  const r = await pickup(o, { account: ACC, skus: 'A:1' });
  assert.equal(o.bodies[0].address.postalCode, '60611');
  assert.equal(r.from.kind, 'latest');
});

test('the account’s own address comes last', async () => {
  const o = org({ ship: null, account: { ShippingCity: 'Denver', ShippingState: 'CO', ShippingPostalCode: '80202', ShippingCountry: 'US' } });
  const r = await pickup(o, { account: ACC, skus: 'A:1' });
  assert.equal(o.bodies[0].address.postalCode, '80202');
  assert.equal(r.from.kind, 'account');
});

test('a typed postal code wins and says so', async () => {
  const o = org();
  const r = await pickup(o, { account: ACC, order: OS, skus: 'A:1', postal: 'sw1a 1aa', country: 'gb' });
  assert.deepEqual(o.bodies[0].address, { countryCode: 'GB', postalCode: 'SW1A 1AA' });
  assert.equal(o.bodies[0].unit, 'mi', 'the UK measures in miles');
  assert.deepEqual(r.from, { kind: 'typed', city: null, state: null });
  const de = await pickup(o, { account: ACC, order: OS, skus: 'A:1', postal: '10115', country: 'DE' });
  assert.equal(o.bodies[1].unit, 'km');
  assert.equal(de.unit, 'km');
});

test('results group by store and keep empty ones', async () => {
  const r = await pickup(org(), { account: ACC, order: OS, skus: 'A:2,B:1' });
  assert.deepEqual(r.stores.map((s) => s.name), ['Chicago Michigan Ave 0043', 'Downtown Boulder 0085']);
  const [chi, bou] = r.stores;
  assert.equal(chi.distance, 1.5);
  assert.deepEqual(chi.items, { A: 4, B: 0 });
  assert.equal(chi.all, false);
  assert.equal(chi.pickupFrom, '2026-10-28T15:00:00Z');
  assert.equal(chi.orderBy, '2026-10-28T13:00:00Z');
  assert.equal(chi.id, STORES[0].Id);
  assert.deepEqual(bou.items, { A: 0 });
  assert.equal(bou.pickupFrom, null);
});

test('a store with every item says so', async () => {
  const r = await pickup(org(), { account: ACC, order: OS, skus: 'A:3' });
  assert.equal(r.stores[0].all, true);
  assert.equal(r.stores[1].all, false);
});

test('no postal code anywhere asks for one', async () => {
  const o = org({ ship: { ...CHICAGO, DeliverToPostalCode: null } });
  const r = await pickup(o, { account: ACC, order: OS, skus: 'A:1' });
  assert.equal(o.bodies.length, 0, 'nothing is asked');
  assert.equal(r.needPostal, true);
  assert.deepEqual(r.stores, []);
});

test('an org without the estimate says so', async () => {
  const o = org({ post: () => { throw Object.assign(new Error('The requested resource does not exist'), { httpStatus: 404 }); } });
  const r = await pickup(o, { account: ACC, order: OS, skus: 'A:1' });
  assert.match(r.note, /doesn’t offer pickup estimates/);
  assert.deepEqual(r.stores, []);
});

test('the route refuses bad input', async () => {
  const o = org();
  for (const q of [{ account: 'x', skus: 'A:1' }, { account: ACC, skus: 'A:1', postal: '<script>' }, { account: ACC, skus: 'A:1,' }, { account: ACC, skus: '' },
    { account: ACC, skus: 'A:1', country: 'USA' }, { account: ACC, order: 'nope', skus: 'A:1' }])
    await assert.rejects(pickup(o, q), /Bad input/, JSON.stringify(q));
});

// ---------- after review ----------
test('UK is the United Kingdom', () => {
  assert.equal(countryCode('UK'), 'GB');
  assert.equal(countryCode('uk'), 'GB');
});

test('a store is ready when its last item is', async () => {
  const both = { success: true, errors: [], results: [
    { location: '0043', stockKeepingUnit: 'A', distance: 1.5, unit: 'mi', inStore: { earliestPickupTime: '2026-10-28T15:00:00Z', orderCutoffTime: '2026-10-28T13:00:00Z' }, inventory: { availableToOrder: 4 } },
    { location: '0043', stockKeepingUnit: 'B', distance: 1.5, unit: 'mi', inStore: { earliestPickupTime: '2026-10-28T18:00:00Z', orderCutoffTime: '2026-10-28T12:00:00Z' }, inventory: { availableToOrder: 2 } }] };
  const r = await pickup(org({ post: () => both }), { account: ACC, order: OS, skus: 'A:1,B:1' });
  assert.equal(r.stores[0].pickupFrom, '2026-10-28T18:00:00Z', 'ready when B is');
  assert.equal(r.stores[0].orderBy, '2026-10-28T12:00:00Z', 'the earliest cutoff');
});

test('a country the estimate can’t read asks for the country, not a postal code', async () => {
  const o = org({ ship: { ...CHICAGO, DeliverToCountry: 'Österreich', DeliverToPostalCode: '1010' } });
  const r = await pickup(o, { account: ACC, order: OS, skus: 'A:1' });
  assert.equal(o.bodies.length, 0);
  assert.equal(r.needCountry, true);
  assert.equal(r.needPostal, false);
});

test('a refused authorization reaches the page as one', async () => {
  const o = org({ post: () => { throw Object.assign(new Error('Allow OM Service Console to work as you first'), { httpStatus: 403, authorize: true }); } });
  await assert.rejects(pickup(o, { account: ACC, order: OS, skus: 'A:1' }), (e) => e.authorize === true);
});
