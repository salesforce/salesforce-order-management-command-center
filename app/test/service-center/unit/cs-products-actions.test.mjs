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
// A B2C Commerce product Salesforce has no product for, made on the agent's click (om-actions.js product.create): the write
// keeps its one shape field by field, only what the gate's own read of Order Management's details says is missing is made, in
// a B2C Commerce store, all or nothing, and the relay is handed the store, customer and SKU it holds the write to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActions, permitted, recordWrite, OPERATIONS, PRODUCT_FIELDS, PRODUCTS_MAX } from "../../../public/service-center/actions/om-actions.js";
import { createCore } from "../../../public/composition/om-core.js";
import { relayChecked } from "../../support/apex-source.mjs";

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const STORE = id18('0ZE', 3), ACC = id18('001', 7), V = '/services/data/v68.0';
const step = (i, body) => ({ method: 'POST', url: `${V}/sobjects/Product2`, referenceId: `p${i}`, body });
const product = (sku, name = 'Women’s Rainier Bib') => ({ Name: name, Description: name, StockKeepingUnit: sku, ProductCode: sku, IsActive: true });
const shape = (...bodies) => ({ allOrNone: true, compositeRequest: bodies.map((b, i) => step(i + 1, b)) });

function fake({ facts, answer } = {}) {
  const calls = [], asked = [];
  const send = async (method, path, body, scope) => {
    assert.ok(permitted(method, path, body), `not permitted: ${method} ${path} ${JSON.stringify(body)}`);
    calls.push({ method, path, body, scope });
    return { status: 200, body: answer ? answer(body) : { compositeResponse: body.compositeRequest.map((x, i) => ({ referenceId: x.referenceId, httpStatusCode: 201, body: { id: id18('01t', i + 1), success: true } })) } };
  };
  const products = facts === undefined ? null : async (...a) => { asked.push(a); if (facts instanceof Error) throw facts; return facts; };
  return { actions: createActions({ send: relayChecked(send), version: '68.0', products }), calls, asked };
}
const MISSING = { storeType: 'B2CE', missing: [{ sku: '2030630AC8AXS', name: 'Women’s Rainier Bib' }, { sku: '2030630AC8AEL', name: 'Women’s Rainier Bib' }], existing: { '2030630AC8AEM': id18('01t', 9) } };
const run = (actions, b = {}) => actions.run({ op: 'product.create', store: STORE, account: ACC, sku: '2030630AC8AEL', confirm: true, ...b });

test('recordWrite takes the new products, field by field', () => {
  assert.ok(OPERATIONS.includes('product.create'));
  assert.deepEqual(PRODUCT_FIELDS, ['Name', 'Description', 'StockKeepingUnit', 'ProductCode', 'IsActive']);
  assert.ok(recordWrite('POST', '/composite', shape(product('A1'))));
  assert.ok(recordWrite('POST', '/composite', shape(product('A1'), product('A2'))));
  const no = (b) => assert.equal(recordWrite('POST', '/composite', b), false, JSON.stringify(b));
  no(shape({ ...product('A1'), Family: 'Outerwear' })); // a field outside the list
  no(shape({ ...product('A1'), IsActive: false }));
  no(shape({ ...product('A1'), ProductCode: 'B1' })); // its code is its SKU
  no(shape({ ...product('A1'), Description: 'Something else' })); // its description is its name
  no(shape(product('A1', ' ')));
  no(shape(product('A1', 'x'.repeat(256))));
  no(shape(product('A 1'))); no(shape(product('A/1'))); no(shape(product('x'.repeat(81))));
  const { Description, ...noDescription } = product('A1');
  no(shape(noDescription));
  no(shape(product('A1'), product('a1'))); // one product a SKU
  no({ ...shape(product('A1')), allOrNone: false });
  no({ allOrNone: true, compositeRequest: [{ ...step(2, product('A1')) }] }); // p1, p2, … in order
  no({ allOrNone: true, compositeRequest: [{ ...step(1, product('A1')), method: 'PATCH' }] });
  no({ allOrNone: true, compositeRequest: [{ ...step(1, product('A1')), url: `${V}/sobjects/PricebookEntry` }] });
  no(shape(...Array.from({ length: PRODUCTS_MAX + 1 }, (_, i) => product(`A${i}`))));
  assert.equal(recordWrite('POST', '/sobjects/Product2', product('A1')), false); // only through the composite
});

test('product.create checks its inputs and needs confirm before reading anything', async () => {
  const { actions, calls, asked } = fake({ facts: MISSING });
  await assert.rejects(run(actions, { confirm: undefined }), /^Error: Preview the change and confirm it before submitting$/);
  await assert.rejects(run(actions, { sku: 'a/b' }), /^Error: Bad SKU$/);
  await assert.rejects(run(actions, { sku: '' }), /^Error: Bad SKU$/);
  await assert.rejects(run(actions, { store: 'nope' }), /^Error: Bad store Id$/);
  await assert.rejects(run(actions, { account: 'x' }), /^Error: Bad customer Id$/);
  assert.equal(calls.length + asked.length, 0);
  await assert.rejects(run(fake().actions), (e) => e.code === 400 && /can’t be made here/.test(e.message));
});

test('product.create makes one product for each SKU Salesforce lacks, all or nothing, held to its store, customer and SKU', async () => {
  const { actions, calls, asked } = fake({ facts: MISSING });
  const r = await run(actions);
  assert.deepEqual(asked, [[STORE, ACC, '2030630AC8AEL']]);
  assert.deepEqual(r, { op: 'product.create', created: [{ sku: '2030630AC8AXS', productId: id18('01t', 1) }, { sku: '2030630AC8AEL', productId: id18('01t', 2) }],
    existing: { '2030630AC8AEM': id18('01t', 9) } });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, shape(product('2030630AC8AXS'), product('2030630AC8AEL')));
  assert.deepEqual(calls[0].scope, { store: STORE, account: ACC, sku: '2030630AC8AEL' });
});

test('product.create makes nothing it shouldn’t', async () => {
  const none = fake({ facts: { storeType: 'B2CE', missing: [], existing: { '2030630AC8AEL': id18('01t', 4) } } });
  assert.deepEqual(await run(none.actions), { op: 'product.create', created: [], existing: { '2030630AC8AEL': id18('01t', 4) } });
  assert.equal(none.calls.length, 0);
  const lightning = fake({ facts: { ...MISSING, storeType: 'B2C' } });
  await assert.rejects(run(lightning.actions), (e) => e.code === 422 && /only a B2C Commerce store/.test(e.message));
  const many = fake({ facts: { storeType: 'B2CE', missing: Array.from({ length: PRODUCTS_MAX + 1 }, (_, i) => ({ sku: `S${i}`, name: 'Bib' })), existing: {} } });
  await assert.rejects(run(many.actions), (e) => e.code === 422 && /more than the 100 made at once/.test(e.message));
  const unread = fake({ facts: new Error('INVALID_ID_FIELD') });
  await assert.rejects(run(unread.actions), (e) => e.code === 503 && /couldn’t be read, so nothing was made: INVALID_ID_FIELD/.test(e.message));
  for (const f of [lightning, many, unread]) assert.equal(f.calls.length, 0);
});

test('a product the org refuses makes none of them', async () => {
  const { actions } = fake({ facts: MISSING, answer: () => ({ compositeResponse: [{ referenceId: 'p1', httpStatusCode: 400, body: [{ errorCode: 'INSUFFICIENT_ACCESS_OR_READONLY', message: 'You can’t create products' }] },
    { referenceId: 'p2', httpStatusCode: 400, body: [{ errorCode: 'PROCESSING_HALTED', message: 'Processing halted' }] }] }) });
  await assert.rejects(run(actions), (e) => e.code === 422 && e.message === 'You can’t create products');
});

// productFacts in om-core-commerce.js: what's missing comes from Order Management's details and a look among Product2s.
function core(details, product2 = [], type = 'B2CE') {
  const asked = [];
  const c = createCore({ instanceUrl: () => 'https://x.my.salesforce.com', request: async (p) => {
    asked.push(p);
    if (p.startsWith('/query?')) {
      const q = decodeURIComponent(p.slice('/query?q='.length));
      if (/FROM WebStore/.test(q)) return { records: type ? [{ Id: STORE, Type: type }] : [], done: true };
      if (/FROM Product2/.test(q)) return { records: product2, done: true };
    }
    if (p.startsWith(`/commerce/order-management/webstores/${STORE}/products/`)) return details;
    throw Object.assign(new Error(`unexpected ${p}`), { httpStatus: 404 });
  } });
  return { c, asked };
}
const DETAILS = { name: 'Women&#39;s Rainier L5   Gtx Pro Full Zip Bib', productId: '', stockKeepingUnit: '2030630AC8AEL',
  variants: [{ productId: '', stockKeepingUnit: '2030630AC8AXS' }, { productId: id18('01t', 9), stockKeepingUnit: '2030630AC8AEM' }, { productId: '', stockKeepingUnit: "2030630AC8'L" }, { productId: '', stockKeepingUnit: '2030630AC8AEL' }] };

test('productFacts lists each SKU no Salesforce product has, with B2C Commerce’s name', async () => {
  const { c, asked } = core(DETAILS, [{ Id: id18('01t', 8), StockKeepingUnit: '2030630ac8axs' }]);
  const f = await c.productFacts(STORE, ACC, '2030630AC8AEL');
  const name = "Women's Rainier L5 Gtx Pro Full Zip Bib";
  assert.deepEqual(f, { storeType: 'B2CE', missing: [{ sku: "2030630AC8'L", name }, { sku: '2030630AC8AEL', name }],
    existing: { '2030630AC8AEM': id18('01t', 9), '2030630ac8axs': id18('01t', 8) } });
  assert.ok(asked.includes(`/commerce/order-management/webstores/${STORE}/products/2030630AC8AEL?effectiveAccountId=${ACC}&excludeMedia=true`));
  const q = decodeURIComponent(asked.find((p) => p.includes('Product2')).slice('/query?q='.length));
  assert.equal(q, "SELECT Id, StockKeepingUnit FROM Product2 WHERE StockKeepingUnit IN ('2030630AC8AXS', '2030630AC8\\'L', '2030630AC8AEL') LIMIT 200");
});

test('productFacts reads a product with no variants as itself, and refuses what it can’t use', async () => {
  const { c } = core({ name: 'Toddler Mitts', productId: '', stockKeepingUnit: '3040609AZEAEE' });
  assert.deepEqual((await c.productFacts(STORE, ACC, '3040609AZEAEE')).missing, [{ sku: '3040609AZEAEE', name: 'Toddler Mitts' }]);
  assert.equal((await core({ name: 'Mitts', productId: id18('01t', 1), stockKeepingUnit: 'M1' }).c.productFacts(STORE, ACC, 'M1')).missing.length, 0);
  assert.equal((await core({ name: 'Mitts', productId: '', stockKeepingUnit: 'M1' }, [], null).c.productFacts(STORE, ACC, 'M1')).storeType, null);
  assert.deepEqual((await core({ name: '', productId: '', stockKeepingUnit: 'M1' }).c.productFacts(STORE, ACC, 'M1')).missing, [{ sku: 'M1', name: 'M1' }]);
  for (const a of [['nope', ACC, 'M1'], [STORE, 'x', 'M1'], [STORE, ACC, 'a/b'], [STORE, ACC, '']]) await assert.rejects(c.productFacts(...a), (e) => e.code === 400);
  await assert.rejects(core({ success: false, errors: [{ message: 'PRICE_NOT_FOUND' }] }).c.productFacts(STORE, ACC, 'M1'), /PRICE_NOT_FOUND/);
});
