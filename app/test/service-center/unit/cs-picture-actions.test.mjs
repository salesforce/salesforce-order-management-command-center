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
// A product's picture, saved on it once the order page has shown it (om-actions.js product.image, csPicture and pictureFacts
// in om-core-commerce.js): the read gives the details' picture, else the product's saved one; the write keeps its one shape
// (DisplayUrl, an https address), saves only the picture the gate's own read of the details names, only on a product that has
// none, and hands the relay the store and customer it holds the write to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActions, permitted, recordWrite, OPERATIONS, PICTURE_MAX } from "../../../public/service-center/actions/om-actions.js";
import { createCore } from "../../../public/composition/om-core.js";
import { relayChecked } from "../../support/apex-source.mjs";

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const STORE = id18('0ZE', 3), ACC = id18('001', 7), PROD = id18('01t', 5);
const PIC = 'https://s3.amazonaws.com/nto/default/images/small/bib.jpg';

test('recordWrite takes a product’s picture, DisplayUrl only, an https address', () => {
  assert.ok(OPERATIONS.includes('product.image'));
  assert.ok(recordWrite('PATCH', `/sobjects/Product2/${PROD}`, { DisplayUrl: PIC }));
  const no = (b, path = `/sobjects/Product2/${PROD}`) => assert.equal(recordWrite('PATCH', path, b), false, JSON.stringify(b));
  no({ DisplayUrl: PIC, Name: 'Renamed' });
  no({ Name: 'Renamed' });
  no({ DisplayUrl: 'http://example.com/a.jpg' });
  no({ DisplayUrl: 'javascript:alert(1)' });
  no({ DisplayUrl: 'https://example.com/a b.jpg' });
  no({ DisplayUrl: `https://example.com/${'a'.repeat(PICTURE_MAX)}` });
  no({ DisplayUrl: null });
  no({ DisplayUrl: PIC }, '/sobjects/Product2/not-an-id');
});

function fake(facts) {
  const calls = [], asked = [];
  const send = async (method, path, body, scope) => {
    assert.ok(permitted(method, path, body), `not permitted: ${method} ${path} ${JSON.stringify(body)}`);
    calls.push({ method, path, body, scope });
    return { status: 204, body: null };
  };
  const pictures = facts === undefined ? null : async (...a) => { asked.push(a); if (facts instanceof Error) throw facts; return facts; };
  return { actions: createActions({ send: relayChecked(send), version: '68.0', pictures }), calls, asked };
}
const run = (actions, b = {}) => actions.run({ op: 'product.image', store: STORE, account: ACC, productId: PROD, image: PIC, confirm: true, ...b });

test('product.image checks its inputs and needs confirm before reading anything', async () => {
  const { actions, asked } = fake({ image: PIC, saved: null });
  await assert.rejects(run(actions, { productId: 'nope' }), /Bad product Id/);
  await assert.rejects(run(actions, { store: 'x' }), /Bad store Id/);
  await assert.rejects(run(actions, { image: 'http://example.com/a.jpg' }), /Bad picture/);
  await assert.rejects(run(actions, { confirm: false }), /confirm/);
  assert.equal(asked.length, 0);
  await assert.rejects(run(fake().actions), /can’t be saved here/);
});

test('product.image saves the details’ picture on a product with none, held to its store and customer', async () => {
  const { actions, calls, asked } = fake({ image: PIC, saved: null });
  assert.deepEqual(await run(actions).then(({ saved, image }) => ({ saved, image })), { saved: true, image: PIC });
  assert.deepEqual(asked, [[PROD, STORE, ACC]]);
  assert.deepEqual(calls, [{ method: 'PATCH', path: `/sobjects/Product2/${PROD}`, body: { DisplayUrl: PIC }, scope: { store: STORE, account: ACC } }]);
});

test('product.image keeps a saved picture, refuses one the details don’t name, and saves nothing when the read fails', async () => {
  const kept = fake({ image: PIC, saved: 'https://example.com/old.jpg' });
  assert.deepEqual(await run(kept.actions).then(({ saved, image }) => ({ saved, image })), { saved: false, image: 'https://example.com/old.jpg' });
  assert.equal(kept.calls.length, 0);
  const other = fake({ image: 'https://example.com/other.jpg', saved: null });
  await assert.rejects(run(other.actions), (e) => e.code === 422 && /not the picture/.test(e.message));
  const none = fake({ image: null, saved: null });
  await assert.rejects(run(none.actions), /not the picture/);
  const failed = fake(new Error('The locale es isn’t supported'));
  await assert.rejects(run(failed.actions), (e) => e.code === 503 && /nothing was saved/.test(e.message));
  assert.equal(other.calls.length + none.calls.length + failed.calls.length, 0);
});

// csPicture and pictureFacts: Order Management's details for the store and customer, and the product's DisplayUrl.
function core(details, product2 = [{ Id: PROD, DisplayUrl: null }], fields = ['Id', 'DisplayUrl']) {
  const asked = [];
  const c = createCore({ instanceUrl: () => 'https://x.my.salesforce.com', request: async (p) => {
    asked.push(p);
    if (/\/sobjects\/Product2\/describe/.test(p)) return { name: 'Product2', fields: fields.map((name) => ({ name, type: 'string' })) };
    if (p.startsWith('/query?')) {
      const q = decodeURIComponent(p.slice('/query?q='.length));
      if (/FROM Product2/.test(q)) return { records: product2, done: true };
    }
    if (p.startsWith(`/commerce/order-management/webstores/${STORE}/products/`)) {
      if (details instanceof Error) throw details;
      return details;
    }
    throw Object.assign(new Error(`unexpected ${p}`), { httpStatus: 404 });
  } });
  return { c, asked };
}
const DETAILS = { productId: PROD, imageGroups: [{ viewType: 'small', images: [{ url: '/cms/delivery/media/MCX' }, { url: PIC.replace('&', '&amp;'), alternateText: 'Bib' }] }] };

test('csPicture shows the details’ picture, and says whether it can be saved', async () => {
  const { c, asked } = core(DETAILS);
  assert.deepEqual(await c.route(`/api/cs/picture/${PROD}?store=${STORE}&account=${ACC}`), { image: PIC, alt: 'Bib', from: 'details', direct: true, saved: null });
  assert.ok(asked.includes(`/commerce/order-management/webstores/${STORE}/products/${PROD}?effectiveAccountId=${ACC}&excludePrices=true`));
  const has = core(DETAILS, [{ Id: PROD, DisplayUrl: 'https://example.com/old.jpg' }]).c;
  assert.equal((await has.route(`/api/cs/picture/${PROD}?store=${STORE}&account=${ACC}`)).saved, 'https://example.com/old.jpg');
});

test('csPicture falls back to the saved picture when the details can’t answer or have none', async () => {
  const saved = [{ Id: PROD, DisplayUrl: PIC }];
  for (const d of [Object.assign(new Error('The locale es isn’t supported or activated for this site.'), { httpStatus: 500 }), { productId: PROD, imageGroups: [] }]) {
    assert.deepEqual(await core(d, saved).c.route(`/api/cs/picture/${PROD}?store=${STORE}&account=${ACC}`), { image: PIC, alt: null, from: 'product', direct: false, saved: PIC });
  }
  assert.deepEqual(await core({ imageGroups: [] }).c.route(`/api/cs/picture/${PROD}?store=${STORE}&account=${ACC}`), { image: null, alt: null, from: null, direct: false, saved: null });
  await assert.rejects(core(DETAILS).c.route(`/api/cs/picture/nope?store=${STORE}&account=${ACC}`), /Bad Id/);
});

test('pictureFacts reads the first direct picture and the saved one, and throws when either read fails', async () => {
  assert.deepEqual(await core(DETAILS).c.pictureFacts(PROD, STORE, ACC), { image: PIC, saved: null });
  await assert.rejects(core(new Error('down')).c.pictureFacts(PROD, STORE, ACC), /down/);
  await assert.rejects(core(DETAILS, [{ Id: PROD }], ['Id']).c.pictureFacts(PROD, STORE, ACC), /DisplayUrl can’t be read/);
  await assert.rejects(core(DETAILS, []).c.pictureFacts(PROD, STORE, ACC), /No such product/);
});
