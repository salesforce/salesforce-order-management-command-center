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
// Which product pictures OM Service Console's order pages can't show, by store. For each product recent orders were for (once per
// store, GET /api/cs/ordered-products), it asks what the order page asks (GET /api/cs/picture/:id) and loads the picture:
//   ok       the picture loads (from the details, or saved on the product)
//   broken   the details name a picture that doesn't load (a 403 from S3 is a file that isn't there): the catalog's path
//   none     the details have no picture, and the product has none saved
//   failed   the details can't be read at all (their own error, e.g. a locale the store's B2C Commerce site hasn't turned on)
// Read-only: it writes nothing, not even the pictures the page would save. Signs in with the sf CLI, as the server does.
//   node app/tools/image-check.mjs [--org om-console] [--limit 2000] [--json]
// Exits 1 when any picture is broken, none or failed.
import { createCore } from "../../public/composition/om-core.js";
import { createConn } from "../../sf-conn.mjs";
const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };

async function loads(url) {
  try { const r = await fetch(url, { redirect: 'follow' }); await r.body?.cancel(); return r.status; } catch { return 0; }
}
export async function checkPicture(core, p, load = loads) {
  const at = `store=${p.store}&account=${p.account}`;
  const pic = await core.route(`/api/cs/picture/${p.productId}?${at}`).catch((e) => ({ error: e.message }));
  if (pic.image) {
    const status = await load(pic.image);
    return { ...p, state: status === 200 ? 'ok' : 'broken', status, from: pic.from, image: pic.image };
  }
  // No picture: the details' own answer says whether they have none or couldn't be read.
  const why = await core.route(`/api/cs/product/${p.productId}?${at}`).then(() => null, (e) => String(e.message).replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  return { ...p, state: why ? 'failed' : 'none', why };
}
async function pool(xs, n, f) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) { const k = i++; out[k] = await f(xs[k]); } }));
  return out;
}

function printResults(results) {
  const stores = Map.groupBy(results, (r) => r.store);
  for (const [store, rs] of stores) {
    const n = (s) => rs.filter((r) => r.state === s).length;
    console.log(`\n${rs[0].storeName || store} (${store}): ${rs.length} products, ${n('ok')} ok, ${n('broken')} broken, ${n('none')} none, ${n('failed')} failed`);
    for (const r of rs.filter((x) => x.state === 'broken')) console.log(`  broken ${r.status || 'no answer'}  ${r.name} (${r.productId})  ${r.image}`);
    for (const r of rs.filter((x) => x.state === 'none')) console.log(`  none        ${r.name} (${r.productId})`);
    // One line per reason: a store whose details fail, fails for every product.
    for (const [why, fs] of Map.groupBy(rs.filter((x) => x.state === 'failed'), (r) => r.why)) console.log(`  failed      ${fs.length} products: ${why}`);
  }
}
export async function main() {
  const alias = arg('org', process.env.OM_ORG_ALIAS || 'om-console'), limit = Number(arg('limit', 2000));
  const sfc = createConn({ alias });
  await sfc.requireConn();
  const core = createCore({ request: sfc.api, instanceUrl: () => sfc.current()?.instanceUrl, apiVersion: () => sfc.current()?.apiVersion });
  const { products } = await core.route(`/api/cs/ordered-products?limit=${limit}`);
  const results = await pool(products, 6, (p) => checkPicture(core, p));
  if (process.argv.includes('--json')) console.log(JSON.stringify(results, null, 2));
  else printResults(results);
  process.exitCode = results.some((r) => r.state !== 'ok') ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
import { fileURLToPath } from 'node:url';
