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
import { createCore } from '../../../public/operations-console/data/core.js';
import { fakeOrg, SCHEMA } from '../../support/fake-org.mjs';

const STORE = '0ZE000000000001', CHANNEL = '0bI000000000001';
const f = (name) => ({ name });
const schema = { OrderDeliveryGroupSummary: [...SCHEMA.OrderDeliveryGroupSummary, f('DeliverToCountry')],
  OrderSummary: [...SCHEMA.OrderSummary, f('SalesStoreId'), f('SalesChannelId')] };
const group = (state, country, i = 0) => ({ Id: '0aG' + String(i).padStart(12, '0'), OrderSummaryId: '1Os000000000001',
  DeliverToState: state, DeliverToCountry: country, DeliverToCity: 'Example city',
  OrderSummary: { OrderNumber: '10001', Status: 'Created', GrandTotalAmount: 35 } });
const org = (rows = [], extra = {}) => fakeOrg({ schema, queries: [[/FROM OrderDeliveryGroupSummary/, rows]], ...extra });
const read = (o, bucket, query = '') => o.core.route(`/api/console/outside?range=7d&country=${encodeURIComponent(bucket)}${query}`);

test('unplaced delivery groups preserve raw geography, order navigation and group identity', async () => {
  const o = org([group('ROO', 'US'), group('TX', 'US'), group(null, 'MX'), group('CA', 'Canada')]);
  const r = await read(o, 'unknown');
  assert.equal(r.rows.length, 1);
  assert.deepEqual(r.rows[0], { deliveryGroupId: '0aG000000000000', id: '1Os000000000001', number: '10001',
    status: 'Created', total: 35, ordered: null, city: 'Example city', state: 'ROO', country: 'US' });
  assert.equal(r.scanned, 4);
  assert.equal(r.capped, false);
  assert.equal(r.limit, 200);
  assert.equal(r.scanLimit, 2000);
  const q = o.soql()[0];
  assert.match(q, /CreatedDate = LAST_N_DAYS:7 ORDER BY CreatedDate DESC, Id DESC LIMIT 2000$/);
  assert.doesNotMatch(q, /DeliverToName|DeliverToStreet|Email|Phone/);
});

test('blank requires both fields blank, while unknown uses the same normalization as placement', async () => {
  const rows = [group(' ', null), group('(blank)', '(blank)'), group(null, 'US'), group(null, 'CA'),
    group('CA', 'CAN'), group('ROO', ' United   States '), group('ROO', null), group('ROO', 'unknown')];
  assert.equal((await read(org(rows), 'blank')).rows.length, 2);
  const unknown = await read(org(rows), 'unknown');
  assert.equal(unknown.rows.length, 2);
  assert.ok(unknown.rows.every((r) => r.state === 'ROO' && r.country !== 'unknown'));
});

test('separate delivery groups for one order are retained instead of claiming a distinct-order count', async () => {
  const r = await read(org([group(null, null, 1), group(null, null, 2)]), 'blank');
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].id, r.rows[1].id);
  assert.notEqual(r.rows[0].deliveryGroupId, r.rows[1].deliveryGroupId);
});

test('range, bucket and scope injection are refused before querying', async () => {
  const o = org();
  for (const url of ['/api/console/outside?range=forever&country=blank',
    '/api/console/outside?range=constructor&country=blank', '/api/console/outside?country=blank',
    '/api/console/outside?range=7d&country=MX', '/api/console/outside?range=7d&country=blank%27',
    '/api/console/outside?range=7d&country=blank&store=bad'])
    await assert.rejects(o.core.route(url), (e) => e.code === 400, url);
  assert.deepEqual(o.soql(), []);
});

test('drilldown keeps store and channel predicates; unsupported scope fails closed', async () => {
  const o = org([group(null, null)]);
  const r = await read(o, 'blank', `&store=${STORE}&channel=${CHANNEL}`);
  assert.deepEqual(r.scope, { store: STORE, channel: CHANNEL });
  assert.ok(o.soql()[0].includes(`OrderSummary.SalesStoreId = '${STORE}' AND OrderSummary.SalesChannelId = '${CHANNEL}'`));
  const missing = org([], { schema: { ...schema, OrderSummary: SCHEMA.OrderSummary } });
  await assert.rejects(read(missing, 'blank', `&store=${STORE}`), /filter|scope/i);
  assert.deepEqual(missing.soql(), []);
});

test('missing object or order link yields no rows without a query', async () => {
  for (const options of [{ objects: ['OrderSummary'] },
    { schema: { ...schema, OrderDeliveryGroupSummary: [f('DeliverToState'), f('DeliverToCountry')] } }]) {
    const o = org([], options), r = await read(o, 'blank');
    assert.deepEqual(r.rows, []);
    assert.equal(r.capped, false);
    assert.deepEqual(o.soql(), []);
  }
});

test('unreadable state or country cannot be mistaken for an actually blank field', async () => {
  for (const field of ['DeliverToState', 'DeliverToCountry']) {
    const o = org([], { schema: { ...schema, OrderDeliveryGroupSummary: schema.OrderDeliveryGroupSummary.filter((f) => f.name !== field) } });
    await assert.rejects(read(o, 'blank'), /readable state and country/);
    assert.deepEqual(o.soql(), []);
  }
});

test('optional order relationship leaves are described before selection', async () => {
  const o = org([group('ROO', 'US')], { schema: { ...schema, OrderSummary: [f('Id')] } });
  await read(o, 'unknown');
  assert.doesNotMatch(o.soql()[0], /OrderSummary\./);
});

test('a display cap is conservative, explicit and survives JSON', async () => {
  const r = await read(org(Array.from({ length: 201 }, (_, i) => group('ROO', 'US', i))), 'unknown');
  assert.equal(r.rows.length, 200);
  assert.equal(JSON.parse(JSON.stringify(r)).capped, true);
  assert.equal(r.scanned, 201);
  assert.equal((await read(org(Array.from({ length: 200 }, (_, i) => group('ROO', 'US', i))), 'unknown')).capped, false);
});

test('a scan ending on an API boundary stays partial even when no matching addresses were found', async () => {
  const r = await read(org(Array.from({ length: 2000 }, (_, i) => group('TX', 'US', i))), 'unknown');
  assert.deepEqual(r.rows, []);
  assert.equal(r.capped, true);
  assert.equal(r.scanned, 2000);
});

test('a server cursor marks a shorter scan partial even below both limits', async () => {
  const o = org();
  const request = async (path, body) => {
    const r = await o.request(path, body);
    return path.startsWith('/query?') ? { ...r, done: false } : r;
  };
  const { createCore } = await import('../../../public/operations-console/data/core.js');
  const core = createCore({ request, instanceUrl: () => 'https://test.my.salesforce.com' });
  const r = await core.route('/api/console/outside?range=7d&country=blank');
  assert.equal(r.capped, true);
  assert.deepEqual(r.rows, []);
});

test('query failures propagate rather than masquerading as an empty complete list', async () => {
  const o = org([], { queries: [[/FROM OrderDeliveryGroupSummary/, () => { throw new Error('Read failed'); }]] });
  await assert.rejects(read(o, 'blank'), /Read failed/);
});


test('unplaced schema failures surface as errors and can be retried', async () => {
  for (const object of ['OrderDeliveryGroupSummary', 'OrderSummary']) {
    for (const status of [503, 403]) {
      const base = org([group(null, null)]);
      let fail = true;
      const core = createCore({ instanceUrl: () => 'https://test.my.salesforce.com', request: (path) => {
        if (fail && path === `/sobjects/${object}/describe`) return Promise.reject(Object.assign(new Error('Read unavailable'), { httpStatus: status }));
        return base.request(path);
      } });
      await assert.rejects(read({ core }, 'blank'), /Couldn't read .* fields; try again/);
      assert.deepEqual(base.soql(), []);
      fail = false;
      assert.equal((await read({ core }, 'blank')).rows.length, 1, `${object} ${status} retry`);
    }
  }
});

test('unplaced independent schema reads start before either response is released', async () => {
  const base = org([group(null, null)]), started = new Set();
  const gate = Promise.withResolvers();
  const core = createCore({ instanceUrl: () => 'https://test.my.salesforce.com', request: async (path) => {
    if (/^\/sobjects\/(OrderDeliveryGroupSummary|OrderSummary)\/describe$/.test(path)) { started.add(path); await gate.promise; }
    return base.request(path);
  } });
  const pending = read({ core }, 'blank');
  try {
    await new Promise(setImmediate);
    assert.equal(started.size, 2, 'both describes begin while responses are blocked');
  } finally { gate.resolve(); }
  assert.equal((await pending).rows.length, 1);
});


test('unplaced drilldown excludes placed Natural Earth US aliases with and without country', async () => {
  const rows = [group('Wash.', 'US'), group('D.C.', 'US'), group('Wash.', null), group('D.C.', null),
    group('ROO', 'US'), group('ROO', null), group('Wash.', 'MX'), group('D.C.', 'Narnia')];
  const r = await read(org(rows), 'unknown');
  assert.equal(r.capped, false);
  assert.deepEqual(r.rows.map((row) => [row.state, row.country]), [['ROO', 'US'], ['ROO', null]]);
});
