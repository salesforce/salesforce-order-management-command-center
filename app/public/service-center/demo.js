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
// Sample data for OM Service Console (?demo=1): a small org held in memory that answers the same routes, in the same shapes, as
// om-core.js and om-actions.js. Previews compute their numbers from the inputs and submits change the sample orders, so every
// action can be tried end to end without an org. Nothing here talks to Salesforce.
import { ID_RE, reasonsFor } from '../shared/data/om-reads.js';
import { customerRecords, creditRoom, policyFor, policyCheck, POLICY_ACTIONS, moneyState, returnCredit, changeLineTotal, offBy, taxMarkdown } from '../shared/data/om-rules.js';
import { classifyQuery } from './data/om-core-find.js';
import { CS_RECORDS } from './data/om-core-records.js';
import { cartBreakdown, countryCode } from './data/om-core-commerce.js';
import { bundlesOf, bundleIndex, latestDelivery, groupFoLines, bundleCheck, BUNDLE_OPS } from '../shared/data/om-bundles.js';

const DEMO_REASONS = ['Unknown', 'Damaged', 'Defective', 'Duplicate Order', 'Wrong Item', 'Wrong Quantity', 'Not Satisfied', 'Outdated', 'Other'];

const TAX = 0.0825;
const r2 = (n) => Math.round(n * 100) / 100;
const day = 864e5;

const ROWS = [
  ['DP001', 'Summit rain shell', 'NW-4471', 189, 'Outerwear'], ['DP002', 'Trail runner', 'NW-2210', 139, 'Footwear'], ['DP003', 'Merino tee', 'NW-1180', 48, 'Base layers'],
  ['DP004', 'Trek socks 3-pack', 'NW-0912', 24, 'Accessories'], ['DP005', 'Ridge 28L daypack', 'NW-3305', 119, 'Packs'], ['DP006', 'Down vest', 'NW-4410', 159, 'Outerwear'],
  ['DP007', 'Alpine fleece', 'NW-4120', 98, 'Mid layers'], ['DP008', 'Camp mug', 'NW-0420', 18, 'Camp'], ['DP009', 'Headlamp 400', 'NW-0711', 42, 'Camp'],
  ['DP010', 'Hiking poles (pair)', 'NW-0815', 89, 'Accessories'], ['DP011', 'Insulated bottle 1L', 'NW-0466', 36, 'Camp'], ['DP012', 'Waterproof gloves', 'NW-0960', 54, 'Accessories'],
  ['DP013', 'Approach shoe', 'NW-2290', 149, 'Footwear'], ['DP014', 'Sun hoodie', 'NW-1250', 58, 'Base layers'], ['DP015', 'Bivy sack', 'NW-3610', 229, 'Camp'],
  ['DP016', 'Packable down jacket - Small', 'NW-4480-S', 199, 'Outerwear'], ['DP017', 'Packable down jacket - Medium', 'NW-4480-M', 199, 'Outerwear'],
  ['DP018', 'Packable down jacket - Large', 'NW-4480-L', 209, 'Outerwear'],
];
// The two bundles and the parts only they bring (BUNDLES below). The big restock order keeps to the products above.
const KIT_ROWS = [
  ['DP019', 'Summit camp kit', 'NW-KIT1', 249, 'Camp'], ['DP020', 'Trailhead 2 tent', 'NW-3720', 199, 'Camp'], ['DP021', 'Ember stove', 'NW-0730', 69, 'Camp'],
  ['DP022', 'Fuel canister', 'NW-0735', 9, 'Camp'], ['DP023', 'Trail guide', 'NW-0100', 15, 'Camp'], ['DP024', 'Camp chair', 'NW-0840', 35, 'Camp'], ['DP025', 'Trek day kit', 'NW-KIT2', 89, 'Packs'],
];
const CATALOG = [...ROWS, ...KIT_ROWS].map(([id, name, code, price, family]) => ({ productId: id.padEnd(15, '0'), name, code, sku: code, price, family }));
// One variation family (Order Management's product details list a variant's siblings), and one product the store won't
// sell this customer, as Order Management's search answers them.
const SIZES = { 'NW-4480-S': 'Small', 'NW-4480-M': 'Medium', 'NW-4480-L': 'Large' };
const UNSOLD = { 'NW-3610': 'Price not found.' };
// Two bundles, as Order Management links them: each part, how many come per bundle, and how it's priced and scales. The camp
// kit's price has its tent, stove and fuel in it; its trail guide comes once whatever the number of kits; its chair is an
// add-on priced on its own. B2C Commerce stores can't sell either.
const BUNDLES = {
  'NW-KIT1': [['NW-3720', 1], ['NW-0730', 1], ['NW-0735', 2], ['NW-0100', 1, { scale: 'Constant' }], ['NW-0840', 1, { mainRole: 'AddOn', partRole: 'AddOnComponent', included: false }]],
  'NW-KIT2': [['NW-3305', 1], ['NW-0466', 1]],
};
const B2CE_MSG = 'Bundles can’t be ordered in a B2C Commerce store';
// A family B2C Commerce sells, with stock, that Salesforce has no products for until an agent makes them from a product
// search (product.create): its products then join the catalog, one per size, named as B2C Commerce names the family.
const B2CE_ONLY = { name: 'Women’s Ridge bib', family: 'Outerwear', price: 229, sizes: [['NW-5120-XS', 'XS'], ['NW-5120-S', 'S'], ['NW-5120-M', 'M'], ['NW-5120-L', 'L'], ['NW-5120-XL', 'XL']] };
const product = (code) => CATALOG.find((p) => p.code === code);
// The store's price list today: two products have moved since the sample orders were placed, and one has a promotion.
const STORE_PRICE = { 'NW-4471': 179, 'NW-2210': 139, 'NW-1180': 52, 'NW-3305': 109 };
const PROMO = { 'NW-0912': 0.2 };
const ORDER_PROMO = { name: '$10 off orders over $100', over: 100, off: 10, code: 'TRAIL10' };

const PEOPLE = [
  { name: 'Avery Chen', email: 'avery.chen@example.com', phone: '(512) 555-0110', city: 'Austin', state: 'TX', street: '1408 Barton Springs Rd', zip: '78704', since: 1900, tier: 'Gold', points: 6210 },
  { name: 'Jordan Diaz', email: 'jordan.diaz@example.com', phone: '(303) 555-0142', city: 'Denver', state: 'CO', street: '2200 Larimer St', zip: '80205', since: 1100, tier: 'Platinum', points: 18420 },
  { name: 'Sam Patel', email: 'sam.patel@example.com', phone: '(206) 555-0177', city: 'Seattle', state: 'WA', street: '810 Pine St', zip: '98101', since: 420, tier: 'Silver', points: 880 },
  { name: 'Riley Morgan', email: 'riley.morgan@example.com', phone: '(404) 555-0123', city: 'Atlanta', state: 'GA', street: '75 Peachtree Pl', zip: '30309', since: 60, tier: null, points: 0 },
  { name: 'Northwind Outfitters', email: 'orders@northwind.example', phone: '(312) 555-0190', city: 'Chicago', state: 'IL', street: '233 S Wacker Dr', zip: '60606', since: 1400, tier: null, points: 0, business: true },
  { name: 'Casey Nguyen', email: 'casey.nguyen@example.com', phone: '(415) 555-0168', city: 'San Francisco', state: 'CA', street: '550 Valencia St', zip: '94110', since: 780, tier: 'Gold', points: 4120 },
];

// Northwind's restock for its two stores: one order of 2,000 lines, every product in each colour and size, to try a big order's
// search, selection and pages. Every 25th line has shipped and every 40th has partly shipped, so not every line can be cancelled.
const COLOURS = ['Black', 'Slate', 'Moss', 'Rust', 'Navy', 'Sand', 'Plum', 'Ice', 'Fern', 'Ember'], FITS = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'];
const RESTOCK = CATALOG.filter((p) => !SIZES[p.code] && ROWS.some((r) => r[2] === p.code)).flatMap((p) => COLOURS.flatMap((c) => FITS.map((s) => [p, c, s])));
const BULK = Array.from({ length: 2000 }, (_, i) => {
  const [p, c, s] = RESTOCK[i % RESTOCK.length], store = i < RESTOCK.length ? 'A' : 'B', qty = 1 + ((i * 7) % 12);
  return [p.code, qty, i % 25 === 24 ? qty : i % 40 === 39 ? Math.ceil(qty / 2) : 0, `${p.name}, ${c}, ${s}`, `${p.sku}-${c.slice(0, 3).toUpperCase()}-${s}-${store}`];
});

// Order recipes per customer: [days ago, status, [[code, qty, fulfilled]], delivery method, channel, { store }]. Status drives
// what each line allows: Approved lines are still Ordered (editable, cancellable); Fulfilled lines can be adjusted after the
// fact. A bundle's line brings its parts (BUNDLES), each shipped in step with it unless [.., { part code: shipped }] says.
const RECIPES = [
  [[2, 'Approved', [['NW-4471', 1, 0], ['NW-0912', 2, 0], ['NW-1180', 1, 0]], 'Ground', 'Web'], [9, 'Waiting to Fulfill', [['NW-2210', 1, 0], ['NW-0711', 1, 0]], '2-Day Express', 'Web'],
    [38, 'Fulfilled', [['NW-3305', 1, 1], ['NW-0466', 2, 2]], 'Ground', 'Mobile'], [120, 'Fulfilled', [['NW-4120', 1, 1]], 'Ground', 'Web']],
  [[1, 'Approved', [['NW-4410', 1, 0], ['NW-0960', 1, 0]], 'Overnight', 'Web'], [16, 'Fulfilled', [['NW-2290', 1, 1], ['NW-0815', 1, 1], ['NW-1250', 2, 2]], 'Ground', 'Store'],
    [64, 'Fulfilled', [['NW-3610', 1, 1]], 'Ground', 'Web']],
  [[5, 'Approved', [['NW-1180', 3, 0], ['NW-0420', 2, 0]], 'Ground', 'Web'], [30, 'Fulfilled', [['NW-2210', 1, 1]], 'Ground', 'Web']],
  [[3, 'Approved', [['NW-0711', 1, 0], ['NW-0466', 1, 0], ['NW-0912', 1, 0]], 'Ground', 'Web']],
  [[4, 'Approved', [['NW-3305', 12, 0], ['NW-0420', 40, 0]], 'Ground', 'B2B Portal'], [22, 'Fulfilled', [['NW-0815', 10, 10], ['NW-0912', 30, 30]], 'Ground', 'B2B Portal'], [6, 'Approved', BULK, 'Ground', 'B2B Portal']],
  [[7, 'Waiting to Fulfill', [['NW-4471', 1, 0], ['NW-0815', 1, 0]], '2-Day Express', 'Web'], [55, 'Fulfilled', [['NW-1250', 1, 1]], 'Ground', 'Web']],
];

// The bundle orders, [customer, recipe], made after the others so every other sample record keeps its Id: two camp kits not yet
// shipped (with a tee), one shipped, a day kit whose bottle has shipped and whose daypack hasn't, and one from the B2C Commerce store.
const KIT_RECIPES = [[0, [11, 'Approved', [['NW-KIT1', 2, 0], ['NW-1180', 1, 0]], 'Ground', 'Web']], [0, [45, 'Fulfilled', [['NW-KIT1', 1, 1]], 'Ground', 'Web']],
  [2, [12, 'Waiting to Fulfill', [['NW-KIT2', 1, 0, null, null, { 'NW-0466': 1 }]], 'Ground', 'Web']], [5, [90, 'Fulfilled', [['NW-KIT2', 1, 1]], 'Ground', 'Web', { store: 'B2CE' }]]];

const pad = (p, n) => p + String(n).padStart(15 - p.length, '0');
const CHARGE_PRODUCT = pad('D01t', 999);
const CHARGE_PRODUCT_NAME = 'Delivery charge'; // the delivery charge's product, as an org has one for shipping
export function createDemo({ now = Date.now(), latency = true } = {}) {
  const at = (d, h = 0) => new Date(now - d * day - h * 36e5).toISOString();
  let seq = 0, refSeq = 0;
  const next = (p) => pad(p, ++seq);
  const customers = PEOPLE.map((p, i) => ({ ...p, id: pad('DACC', i + 1), contactId: pad('DCON', i + 1) }));
  const orders = [];
  customers.forEach((c, ci) => RECIPES[ci].forEach(([d, status, lines, method, channel, opts = {}], k) => orders.push(Object.assign(makeOrder(c, { d, status, lines, method, channel, num: 35800 - ci * 40 - k * 7, store: opts.store }),
    { split: ci === 1 && k === 1,
      exceptions: ci === 0 && k === 1 ? [['Fulfillment', 'New', 2, 'High', '[SKU:  - ]', 30, 'No location has enough stock to allocate the fulfillment order.']] : ci === 0 && k === 2 ? [['Payment', 'Resolved', 1, 'Medium', 'Payment capture was declined, then retried', 900]]
      : ci === 4 && k === 0 ? [['Transfer Reservation', 'New', 412, 'Low', 'Transfer reservation failed for the requested location', 20], ['Routing', 'Triaged', 3, 'High', 'No location can fulfil every line', 40]]
      : ci === 5 && k === 0 ? [['Fulfillment', 'Paused', 1, 'Medium', 'Waiting on a stock transfer', 60]] : [] }))));
  KIT_RECIPES.forEach(([ci, [d, status, lines, method, channel, opts = {}]], j) => { const k = RECIPES[ci].length + KIT_RECIPES.slice(0, j).filter(([x]) => x === ci).length;
    orders.push(Object.assign(makeOrder(customers[ci], { d, status, lines, method, channel, num: 35800 - ci * 40 - k * 7, store: opts.store }), { split: false, exceptions: [], kit: true })); });

  function makeOrder(c, { d, status, lines, method, channel, num, store = null }) {
    const id = next('DOS'), group = next('DDG'), rels = [];
    const fee = { Ground: 7.99, '2-Day Express': 14.99, Overnight: 29.99 }[method] ?? 7.99;
    const lineFor = (p, qty, done, { name = null, sku = null, price = p.price, partOf = null } = {}) => ({ id: next('DOI'), name: name || p.name, code: p.code, sku: sku || p.sku, productId: p.productId, type: 'Product',
      status: done >= qty ? 'FULFILLED' : status === 'Approved' ? 'ORDERED' : 'ALLOCATED', qty, ordered: qty, canceled: 0, fulfilled: done, returned: 0, cancelable: qty - done, returnable: done,
      unitPrice: price, listPrice: price, lineAmount: r2(price * qty), adjusted: r2(price * qty), groupId: group, partOf });
    // A bundle's parts follow it: each its share of the bundle (a Constant part once), at $0 when the bundle's price has it.
    const ls = lines.flatMap(([code, qty, done, name = null, sku = null, partsDone = {}]) => {
      const main = lineFor(product(code), qty, done, { name, sku });
      return [main, ...(BUNDLES[code] || []).map(([pc, per, x = {}]) => {
        const pp = product(pc), constant = x.scale === 'Constant', q = constant ? per : qty * per, dn = partsDone[pc] ?? (constant ? (done ? per : 0) : done * per);
        const l = lineFor(pp, q, dn, { price: x.included === false ? pp.price : 0, partOf: main.id });
        rels.push({ main: main.id, part: l.id, mainRole: x.mainRole || 'Bundle', partRole: x.partRole || 'BundleComponent', pricing: x.included === false ? 'NotIncludedInBundlePrice' : 'IncludedInBundlePrice', scale: x.scale || 'Proportional' });
        return l;
      })];
    });
    const o = { id, number: String(num).padStart(8, '0'), status, d, channel, accountId: c.id, groupId: group, captured: status === 'Fulfilled',
      group: { id: group, name: c.name, street: c.street, city: c.city, state: c.state, postalCode: c.zip, country: 'US', email: c.email, phone: c.phone, methodId: methodId(method), method },
      charge: { id: next('DOI'), name: 'Delivery charge', type: 'Charge', productId: CHARGE_PRODUCT, status: 'ORDERED', qty: 1, unitPrice: fee, lineAmount: fee, adjusted: fee, groupId: group }, lines: ls, changes: [], memos: [], returns: [],
      rels, store: store === 'B2CE' ? pad('D0ZE', 3) : store || pad('D0ZE', 1) };
    return o;
  }
  const methods = [['Ground', 7.99], ['2-Day Express', 14.99], ['Overnight', 29.99]].map(([name, fee], i) => ({ id: pad('D2Dm', i + 1), name, fee, productId: CHARGE_PRODUCT, productName: CHARGE_PRODUCT_NAME }));
  function methodId(name) { return pad('D2Dm', ['Ground', '2-Day Express', 'Overnight'].indexOf(name) + 1 || 1); }
  // Where a fulfillment order can come from: the three distribution centres the sample orders ship from, and two stores.
  const LOCATIONS = [['Dallas DC', 'Warehouse'], ['Reno DC', 'Warehouse'], ['Columbus DC', 'Warehouse'], ['Austin Downtown', 'Store'], ['Miami Wynwood', 'Store']]
    .map(([name, type], i) => ({ id: pad('D131', i + 1), name, type, foType: type === 'Store' ? 'Retail Store' : type, ref: name.toLowerCase().replace(/\W+/g, '-') }));
  const locOf = (name) => LOCATIONS.find((l) => l.name === name) || LOCATIONS[0];

  // Money on an order, from its lines: products after adjustments, the delivery charge, and tax on both.
  const totals = (o) => {
    const edits = [...o.lines, o.charge, ...(o.extraCharges || [])].reduce((s, l) => s + (l.taxAdj || 0) + (l.extraTaxes || []).reduce((s2, t) => s2 + t.amount, 0), 0);
    const product = r2(o.lines.reduce((s, l) => s + (l.adjusted ?? l.lineAmount), 0)), delivery = r2(o.charge.adjusted + (o.extraCharges || []).reduce((n, c) => n + c.adjusted, 0)), tax = r2((product + delivery) * TAX + edits);
    return { product, delivery, tax, grand: r2(product + delivery + tax) };
  };
  // What was authorized (and, once fulfilled, captured). The payment records keep it when a later change moves the total.
  orders.forEach((o) => { o.paid = totals(o).grand; });
  // The payment methods on an order (OrderPaymentSummary): one card, or two (one sample order is split over a Visa and a
  // Mastercard). Each keeps what it paid and what's gone back from it: refunded, or put on as store credit.
  // Each card has its saved payment method and the gateway its token is on (the sample org has one, as each store does).
  const GATEWAY = pad('D0b0', 1);
  const paysOf = (o) => (o.pays ||= [{ id: pad('DOP', orders.indexOf(o) + 1), method: 'Visa - 4242', type: 'Credit Card', amount: o.paid, refunded: 0, credited: 0, methodId: pad('D03O', orders.indexOf(o) + 1), gatewayId: GATEWAY }]);
  // A hold Take the payment placed (`hold`) is held, not charged, whatever the rest of the order is.
  const availOf = (o, p) => (p.hold ? 0 : r2((o.captured ? p.amount : 0) - p.refunded - p.credited));
  // Until it's captured, a hold follows the order total down (a cancel releases it), never up: an edit that adds to the order
  // leaves the difference missing until a payment is taken for it.
  const holdOf = (o, p, t = totals(o)) => (p.hold ? p.amount : o.captured ? 0 : Math.min(p.amount, r2(t.grand * p.amount / o.paid)));
  // An exchange order placed here is paid as Order Management pays one: its own payment is only the hold for what the
  // replacements cost more, and its return pays for the rest (o.exchange: the return order, on the order it came from, and what
  // it was worth and the exchange order cost when it was placed), unless the return is canceled.
  function exchangeOf(o) {
    const e = o.exchange, ro = e && docsOf(e.from).returns.find((r) => r.id === e.returnOrderId);
    return e ? { returnOrderId: e.returnOrderId, number: ro?.number ?? null, value: returnCredit({ total: e.worth, status: ro?.status }, e.placed) } : null;
  }
  // What the order is missing or owed back, from the same facts moneyFacts reads in the org (om-core-facts.js).
  function moneyOf(o) {
    const t = totals(o), docs = docsOf(o), changed = o.changes.map((c) => c.CreatedDate).sort().at(-1) || at(o.d, 3);
    return moneyState({ total: t.grand, managed: true, changedAt: changed, exchange: exchangeOf(o),
      payments: paysOf(o).map((x) => ({ id: x.id, methodId: x.methodId ?? null, label: x.method, toCapture: holdOf(o, x, t), toRefund: Math.max(0, availOf(o, x)), captured: o.captured && !x.hold ? x.amount : 0, expired: 0 })),
      memos: docs.memos.filter((m) => m.balance > 0.005).map((m) => ({ id: m.id, number: m.number, balance: m.balance })),
      invoices: docs.invoice && !docs.payment ? [{ id: docs.invoice.id, number: docs.invoice.number, balance: docs.invoice.total, at: docs.T(31.1) }] : [] }, { now });
  }
  const cardsOf = (o) => paysOf(o).filter((x) => x.methodId && /card/i.test(x.type || '')).map((x) => ({ paymentSummaryId: x.id, paymentMethodId: x.methodId, gatewayId: x.gatewayId, label: x.method }));

  // ---------- reads ----------
  const custOf = (id) => customers.find((c) => c.id === id);
  const storeOf = (id) => (id === pad('D0ZE', 3) ? { id, name: 'Northwind on B2C Commerce', type: 'B2CE' } : { id: pad('D0ZE', 1), name: 'Northwind Store', type: 'B2C' });
  const ordersOf = (id) => orders.filter((o) => o.accountId === id).sort((a, b) => a.d - b.d);

  // ---------- new customers (Find's Create a new customer) ----------
  // The sample org's duplicate rules: one that alerts on business accounts (name or phone), one that blocks a business contact
  // whose email is already a customer's, and none for people, so the app checks their email and phone itself, as in a demo org.
  // Saves go through the real write gate (om-actions.js) with this in-memory org behind it, refused as a real save would be.
  const RT = { person: pad('D012', 1), business: pad('D012', 2) }, ACCOUNT_RULE = 'Standard_Account_Duplicate_Rule', CONTACT_RULE = 'Contact_Email_Duplicate_Rule';
  const lower = (v) => String(v || '').toLowerCase(), norm = (v) => lower(v).replace(/[^a-z0-9]/g, ''), last10 = (v) => String(v || '').replace(/\D/g, '').slice(-10);
  const samePhone = (a, b) => last10(a).length >= 7 && last10(a) === last10(b);
  function dupHits({ account: a, contact: k }, kind) {
    const out = [];
    if (kind === 'business') {
      const name = norm(a.Name);
      for (const c of customers.filter((x) => x.business)) if ((name.length >= 4 && (norm(c.name).startsWith(name) || name.startsWith(norm(c.name)))) || samePhone(a.Phone, c.phone)) out.push({ c, record: 'account', rule: ACCOUNT_RULE, by: 'org', allowSave: true });
      if (k?.Email) for (const c of customers) if (lower(c.email) === lower(k.Email)) out.push({ c, record: 'contact', rule: CONTACT_RULE, by: 'org', allowSave: false });
    } else for (const c of customers) if ((a.PersonEmail && lower(c.email) === lower(a.PersonEmail)) || samePhone(a.Phone, c.phone)) out.push({ c, record: 'account', rule: null, by: 'app', allowSave: true });
    return out;
  }
  function duplicates(o) {
    const recs = customerRecords(o), hits = dupHits(recs, o.kind), contact = recs.contact && Object.keys(recs.contact).length;
    const rule = (name, allowSave) => [{ name, label: name.replace(/_/g, ' '), allowSave }];
    const checks = o.kind === 'business'
      ? [{ record: 'account', by: 'org', rules: rule(ACCOUNT_RULE, true), via: null, allowSave: true }, ...(contact ? [{ record: 'contact', by: 'org', rules: rule(CONTACT_RULE, false), via: null, allowSave: !hits.some((h) => h.record === 'contact') }] : [])]
      : [{ record: 'account', by: 'app', rules: [], via: recs.account.Phone ? 'index' : 'exact', allowSave: true }];
    const best = new Map();
    for (const h of hits) { const k = `${h.c.id}|${h.record}`; if (!best.has(k) || !h.allowSave) best.set(k, { accountId: h.c.id, name: h.c.name, city: h.c.city, state: h.c.state, record: h.record, rule: h.rule, by: h.by, allowSave: h.allowSave }); }
    const matches = [...best.values()], blocked = matches.some((m) => !m.allowSave);
    return { allowSave: !blocked, blocked, checks, matches };
  }
  function addCustomer({ account: a, contact: k }, kind) {
    const n = customers.length + 1, business = kind === 'business';
    const c = { name: business ? a.Name : [a.FirstName, a.LastName].filter(Boolean).join(' '), email: (business ? k?.Email : a.PersonEmail) || null, phone: a.Phone || k?.Phone || null,
      city: a.BillingCity || null, state: a.BillingState || null, street: a.BillingStreet || null, zip: a.BillingPostalCode || null, since: 0, tier: null, points: 0, business, fresh: true,
      id: pad('DACC', n), contactId: pad('DCON', n) };
    customers.push(c);
    CONV[c.id] = [];
    return c;
  }
  let gate = null;
  const customerGate = () => (gate ||= import('./actions/om-actions.js').then((m) => m.createActions({ version: '68.0', send: async (method, path, body) => {
    if (!m.recordWrite(method, path, body)) throw fail('Refused: not a call this app makes', 400);
    const [s0, s1] = body.compositeRequest, kind = s1 ? 'business' : 'person', recs = { account: s0.body, contact: s1?.body || null };
    // Only the org's rules refuse a save (the app's own check never does), and Create anyway saves past one that only alerts.
    const refusing = dupHits(recs, kind).filter((h) => h.by === 'org' && (!h.allowSave || !s0.httpHeaders));
    if (refusing.length) return { status: 200, body: { compositeResponse: [{ referenceId: refusing[0].record === 'contact' ? 'con' : 'acct', httpStatusCode: 400, body: [{ errorCode: 'DUPLICATES_DETECTED', message: 'Use one of these records?',
      duplicateResult: { allowSave: refusing.every((h) => h.allowSave), duplicateRule: refusing[0].rule, matchResults: [{ matchRecords: refusing.map((h) => ({ record: { Id: h.c.id } })) }] } }] }] } };
    const c = addCustomer(recs, kind);
    return { status: 200, body: { compositeResponse: [{ referenceId: 'acct', httpStatusCode: 201, body: { id: c.id } }, ...(s1 ? [{ referenceId: 'con', httpStatusCode: 201, body: { id: c.contactId } }] : [])] } };
  } })));
  // The record pages' writes (om-actions-records.js) and the money actions (om-actions-money.js), through the real gate too: each
  // call it permits is applied to the sample org, as the org would save it.
  let recGate = null;
  function demoFulfillmentState(id) {
    const order = orders.find((o) => fosOf(o).some((fo) => fo.id === id));
    const fo = order && fosOf(order).find((f) => f.id === id);
    return fo ? { status: fo.status, category: foCategory(fo.status), modifiedAt: new Date(now).toISOString() } : null;
  }
  const recordGate = () => (recGate ||= import('./actions/om-actions.js').then((m) => m.createActions({ version: '68.0', bundles: async (id) => factsOf(id), payments: async (id) => paymentFactsOf(id),
    fulfillmentOrderState: demoFulfillmentState,
    products: async (store, account, sku) => productFactsOf(store, account, sku),
    paylinks: { facts: async (store, account, cart) => linkFacts(store, account, cart), get: async (id) => (links.has(id) ? linkRow(links.get(id), true) : null), active: async (cart) => cartHasLink(cart) },
    send: async (method, path, body, scope) => {
      if (!m.permitted(method, path, body)) throw fail('Refused: not a call this app makes', 400);
      if (scope?.fulfillmentStatus && demoFulfillmentState(path.split('/').pop())?.status !== scope.fulfillmentStatus) {
        return { status: 409, body: null };
      }
      return { status: 200, body: applyWrite(method, path, body, scope) };
    } })));
  const orderSummaryRow = (o) => ({ Id: o.id, OrderNumber: o.number, Status: o.status, GrandTotalAmount: totals(o).grand, OrderedDate: at(o.d, 3), CreatedDate: at(o.d, 3), SalesChannel: { SalesChannelName: o.channel } });

  function search(q) {
    const t = String(q || '').trim().toLowerCase(), digits = t.replace(/\D/g, '');
    if (t.length < 2) return [];
    const hits = [];
    for (const o of orders) if (digits && o.number.includes(digits) && /^\d+$/.test(t)) { const c = custOf(o.accountId); hits.push({ accountId: c.id, name: c.name, email: c.email, city: c.city, state: c.state, matched: `Order ${o.number}`, orderId: o.id }); }
    for (const c of customers) {
      if (hits.some((h) => h.accountId === c.id)) continue;
      const m = c.email.toLowerCase() === t ? 'Email' : c.name.toLowerCase().includes(t) ? 'Name' : c.email.toLowerCase().includes(t) ? 'Email' : digits.length >= 3 && c.phone.replace(/\D/g, '').includes(digits) ? 'Phone' : null;
      if (m) hits.push({ accountId: c.id, name: c.name, email: c.email, city: c.city, state: c.state, matched: m, orderId: null });
    }
    return hits.slice(0, 10);
  }

  const CONV = {}; // account id → conversation items with their entries
  customers.forEach((c, i) => {
    const first = c.name.split(' ')[0], os = ordersOf(c.id), o0 = os[0], o1 = os[1] || os[0];
    const caseOpen = { kind: 'case', id: pad('DCS', i * 3 + 1), at: at(1, 4 + i), title: ['Change delivery address', 'Item arrived damaged', 'Charged twice', 'Where is my order?', 'Bulk order changes', 'Wrong size shipped'][i], ref: String(1042 + i).padStart(8, '0'),
      status: 'Working', open: true, channel: ['Web', 'Phone', 'Email', 'Chat', 'Email', 'Web'][i], who: 'Dana Agent', snippet: ['Order Change · High priority', 'Damage · Medium priority', 'Billing · High priority', 'Order Status · Medium priority', 'Order Change · Medium priority', 'Returns · Low priority'][i], case: null,
      entries: [{ kind: 'message', at: at(1, 4 + i), who: 'Description', text: [`${first} moved and needs order ${o0.number} to ship to the new address.`, `The ${o1.lines[0].name.toLowerCase()} on order ${o1.number} arrived with a torn seam.`, `${first} sees two charges for order ${o0.number}.`, `${first} asked when order ${o0.number} ships.`, `Northwind wants to change quantities on PO for order ${o0.number} before it ships.`, `${first} received the wrong size on order ${o1.number}.`][i] },
        { kind: 'message', at: at(1, 2), who: 'Dana Agent', text: 'Called the customer back and confirmed the details. Working on it now.' }] };
    const chat = { kind: 'chat', id: pad('DLC', i + 1), at: at(1, 6 + i), title: 'Chat', ref: String(812 + i).padStart(8, '0'), status: 'Completed', channel: 'Chat', who: 'Dana Agent', snippet: null, case: { id: caseOpen.id, number: caseOpen.ref },
      entries: [{ kind: 'system', text: 'Chat started' }, { kind: 'message', at: '3s', who: 'Order Bot', text: `Hello, ${first}! What can I help you with today?` },
        { kind: 'message', at: '4s', who: 'Order Bot', text: '', buttons: ['View Recent Orders', 'Cancel a Recent Order', 'Return a Recent Order', 'Transfer To Agent'] },
        { kind: 'message', at: '12s', who: first, text: 'Transfer To Agent' }, { kind: 'system', text: 'Chat transferred from Order Bot to Dana Agent' },
        { kind: 'message', at: '41s', who: 'Dana Agent', text: `Hi ${first}, I have order ${o0.number} open. What would you like to change?` },
        { kind: 'message', at: '1m 20s', who: first, text: [`I moved last week. Can order ${o0.number} go to my new address?`, `My ${o1.lines[0].name.toLowerCase()} arrived torn.`, `I was charged twice for order ${o0.number}.`,
          `When will order ${o0.number} ship?`, `We need to change the quantities on order ${o0.number} before it ships.`, `I got the wrong size on order ${o1.number}.`][i] },
        { kind: 'message', at: '2m 5s', who: 'Dana Agent', text: "I've opened a case and I'll take care of it today. You'll get an email when it's done." }] };
    const sms = { kind: 'messaging', id: pad('D0Mw', i + 1), at: at(6, i), title: ['SMS', 'WhatsApp', 'SMS', 'Apple Messages', 'SMS', 'WhatsApp'][i], ref: String(301 + i).padStart(8, '0'), status: 'Ended', channel: 'Messaging', who: 'Lee Morgan', snippet: null, case: null,
      entries: [{ kind: 'message', at: at(6, i), who: first, text: `Hi, is order ${o1.number} still on track?` }, { kind: 'message', at: at(6, i), who: 'Lee Morgan', text: `It is! It left the warehouse this morning and should arrive in 2 days.` }, { kind: 'message', at: at(6, i), who: first, text: 'Great, thanks.' }] };
    const email = { kind: 'email', id: pad('D02s', i + 1), at: at(12, i), title: `Re: Your order ${o1.number}`, ref: null, status: 'Replied', channel: 'Email', who: c.name, incoming: true, case: null,
      snippet: `Thanks for the quick reply. Could you also check whether I can still use my ${c.tier || 'loyalty'} discount on my next order?`, entries: [{ kind: 'message', at: at(12, i), who: c.name, text: `Hello,\n\nThanks for the quick reply. Could you also check whether I can still use my ${c.tier || 'loyalty'} discount on my next order?\n\nBest,\n${first}` }] };
    const call = { kind: 'call', id: pad('D0LQ', i + 1), at: at(20, i), title: 'Inbound call', ref: null, status: 'Resolved', channel: 'Phone', who: 'Priya Shah', snippet: `${4 + i} min`, case: null, entries: null };
    const closed = { kind: 'case', id: pad('DCS', i * 3 + 2), at: at(40 + i * 3), title: 'Question about sizing', ref: String(1001 + i).padStart(8, '0'), status: 'Closed', open: false, channel: 'Email', who: 'Lee Morgan', snippet: 'General · Low priority', case: null,
      entries: [{ kind: 'message', at: at(40 + i * 3), who: 'Description', text: `${first} asked how the ${o1.lines[0].name.toLowerCase()} fits.` }, { kind: 'message', at: at(39 + i * 3), who: 'Lee Morgan', text: 'Sent the size chart; customer is happy.' }] };
    CONV[c.id] = [caseOpen, chat, sms, email, call, closed].filter((x, k) => i !== 3 || k !== 3);
  });

  function serviceCustomer(id) {
    const c = custOf(id);
    if (!c) throw Object.assign(new Error('Account not found'), { code: 404 });
    const conv = CONV[c.id], open = conv.filter((x) => x.kind === 'case' && x.open);
    const os = ordersOf(id).map((o) => {
      const t = totals(o);
      return { ...orderSummaryRow(o), GrandTotalAmount: t.grand, shipTo: { name: o.group.name, city: o.group.city, state: o.group.state, method: o.group.method },
        items: o.lines.filter((l) => !l.partOf).map((l) => ({ id: l.id, name: l.name, code: l.code, status: l.status, ordered: l.ordered, fulfilled: l.fulfilled, canceled: l.canceled, returned: l.returned, total: l.adjusted })),
        fulfillmentOrders: ((fo) => (fo ? [{ Id: fo.id, FulfillmentOrderNumber: fo.number, Status: fo.status, StatusCategory: fo.status === 'Fulfilled' ? 'CLOSED' : fo.status === 'Cancelled' ? 'CANCELLED' : 'ACTIVATED',
          FulfilledFromLocation: { Name: fo.loc }, DeliveryMethod: { Name: o.group.method }, CreatedDate: fo.created, items: fo.lines.map((l) => ({ id: l.oisId, name: l.name, quantity: l.qty, original: l.original })),
          shipments: docsOf(o).ships.filter((x) => !x.returnId).map((x) => ({ Id: x.id, ShipmentNumber: x.number, Status: x.status, Provider: x.provider, TrackingNumber: x.tracking, TrackingUrl: x.url,
            CreatedDate: x.created, ExpectedDeliveryDate: x.expected, ActualDeliveryDate: x.delivered, items: x.items.map((l) => ({ id: l.oisId, name: l.name, quantity: l.qty })) })) }] : []))(docsOf(o).fo),
        money: { flags: moneyOf(o)?.flags ?? [] },
        exceptions: peGroups(o).filter((g) => g.open).map((g) => ({ order: g.order, category: g.category, count: g.count, at: g.at, id: g.rows[0].id, number: g.rows[0].number, message: g.message, description: g.description, priority: g.priority, severity: g.severity })) };
    });
    return { account: { Id: c.id, Name: c.name, PersonEmail: c.business ? null : c.email, Phone: c.phone, BillingCity: c.city, BillingState: c.state, IsPersonAccount: !c.business, PersonContactId: c.contactId },
      attention: { cases: open.map((x) => ({ Id: x.id, CaseNumber: x.ref, Subject: x.title, Status: x.status, Priority: 'High', IsClosed: false, CreatedDate: x.at })), exceptions: os.flatMap((o) => o.exceptions) },
      orders: os, cases: conv.filter((x) => x.kind === 'case').map((x) => ({ Id: x.id, CaseNumber: x.ref, Subject: x.title, Status: x.status, IsClosed: !x.open, CreatedDate: x.at })),
      returns: { list: ordersOf(id).flatMap((o) => docsOf(o).returns.map((r) => ({ Id: r.id, ReturnOrderNumber: r.number, Status: r.status, GrandTotalAmount: r.total, CreatedDate: r.created, OrderSummaryId: o.id, OrderSummary: { OrderNumber: o.number } })))
        .sort((a, b) => String(b.CreatedDate).localeCompare(String(a.CreatedDate))).slice(0, 5), refunded: 0, credited: 0 }, chats: [], objects: { OrderSummary: true, Case: true, LiveChatTranscript: true }, recordUrl: null, instanceUrl: null, at: new Date(now).toISOString() };
  }

  function account(id) {
    const c = custOf(id), i = customers.indexOf(c);
    if (!c) throw Object.assign(new Error('Account not found'), { code: 404 });
    // A customer created on this call has no history yet, as om-core answers for an account with no orders.
    if (c.fresh) return { account: { Id: c.id, Name: c.name, IsPersonAccount: !c.business, PersonEmail: c.business ? null : c.email, Phone: c.phone, BillingCity: c.city, BillingState: c.state, CreatedDate: at(0) },
      objects: { OrderSummary: true, ReturnOrder: true, Case: true, LoyaltyProgramMember: true },
      value: { orders: 0, spend: 0, aov: null, first: null, last: null, canceled: 0, last12: { n: 0, amount: 0 }, rank: { spend: null, orders: null } },
      returns: { n: 0, amount: 0, rate: null, reasons: [], rank: null, recent: [] }, cases: { open: 0, closed: 0 }, loyalty: { members: [] }, recordUrl: null };
    const live = ordersOf(id), spend = [61840, 88410, 4630, 412, 214300, 18220][i], n = [212, 96, 31, 1, 340, 64][i];
    return { account: { Id: c.id, Name: c.name, IsPersonAccount: !c.business, PersonEmail: c.email, Phone: c.phone, BillingCity: c.city, BillingState: c.state, CreatedDate: at(c.since + 30) },
      objects: { OrderSummary: true, ReturnOrder: true, Case: true, LoyaltyProgramMember: true },
      value: { orders: n + live.length, spend, aov: spend / n, first: at(c.since), last: at(live[0]?.d ?? 30), canceled: [3, 1, 0, 0, 6, 2][i], last12: { n: [41, 22, 9, 1, 120, 14][i], amount: [12880, 20410, 1290, 412, 71400, 4630][i] },
        rank: { spend: { pos: [14, 3, 160, 900, 1, 61][i], of: 1772, capped: false }, orders: { pos: [6, 21, 140, 1500, 1, 52][i], of: 1772, capped: false } } },
      returns: { n: [9, 3, 7, 0, 12, 4][i], amount: [2140, 1290, 1130, 0, 4100, 540][i], rate: [2140, 1290, 1130, 0, 4100, 540][i] / spend, reasons: [[['Wrong size', 5], ['Damaged', 3]], [['Not as described', 2]], [['Wrong size', 4], ['Defective', 3]], [], [['Damaged', 8], ['Wrong item', 4]], [['Wrong size', 4]]][i].map(([key, k]) => ({ key, n: k })), rank: null, recent: [] },
      cases: { open: CONV[c.id].filter((x) => x.kind === 'case' && x.open).length, closed: CONV[c.id].filter((x) => x.kind === 'case' && !x.open).length + [6, 3, 1, 0, 9, 2][i] },
      loyalty: c.tier ? { members: [{ Id: pad('DLM', i + 1), Program: { Name: 'Northwind Rewards' }, MembershipNumber: 'NW-' + (40210 + i), MemberStatus: 'Active', EnrollmentDate: at(c.since - 10), tiers: [{ LoyaltyTier: { Name: c.tier } }], points: [{ Name: 'Points', PointsBalance: c.points }] }] } : { members: [] },
      recordUrl: null };
  }

  // Exceptions on one order, grouped the way om-core's peGroups() answers.
  // The sample org's picklists, as describe gives them to a record page.
  const STATUSES = { ProcessException: ['New', 'Triaged', 'Paused', 'Resolved', 'Voided'], FulfillmentOrder: ['Draft', 'Allocated', 'Assigned', 'Pick Complete', 'Pack Complete', 'Fulfilled', 'Cancelled', 'Rejected'],
    ReturnOrder: ['Draft', 'Submitted', 'Approved', 'Pending Exchange', 'Received', 'Closed', 'Canceled'] };
  const CASE_PRIORITIES = ['High', 'Medium', 'Low'];
  const foCategory = (s) => (/^(Fulfilled|Closed)$/.test(s) ? 'CLOSED' : /^Cancel/.test(s) ? 'CANCELLED' : s === 'Rejected' ? 'REJECTED' : s === 'Draft' ? 'DRAFT' : s === 'Allocated' ? 'ACTIVATED' : 'FULFILLING');
  const newCases = new Map(); // account id → cases opened from an exception
  let peSeq = 9100;
  const PE = new Map(); // order id → groups (built once, so numbers stay put)
  function peGroups(o) {
    if (!PE.has(o.id)) PE.set(o.id, (o.exceptions || []).map(([category, status, count, priority, message, hrs, description = null]) => {
      const t = new Date(now - o.d * day + hrs * 36e5).toISOString(), open = /^(New|Triaged|Paused)$/.test(status);
      const fo = o.status === 'Approved' ? null : { id: pad('DFO', orders.indexOf(o) + 1), name: 'FO-' + o.number, type: 'FulfillmentOrder' };
      return { order: { id: o.id, number: o.number }, category, status, open, count, at: t, severity: priority === 'High' ? 'High' : 'Low', priority, message, description,
        rows: Array.from({ length: Math.min(count, 10) }, (_, i) => ({ id: pad('DPE', ++peSeq), number: 'PE-' + peSeq, status, severity: priority === 'High' ? 'High' : 'Low', priority, message, description,
          at: new Date(+new Date(t) - i * 36e5).toISOString(), updated: t, attachedTo: fo, case: o.exceptionCase ? { id: o.exceptionCase.id, number: o.exceptionCase.ref } : null, owner: open ? 'Automated Process' : 'Dana Agent' })) };
    }));
    return PE.get(o.id);
  }
  const groupSort = (a, b) => Number(b.open) - Number(a.open) || String(b.at).localeCompare(String(a.at));
  function exceptionsOf(acc) {
    const groups = ordersOf(acc).flatMap(peGroups).sort(groupSort);
    return { groups, open: groups.filter((g) => g.open).reduce((s, g) => s + g.count, 0), total: groups.reduce((s, g) => s + g.count, 0), truncated: false, at: new Date(now).toISOString() };
  }
  // A customer's cases: the conversation ones (the open one is about their newest order) and a few older closed ones.
  function casesOf(acc) {
    const os = ordersOf(acc), i = customers.findIndex((c) => c.id === acc);
    const conv = (CONV[acc] || []).filter((x) => x.kind === 'case').map((x, k) => ({ Id: x.id, CaseNumber: x.ref, Subject: x.title, Status: x.status, Priority: x.open ? 'High' : 'Low',
      Type: x.snippet?.split(' · ')[0] || null, Origin: x.channel, IsClosed: !x.open, CreatedDate: x.at, ClosedDate: x.open ? null : new Date(+new Date(x.at) + 2 * day).toISOString(), Owner: { Name: x.who },
      order: k === 0 && os[0] ? (i === 1 && os[1] ? { id: os[1].id, number: os[1].number } : { id: os[0].id, number: os[0].number }) : null }));
    // Older closed cases are about the older orders, raised a couple of days after each was placed. A new customer has none.
    const older = custOf(acc)?.fresh ? [] : ['Gift receipt request', 'Missing item in package', 'Refund not received'].slice(0, 1 + (i % 3)).map((t, k) => {
      const ord = os.length > 1 ? os[os.length - 1 - (k % (os.length - 1))] : null, d0 = ord ? Math.max(ord.d - 2, 1) : 70 + k * 45;
      return { Id: pad('DCS', 50 + i * 5 + k), CaseNumber: String(980 + i * 5 + k).padStart(8, '0'), Subject: t, Status: 'Closed', Priority: 'Medium', Type: ['General', 'Fulfillment', 'Billing'][k],
        Origin: ['Email', 'Phone', 'Web'][k], IsClosed: true, CreatedDate: at(d0), ClosedDate: at(Math.max(d0 - 1, 0.5)), Owner: { Name: 'Lee Morgan' }, order: ord ? { id: ord.id, number: ord.number } : null };
    });
    const auto = i === 0 ? [0, 1, 2].map((k) => ({ Id: pad('DCS', 90 + k), CaseNumber: String(900 + k).padStart(8, '0'), Subject: 'Can you help me place an order?', Status: 'New', Priority: 'Medium',
      Type: null, Origin: 'Chat', IsClosed: false, CreatedDate: at(1180 + k * 3), ClosedDate: null, Owner: { Name: 'Automated Process' }, order: null })) : [];
    const cases = [...(newCases.get(acc) || []), ...conv, ...older, ...auto].sort((a, b) => Number(a.IsClosed) - Number(b.IsClosed) || String(b.CreatedDate).localeCompare(String(a.CreatedDate)));
    return { cases, open: cases.filter((c) => !c.IsClosed).length, closed: cases.filter((c) => c.IsClosed).length, truncated: false, at: new Date(now).toISOString() };
  }
  // Find a customer, in om-core's csFind() shape: the same query recognition, over the sample customers.
  function find(o) {
    const c = o.account ? { kind: 'account' } : classifyQuery(o.q), lc = (v) => String(v || '').toLowerCase(), digits = (v) => String(v || '').replace(/\D/g, '');
    let hits = [], via = 'index';
    if (c.kind === 'account') { hits = custOf(o.account) ? [{ c: custOf(o.account), matched: null }] : []; via = 'exact'; }
    else if (c.kind === 'email') { hits = customers.filter((x) => lc(x.email) === c.value).map((x) => ({ c: x, matched: 'Email' })); via = 'exact'; }
    else if (['number', 'order', 'case', 'zip'].includes(c.kind)) {
      const n = [c.value, c.value.padStart(8, '0')];
      if (c.kind !== 'case') for (const x of orders) if (n.includes(x.number)) hits.push({ c: custOf(x.accountId), matched: `Order ${x.number}`, orderId: x.id });
      if (c.kind !== 'order') for (const [acc, conv] of Object.entries(CONV)) for (const x of conv) if (x.kind === 'case' && n.includes(x.ref)) hits.push({ c: custOf(acc), matched: `Case ${x.ref}`, caseId: x.id });
      via = 'exact';
      if (c.kind === 'zip' && !hits.length) return { kind: 'zip', via: null, total: 0, more: false, rows: [], unused: [] };
    } else if (c.kind === 'name' || c.kind === 'text') {
      const ws = lc(c.value).split(/\s+/).filter(Boolean);
      hits = customers.filter((x) => ws.every((w) => lc(x.name).split(/\s+/).some((p) => p.startsWith(w)) || (c.kind === 'text' && (lc(x.email).includes(w) || digits(x.phone).includes(w))))).map((x) => ({ c: x, matched: c.kind === 'name' ? 'Name' : 'Match' }));
    } else if (c.kind === 'phone') hits = customers.filter((x) => digits(x.phone).endsWith(c.value.slice(-10))).map((x) => ({ c: x, matched: 'Phone' }));
    else if (c.kind === 'partial-email') hits = customers.filter((x) => lc(x.email).includes(c.value)).map((x) => ({ c: x, matched: 'Email' }));
    else return { kind: c.kind, via: null, total: 0, more: false, rows: [], unused: [] };
    const zip = String(o.zip || '').trim(), city = lc(o.city).trim(), dom = lc(o.domain).trim().replace(/^@/, '');
    if (via !== 'exact') hits = hits.filter(({ c: x }) => (!zip || String(x.zip || '').startsWith(zip)) && (!city || lc(x.city).startsWith(city)) && (!dom || lc(x.email).split('@')[1]?.startsWith(dom)));
    const seen = new Map();
    for (const x of hits) if (!seen.has(x.c.id)) seen.set(x.c.id, x);
    let rows = [...seen.values()].map(({ c: x, matched, orderId = null, caseId = null }) => {
      const os = ordersOf(x.id), openExc = os.flatMap(peGroups).filter((g) => g.open).length;
      return { accountId: x.id, name: x.name, business: !!x.business, email: x.email, phone: x.phone, city: x.city, state: x.state, zip: x.zip, matched, orderId, caseId,
        orders: os.length, lastOrder: os[0] ? at(os[0].d, 3) : null, openCases: (CONV[x.id] || []).filter((k) => k.kind === 'case' && k.open).length, openExceptions: openExc, recent: os.some((y) => y.d <= 90) };
    });
    if (o.recent) rows = rows.filter((r) => r.recent);
    if (o.open) rows = rows.filter((r) => r.openCases || r.openExceptions);
    if (via !== 'exact') rows.sort((a, b) => String(b.lastOrder || '').localeCompare(String(a.lastOrder || '')));
    rows = rows.map(({ recent, ...r }) => r);
    if (rows.length === 1) {
      const lo = ordersOf(rows[0].accountId)[0];
      if (lo) rows[0].latest = { id: lo.id, number: lo.number, at: at(lo.d, 3), total: totals(lo).grand, items: lo.lines.filter((l) => !l.partOf).map((l) => l.name) };
    }
    return { kind: c.kind, via, total: rows.length, more: false, rows: rows.slice(0, 25), unused: [] };
  }
  // Spend by year since they joined, adding up to the lifetime figure on their account.
  function years(id) {
    const c = custOf(id);
    if (!c) throw fail('Account not found', 404);
    if (c.fresh) return { years: [] };
    const spend = account(id).value.spend, first = new Date(at(c.since)).getFullYear(), last = new Date(now).getFullYear();
    const span = Array.from({ length: last - first + 1 }, (_, k) => first + k), w = span.map((y, k) => (k === 0 ? 0.5 : y === last ? 0.8 : 1 + (k % 3) * 0.25)), sum = w.reduce((a, b) => a + b, 0);
    const n = account(id).value.orders;
    return { years: span.map((year, k) => ({ year, orders: Math.max(1, Math.round((n * w[k]) / sum)), amount: r2((spend * w[k]) / sum) })) };
  }

  // The order's history in om-core's orderHistory() shape, built from the order's current sample state, so changes made
  // with the actions show up as they happen.
  function history(id) {
    const o = orders.find((x) => x.id === id);
    if (!o) throw fail('Order Summary not found', 404);
    const t0 = now - o.d * day - 3 * 36e5, T = (hrs) => new Date(t0 + hrs * 36e5).toISOString(), k = orders.indexOf(o);
    const products = o.lines.map((l) => ({ key: l.id, name: l.name, qty: l.ordered, canceled: l.canceled, price: l.lineAmount }));
    const P = (ls) => ls.map((l) => ({ key: l.id, qty: l.ordered }));
    const t = totals(o), ev = [], E = (e) => ev.push({ obj: null, sub: null, amount: null, products: [], rel: [], ...e });
    E({ id: o.id, obj: 'OrderSummary', lane: 'order', ref: o.number, title: 'Order placed', status: o.status, tone: 'done', start: T(0), end: T(0), amount: t.grand, products: P(o.lines) });
    E({ id: pad('D0Xc', k * 10 + 1), lane: 'money', ref: 'PA-' + o.number.slice(-4), title: 'Payment authorized', status: 'Processed', tone: 'done', start: T(0.02), end: T(0.02), amount: t.grand });
    const shipped = o.lines.filter((l) => l.fulfilled), fo = pad('DFO', k + 1), sh = pad('DSH', k + 1);
    if (o.status !== 'Approved' && o.status !== 'Created' && o.status !== 'Canceled') {
      const done = o.status === 'Fulfilled';
      E({ id: fo, obj: 'FulfillmentOrder', lane: 'fo', ref: 'FO-' + o.number, title: `Fulfilled from ${['Dallas DC', 'Reno DC', 'Columbus DC'][k % 3]}`, status: done ? 'Fulfilled' : 'Allocated', tone: done ? 'done' : 'open',
        start: T(0.6), end: done ? T(30) : null, amount: t.product, products: P(o.lines.filter((l) => l.qty)), rel: done ? [sh] : [] });
      if (done) {
        E({ id: sh, obj: 'Shipment', lane: 'ship', ref: 'SH-' + o.number, title: 'Shipped with UPS', status: 'Delivered', tone: 'done', start: T(31), end: T(80), products: P(shipped), rel: [fo] });
        E({ id: pad('D0Xc', k * 10 + 2), lane: 'money', ref: 'INV-' + o.number.slice(-4), title: 'Invoiced', status: 'Posted', tone: 'done', start: T(31.1), end: T(31.1), amount: t.grand });
        E({ id: pad('D0Xc', k * 10 + 3), lane: 'money', ref: 'PY-' + o.number.slice(-4), title: 'Payment captured', status: 'Processed', tone: 'done', start: T(31.2), end: T(31.2), amount: t.grand });
      }
    }
    for (const r of docsOf(o).returns) E({ id: r.id, obj: 'ReturnOrder', lane: 'ret', ref: r.number, title: 'Return', status: r.status, tone: r.status === 'Submitted' ? 'open' : 'done', start: r.created,
      end: r.status === 'Submitted' ? null : r.created, amount: r.total, products: r.lines.map((l) => ({ key: l.oisId, qty: l.qty })) });
    for (const g of peGroups(o)) for (const r of g.rows.slice(0, 2)) E({ id: r.id, obj: 'ProcessException', lane: 'exc', ref: r.number, title: g.category, sub: r.severity, status: r.status,
      tone: g.open ? 'warn' : 'done', start: r.at, end: g.open ? null : new Date(+new Date(r.at) + 5 * 36e5).toISOString(), products: P(o.lines.slice(0, 1)), rel: r.attachedTo ? [r.attachedTo.id] : [] });
    const byChange = new Map();
    for (const c of o.changes) { if (!byChange.has(c.ChangeOrderId)) byChange.set(c.ChangeOrderId, []); byChange.get(c.ChangeOrderId).push(c); }
    for (const [cid, list] of byChange) {
      const type = list[0].ChangeType;
      E({ id: cid, lane: 'change', ref: 'CO-' + cid.slice(-3), title: /cancel/i.test(type) ? 'Items cancelled' : /adjust/i.test(type) ? 'Price adjusted' : 'Order changed', sub: list[0].Reason, status: type, tone: 'done',
        start: list[0].CreatedDate, end: list[0].CreatedDate, products: [...new Set(list.map((x) => x.OrderItemSummaryId).filter(Boolean))].map((key) => ({ key, qty: null })) });
    }
    if (o.refunded) E({ id: pad('D0Xc', k * 10 + 4), lane: 'money', ref: 'RF-' + o.number.slice(-4), title: 'Refunded', status: 'Processed', tone: 'done', start: new Date(now - 60e3).toISOString(), end: new Date(now - 60e3).toISOString(), amount: -o.refunded });
    const kase = casesOf(o.accountId).cases.find((c) => c.order?.id === o.id);
    if (kase) E({ id: kase.Id, obj: 'Case', lane: 'case', ref: kase.CaseNumber, title: kase.Subject, status: kase.Status, tone: kase.IsClosed ? 'done' : 'open', start: kase.CreatedDate, end: kase.ClosedDate });
    for (const e of ev) for (const r of e.rel) { const x = ev.find((y) => y.id === r); if (x && !x.rel.includes(e.id)) x.rel.push(e.id); }
    ev.sort((a, b) => new Date(a.start) - new Date(b.start));
    return { order: { Id: o.id, OrderNumber: o.number, Status: o.status }, products, events: ev, at: new Date().toISOString() };
  }

  // The sample org's policies, in om-core's policyBook() shape: a default of each kind, and a longer return window the
  // Northwind Store is assigned (one policy, reusable by any store). Returns past it are refused, a late cancel only warns,
  // and discounts stop at 20% or $50 an order, everything agents have taken off it together.
  const POLICIES = { available: true, state: 'ok', at: new Date(now).toISOString(),
    return: [{ id: pad('DRP', 1), kind: 'return', name: 'Standard returns: 30 days', isDefault: true, enforce: 'block', days: 30, from: 'delivery', description: 'Items can be returned within 30 days of delivery.' },
      { id: pad('DRP', 2), kind: 'return', name: 'Extended returns: 60 days', isDefault: false, enforce: 'block', days: 60, from: 'delivery', description: 'Items can be returned within 60 days of delivery.' }],
    cancel: [{ id: pad('DCP', 1), kind: 'cancel', name: 'Cancel within 24 hours', isDefault: true, enforce: 'warn', hours: 24, description: 'An order can be cancelled within 24 hours of being placed. Later than that, check with a supervisor first.' }],
    adjust: [{ id: pad('DAP', 1), kind: 'adjust', name: 'Agent discounts: 20% or $50', currency: 'USD', isDefault: true, enforce: 'block', maxPercent: 20, maxAmount: 50, description: 'Agents can take up to 20% or $50 off an order, all discounts together, whichever is less.' }],
    assignments: [{ id: pad('DPA', 1), storeId: pad('D0ZE', 1), store: 'Northwind Store', return: pad('DRP', 2), cancel: null, adjust: null }] };

  function csOrder(id) {
    const o = orders.find((x) => x.id === id);
    if (!o) throw Object.assign(new Error('Order Summary not found'), { code: 404 });
    const t = totals(o), c = custOf(o.accountId), fos = fosOf(o), docs = docsOf(o), rets = docs.returns, money = moneyOf(o), cards = cardsOf(o);
    // When each line was delivered: the latest of its shipments that arrived, else when its fulfillment order was fulfilled.
    const arrived = (lid) => docs.ships.filter((x) => x.delivered && !x.returnId && (x.items || []).some((i) => i.oisId === lid)).map((x) => x.delivered).sort().at(-1) || null;
    const fulfilledAt = (lid) => (docs.fo && docs.fo.closed && docs.fo.lines.some((x) => x.oisId === lid) ? docs.fo.closed : null);
    const deliveryOf = (lid) => (arrived(lid) ? { at: arrived(lid), how: 'delivered' } : fulfilledAt(lid) ? { at: fulfilledAt(lid), how: 'fulfilled' } : null);
    const memos = docs.memos.filter((m) => m.balance > 0.005).map((m) => ({ id: m.id, number: m.number, total: m.total, balance: m.balance, credited: docs.credits.some((x) => x.memo.id === m.id) }));
    // A return order that's still coming back holds its quantities: they can't be returned again until it's received.
    const held = (lid) => o.returns.filter((r) => /^(Submitted|Approved|Pending Exchange)$/.test(r.status)).flatMap((r) => r.lines).filter((x) => x.oisId === lid && !x.done).reduce((n, x) => n + x.qty, 0);
    const placedAt = (lid) => fos.filter((f) => !/^Cancel/.test(f.status) && !f.reship).flatMap((f) => f.lines).filter((x) => x.oisId === lid).reduce((n, x) => n + x.qty, 0);
    const lines = o.lines.map((l) => ({ ...l, editable: l.status === 'ORDERED', total: l.adjusted, tax: r2(taxLinesOf(l).reduce((s2, t) => s2 + t.amount, 0)), lineType: 'Order Product', returnInitiated: held(l.id),
      taxLines: taxLinesOf(l), adjustments: adjLinesOf(l), deliveredAt: deliveryOf(l.id)?.at ?? null, delivery: deliveryOf(l.id)?.how ?? null, originalUnit: l.originalUnit ?? l.unitPrice,
      returnable: Math.max(0, l.returnable - held(l.id)), allocated: placedAt(l.id), toFulfill: Math.max(0, l.qty - Math.max(placedAt(l.id), l.fulfilled)), toReship: Math.max(0, l.fulfilled - l.returned - (l.reshipped || 0)) }));
    // Bundles, as csOrder in om-core-cs.js groups them: whole bundles count, and a bundle was delivered when its last part was.
    const bundles = bundlesOf(lines, o.rels || []), inBundle = bundleIndex(bundles), lastIn = latestDelivery(bundles, new Map(lines.map((l) => [l.id, l])));
    for (const l of lines) if (inBundle.has(l.id)) Object.assign(l, { bundleId: inBundle.get(l.id), deliveredAt: lastIn.get(l.id) });
    const unitHas = (k) => lines.some((l) => !inBundle.has(l.id) && l[k] > 0) || bundles.some((b) => b[k] > 0), st = storeOf(o.store);
    const fulfillment = fos.map((f) => ({ id: f.id, number: f.number, status: f.status, category: foCategory(f.status),
      type: locOf(f.loc).foType, locationId: locOf(f.loc).id, location: f.loc, methodId: o.group.methodId, method: o.group.method, reship: !!f.reship, created: f.created,
      total: f.id === docs.fo?.id ? t.grand : null,
      lines: f.lines.map((x) => ({ id: x.id, orderItemSummaryId: x.oisId, name: x.name, qty: x.qty, original: x.original ?? x.qty, rejected: 0, type: 'Order Product', typeCode: 'Product' })),
      open: !f.reship && ['DRAFT', 'ACTIVATED', 'FULFILLING'].includes(foCategory(f.status)) && f.lines.some((x) => x.qty > 0), closed: foCategory(f.status) === 'CLOSED' }));
    const returns = rets.map((r) => { const ls = r.lines.map((x) => ({ id: x.id, orderItemSummaryId: x.oisId, name: x.name, type: 'Order Product', typeCode: 'Product', expected: x.qty,
      received: x.received || 0, rejected: x.rejected || 0, returned: x.returned || 0, reason: x.reason || null, rejectReason: x.rejectReason || null, done: !!x.done || /^(Received|Closed)$/.test(r.status) }));
      return { id: r.id, number: r.number, status: r.status, lifeCycle: 'MANAGED', created: r.created, lines: ls, receivable: /^(Submitted|Approved)$/.test(r.status) && ls.some((x) => !x.done) }; });
    if (bundles.length) {
      for (const f of fulfillment) f.bundles = groupFoLines(f.lines.map((x) => ({ id: x.id, orderItemSummaryId: x.orderItemSummaryId, qty: x.qty })), bundles).units;
      for (const r of returns) r.bundles = groupFoLines(r.lines.filter((x) => !x.done && x.expected > 0).map((x) => ({ id: x.id, orderItemSummaryId: x.orderItemSummaryId, qty: x.expected })), bundles).units;
    }
    return {
      order: { Id: o.id, OrderNumber: o.number, Status: o.status, OrderLifeCycleType: 'MANAGED', CurrencyIsoCode: 'USD', OrderedDate: at(o.d, 3), AccountId: c.id, Account: { Name: c.name }, SalesStoreId: st.id, SalesStore: { Name: st.name, Type: st.type },
        SalesChannel: { SalesChannelName: o.channel }, GrandTotalAmount: t.grand, TotalAdjustedProductAmount: t.product, TotalAdjustedDeliveryAmount: t.delivery, TotalTaxAmount: t.tax, BillingEmailAddress: c.email },
      store: { id: st.id, name: st.name, type: st.type }, lines, bundles, addBundle: st.type !== 'B2CE',
      charges: [{ ...o.charge, editable: o.status === 'Approved' || lines.some((l) => l.status === 'ORDERED'), status: 'ORDERED', taxLines: taxLinesOf(o.charge), adjustments: adjLinesOf(o.charge), groupId: o.groupId },
        ...(o.extraCharges || []).map((x) => ({ ...x, editable: false, taxLines: x.taxed ? taxLinesOf(x) : [], adjustments: adjLinesOf(x) }))],
      exceptions: { groups: peGroups(o), open: peGroups(o).filter((g) => g.open).reduce((s, g) => s + g.count, 0), total: peGroups(o).reduce((s, g) => s + g.count, 0), truncated: false },
      cases: casesOf(o.accountId).cases.filter((c) => c.order?.id === o.id),
      groups: [{ ...o.group, total: t.grand }, ...(o.extraGroups || []).map((g) => ({ ...g, total: null }))],
      payments: paysOf(o).map((x) => ({ Id: x.id, Method: x.method, Type: x.type, Status: 'Active', AuthorizationAmount: o.captured && !x.hold ? x.amount : holdOf(o, x, t), CapturedAmount: o.captured && !x.hold ? x.amount : 0,
        RefundedAmount: x.refunded, AvailableToRefundAmount: Math.max(0, availOf(o, x)), BalanceAmount: 0 })),
      memos, credits: docs.credits.map((x) => ({ id: x.id, number: x.number, type: x.type, amount: x.amount, balance: x.amount, memoId: x.memo.id, paymentSummaryId: x.ops.id })), creditTypes: ['Credit', 'Gift Card', 'Gift Certificate'],
      changes: o.changes.slice(-20).reverse(), reasons: DEMO_REASONS, reasonsFor: reasonsFor(DEMO_REASONS), deliveryMethods: methods.map(({ id, name, productId, productName }) => ({ id, name, productId, productName })),
      fulfillment, returns, locations: LOCATIONS, carriers: ['FedEx', 'UPS', 'USPS'], returnReasons: ['Damaged', 'Defective', 'Wrong Item', 'Wrong Quantity', 'Not Satisfied', 'Other'], rejectReasons: ['Damaged Item', 'Missing Item or Part', 'Wrong Item', 'Expired Warranty'],
      can: { cancel: unitHas('cancelable'), adjust: lines.some((l) => l.adjusted > 0 && l.qty > l.canceled), edit: lines.some((l) => l.editable) || !/^(Canceled|Closed)$/.test(o.status),
        reprice: (lines.some((l) => l.editable) || !/^(Canceled|Closed)$/.test(o.status)) && !(st.type === 'B2CE' && bundles.length),
        return: unitHas('returnable'), rma: unitHas('returnable'), exchange: unitHas('returnable'),
        focreate: unitHas('toFulfill'), reship: fulfillment.some((f) => f.closed) && unitHas('toReship'),
        credit: lines.some((l) => creditRoom(l) >= 0.01), settle: memos.length > 0 || (money?.excess ?? 0) > 0.005,
        pay: (money?.missing ?? 0) > 0.005 && (cards.length > 0 || !!GATEWAY) },
      money, moneyFailed: false, cards, payGateway: true, excess: money?.excess ?? 0,
      policy: policyFor(POLICIES, st.id), policyState: 'ok', discounted: discountSummary(o), managed: true, recordUrl: null, at: new Date(now).toISOString() };
  }

  // What the write gate holds a payment to (paymentFacts in om-core-facts.js), from the order as the page reads it.
  function paymentFactsOf(id) {
    const v = csOrder(id);
    return { orderSummaryId: id, accountId: v.order.AccountId, currency: v.order.CurrencyIsoCode, originalOrderId: null, storeId: v.store.id, gatewayId: GATEWAY, cards: v.cards, money: v.money, looseHolds: [] };
  }
  // What the write gate checks a request against (bundleFacts in om-core-facts.js), from the order as the page reads it.
  function factsOf(id) {
    const v = csOrder(id), to = (xs) => Object.fromEntries(xs.filter((x) => x.orderItemSummaryId).map((x) => [x.id, x.orderItemSummaryId]));
    return { bundles: v.bundles, lines: Object.fromEntries(v.lines.map((l) => [l.id, { qty: l.qty, amount: l.adjusted ?? l.lineAmount ?? 0 }])),
      foLines: to(v.fulfillment.flatMap((f) => f.lines)), returnLines: to(v.returns.flatMap((r) => r.lines)),
      returnExpected: Object.fromEntries(v.returns.flatMap((r) => r.lines).filter((x) => x.expected != null).map((x) => [x.id, x.expected])) };
  }

  const stores = (acc) => ({ available: true, recent: pad('D0ZE', 1), buyer: acc === customers[4].id ? { id: pad('DBA', 5), active: true } : null,
    users: acc === customers[4].id ? [{ id: pad('D005', 1), name: 'Pat Buyer', username: 'pat@northwind.example' }, { id: pad('D005', 2), name: 'Lee Purchasing', username: 'lee@northwind.example' }] : [],
    stores: [{ id: pad('D0ZE', 1), name: 'Northwind Store', type: 'B2C', currency: 'USD', pricebooks: [pad('D01s', 1)], payment: true, payLink: true, member: acc !== customers[3].id, site: 'Live', live: true, ordered: null },
      { id: pad('D0ZE', 2), name: 'Northwind Business', type: 'B2B', currency: 'USD', pricebooks: [pad('D01s', 2)], payment: false, payLink: false, member: acc === customers[4].id, site: 'Live', live: true, ordered: null },
      // A store whose site is down for maintenance: New order doesn't offer it.
      { id: pad('D0ZE', 4), name: 'Northwind Outlet', type: 'B2C', currency: 'USD', pricebooks: [pad('D01s', 1)], payment: true, payLink: false, member: false, site: 'DownForMaintenance', live: false, ordered: null },
      // A B2C Commerce site: no price book (B2C Commerce prices it), and the order goes there for a contact.
      { id: pad('D0ZE', 3), name: 'Northwind on B2C Commerce', type: 'B2CE', currency: 'USD', pricebooks: [], payment: true, payLink: true, member: false, site: null, live: null, ordered: true },
      // A B2C Commerce site with no order in 12 months: New order doesn't offer it.
      { id: pad('D0ZE', 5), name: 'Northwind EU on B2C Commerce', type: 'B2CE', currency: 'EUR', pricebooks: [], payment: true, payLink: false, member: false, site: null, live: null, ordered: false }] });
  const storePrice = (p, store) => r2((STORE_PRICE[p.code] ?? p.price) * (store === pad('D0ZE', 2) ? 0.85 : 1));
  // Order Management's product search and details (csProducts / csProduct in om-core-commerce.js) in a store, as its customer:
  // a new order's, and an order's (Edit, Swap, Exchange). Only an order without a store searches its price book.
  const variantsOf = (p, store) => (SIZES[p.code] ? CATALOG.filter((c) => SIZES[c.code]).map((c) => ({ productId: c.productId, sku: c.sku, price: storePrice(c, store), listPrice: null, values: { Size: SIZES[c.code] } })) : []);
  const isB2ce = (store) => store === pad('D0ZE', 3) || store === pad('D0ZE', 5);
  // A bundle as the store's search shows it: its parts in a Lightning store; a plain product B2C Commerce can't sell as one.
  const bundleOf = (p, store) => (!BUNDLES[p.code] ? {} : isB2ce(store) ? { bundle: 'unsupported', why: B2CE_MSG, parts: [] }
    : { bundle: 'ok', why: null, parts: BUNDLES[p.code].map(([c, per]) => { const x = product(c); return { productId: x.productId, name: x.name, sku: x.sku, quantity: per }; }) });
  const omRow = (p, store) => {
    const variants = variantsOf(p, store);
    return { productId: p.productId, sku: p.sku, name: p.name, code: null, family: null, kind: BUNDLES[p.code] && !isB2ce(store) ? 'Bundle' : variants.length ? 'Variation' : 'Simple', ...bundleOf(p, store),
      parentName: variants.length ? p.name.replace(/ - \w+$/, '') : null,
      image: null, currency: 'USD', price: UNSOLD[p.code] ? null : storePrice(p, store), listPrice: STORE_PRICE[p.code] && STORE_PRICE[p.code] < p.price ? p.price : null,
      rule: p.code === 'NW-0912' ? { min: 1, max: 12, step: 1 } : null, options: variants.length ? [{ name: 'Size', values: variants.map((v) => ({ value: v.values.Size, label: v.values.Size, orderable: v.sku !== 'NW-4480-L' || store !== pad('D0ZE', 2) })) }] : [],
      variants, error: UNSOLD[p.code] ?? null };
  };
  // B2C Commerce's own family (B2CE_ONLY), as Order Management's search answers it in a B2C Commerce store: one hit, its
  // sizes as variants, each with the product made for it, or none.
  const made = new Map(); // SKU → the Salesforce product made for it
  const bibRow = () => {
    const variants = B2CE_ONLY.sizes.map(([sku, size]) => ({ productId: made.get(sku) || null, sku, price: B2CE_ONLY.price, listPrice: null, values: { Size: size } })), v = variants.find((x) => x.productId) || variants[0];
    return { productId: v.productId, sku: v.sku, name: B2CE_ONLY.name, code: null, family: null, kind: 'Simple', parentName: B2CE_ONLY.name, image: null, currency: 'USD', price: v.price, listPrice: null, rule: null,
      options: [{ name: 'Size', values: B2CE_ONLY.sizes.map(([, size]) => ({ value: size, label: size, orderable: true })) }], variants, error: null };
  };
  const products = (q, store, pricebook, account) => {
    const t = String(q || '').trim().toLowerCase();
    if (t.length < 2) return { list: [] };
    const hits = CATALOG.filter((p) => !p.b2ceOnly && [p.name, p.code, p.family].some((v) => v.toLowerCase().includes(t)));
    if (pricebook || !store || !account) return { source: 'store', list: hits.filter((p) => !SIZES[p.code]).slice(0, 15).map((p) => ({ ...p, price: storePrice(p, store), pricebookEntryId: pad('D01u', CATALOG.indexOf(p) + 1), currency: 'USD', ...bundleOf(p, store) })) };
    const bib = isB2ce(store) && [B2CE_ONLY.name, B2CE_ONLY.family, ...B2CE_ONLY.sizes.map(([sku]) => sku)].some((v) => v.toLowerCase().includes(t)) ? [bibRow()] : [];
    return { source: 'search', total: hits.length + bib.length, list: [...bib, ...hits.filter((p, i, all) => !SIZES[p.code] || all.findIndex((x) => SIZES[x.code]) === i).slice(0, 12 - bib.length).map((p) => omRow(p, store))] };
  };
  // What product.create makes for a SKU (productFacts in om-core-commerce.js): the family's sizes with no product yet.
  function productFactsOf(store, account, sku) {
    const storeType = isB2ce(store) ? 'B2CE' : storeOf(store).type, family = B2CE_ONLY.sizes.some(([s]) => s === sku);
    if (!family) { const p = CATALOG.find((c) => c.sku === sku); if (!p) throw fail('No details for this product', 404); return { storeType, missing: [], existing: { [sku]: p.productId } }; }
    return { storeType, missing: B2CE_ONLY.sizes.filter(([s]) => !made.has(s)).map(([s]) => ({ sku: s, name: B2CE_ONLY.name })),
      existing: Object.fromEntries(B2CE_ONLY.sizes.filter(([s]) => made.has(s)).map(([s]) => [s, made.get(s)])) };
  }
  // The products the write made, as the org saves them: each joins the catalog (B2C Commerce prices it), so carts, details
  // and stock find it by its new Id.
  function productWrite(steps) {
    return { compositeResponse: steps.map((x) => {
      const id = pad('DP1', made.size + 1), b = x.body;
      made.set(b.StockKeepingUnit, id);
      CATALOG.push({ productId: id, name: b.Name, code: b.StockKeepingUnit, sku: b.StockKeepingUnit, price: B2CE_ONLY.price, family: B2CE_ONLY.family, b2ceOnly: true });
      return { referenceId: x.referenceId, httpStatusCode: 201, body: { id, success: true, errors: [] } };
    }) };
  }
  const addresses = (id) => { const c = custOf(id), contact = { name: c.name, email: c.email, phone: c.phone };
    if (c.fresh) return { contact, addresses: c.street ? [
      { id: pad('D8lW', 1), ref: pad('D8lW', 1), refs: [pad('D8lW', 1)], name: c.name, street: c.street, city: c.city, state: c.state, postalCode: c.zip, country: 'US', source: 'Billing', isDefault: true }] : [] };
    // Her orders' ship-to at the saved street is the same address, so its Id is among the Shipping entry's refs.
    const shipTos = orders.filter((o) => o.accountId === c.id && o.group.street === c.street).map((o) => o.groupId);
    return { contact, addresses: [
      { id: pad('D8lW', 1), ref: pad('D8lW', 1), refs: [pad('D8lW', 1), 'account:shipping', ...shipTos], name: c.name, street: c.street, city: c.city, state: c.state, postalCode: c.zip, country: 'US', source: 'Shipping', isDefault: true },
      { id: pad('D8lW', 2), ref: pad('D8lW', 2), refs: [pad('D8lW', 2)], name: c.name, street: '100 Main St, Suite 4', city: c.city, state: c.state, postalCode: c.zip, country: 'US', source: 'Work', isDefault: false },
      { id: pad('D8lW', 3), ref: pad('D8lW', 3), refs: [pad('D8lW', 3)], name: c.name, street: '1600 Glenarm Pl', city: 'Denver', state: 'CO', postalCode: '80202', country: 'US', source: 'Other', isDefault: false }] }; };

  // ---------- carts and checkout ----------
  const carts = new Map(), checkouts = new Map(), placed = new Map();
  // As the write gate keeps them (om-actions-returns.js): the changes each exchange's preview told, by its cart, and what each
  // exchange placed with a raise still has coming, by its exchange order (exchange, raise and raisepay below), the newest 20.
  const told = new Map(), raises = new Map(), RAISES_MAX = 20;
  // A product's cart items: the product, and a bundle's parts under it (ParentCartItemId), as the store adds them.
  const itemsFor = (productId, quantity) => {
    const p = CATALOG.find((x) => x.productId === productId), main = { Id: next('D0a8'), Name: p.name, Product2Id: p.productId, Sku: p.sku, Type: 'Product', Quantity: Number(quantity) };
    return [main, ...(BUNDLES[p.code] || []).map(([c, per, x = {}]) => { const pp = product(c);
      return { Id: next('D0a8'), Name: pp.name, Product2Id: pp.productId, Sku: pp.sku, Type: 'Product', Quantity: x.scale === 'Constant' ? per : Number(quantity) * per, ParentCartItemId: main.Id, Per: per, Constant: x.scale === 'Constant', Included: x.included !== false }; })];
  };
  // A cart the store taxes as it prices: a B2C Commerce cart, and a copy of an order (repricing an edit), which has the
  // order's ship-to. A Lightning store's other carts have no tax until a checkout has an address, as a demo org's Alpine gives none.
  const taxedCart = (c) => !!c.taxed || isB2ce(c.store);
  function priceCart(cart) {
    let product = 0, promo = 0;
    for (const it of cart.items) {
      const p = CATALOG.find((x) => x.productId === it.Product2Id), list = it.ParentCartItemId && it.Included ? 0 : storePrice(p, cart.store), off = PROMO[p.code] ? r2(list * it.Quantity * PROMO[p.code]) : 0;
      Object.assign(it, { ListPrice: list, SalesPrice: list, TotalListPrice: r2(list * it.Quantity), TotalPrice: r2(list * it.Quantity), TotalPromoAdjustmentAmount: -off, TotalPriceAfterAllAdjustments: r2(list * it.Quantity - off), UnitAdjustedPrice: r2((list * it.Quantity - off) / it.Quantity), ItemOff: off, OrderShare: 0 });
      product += list * it.Quantity; promo += off;
    }
    // An order-level promotion, spread over the lines by what each comes to (the last line takes the rounding).
    const off = product - promo >= ORDER_PROMO.over ? ORDER_PROMO.off : 0;
    if (off) {
      let left = off;
      const lastAt = cart.items.reduce((a, it, i) => (it.TotalPriceAfterAllAdjustments > 0 ? i : a), cart.items.length - 1); // a $0 part takes no share
      cart.items.forEach((it, i) => { const share = i === lastAt ? r2(left) : r2(off * it.TotalPriceAfterAllAdjustments / (product - promo)); left -= share;
        Object.assign(it, { OrderShare: -share, TotalPromoAdjustmentAmount: r2(it.TotalPromoAdjustmentAmount - share), TotalPriceAfterAllAdjustments: r2(it.TotalPriceAfterAllAdjustments - share) }); });
      promo += off;
    }
    // An untaxed cart's totals carry no tax either, so they're what its lines come to.
    const taxed = taxedCart(cart);
    Object.assign(cart.cart, { TotalProductAmount: r2(product), TotalPromoAdjustmentAmount: -r2(promo), TotalChargeAmount: 0, TotalTaxAmount: taxed ? r2((product - promo) * TAX) : 0,
      GrandTotalAmount: r2((product - promo) * (taxed ? 1 + TAX : 1)), TotalProductCount: cart.items.reduce((s, i) => s + i.Quantity, 0), UniqueProductCount: cart.items.length });
  }
  function newCart(store, accountId, lines, { taxed = false } = {}) {
    const id = next('D0a6'), cart = { id, store, accountId, taxed, cart: { Id: id, Name: 'Cart', Status: 'Active', WebStoreId: store, AccountId: accountId, CurrencyIsoCode: 'USD' },
      items: lines.flatMap((l) => itemsFor(l.productId, l.quantity)) };
    priceCart(cart); carts.set(id, cart); return cart;
  }
  // What a checkout's address makes of its tax and delivery, in the sample store: Colorado taxes at two rates (state and
  // Denver's) and ships Ground free, Oregon has no sales tax, any other US state is at the store's rate, and the store doesn't
  // deliver outside the United States (no method, and the checkout's own words).
  const shipAt = (a) => {
    if (countryCode(a.country, a.postalCode) !== 'US') return { rates: [], methods: [], errors: ['This store doesn’t deliver outside the United States.'] };
    const st = String(a.state || '').trim().toLowerCase();
    if (st === 'co' || st === 'colorado') return { rates: [0.029, 0.0481], methods: methods.map((m) => (m.name === 'Ground' ? { ...m, fee: 0 } : m)), errors: [] };
    return { rates: st === 'or' || st === 'oregon' ? [] : [TAX], methods, errors: [] };
  };
  // The cart as csCart reads it, with cartBreakdown's line-by-line view: the promotion rows, and once the checkout has an
  // address and a method, each line's tax (a row per rate, at the address's rates) and the shipping charge, as Commerce writes
  // them onto the cart. A B2C Commerce cart is taxed as it's priced, and so is a copy of an order (repricing an edit), which has
  // the order's ship-to, both at the store's rate until a checkout has an address.
  const cartView = (id) => {
    const c = carts.get(id); if (!c) throw Object.assign(new Error('Cart not found'), { code: 404 });
    const co = [...checkouts.values()].find((x) => x.cartId === id), v = co && checkoutView(co);
    const items = [...c.items, ...(co?.methodId ? [{ Id: pad('D0a8', 999), Type: 'Charge', Name: 'Shipping', Quantity: 1, SalesPrice: v.totals.charges, TotalPrice: v.totals.charges }] : [])];
    const rates = co?.address ? shipAt(co.address).rates : taxedCart(c) ? [TAX] : [];
    const taxes = items.flatMap((it) => rates.map((rate, k) => ({ CartItemId: it.Id, Name: `Tax-${it.Sku || 'shipping'}${rates.length > 1 ? `-${k + 1}` : ''}`, TaxType: 'Estimated', TaxRate: rate,
      Amount: r2((it.TotalPriceAfterAllAdjustments ?? it.TotalPrice) * rate) })));
    const GROUP = pad('D0zz', 1), adjustments = [
      ...c.items.filter((it) => it.ItemOff).map((it) => ({ CartItemId: it.Id, Name: 'Adjustment-demo', AdjustmentTargetType: 'Item', TotalAmount: -it.ItemOff, PriceAdjustmentCause: { Name: 'Fall sale', DisplayName: 'Fall sale, 20% off' } })),
      ...c.items.filter((it) => it.OrderShare).map((it) => ({ CartItemId: it.Id, Name: 'Adjustment-order', AdjustmentTargetType: 'Cart', WebCartAdjustmentGroupId: GROUP, TotalAmount: it.OrderShare, PriceAdjustmentCause: { Name: ORDER_PROMO.name } }))];
    const shares = r2(c.items.reduce((s, it) => s + (it.OrderShare || 0), 0));
    const cartAdjustments = shares ? [{ Id: GROUP, Name: 'Order promotion', AdjustmentTargetType: 'Cart', TotalAmount: shares, PriceAdjustmentCause: { Name: ORDER_PROMO.name }, AdjustmentBasisReference: { CouponCode: ORDER_PROMO.code } }] : [];
    const cart = v ? { ...c.cart, TotalChargeAmount: v.totals.charges, TotalTaxAmount: v.totals.tax, GrandTotalAmount: v.totals.total } : c.cart;
    return { cart, items, groups: [], breakdown: cartBreakdown({ cart, items, taxes, adjustments, cartAdjustments }), pricing: { status: 'Complete' }, at: new Date().toISOString() };
  };
  function checkoutView(co) {
    const cart = co && carts.get(co.cartId);
    if (!cart) throw Object.assign(new Error('Checkout not found'), { code: 404 }); // its cart was deleted
    const rule = co.address ? shipAt(co.address) : null, offered = rule?.methods || [], fee = offered.find((m) => m.id === co.methodId)?.fee ?? 0;
    const product = cart.cart.TotalProductAmount + cart.cart.TotalPromoAdjustmentAmount, tax = rule ? r2(rule.rates.reduce((s, rate) => s + r2((product + fee) * rate), 0)) : 0;
    return { checkoutId: co.id, status: 'Ready', working: false, totals: { products: r2(product), charges: fee, tax, total: r2(product + fee + tax), currency: 'USD' },
      groups: [{ id: pad('D0aD', 1), address: co.address ? { name: co.address.name, street: co.address.street, city: co.address.city, region: co.address.state, postalCode: co.address.postalCode, country: co.address.country } : null, selected: co.methodId,
        methods: offered.map((m) => ({ id: m.id, name: m.name, fee: m.fee, carrier: m.name === 'Overnight' ? 'FedEx' : 'UPS', service: m.name })) }], errors: rule?.errors || [], paid: co.paid || null };
  }

  // ---------- actions ----------
  const fail = (m, code = 422) => Object.assign(new Error(m), { code });
  const orderOf = (b) => { const o = orders.find((x) => x.id === b.orderSummaryId); if (!o) throw fail('Order Summary not found', 404); return o; };
  const lineOf = (o, id) => { const l = o.lines.find((x) => x.id === id); if (!l) throw fail(`${id} : An Order Product Summary wasn't found`); return l; };
  const bal = (amount, tax, o, { raise = false } = {}) => {
    const grand = r2(amount + tax), owed = raise ? -grand : 0;
    return { amount: raise ? -amount : amount, tax: raise ? -tax : tax, grandTotal: raise ? -grand : grand, product: raise ? -amount : amount, delivery: 0, fees: 0,
      refundable: !raise && o.captured ? grand : 0, excess: !raise && o.captured ? grand : 0, required: raise ? -owed : 0 };
  };
  const reasonOk = (b) => { if (!String(b.reason || '').trim()) throw fail('Reason is required', 400); };
  const log = (o, type, reason, lines) => { const changeOrderId = next('D801'); lines.forEach((l) => o.changes.push({ Id: next('D0Pq'), ChangeType: type, Reason: reason, CreatedDate: new Date().toISOString(), OrderItemSummaryId: l.id, ChangeOrderId: changeOrderId })); return changeOrderId; };

  // ---------- where the money goes ----------
  // The agent's choice (`where`), checked as the gate checks it (om-actions.js): each payment method is one of the order's, and
  // a credit needs a credit memo, so a change that makes none can only refund.
  function whereOf(o, b, { credit }) {
    const w = b.where;
    if (w == null) return null;
    const ids = new Set(paysOf(o).map((x) => x.id)), amt = (x) => ({ ...x, amount: r2(Number(x.amount)) });
    const credits = (w.credits || []).map((c) => ({ ...amt(c), creditType: c.creditType ?? 'Credit' })), refunds = (w.refunds || []).map(amt);
    for (const x of [...credits, ...refunds]) if (!ids.has(x.paymentSummaryId)) throw fail(`${x.paymentSummaryId} : Not a payment summary of this order`, 400);
    if (credits.length && !credit) throw fail('A credit needs a credit memo: this change can only refund', 400);
    return { credits, refunds };
  }
  // A refund, to the payment methods named (in order, each its amount), then the rest as Order Management places it: on each
  // method in turn. Never more than a method can still take back (what was captured, less what's gone back): what can't be
  // placed isn't refunded. Answers what was refunded.
  function refundTo(o, amount, sequences = null) {
    let left = r2(amount);
    const ps = paysOf(o), put = (p, a) => { const x = r2(Math.min(a, left, Math.max(0, availOf(o, p)))); if (x > 0) { p.refunded = r2(p.refunded + x); left = r2(left - x); } };
    // As core does, a sequence item above what its payment method can still refund fails the whole refund, before any is placed.
    for (const q of sequences || []) { const p = ps.find((x) => x.id === q.orderPaymentSummaryId); if (!p) throw fail('Payment summary not found', 404);
      if (Number(q.amount) > Math.max(0, availOf(o, p)) + 0.005) throw fail(`INVALID_API_INPUT: ${p.method} has only ${Math.max(0, availOf(o, p)).toFixed(2)} available to refund`, 400); }
    for (const q of sequences || []) put(ps.find((x) => x.id === q.orderPaymentSummaryId), Number(q.amount));
    for (const p of ps) put(p, Infinity);
    o.refunded = r2(ps.reduce((n, p) => n + p.refunded, 0)); o.refundAt = new Date().toISOString();
    return r2(amount - left);
  }
  // A credit memo for a change after fulfillment. It's pending until its money is refunded or put on as credit.
  const newMemo = (o, amount, reason, changeOrderId = null) => { const m = { amount, reason, at: new Date().toISOString(), pending: true, changeOrderId }; o.memos.push(m); return m; };
  const memoDoc = (o, m) => docsOf(o).memos.find((x) => x.src === m);
  const memoBalance = (o, m) => memoDoc(o, m).balance;
  // Payment credits against a credit memo (Ensure Payment Credit): each uses up what its payment method can refund.
  function creditOn(o, m, list) {
    const ps = paysOf(o), total = r2(list.reduce((n, c) => n + Number(c.amount), 0));
    if (total > memoBalance(o, m) + 0.005) throw fail('The credit is more than what’s left on the credit memo', 422);
    for (const c of list) {
      const p = ps.find((x) => x.id === (c.orderPaymentSummaryId || c.paymentSummaryId));
      if (!p) throw fail('Payment summary not found', 404);
      if (Number(c.amount) > availOf(o, p) + 0.005) throw fail(`${p.method} has only ${availOf(o, p).toFixed(2)} left to refund`, 422);
    }
    const from = docsOf(o).credits.length;
    for (const c of list) { const p = ps.find((x) => x.id === (c.orderPaymentSummaryId || c.paymentSummaryId)); p.credited = r2(p.credited + Number(c.amount)); (o.credits ||= []).push({ memo: m, payId: p.id, amount: r2(Number(c.amount)), type: c.creditType, at: new Date().toISOString() }); }
    return docsOf(o).credits.slice(from).map((x) => x.id);
  }
  // After a change, as the gate's settle() runs it: the credit part as payment credits against the credit memo, then the rest
  // refunded through it, and the excess funds, to the payment methods chosen. A credit that can't be made leaves the memo's
  // money where it is (money meant as credit never goes to the card on its own), but excess funds are refunded all the same.
  // Ensure Refunds is as strict as core: a memo with no balance left, or a sequence item above what its payment method can
  // refund, fails the whole refund.
  async function settleIn(o, { memo = null, excess = 0, total = 0, where: w = null }) {
    const { allocate } = await import('./actions/om-actions.js');
    const ex = r2(Math.max(0, Number(excess) || 0)), wanted = !!w?.credits?.length;
    const seqOf = (refunds) => (refunds.length ? refunds.map((r) => ({ orderPaymentSummaryId: r.paymentSummaryId, amount: r.amount })) : null);
    const ensure = (input) => {
      try {
        const m = input.creditMemoId ? memo : null, mb = m ? memoBalance(o, m) : 0;
        if (m && !(mb > 0.005)) throw fail('INVALID_API_INPUT: The credit memo has no balance to refund', 400);
        const done = refundTo(o, r2(mb + (input.excessFundsAmount || 0)), input.sequences || null);
        if (m) { m.refunded = r2((m.refunded || 0) + Math.min(done, mb)); m.pending = memoBalance(o, m) > 0.005; }
        return { started: true, operationId: next('D0Ba'), ...input };
      } catch (e) { return { started: false, error: e.message, ...input }; }
    };
    const excessOnly = (credit) => {
      if (!(ex > 0)) return { credit, refund: null };
      const sequences = seqOf(allocate({ refunds: w?.refunds }, 0, ex).refunds);
      return { credit, refund: ensure({ excessFundsAmount: ex, ...(sequences && { sequences }) }) };
    };
    if (wanted && !memo) return excessOnly({ started: false, error: 'No credit memo was made, so nothing went on as credit.' });
    const a = w ? allocate(w, memo ? total : 0, ex) : null;
    if (wanted && !a.credits.length) return excessOnly({ started: false, error: 'The change left no money to put on as credit; finish it with Finish a refund.' });
    let credit = null;
    if (wanted) {
      const amount = r2(a.credits.reduce((n, c) => n + c.amount, 0));
      try { credit = { started: true, paymentCreditIds: creditOn(o, memo, a.credits), amount }; } catch (e) { return excessOnly({ started: false, error: e.message, amount }); }
    }
    const memoLeft = !!memo && !(credit && r2(total - credit.amount) <= 0);
    if (!memoLeft && !(ex > 0)) return { credit, refund: null };
    const sequences = seqOf(a?.refunds || []);
    return { credit, refund: ensure({ ...(memoLeft && { creditMemoId: memoDoc(o, memo).id }), ...(ex > 0 && { excessFundsAmount: ex }), ...(sequences && { sequences }) }) };
  }

  async function cancel(b, submit) {
    const o = orderOf(b); reasonOk(b);
    const w = whereOf(o, b, { credit: false });
    let amount = 0;
    for (const x of b.lines || []) {
      const l = lineOf(o, x.id), q = Number(x.quantity);
      if (!Number.isInteger(q) || q < 1 || q > l.cancelable) throw fail(`${l.id} : You can cancel at most ${l.cancelable} of ${l.name}`);
      amount += (l.adjusted / l.qty) * q;
    }
    if (!b.lines?.length) throw fail('Choose at least one line', 400);
    const fee = b.shippingReduction && b.lines.length === o.lines.filter((l) => l.cancelable > 0).length ? o.charge.adjusted : 0;
    const out = bal(r2(amount + fee), r2((amount + fee) * TAX), o);
    if (!submit) return { preview: out };
    if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400);
    for (const x of b.lines) { const l = lineOf(o, x.id), q = Number(x.quantity), unit = l.adjusted / l.qty;
      Object.assign(l, { qty: l.qty - q, canceled: l.canceled + q, cancelable: l.cancelable - q, adjusted: r2(l.adjusted - unit * q), lineAmount: r2(l.unitPrice * (l.qty - q)) }); if (!l.qty) l.status = 'CANCELED'; }
    if (fee) o.charge.adjusted = 0;
    if (o.lines.every((l) => !l.qty)) o.status = 'Canceled';
    return { submitted: true, changeOrderId: log(o, 'Cancel', b.reason, b.lines), balances: out, ...await settleIn(o, { excess: out.excess, total: out.excess, where: w }) };
  }
  // A discount: its balances, and on submit the lines discounted, its change order and (after fulfillment) a credit memo. The
  // gate's raw calls (adjust-item-preview/-submit, for Give a credit) share it.
  function adjustCore(o, b, submit) {
    reasonOk(b);
    let amount = 0, post = false;
    for (const x of b.lines || []) {
      const l = lineOf(o, x.id), v = Number(x.value);
      if (!(v > 0)) throw fail('Enter an amount above 0', 400);
      const off = b.kind === 'percent' ? r2(l.adjusted * Math.min(v, 100) / 100) : b.withTax ? r2(v / (1 + TAX)) : v;
      if (off > l.adjusted) throw fail(`${l.id} : The adjustment is more than the line's amount`);
      amount += off; if (l.fulfilled) post = true;
    }
    if (!b.lines?.length) throw fail('Choose at least one line', 400);
    // After fulfillment the money goes through the credit memo (refundable), before it as the order's excess funds: not both.
    const out = bal(r2(amount), r2(amount * TAX), o);
    if (post) out.excess = 0; else out.refundable = 0;
    if (!submit) return { out };
    for (const x of b.lines) { const l = lineOf(o, x.id), v = Number(x.value); l.adjusted = r2(l.adjusted - (b.kind === 'percent' ? l.adjusted * v / 100 : b.withTax ? v / (1 + TAX) : v)); }
    o.agentOff = r2((o.agentOff || 0) + amount); // what agents have taken off the order, for the adjustment policy
    const id = log(o, 'ProductAdjustment', b.reason, b.lines);
    return { out, id, post, memo: post ? newMemo(o, out.grandTotal, b.reason, id) : null };
  }
  async function adjust(b, submit) {
    const o = orderOf(b), w = whereOf(o, b, { credit: true });
    if (!submit) return { preview: adjustCore(o, b, false).out };
    reasonOk(b);
    if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400);
    const { out, id, post, memo } = adjustCore(o, b, true);
    return { submitted: true, changeOrderIds: { pre: post ? null : id, in: null, post: post ? id : null }, balances: out, creditMemo: memo ? { id: memoDoc(o, memo).id } : null,
      ...await settleIn(o, { memo, excess: out.excess, total: out.refundable || Math.abs(out.grandTotal), where: w }) };
  }
  function discountSummary(order) {
    const total = order.agentOff || 0, taxes = order.taxOff || 0;
    return { total: r2(total), adjustments: r2(total - taxes), prices: 0, taxes: r2(taxes) };
  }

  function recordDiscounts(order, change) {
    const facts = demoPolicyFacts(change);
    order.agentOff = r2((order.agentOff || 0) + offBy('change', facts, change));
    order.taxOff = r2((order.taxOff || 0) + taxMarkdown('change', [...facts.lines, ...facts.charges], change));
  }

  const storedRaiseLine = Symbol('verified exchange line');
  function changedLineDelta(order, line, edit) {
    const qty = Number(edit.quantity);
    if ((line.status || 'ORDERED') !== 'ORDERED') throw fail(`${line.id} : You can't change items that are already associated with a fulfillment order.`);
    if (!Number.isInteger(qty) || qty < 0) throw fail('Quantity must be a whole number from 0 to 9999', 400);
    const before = line === order.charge ? line.adjusted ?? line.lineAmount : line.lineAmount;
    return changeLineTotal(edit.quantity, edit.unitPrice, edit.lineAmount, edit[storedRaiseLine]) - before;
  }

  function addedLineAmount(line) {
    const adjustments = (line.adjustments || []).reduce((sum, adjustment) => sum + Number(adjustment.amount), 0);
    return changeLineTotal(line.quantity, line.unitPrice, line.lineAmount) - adjustments;
  }

  // A change order, as the org takes one: lines still in Ordered status (to 0 takes a line's value off), the delivery charge,
  // new lines (to a new ship-to too), delivery groups, tax lines and adjustment lines. Tax and discounts move only where a tax
  // or adjustment line does: a line's update keeps its own as they are, and a new line gets only those sent for it (its
  // `tax` and `adjustments`), as a demo org's previews showed.
  async function change(b, submit) {
    const o = orderOf(b); reasonOk(b);
    const w = whereOf(o, b, { credit: false });
    const lineOrCharge = (id) => (o.charge.id === id ? o.charge : lineOf(o, id));
    let delta = 0, taxDelta = 0;
    for (const x of b.lines || []) {
      delta += changedLineDelta(o, lineOrCharge(x.id), x);
    }
    for (const x of b.add || []) {
      delta += addedLineAmount(x);
      taxDelta += [].concat(x.tax || []).reduce((s2, y) => s2 + Number(y.amount), 0);
    }
    for (const g of b.newGroups || []) if (!(b.add || []).some((x) => x.newGroup === g.ref && x.kind !== 'charge')) throw fail(`${g.ref} : A new Order Delivery Group Summary ID needs at least one new Order Product Summary associated with it.`);
    for (const t of b.taxes || []) taxDelta += Number(t.amount) - taxOf(o, t.id).amount;
    for (const t of b.newTaxes || []) taxDelta += Number(t.amount);
    for (const a of b.adjustments || []) delta += -Number(a.amount) - adjOf(o, a.id).amount;
    for (const a of b.newAdjustments || []) delta += -Number(a.amount);
    const any = ['lines', 'add', 'groups', 'newGroups', 'taxes', 'newTaxes', 'adjustments', 'newAdjustments'].some((k) => b[k]?.length);
    if (!any) throw fail('Nothing to change yet', 400);
    delta = r2(delta); taxDelta = r2(taxDelta);
    const net = r2(delta + taxDelta), out = net >= 0 ? bal(delta, taxDelta, o, { raise: true }) : bal(-delta, -taxDelta, o);
    if (net >= 0) out.required = net;
    if (!submit) return { preview: out };
    if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400);
    recordDiscounts(o, b);
    // The tax lines stay as they are, as the preview says: a changed line's sales tax keeps its amount, and a new line has none.
    // A line's discounts stay with it too: its amount after them moves by what its price does.
    for (const x of b.lines || []) { const l = lineOrCharge(x.id), q = Number(x.quantity), amt = x.lineAmount != null ? Number(x.lineAmount) : r2(q * Number(x.unitPrice));
      const after = l === o.charge ? amt : r2(amt + (l.adjusted ?? l.lineAmount) - l.lineAmount);
      l.taxAdj = (l.taxAdj || 0) - (after - (l.adjusted ?? l.lineAmount)) * TAX;
      if (l === o.charge) { Object.assign(l, { unitPrice: Number(x.unitPrice), lineAmount: amt, adjusted: amt }); continue; }
      Object.assign(l, { qty: q, ordered: l.ordered - l.qty + q, cancelable: q, unitPrice: Number(x.unitPrice), lineAmount: amt, adjusted: after }); }
    const groupOf = new Map();
    for (const g of b.newGroups || []) { const m = methods.find((x) => x.id === g.methodId) || methods[0], id = next('DDG');
      (o.extraGroups ||= []).push({ id, name: g.address.name, street: g.address.street, city: g.address.city, state: g.address.state, postalCode: g.address.postalCode, country: g.address.country, email: o.group.email, phone: o.group.phone, methodId: m.id, method: m.name });
      groupOf.set(g.ref, id); }
    // A new ship-to's delivery charge keeps its own discounts and tax lines, as a new product line does.
    for (const x of (b.add || []).filter((y) => y.kind === 'charge')) { const amt = Number(x.lineAmount ?? x.unitPrice), taxes = [].concat(x.tax || []);
      const extraAdj = (x.adjustments || []).map((a) => ({ id: next('DAJ'), name: a.name, amount: -Number(a.amount), note: a.note || null })), after = r2(amt + extraAdj.reduce((s2, a) => s2 + a.amount, 0));
      (o.extraCharges ||= []).push({ id: next('DOI'), name: x.name, type: 'Charge', productId: x.productId, status: 'ORDERED', qty: 1, unitPrice: Number(x.unitPrice), lineAmount: amt, adjusted: after, extraAdj,
        taxed: taxes.length > 0, taxAdj: (taxes[0] ? Number(taxes[0].amount) : 0) - after * TAX, groupId: groupOf.get(x.newGroup),
        ...(taxes.length > 1 && { extraTaxes: taxes.slice(1).map((y) => ({ id: next('DTX'), name: y.name || 'Tax', type: y.type || 'Estimated', rate: y.rate != null ? Number(y.rate) : null, amount: Number(y.amount) })) }) }); }
    for (const x of (b.add || []).filter((y) => y.kind !== 'charge')) { const p = CATALOG.find((c) => c.productId === x.productId), q = Number(x.quantity), amt = x.lineAmount != null ? Number(x.lineAmount) : r2(q * Number(x.unitPrice));
      const taxes = [].concat(x.tax || []), extraAdj = (x.adjustments || []).map((a) => ({ id: next('DAJ'), name: a.name, amount: -Number(a.amount), note: a.note || null }));
      const after = r2(amt + extraAdj.reduce((s2, a) => s2 + a.amount, 0));
      o.lines.push({ id: next('DOI'), name: p.name, code: p.code, sku: p.sku, productId: p.productId, type: 'Product', status: 'ORDERED', createdAt: new Date().toISOString(), qty: q, ordered: q, canceled: 0, fulfilled: 0, returned: 0, cancelable: q, returnable: 0,
        unitPrice: Number(x.unitPrice), listPrice: Number(x.listPrice ?? x.unitPrice), lineAmount: amt, adjusted: after, extraAdj, groupId: x.newGroup != null ? groupOf.get(x.newGroup) : x.groupId || o.groupId,
        taxAdj: (taxes[0] ? Number(taxes[0].amount) : 0) - after * TAX,
        ...(taxes.length > 1 && { extraTaxes: taxes.slice(1).map((y) => ({ id: next('DTX'), name: y.name || 'Tax', type: y.type || 'Estimated', rate: y.rate != null ? Number(y.rate) : null, amount: Number(y.amount) })) }) }); } // its tax is the one sent with it, else none (the tax lines stay)
    for (const g of b.groups || []) { const grp = [o.group, ...(o.extraGroups || [])].find((x) => x.id === g.id) || o.group;
      if (g.address) Object.assign(grp, { name: g.address.name || grp.name, street: g.address.street, city: g.address.city, state: g.address.state, postalCode: g.address.postalCode, country: g.address.country });
      if (g.methodId) { const m = methods.find((x) => x.id === g.methodId); Object.assign(grp, { methodId: m.id, method: m.name }); if (grp === o.group) o.charge.adjusted = m.fee; } }
    // A discount moves the line's amount, and its sales tax line (which follows that amount here) is held where it was.
    // Discounts first, so a tax line sent with them ends at what was sent.
    const discount = (l, by) => { l.adjusted = r2(l.adjusted + by); l.taxAdj = (l.taxAdj || 0) - by * TAX; };
    for (const a of b.adjustments || []) { const al = adjOf(o, a.id); discount(al.line, -Number(a.amount) - al.amount); if (al.extra) al.extra.amount = -Number(a.amount); }
    for (const a of b.newAdjustments || []) { const l = lineOrCharge(a.lineId); (l.extraAdj ||= []).push({ id: next('DAJ'), name: a.name, amount: -Number(a.amount), note: a.note || null }); discount(l, -Number(a.amount)); }
    // A tax line ends at what was sent: a line's sales tax through its offset, a tax line a change added on its own.
    for (const t of b.taxes || []) { const tl = taxOf(o, t.id);
      if (tl.extra) Object.assign(tl.extra, { amount: Number(t.amount), ...(t.rate != null && { rate: Number(t.rate) }) });
      else tl.line.taxAdj = Number(t.amount) - (tl.line.adjusted ?? tl.line.lineAmount) * TAX; }
    for (const t of b.newTaxes || []) { const l = lineOrCharge(t.lineId); (l.extraTaxes ||= []).push({ id: next('DTX'), name: t.name, type: t.type || 'Estimated', rate: t.rate != null ? Number(t.rate) : null, amount: Number(t.amount) }); }
    return { submitted: true, changeOrderId: log(o, 'Modify', b.reason, [...(b.lines || []), ...(b.add || []).map(() => ({ id: null }))]), balances: out, due: out.required || 0,
      ...await settleIn(o, { excess: out.excess, total: out.excess, where: w }) };
  }
  // A line's tax lines and adjustments, as the order page reads them. The sales tax line follows the line's amount; an edit to
  // it is kept as the difference. A line's adjustments are what its amount is below its price: added ones, and the rest as one.
  const taxIdOf = (l) => 'DTX' + l.id.slice(3);
  const taxLinesOf = (l) => [{ id: taxIdOf(l), name: 'Sales tax', type: 'Estimated', rate: TAX * 100, amount: r2((l.adjusted ?? l.lineAmount) * TAX + (l.taxAdj || 0)) }, ...(l.extraTaxes || [])];
  const adjLinesOf = (l) => { const extra = l.extraAdj || [], base = r2((l.adjusted ?? l.lineAmount) - l.lineAmount - extra.reduce((s2, x) => s2 + x.amount, 0));
    return [...(base < -0.005 ? [{ id: 'DAJ' + l.id.slice(3), name: 'Price adjustment', amount: base, note: null }] : []), ...extra]; };
  function taxOf(o, id) {
    for (const l of [...o.lines, o.charge]) { const t = taxLinesOf(l).find((x) => x.id === id); if (t) return { ...t, line: l, extra: (l.extraTaxes || []).find((x) => x.id === id) || null }; }
    throw fail(`${id} : Tax line not found`, 404);
  }
  function adjOf(o, id) {
    for (const l of [...o.lines, o.charge]) { const a = adjLinesOf(l).find((x) => x.id === id); if (a) return { ...a, line: l, extra: (l.extraAdj || []).find((x) => x.id === id) || null }; }
    throw fail(`${id} : Adjustment not found`, 404);
  }

  // ---------- returns, exchanges and fulfillment orders ----------
  // The same steps om-actions.js sends, on the sample order: what each changes there is what Order Management would change.
  const unitOf = (l) => (l.qty ? l.adjusted / l.qty : l.unitPrice);
  // What comes back comes off the line, as in Order Management (its Quantity and amounts go down, as a cancel's do), so the
  // order's total follows a return and the refund for it isn't read as money missing.
  const returnQty = (l, q) => { const unit = unitOf(l); Object.assign(l, { qty: l.qty - q, returned: l.returned + q, returnable: l.returnable - q, adjusted: r2(l.adjusted - unit * q), lineAmount: r2(l.unitPrice * (l.qty - q)) }); };
  function returnAmount(o, lines, avail, verb) {
    let amount = 0;
    for (const x of lines || []) {
      const l = lineOf(o, x.id), q = Number(x.quantity), max = avail(l);
      if (!Number.isInteger(q) || q < 1 || q > max) throw fail(`${l.id} : You can ${verb} at most ${max} of ${l.name}`);
      amount += unitOf(l) * q;
    }
    if (!lines?.length) throw fail('Choose at least one line', 400);
    return r2(amount);
  }
  const returnableOf = (o) => (l) => csOrder(o.id).lines.find((x) => x.id === l.id).returnable;
  // A return's credit memo, and its money where the agent chose (or the return order's hint, when it's received).
  const refundOf = async (o, out, reason, changeOrderId, w) => { const memo = newMemo(o, out.grandTotal, reason, changeOrderId);
    return { creditMemo: { id: memoDoc(o, memo).id }, ...await settleIn(o, { memo, total: out.refundable || out.grandTotal, where: w }) }; };
  const paidBal = (amount, o) => ({ ...bal(amount, r2(amount * TAX), o), refundable: r2(amount * (1 + TAX)) });
  async function returnNow(b, submit) {
    const o = orderOf(b); reasonOk(b);
    const w = whereOf(o, b, { credit: true });
    const fee = b.shippingReduction ? o.charge.adjusted : 0, out = paidBal(r2(returnAmount(o, b.lines, returnableOf(o), 'return') + fee), o);
    if (!submit) return { preview: out };
    if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400);
    for (const x of b.lines) returnQty(lineOf(o, x.id), Number(x.quantity));
    if (fee) o.charge.adjusted = 0;
    const changeOrderId = log(o, 'Return', b.reason, b.lines);
    return { submitted: true, changeOrderId, balances: out, ...await refundOf(o, out, b.reason, changeOrderId, w) };
  }
  // The agent's choice goes on the return order as its hint, shared out over what it's worth, for the receive to apply.
  function rma(b, submit, status = 'Submitted') {
    const o = orderOf(b); reasonOk(b);
    const w = whereOf(o, b, { credit: true }), out = paidBal(returnAmount(o, b.lines, returnableOf(o), 'return'), o);
    if (!submit) return { preview: out };
    if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400);
    o.returns.push({ status, created: new Date().toISOString(), caseId: null, hint: w && { where: w, total: out.refundable }, lines: b.lines.map((x) => ({ oisId: x.id, name: lineOf(o, x.id).name, qty: Number(x.quantity), reason: b.reason })) });
    return { submitted: true, returnOrderId: docsOf(o).returns.at(-1).id, preview: out };
  }
  async function receive(b, submit) {
    const o = orderOf(b), d = docsOf(o), j = d.returns.findIndex((r) => r.id === b.returnOrderId);
    if (j < 0) throw fail('Return order not found', 404);
    const ro = o.returns[j], rows = (b.lines || []).map((x) => {
      const i = d.returns[j].lines.findIndex((y) => y.id === x.id), line = ro.lines[i], received = Number(x.received || 0), rejected = Number(x.rejected || 0);
      if (!line || line.done) throw fail(`${x.id} : This return order line was already returned`);
      if (received > line.qty) throw fail(`At most ${line.qty} of ${line.name} were expected`);
      if (rejected > received) throw fail('Rejected can’t be more than what was received');
      return { line, received, rejected, back: received - rejected, rejectReason: x.rejectReason || null };
    });
    if (!rows.length) throw fail('Choose at least one line', 400);
    const amount = r2(rows.reduce((s2, r) => s2 + unitOf(lineOf(o, r.line.oisId)) * r.back, 0)), out = paidBal(amount, o);
    if (!submit) return amount ? { preview: out } : { preview: null, nothingBack: true };
    if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400);
    for (const r of rows) { Object.assign(r.line, { received: r.received, rejected: r.rejected, returned: r.back, rejectReason: r.rejectReason, done: true }); returnQty(lineOf(o, r.line.oisId), r.back); }
    if (ro.lines.every((x) => x.done)) ro.status = 'Closed';
    const changeOrderId = amount ? log(o, 'Return', 'Returned', rows.map((r) => ({ id: r.line.oisId }))) : null;
    const hint = ro.hint && (await import('./actions/om-actions.js')).allocate(ro.hint.where, ro.hint.total);
    return { submitted: true, returnOrderId: b.returnOrderId, changeOrderId, credit: null,
      ...(amount ? await refundOf(o, out, 'Return received', changeOrderId, hint && (hint.credits.length || hint.refunds.length) ? { credits: hint.credits, refunds: hint.refunds } : null) : { creditMemo: null, refund: null }) };
  }
  // The checks the gate makes before it sends anything, in its words (om-actions.js, om-actions-payments.js).
  const amountOf = (v, what) => { const n = Number(v); if (v === '' || v == null || !Number.isFinite(n) || n < 0 || n > 1e9) throw fail(`${what} must be an amount of 0 or more`, 400); return r2(n); };
  const wholeOf = (v, what, min, max) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw fail(`${what} must be a whole number from ${min} to ${max}`, 400); return n; };
  const anIdOf = (v, what) => { if (typeof v !== 'string' || !ID_RE.test(v)) throw fail(`Bad ${what} Id`, 400); return v; };
  // The agent's changes to the replacements (`changes`, as the gate's changesIn takes them): each a replacement, its quantity,
  // and its unit price and tax as the store priced them and as changed. Only going up for now.
  function changesIn(v) {
    if (v == null) return [];
    if (!Array.isArray(v) || v.length > 20) throw fail('The replacements’ changes are a list of 20 at most', 400);
    const list = v.map((c) => ({ productId: anIdOf(c?.productId, 'product'), quantity: wholeOf(c?.quantity, 'Quantity', 1, 9999), fromUnit: amountOf(c?.fromUnit, 'The store’s unit price'),
      unitPrice: amountOf(c?.unitPrice, 'Unit price'), fromTax: amountOf(c?.fromTax, 'The store’s tax'), tax: amountOf(c?.tax, 'Tax') }));
    if (new Set(list.map((c) => c.productId)).size !== list.length) throw fail('The same product appears twice', 400);
    if (list.some((c) => c.unitPrice < c.fromUnit - 0.005 || c.tax < c.fromTax - 0.005))
      throw fail('A replacement’s price and tax only go up for now: a lower one waits until it’s known where its money goes', 400);
    return list;
  }
  // What an exchange may come out over, from tax rounding alone (ROUNDING in om-actions-returns.js).
  const ROUNDING = 0.05, CHANGED = 'Preview the exchange again with the customer: its changes aren’t the ones previewed';
  // What a return of those quantities gives back, as the gate's previewTotal reads the preview.
  const previewTotal = (p) => (!p ? 0 : p.refundable > 0 ? p.refundable : p.excess > 0 ? p.excess : Math.abs(p.grandTotal));
  // The replacements are the cart the panel built; what they cost above what comes back is held on the card the panel chose.
  function exchangeTerms(b) {
    if (b.pay != null) payShape(b.pay.use);
    const cartTotal = b.cartTotal == null ? null : amountOf(b.cartTotal, 'Cart total');
    const changes = changesIn(b.changes), key = JSON.stringify(changes);
    if (changes.length && cartTotal == null) throw fail('Price the replacements in the store first', 400);
    const raise = r2(changes.reduce((s, c) => s + (c.unitPrice - c.fromUnit) * c.quantity + (c.tax - c.fromTax), 0));
    // What the page told the changes add (`raise`, none without changes) must be what they add here, in cents.
    if (Math.abs((b.raise == null ? 0 : amountOf(b.raise, 'What the changes add')) - raise) > 0.005) throw fail(CHANGED, 422);
    return { cartTotal, changes, key, raise };
  }

  function linkExchangeOrder(exchangeOrder, originalOrder, returnOrderId, refundable, owed, paid) {
    const rounding = !paid && owed > 0.005 ? owed : 0;
    exchangeOrder.exchange = { from: originalOrder, returnOrderId, worth: refundable, placed: exchangeOrder.paid, rounding };
    return rounding;
  }

  // As the gate does it: a preview tells the customer what they'd pay at the store's prices (`owe`, from the cart's total the
  // panel sent) and the agent's changes over them (`key`); a submit goes only with the changes its preview told (none when it
  // told none, or wasn't previewed), and a hold only for what its preview told. The changes aren't placed with it: the exchange
  // order goes at the store's prices, and what they add goes on after it's placed (raise).
  function exchange(b, submit) {
    // The return's value pays for the replacements first, so a hint over all of it could refund money the exchange order used.
    if (b.where != null) throw fail('An exchange’s refund goes Order Management’s way: the return pays for the replacements first', 400);
    const back = rma(b, false).preview;
    const { cartTotal, changes, key, raise } = exchangeTerms(b);
    if (!submit) { told.set(b.cartId, { owe: cartTotal == null ? null : r2(cartTotal - previewTotal(back)), raise, key }); return { preview: back }; }
    const o = orderOf(b), cart = carts.get(b.cartId);
    if (!cart) throw fail('Cart not found', 404);
    if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400);
    const was = told.get(b.cartId);
    if ((was?.key ?? '[]') !== key) throw fail(CHANGED, 422);
    // What Order Management asks (the sample org's own figure for the cart, less what comes back).
    const cost = cartView(b.cartId).breakdown.totals.total, owed = r2(cost - back.refundable);
    // Replacements that cost more are paid for, as the org's flow does: a hold for exactly that, on the card chosen (`pay`), and
    // only when it's what the preview told. A declined card makes nothing, and the cart stays for another card.
    const paid = owed > ROUNDING ? exchangeHold(o, b.pay, owed, was?.owe) : null;
    const r = rma(b, true);
    const c = custOf(o.accountId), x = makeOrder(c, { d: 0, status: 'Approved', lines: cart.items.map((it) => [CATALOG.find((p) => p.productId === it.Product2Id).code, it.Quantity, 0]), method: o.group.method, channel: 'Exchange', num: 35900 + ++refSeq });
    x.lines.forEach((l, k) => { const it = cart.items[k]; Object.assign(l, { status: 'ORDERED', unitPrice: it.UnitAdjustedPrice, listPrice: it.ListPrice, lineAmount: it.TotalPriceAfterAllAdjustments, adjusted: it.TotalPriceAfterAllAdjustments }); });
    // It keeps the cart's tax: a cart the store didn't tax (taxedCart) makes an exchange order with none, so it costs what the
    // cart did. (The sample org taxes every line at TAX; taxAdj takes that back off.)
    if (!taxedCart(cart)) x.lines.forEach((l) => { l.taxAdj = -r2(l.adjusted * TAX); });
    // It costs what the cart did: the cart has no shipping, so neither does the exchange order.
    Object.assign(x.charge, { unitPrice: 0, lineAmount: 0, adjusted: 0 });
    x.paid = totals(x).grand; orders.push(x); carts.delete(cart.id);
    x.pays = paid ? [exchangePay(o, b.pay.use, paid)] : [];
    const rounding = linkExchangeOrder(x, o, r.returnOrderId, back.refundable, owed, paid);
    if (raise > 0) {
      raises.delete(x.id);
      raises.set(x.id, { from: o.id, accountId: b.accountId, agreed: raise, changes, owe: was.owe, held: paid?.amount || 0 });
      while (raises.size > RAISES_MAX) raises.delete(raises.keys().next().value);
    }
    return { submitted: true, returnOrderId: r.returnOrderId, returnOrderLive: { ok: true }, exchangeOrderId: x.id, exchangeOrderNumber: x.number,
      balances: { ...back, required: Math.max(0, owed), excess: Math.max(0, r2(back.refundable - cost)) }, reservation: 'FULL', rounding, paid, raise };
  }
  // The hold, refused in the gate's words (its undo's, with the return order it made cancelled): no card, no amount the preview
  // told, or one Order Management's figure is more than ROUNDING away from. Its card's shape was checked up front.
  function exchangeHold(o, pay, amount, want) {
    const undone = ' The return order made for it was cancelled.';
    if (!pay) throw fail(`The replacements cost ${amount.toFixed(2)} more than what comes back. Take the payment to place the exchange.${undone}`, 422);
    if (want == null) throw fail(`Preview the exchange again with the customer before it’s paid for.${undone}`, 422);
    if (Math.abs(want - amount) > ROUNDING)
      throw fail(`Order Management says the replacements cost ${amount.toFixed(2)} more than what comes back, not the ${want.toFixed(2)} the preview showed. Preview it again with the customer.${undone}`, 422);
    const use = pay.use, c = use.paymentSummaryId != null ? cardsOf(o).find((x) => x.paymentSummaryId === use.paymentSummaryId) : null;
    if (use.paymentSummaryId != null && !c) throw fail('That card isn’t on this order', 400);
    const n = c ? null : String(use.card.number).replace(/[\s-]/g, '');
    if (n === DECLINE_CARD) throw Object.assign(fail(`The card was declined (the sample test card).${undone}`, 422), { declined: true });
    return { amount, on: c ? { label: c.label } : { last4: n.slice(-4) } };
  }
  // The exchange order's own payment summary: the hold, on the order's card or the new one.
  function exchangePay(o, use, paid) {
    const c = use?.paymentSummaryId ? cardsOf(o).find((x) => x.paymentSummaryId === use.paymentSummaryId) : null;
    return { id: next('DOP'), method: c ? c.label : `Visa - ${paid.on.last4}`, type: 'Credit Card', amount: paid.amount, refunded: 0, credited: 0,
      methodId: c ? c.paymentMethodId : next('D03O'), gatewayId: c ? c.gatewayId : GATEWAY, hold: true };
  }
  // The cents an exchange came out over (tax rounding), taken off the exchange order through Adjust.
  function rounding(b, submit) {
    const amount = Number(b.amount);
    if (!(amount > 0) || amount > 0.05) throw fail('Only a rounding difference, up to 0.05, is taken off this way', 400);
    const order = orders.find((o) => o.id === b.exchangeOrderId);
    if (order?.exchange?.rounding !== amount) throw fail('No matching tax rounding difference is pending for this exchange order. It may have been applied already, or the session that placed the exchange no longer has it. Check the exchange order before adjusting it.', 422);
    if (submit && b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400);
    const result = action({ op: submit ? 'adjust.submit' : 'adjust.preview', orderSummaryId: order.id, reason: b.reason, withTax: true, lines: [{ id: b.lineId, value: amount }], confirm: b.confirm });
    if (submit) order.exchange.rounding = 0;
    return result;
  }
  // The raise the customer agreed to, put on the exchange order placed here, once, as the gate puts it (raise in
  // om-actions-returns.js), with its checks and words: a change order of the replacements' prices and tax only, each line at an
  // agreed change's quantity, through change() (which refuses a line that isn't Ordered, as the org does), and only when its
  // preview puts on what was agreed with nothing going down. What's still owed after (`due`) is what the raise adds beyond
  // what was left over, never more than agreed, less what was held when it was placed.
  const RAISE_NOT = ['add', 'newGroups', 'groups', 'adjustments', 'newAdjustments'], ONLY_PRICES = 'A raise changes only the replacements’ prices and tax';
  function agreedRaise(b) {
    const x = raises.get(b.exchangeOrderId);
    if (!x) throw fail('This exchange order’s agreed changes aren’t known here: the page was reloaded, or it was placed elsewhere. Open the exchange order to see it.', 422);
    if (x.raised) throw fail('The agreed changes are already on this exchange order', 422);
    if (x.raising) throw fail('The agreed changes are already going on this exchange order', 422);
    if (RAISE_NOT.some((k) => b[k] != null)) throw fail(ONLY_PRICES, 400);
    const lines = b.lines ?? [], left = x.changes.map((c) => c.quantity);
    if (!Array.isArray(lines) || lines.length > left.length) throw fail(ONLY_PRICES, 400);
    for (const l of lines) {
      const i = left.indexOf(Number(l?.quantity));
      if (i < 0) throw fail(ONLY_PRICES, 400);
      left.splice(i, 1);
    }
    return { x, lines };
  }

  async function demoRaiseAction(request, agreements) {
    const { promotedRaiseLines, raiseBaselines } = await import('./actions/om-actions-returns.js');
    const previous = raiseBaselines(promotedRaiseLines(request.lines), agreements, orderOf(request).lines);
    const lines = request.lines.map((line) => ({ ...line, [storedRaiseLine]: previous.get(line.id) }));
    return action({ ...request, lines });
  }

  async function raise(b, submit) {
    const { x, lines } = agreedRaise(b);
    reasonOk(b);
    const c = { orderSummaryId: b.exchangeOrderId, reason: b.reason, lines, taxes: b.taxes, newTaxes: b.newTaxes };
    // A submit holds the raise until it's on: another submit or preview meanwhile is refused. One refused leaves it to go again.
    if (submit) { if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400); x.raising = true; }
    try {
      const bal = (await demoRaiseAction({ ...c, op: 'change.preview' }, x.changes)).preview, up = r2(-bal.grandTotal) || 0;
      const isAgreed = r2(Math.abs(up - x.agreed)) <= ROUNDING, lowers = ![bal.grandTotal, bal.product, bal.tax, bal.delivery, bal.excess, bal.refundable].every((v) => v <= 0.005);
      if (!submit) return { preview: bal, raise: up, agreed: x.agreed, fits: isAgreed && !lowers };
      if (!isAgreed) throw fail(`Order Management’s preview puts ${up.toFixed(2)} on the exchange order, not the ${x.agreed.toFixed(2)} the customer agreed to, so nothing was changed`, 422);
      if (lowers) throw fail('Order Management’s preview takes something off the exchange order, so nothing was changed', 422);
      const out = await demoRaiseAction({ ...c, op: 'change.submit', confirm: true }, x.changes), raised = r2(-out.balances.grandTotal) || 0;
      const due = r2(Math.max(0, Math.min(x.owe + raised, x.owe + x.agreed) - x.held));
      x.raised = { changeOrderId: out.changeOrderId, amount: raised, due };
      return { submitted: true, changeOrderId: out.changeOrderId, balances: out.balances, raised, due };
    } finally {
      if (submit && !x.raised) x.raising = false;
    }
  }
  // These mirror om-actions-payments.js (shape, card) and om-actions.js (address): a change there is a change here.
  // A payment's card, checked as the gate checks it before anything else: one on file by its payment summary, or a new card,
  // whose digits it answers.
  function payShape(use) {
    if (!use || typeof use !== 'object' || (use.paymentSummaryId == null && use.card == null)) throw fail('Choose the card', 400);
    if (use.paymentSummaryId != null) { anIdOf(use.paymentSummaryId, 'payment summary'); return null; }
    return newCardOf(use);
  }
  function newCardOf(use) {
    const k = use.card || {}, digits = String(k.number || '').replace(/[\s-]/g, ''), now = new Date(), year = now.getFullYear();
    if (!/^\d{12,19}$/.test(digits) || !luhn(digits)) throw fail('Check the card number', 400);
    if (!/^\d{3,4}$/.test(String(k.cvv || ''))) throw fail('Check the security code', 400);
    const month = wholeOf(k.month, 'Expiry month', 1, 12);
    if (wholeOf(k.year, 'Expiry year', year, year + 20) === year && month < now.getMonth() + 1) throw fail('The card has expired', 400);
    if (!String(k.holder ?? '').trim()) throw fail('Name on card is required', 400);
    if (!use.billing || typeof use.billing !== 'object') throw fail('Billing address is required', 400);
    for (const [f, what] of [['street', 'Street'], ['city', 'City'], ['country', 'Country']]) if (!String(use.billing[f] ?? '').trim()) throw fail(`${what} is required`, 400);
    return digits;
  }
  // The raise's payment, as the gate takes it (raisepay in om-actions-returns.js), with its checks and words: a hold for exactly
  // what the raise left owed, once, on a card on the exchange order or on the order it came from (a card on both by either one's
  // payment summary), or a new card, which the sample gateway declines when it's its test card. The hold goes on the exchange
  // order as a payment summary of its own. A declined card leaves it to go again on another.
  //   { exchangeOrderId, amount, use: { paymentSummaryId } | { card, billing }, confirm? }
  async function raisepay(b, submit) {
    const use = b.use, number = payShape(use);
    const x = raises.get(b.exchangeOrderId);
    if (!x?.raised) throw fail('No agreed change on this exchange order is waiting for its payment', 422);
    const due = x.raised.due;
    if (!(due > 0.005)) throw fail('Nothing is owed for the change', 400);
    if (x.raised.paid) throw fail('The change is already paid for', 422);
    if (x.raised.paying) throw fail('The change is already being paid for', 422);
    if (Math.abs(amountOf(b.amount, 'Amount') - due) > 0.005) throw fail(`Take exactly what the change left owed: ${due.toFixed(2)}`, 400);
    if (submit) { if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400); x.raised.paying = true; }
    try {
      const eo = orders.find((o) => o.id === b.exchangeOrderId), from = orders.find((o) => o.id === x.from);
      if (eo?.accountId !== x.accountId || from?.accountId !== x.accountId) throw fail('The exchange order and the order it came from aren’t both this customer’s, so nothing was taken', 422);
      const card = number ? null : [...cardsOf(eo), ...cardsOf(from)].find((k) => k.paymentSummaryId === use.paymentSummaryId);
      if (!number && !card) throw fail('That card isn’t on this order', 400);
      const on = card ? { label: card.label } : { last4: number.slice(-4) };
      if (!submit) return { preview: { amount: due, on } };
      if (number === DECLINE_CARD) throw Object.assign(fail('The card was declined (the sample test card).', 402), { declined: true });
      const paymentSummaryId = next('DOP'), authorizationId = next('D0Xc');
      paysOf(eo).push({ id: paymentSummaryId, method: card ? card.label : `Visa - ${on.last4}`, type: 'Credit Card', amount: due, refunded: 0, credited: 0,
        methodId: card ? card.paymentMethodId : next('D03O'), gatewayId: card ? card.gatewayId : GATEWAY, hold: true });
      x.raised.paid = true;
      return { submitted: true, amount: due, paymentSummaryId, authorizationId, on };
    } finally {
      if (submit) x.raised.paying = false;
    }
  }
  function fosOf(o) { const base = docsOf(o).fo; return [...(base ? [base] : []), ...(o.extraFos || [])]; }
  const foOf = (o, id) => { const f = fosOf(o).find((x) => x.id === id); if (!f) throw fail('Fulfillment order not found', 404); return f; };
  function releaseRows(o, b) {
    const f = foOf(o, b.fulfillmentOrderId);
    const rows = (b.lines || []).map((x) => { const fl = f.lines.find((y) => y.id === x.id), q = Number(x.quantity);
      if (!fl) throw fail(`${x.id} : Not a line of this fulfillment order`);
      if (!Number.isInteger(q) || q < 1 || q > fl.qty) throw fail(`At most ${fl.qty} of ${fl.name} are at the warehouse`);
      return { fl, q }; });
    if (!rows.length) throw fail('Choose at least one line', 400);
    return { f, rows, release: () => { for (const { fl, q } of rows) { if (f.id === docsOf(o).fo?.id) { o.foOff ||= {}; o.foOff[fl.id] = (o.foOff[fl.id] || 0) + q; } else { fl.qty -= q; if (f.lines.every((y) => !y.qty)) f.status = 'Cancelled'; } } } };
  }
  const perLine = (rows) => [...rows.reduce((m, { fl, q }) => m.set(fl.oisId, (m.get(fl.oisId) || 0) + q), new Map())].map(([id, quantity]) => ({ id, quantity }));
  const newFo = (o, loc, lines, extra = {}) => { (o.extraFos ||= []).push({ id: next('DFO'), number: `FO-${o.number}-${o.extraFos.length + 2}`, status: 'Allocated', loc: loc.name, created: new Date().toISOString(),
    lines: lines.map((x) => ({ id: next('DFL'), oisId: x.id, name: lineOf(o, x.id).name, qty: x.quantity, original: x.quantity })), ...extra }); return o.extraFos.at(-1).id; };
  const locAt = (b) => { const l = LOCATIONS.find((x) => x.id === b.locationId); if (!l) throw fail('Location not found', 404); return l; };
  async function foCancel(b, submit) {
    const o = orderOf(b); reasonOk(b); whereOf(o, b, { credit: false }); const { rows, release } = releaseRows(o, b);
    if (!submit) return { preview: null, estimate: true };
    if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400);
    release();
    return { ...await cancel({ orderSummaryId: o.id, reason: b.reason, shippingReduction: b.shippingReduction, lines: perLine(rows), where: b.where, confirm: true }, true), released: true, cancelled: true };
  }
  // Each line goes to its own location, else the request's; each location gets a fulfillment order, as Order Management makes one per group.
  const placeAt = (b, x) => locAt(x.locationId ? x : b);
  function byPlace(pairs) { const m = new Map(); for (const [loc, x] of pairs) { if (!m.has(loc.id)) m.set(loc.id, [loc, []]); m.get(loc.id)[1].push(x); } return [...m.values()]; }
  function foMove(b, submit) {
    const o = orderOf(b), { f, rows, release } = releaseRows(o, b), at = rows.map((r, i) => [placeAt(b, b.lines[i]), r]);
    if (at.some(([l]) => l.id === locOf(f.loc).id)) throw fail('Choose another location: the items are already there');
    if (!submit) return { preview: null, estimate: true };
    if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400);
    release();
    return { submitted: true, released: true, created: true, fulfillmentOrderIds: byPlace(at).map(([loc, rs]) => newFo(o, loc, perLine(rs))) };
  }
  function foCreate(b, submit) {
    const o = orderOf(b), v = csOrder(o.id);
    for (const x of b.lines || []) { const l = v.lines.find((y) => y.id === x.id); if (!l || Number(x.quantity) > l.toFulfill || !(Number(x.quantity) >= 1)) throw fail(`At most ${l?.toFulfill ?? 0} of ${l?.name || 'that item'} can still be fulfilled`); }
    if (!b.lines?.length) throw fail('Choose at least one line', 400);
    const at = b.lines.map((x) => [placeAt(b, x), { id: x.id, quantity: Number(x.quantity) }]);
    if (!submit) return { preview: null, estimate: true };
    if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400);
    return { submitted: true, created: true, fulfillmentOrderIds: byPlace(at).map(([loc, ls]) => newFo(o, loc, ls)) };
  }
  // A reship from each location its lines ship from.
  function reship(b, submit) {
    const o = orderOf(b), v = csOrder(o.id);
    if (!b.address?.name || !b.address?.street || !b.address?.city) throw fail('The ship-to needs a name, street and city');
    for (const x of b.lines || []) { const l = v.lines.find((y) => y.id === x.id); if (!l || Number(x.quantity) > l.toReship || !(Number(x.quantity) >= 1)) throw fail(`At most ${l?.toReship ?? 0} of ${l?.name || 'that item'} can be reshipped`); }
    if (!b.lines?.length) throw fail('Choose at least one line', 400);
    const at = b.lines.map((x) => [placeAt(b, x), { id: x.id, quantity: Number(x.quantity) }]);
    if (!submit) return { preview: null, estimate: true };
    if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400);
    for (const x of b.lines) { const l = lineOf(o, x.id); l.reshipped = (l.reshipped || 0) + Number(x.quantity); }
    const ids = byPlace(at).map(([loc, ls]) => newFo(o, loc, ls, { reship: true }));
    return { submitted: true, fulfillmentOrderId: ids[0], fulfillmentOrderIds: ids };
  }

  function demoPolicyFacts(b) {
    const components = [].concat(b.add || []).filter((a) => Array.isArray(a?.parts) && a.parts.length).flatMap((a) => (BUNDLES[CATALOG.find((c) => c.productId === a.productId)?.code] || [])
      .map(([code]) => ({ parentId: a.productId, childId: product(code)?.productId })));
    return { ...csOrder(b.orderSummaryId), components };
  }
  function swapItems(b) {
    const lines = Array.isArray(b.lines) ? b.lines : [b.line || {}];
    const down = lines.map((line) => {
      const quantity = Number(line.quantity), from = Number(line.from);
      if (quantity > from) throw fail('Swap no more than is on the line', 400);
      return { id: line.id, quantity: from - quantity, unitPrice: line.unitPrice, lineAmount: r2((from - quantity) * line.unitPrice) };
    });
    return change({ orderSummaryId: b.orderSummaryId, reason: b.reason, confirm: b.confirm, where: b.where,
      lines: down, add: [b.add], taxes: b.taxes, newTaxes: b.newTaxes, adjustments: b.adjustments }, b.op === 'swap.submit');
  }

  function buildCart(b) {
    if (!b.lines?.length) throw fail('Choose at least one product', 400);
    if (b.replaceCartId) discardCart({ cartId: b.replaceCartId });
    return { cartId: newCart(b.storeId, b.accountId, b.lines).id, failed: [] };
  }

  function updateCart(b) {
    const cart = carts.get(b.cartId);
    if (!cart) throw fail('Cart not found', 404);
    checkDemoCartLink(b.cartId);
    for (const edit of b.items || []) {
      const item = cart.items.find((row) => row.Id === edit.cartItemId);
      if (!item) continue;
      item.Quantity = Number(edit.quantity);
      for (const part of cart.items.filter((row) => row.ParentCartItemId === item.Id)) {
        part.Quantity = part.Constant ? part.Per : item.Quantity * part.Per;
      }
    }
    for (const add of b.add || []) cart.items.push(...itemsFor(add.productId, add.quantity));
    priceCart(cart);
    return { cartId: cart.id, failed: [], pricingOp: next('D0Ba') };
  }

  function discardCart(b) {
    checkDemoCartLink(b.cartId);
    carts.delete(b.cartId);
    for (const [id, checkout] of checkouts) {
      if (checkout.cartId === b.cartId) checkouts.delete(id);
    }
    return { deleted: true, error: null };
  }

  function startCheckout(b) {
    if (!carts.has(b.cartId)) throw fail('Cart not found', 404);
    checkDemoCartLink(b.cartId);
    const checkout = { id: next('D2z9'), cartId: b.cartId, store: b.storeId };
    checkouts.set(checkout.id, checkout);
    return checkoutView(checkout);
  }

  function updateCheckout(b) {
    const checkout = checkouts.get(b.checkoutId);
    if (!checkout) throw fail('Checkout not found', 404);
    checkDemoCartLink(checkout.cartId);
    if (b.address) {
      if (!b.address.street || !b.address.city || !b.address.country) throw fail('Street, city and country are required', 400);
      checkout.address = b.address;
      const offered = shipAt(checkout.address).methods;
      if (!offered.some((method) => method.id === checkout.methodId)) checkout.methodId = offered[0]?.id ?? null;
    }
    if (b.deliveryMethodId) checkout.methodId = b.deliveryMethodId;
    if (b.contact) checkout.contact = { ...b.contact };
    return checkoutView(checkout);
  }

  function payCheckout(b) {
    const digits = String(b.card?.number || '').replace(/\D/g, '');
    if (digits.length < 12) throw fail('Check the card number', 400);
    const checkout = approvedDemoCheckout(b);
    const last4 = digits.slice(-4);
    checkout.paid = { last4 };
    return { paid: true, last4 };
  }

  function payDemoLink(b) {
    const link = linkOf(b.linkId), checkout = [...checkouts.values()].find((row) => row.cartId === link.cartId);
    if (linkRow(link).status !== 'Active' || !checkout) throw fail('This link can’t be paid any more', 422);
    const quote = checkoutView(checkout).totals;
    if (quote.total !== link.total || quote.currency !== link.currency) throw fail('This link’s amount or currency changed.', 409);
    link.status = 'Paid';
    return placeCheckout(checkout, 'Pay Now (demo)');
  }

  function approvedDemoCheckout(b) {
    if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting', 400);
    const checkout = checkouts.get(b.checkoutId);
    if (!checkout) throw fail('Checkout not found', 404);
    checkDemoCartLink(checkout.cartId);
    const quote = checkoutView(checkout).totals;
    if (b.total !== quote.total || b.currency !== quote.currency) throw fail('The checkout total or currency changed. Preview again.', 409);
    return checkout;
  }

  function checkAction(b) {
    if (!b.orderSummaryId) return;
    const op = String(b.op || '').split('.')[0];
    if (POLICY_ACTIONS[op]) {
      const policy = policyCheck(op, demoPolicyFacts(b), b, { now });
      if (policy?.block) throw fail(`Refused by policy: ${policy.breach}`, 422);
    }
    if (BUNDLE_OPS.has(op)) {
      const split = bundleCheck(op, factsOf(b.orderSummaryId), b);
      if (split) throw fail(`Refused: a bundle goes together (${split})`, 422);
    }
  }
  function action(b) {
    checkAction(b);
    switch (b.op) {
      // Even Exchange as one change order: the line down by what's swapped, the replacement as a new line.
      // The line (or a bundle's lines) down by what's swapped, with its tax and discounts lowered as sent, and the replacement.
      case 'swap.preview': case 'swap.submit': return swapItems(b);
      case 'return.preview': return returnNow(b, false);
      case 'return.submit': return returnNow(b, true);
      case 'rma.preview': return rma(b, false);
      case 'rma.submit': return rma(b, true);
      case 'receive.preview': return receive(b, false);
      case 'receive.submit': return receive(b, true);
      case 'exchange.preview': return exchange(b, false);
      case 'exchange.submit': return exchange(b, true);
      case 'rounding.preview': return rounding(b, false);
      case 'rounding.submit': return rounding(b, true);
      case 'raise.preview': return raise(b, false);
      case 'raise.submit': return raise(b, true);
      case 'raisepay.preview': return raisepay(b, false);
      case 'raisepay.submit': return raisepay(b, true);
      case 'focancel.preview': return foCancel(b, false);
      case 'focancel.submit': return foCancel(b, true);
      case 'fomove.preview': return foMove(b, false);
      case 'fomove.submit': return foMove(b, true);
      case 'focreate.preview': return foCreate(b, false);
      case 'focreate.submit': return foCreate(b, true);
      case 'reship.preview': return reship(b, false);
      case 'reship.submit': return reship(b, true);
      case 'cancel.preview': return cancel(b, false);
      case 'cancel.submit': return cancel(b, true);
      case 'adjust.preview': return adjust(b, false);
      case 'adjust.submit': return adjust(b, true);
      case 'change.preview': return change(b, false);
      case 'change.submit': return change(b, true);
      // A copy of the order keeps its ship-to, so the store taxes it (cartView); a cart built from the lines has none until checkout.
      case 'reprice.start': { const o = orderOf(b); const c = newCart(pad('D0ZE', 1), o.accountId, o.lines.filter((l) => l.qty).map((l) => ({ productId: l.productId, quantity: l.qty })), { taxed: true }); return { cartId: c.id, unadded: null, failedCount: 0, pricingOp: next('D0Ba') }; }
      case 'cart.build': return buildCart(b);
      case 'cart.update': return updateCart(b);
      case 'cart.price': checkDemoCartLink(b.cartId); return { pricingOp: next('D0Ba') };
      // A cart's checkout goes with it.
      case 'cart.discard': return discardCart(b);
      case 'checkout.start': return startCheckout(b);
      case 'checkout.get': return checkoutView(checkouts.get(b.checkoutId));
      // An address offers its own methods (shipAt): the one picked stays where it's still offered, else the first.
      case 'checkout.update': return updateCheckout(b);
      case 'checkout.pay': return payCheckout(b);
      // The stand-in page's button: the customer pays, so the cart's checkout is placed as theirs.
      case 'paylink.demopay': return payDemoLink(b);
      case 'checkout.place': return placeCheckout(approvedDemoCheckout(b), 'Agent (on behalf)');
      default: throw fail('Unknown action', 400);
    }
  }


  // A checkout placed as an order, for an agent paying by card or for a customer paying their Pay Now link.
  function placeCheckout(co, channel) {
    const cart = carts.get(co.cartId), c = custOf(cart.accountId), ref = 'DEMO-' + String(++refSeq + 1000);
    const m = methods.find((x) => x.id === co.methodId) || methods[0];
    // A bundle's parts come with it (makeOrder adds them in the cart's order).
    const o = makeOrder(c, { d: 0, status: 'Created', lines: cart.items.filter((it) => !it.ParentCartItemId).map((it) => [CATALOG.find((p) => p.productId === it.Product2Id).code, it.Quantity, 0]), method: m.name, channel, num: 35900 + refSeq, store: cart.store });
    o.lines.forEach((l, k) => { const it = cart.items[k]; Object.assign(l, { status: 'ORDERED', unitPrice: it.UnitAdjustedPrice, listPrice: it.ListPrice, lineAmount: it.TotalPriceAfterAllAdjustments, adjusted: it.TotalPriceAfterAllAdjustments }); });
    if (co.address) Object.assign(o.group, { name: co.address.name || c.name, street: co.address.street, city: co.address.city, state: co.address.state, postalCode: co.address.postalCode, country: co.address.country });
    o.paid = totals(o).grand; o.status = 'Approved'; orders.push(o); placed.set(ref, o); carts.delete(cart.id);
    return { placed: true, orderReferenceNumber: ref };
  }
  // ---------- Pay Now links ----------
  // Two stores offer them (the B2B store has no payment gateway). A link is paid on a stand-in page (#/paynow-demo/<id>) whose
  // button places the cart's checkout as the customer would (paylink.demopay, here only), and one customer has three past ones.
  const links = new Map(), LINK_STORES = new Set([pad('D0ZE', 1), pad('D0ZE', 3)]);
  const addLink = (accountId, cartId, status, expires) => { const id = next('D0pl'); links.set(id, { id, number: `PL-${String(links.size + 1).padStart(7, '0')}`, status, expires, cartId, accountId, created: new Date().toISOString() }); return id; };
  const linkRow = (l, url = false) => ({ id: l.id, number: l.number, status: l.status === 'Active' && Date.parse(l.expires) < Date.now() ? 'Expired' : l.status, expires: l.expires, created: l.created,
    cartId: l.cartId, accountId: l.accountId, ...(url && { url: `#/paynow-demo/${l.id}` }) });
  [['Paid', -6], ['Expired', -3], ['Disabled', 2]].forEach(([status, d]) => addLink(customers[1].id, next('D0a6'), status, new Date(Date.now() + d * day).toISOString()));
  const linkOf = (id) => { const l = links.get(id); if (!l) throw fail('That link isn’t there', 404); return l; };
  const cartHasLink = (cart) => [...links.values()].some((link) => link.cartId === cart && linkRow(link).status === 'Active');
  function checkDemoCartLink(cart) {
    if (cartHasLink(cart)) throw fail('This cart already has an active link. Disable it first.', 409);
  }
  const linkFacts = (store, account, cart) => { const c = carts.get(cart);
    return { storeOffers: LINK_STORES.has(store) && c?.store === store, cartAccountId: c?.accountId ?? null, total: c ? cartView(cart).cart.GrandTotalAmount : 0, currency: 'USD', business: false,
      active: cartHasLink(cart), paymentMethodSetId: null }; };

  // ---------- the records around an order ----------
  // Fulfillment, shipments, payments and documents, built from the order's current state. Ids come from the order's place in the
  // list, so a link keeps working after an action moves the amounts; numbers follow the order's, as the timeline above names them.
  function docsOf(o) {
    const k = orders.indexOf(o) + 1, n = o.number.slice(-4), t = totals(o), T = (hrs) => new Date(now - o.d * day - 3 * 36e5 + hrs * 36e5).toISOString();
    const done = o.status === 'Fulfilled', prod = o.lines.filter((l) => l.qty), shipped = o.lines.filter((l) => l.fulfilled);
    // Lines released from it (cancelled at the warehouse, or moved elsewhere) leave it; with nothing left it's cancelled.
    // Numbered by the line's place on the order, so a line keeps its Id when another one is cancelled.
    const foLines = o.lines.map((l, i) => { const id = pad('DFL', k * 10 + i); return { id, oisId: l.id, name: l.name, qty: Math.max(0, Math.min(l.qty, l.ordered - (o.foOff?.[id] || 0))), original: l.ordered, amount: l.adjusted }; })
      .filter((x, i) => o.lines[i].qty || o.foOff?.[x.id]);
    const fo = !['Approved', 'Created', 'Canceled'].includes(o.status) && { id: pad('DFO', k), number: 'FO-' + o.number, status: done ? 'Fulfilled' : foLines.every((x) => !x.qty) ? 'Cancelled' : o.foStatus || 'Allocated',
      loc: ['Dallas DC', 'Reno DC', 'Columbus DC'][(k - 1) % 3], created: T(0.6), activated: T(0.7), closed: done ? T(30) : o.foClosedAt || null, total: t.product, lines: foLines };
    const box = (ls, from = 0) => ls.map((l, i) => ({ id: pad('DSI', k * 10 + from + i), oisId: l.id, name: l.name, qty: l.fulfilled }));
    // The order's own shipments once it's fulfilled, then any Mark fulfilled recorded (o.shipped).
    const ships = [...(!done ? [] : o.split ? [{ id: pad('DSH', k), number: 'SH-' + o.number, status: 'Delivered', provider: 'UPS', tracking: '1Z84R20' + o.number, url: `https://www.ups.com/track?tracknum=1Z84R20${o.number}`, created: T(31), expected: T(60), delivered: T(80), items: box(shipped.slice(0, -1)) },
      { id: pad('DSH', k + 500), number: 'SH-' + o.number + '-2', status: 'In Transit', provider: 'FedEx', tracking: '7946' + o.number, url: null, created: T(40), expected: T(96), delivered: null, items: box(shipped.slice(-1), shipped.length - 1) }]
      : [{ id: pad('DSH', k), number: 'SH-' + o.number, status: 'Delivered', provider: 'UPS', tracking: '1Z84R20' + o.number, url: `https://www.ups.com/track?tracknum=1Z84R20${o.number}`, created: T(31), expected: T(60), delivered: T(80), items: box(shipped) }]),
      ...(o.shipped || [])];
    const returns = (o.returns || []).map((r, j) => {
      const id = pad('DRO', k * 10 + j), lines = r.lines.map((x, i) => ({ id: pad('DRL', k * 100 + j * 10 + i), ...x, amount: r2(x.qty * (o.lines.find((l) => l.id === x.oisId)?.unitPrice || 0)) }));
      // A return that has come back has a shipment too.
      if (/^(Received|Closed)$/.test(r.status)) ships.push({ id: pad('DRS', k * 10 + j), number: 'RS-' + n, status: 'Delivered', provider: 'FedEx', tracking: '7743' + o.number, url: null, created: r.created, expected: r.created, delivered: r.created, returnId: id,
        items: lines.map((l, i) => ({ id: pad('DRI', k * 100 + j * 10 + i), oisId: l.oisId, name: l.name, qty: l.qty })) });
      return { id, number: 'RO-' + n + (j ? '-' + (j + 1) : ''), status: r.status, created: r.created, caseId: r.caseId || null, reason: r.lines[0]?.reason, description: r.description || null, lines, total: r2(lines.reduce((s2, l) => s2 + l.amount, 0)) };
    });
    // Each payment method with its records: the authorization, the capture once it's shipped, and what's been refunded to it.
    const pays = paysOf(o).map((p, i) => {
      const j = k + 500 * i, sfx = i ? '-' + (i + 1) : '';
      const ops = { id: p.id, method: p.method, type: p.type, authorized: p.amount, captured: o.captured ? p.amount : 0, refunded: p.refunded, credited: p.credited, created: T(0.02) };
      return { ops, auth: { id: pad('DPA', j), number: 'PA-' + n + sfx, status: 'Processed', amount: p.amount, captured: ops.captured, date: T(0.02), ref: 'AUTH-' + o.number + sfx },
        payment: o.captured ? { id: pad('DPY', j), number: 'PY-' + n + sfx, status: 'Processed', amount: p.amount, refunded: p.refunded, date: T(31.2), ref: 'CAP-' + o.number + sfx } : null,
        refund: p.refunded ? { id: pad('DRF', j), number: 'RF-' + n + sfx, status: 'Processed', amount: p.refunded, date: o.refundAt || T(100) } : null };
    });
    const { ops, auth, payment, refund } = pays[0] || {}; // an even exchange's order has no payment of its own
    const invoice = done ? { id: pad('DIN', k), number: 'INV-' + n, status: 'Posted', date: T(31.1).slice(0, 10), due: T(31.1 + 720).slice(0, 10), total: o.paid, lines: prod.map((l, i) => ({ id: pad('DIL', k * 10 + i), name: l.name, qty: l.ordered, amount: l.lineAmount })) } : null;
    // A memo's balance is what's left to refund or put on as credit, until its refund goes out.
    const creditedOn = (m) => (o.credits || []).filter((c) => c.memo === m).reduce((s2, c) => s2 + c.amount, 0);
    const memos = (o.memos || []).map((m, j) => ({ id: pad('DCM', k * 10 + j), number: 'CM-' + n + (j ? '-' + (j + 1) : ''), status: 'Posted', date: m.at.slice(0, 10), total: m.amount, reason: m.reason,
      balance: m.pending ? Math.max(0, r2(m.amount - creditedOn(m) - (m.refunded || 0))) : 0, src: m, lines: [{ id: pad('DCL', k * 10 + j), name: 'Price adjustment', amount: m.amount }] }));
    // Store credit (PaymentCredit): money from a credit memo kept on the customer's account, against one payment method.
    const credits = (o.credits || []).map((c, j) => ({ id: pad('DPC', k * 100 + j), number: 'PC-' + n + (j ? '-' + (j + 1) : ''), type: c.type, amount: c.amount, date: c.at.slice(0, 10),
      memo: memos.find((m) => m.src === c.memo), ops: pays.find((x) => x.ops.id === c.payId).ops }));
    return { k, t, T, fo, ships, returns, pays, ops, auth, payment, refund, invoice, memos, credits };
  }

  // A record page, in om-core's csRecord() shape. The sample org has every object, so every list is there, empty or not.
  const iso = () => new Date(now).toISOString();
  const rowOf = (title, { sub = [], status = null, amount = null, qty = null, at: when = null, open = null, ...more } = {}) => ({ title, sub: sub.filter(Boolean).map(String), status, amount, qty, at: when, cur: null, open, ...more });
  const op = (obj, id) => ({ obj, id });
  const R = {
    order: (o) => rowOf(o.number, { sub: [o.channel], status: o.status, amount: totals(o).grand, at: at(o.d, 3), open: op('OrderSummary', o.id) }),
    fo: (f, o) => rowOf(f.number, { sub: [f.loc, o.group.method], status: f.status, amount: f.total, at: f.created, open: op('FulfillmentOrder', f.id) }),
    ship: (s) => rowOf(s.number, { sub: [s.provider, s.tracking], status: s.status, at: s.created, open: op('Shipment', s.id) }),
    ret: (r) => rowOf(r.number, { status: r.status, amount: r.total, at: r.created, open: op('ReturnOrder', r.id) }),
    ops: (p) => rowOf(p.method, { sub: [p.type], amount: p.authorized, at: p.created, open: op('OrderPaymentSummary', p.id), id: p.id }),
    auth: (a, parent = null) => rowOf(a.number, { status: a.status, amount: a.amount, at: a.date, open: op('PaymentAuthorization', a.id), parent }),
    pay: (y, parent = null) => rowOf(y.number, { sub: ['Sale'], status: y.status, amount: y.amount, at: y.date, open: op('Payment', y.id), parent }),
    refund: (f, parent = null) => rowOf(f.number, { sub: ['Referenced'], status: f.status, amount: f.amount, at: f.date, open: op('Refund', f.id), parent }),
    inv: (v) => rowOf(v.number, { status: v.status, amount: v.total, at: v.date, open: op('Invoice', v.id) }),
    credit: (c) => rowOf(c.number, { sub: [c.type], amount: c.amount, at: c.date, open: op('PaymentCredit', c.id) }),
    memo: (m) => rowOf(m.number, { status: m.status, amount: m.total, at: m.date, open: op('CreditMemo', m.id) }),
    kase: (c) => rowOf(c.Subject, { sub: [c.CaseNumber, c.Type, c.Priority && `${c.Priority} priority`], status: c.Status, at: c.CreatedDate, open: op('Case', c.Id) }),
    exc: (g, r) => rowOf(g.category, { sub: [r.number, r.severity], status: r.status, at: r.at, open: op('ProcessException', r.id) }),
    line: (l) => rowOf(l.name, { qty: l.qty, amount: l.amount, open: l.oisId ? op('OrderItemSummary', l.oisId) : null }),
  };
  const lst = (key, label, obj, rows, more = false) => ({ key, label, obj, rows, more });
  const ref = (label, obj, id, value, status = null) => ({ label, kind: 'ref', value, obj, id, status });
  const fld = (label, value, kind = 'text') => (value == null || value === '' || value === false ? null : { label, value, kind });
  const excOn = (o, pred) => peGroups(o).flatMap((g) => g.rows.filter(pred).map((r) => R.exc(g, r)));
  const upTo = (obj, id, title) => ({ obj, id, title, label: CS_RECORDS[obj].label });

  function record(obj, id) {
    if (!Object.hasOwn(CS_RECORDS, obj) || !ID_RE.test(id)) throw fail('Bad record', 400);
    const label = CS_RECORDS[obj].label, gone = () => { throw fail(`${label} not found`, 404); };
    // Everything but an Account lives under an order: find the one that holds this Id.
    const find = (pick2) => { for (const o of orders) { const d = docsOf(o), hit = pick2(o, d); if (hit) return { o, d, hit }; } return gone(); };
    const page = (o, p, related) => ({ obj, label, id, currency: 'USD', recordUrl: null, at: iso(), accountId: o.accountId, order: { id: o.id, number: o.number, status: o.status }, up: null, status: null, ...p, fields: p.fields.filter(Boolean), related });
    const orderRef = (o) => ref('Order', 'OrderSummary', o.id, o.number, o.status);
    if (obj === 'Account') {
      const c = custOf(id) || gone(), os = ordersOf(id), docs = os.map(docsOf), cases = casesOf(id).cases;
      return { obj, label, id, title: c.name, status: null, currency: 'USD', accountId: c.id, order: null, up: null, recordUrl: null, at: iso(),
        fields: [fld('Customer since', at(c.since + 30), 'date'), fld('Account type', c.business ? 'Business' : 'Person'), fld('Account owner', 'Dana Agent')].filter(Boolean),
        related: [lst('orders', 'Orders', 'OrderSummary', os.slice(0, 10).map(R.order), os.length > 10), lst('cases', 'Cases', 'Case', cases.slice(0, 10).map(R.kase), cases.length > 10),
          lst('returns', 'Returns', 'ReturnOrder', docs.flatMap((d) => d.returns).map(R.ret)),
          lst('fulfillment', 'Fulfillment orders', 'FulfillmentOrder', os.flatMap((o, i) => (docs[i].fo ? [R.fo(docs[i].fo, o)] : []))),
          lst('shipments', 'Shipments', 'Shipment', docs.flatMap((d) => d.ships).map(R.ship)),
          lst('payments', 'Payments', 'Payment', docs.flatMap((d) => d.pays.filter((x) => x.payment).map((x) => R.pay(x.payment)))), lst('refunds', 'Refunds', 'Refund', docs.flatMap((d) => d.pays.filter((x) => x.refund).map((x) => R.refund(x.refund)))),
          lst('invoices', 'Invoices', 'Invoice', docs.flatMap((d) => (d.invoice ? [R.inv(d.invoice)] : []))), lst('creditMemos', 'Credit memos', 'CreditMemo', docs.flatMap((d) => d.memos.map(R.memo)))] };
    }
    switch (obj) {
      case 'OrderSummary': {
        const { o, d } = find((x) => x.id === id && x);
        return page(o, { title: o.number, status: o.status, fields: [fld('Placed', at(o.d, 3), 'time'), fld('Channel', o.channel), fld('Products', d.t.product, 'money'), fld('Delivery', d.t.delivery, 'money'), fld('Tax', d.t.tax, 'money'), fld('Total', d.t.grand, 'money')] },
          [lst('fulfillment', 'Fulfillment orders', 'FulfillmentOrder', d.fo ? [R.fo(d.fo, o)] : []), lst('shipments', 'Shipments', 'Shipment', d.ships.map(R.ship)), lst('returns', 'Returns', 'ReturnOrder', d.returns.map(R.ret)),
            lst('paymentSummaries', 'Payment summaries', 'OrderPaymentSummary', d.pays.map((x) => R.ops(x.ops))), lst('authorizations', 'Payment authorizations', 'PaymentAuthorization', d.pays.map((x) => R.auth(x.auth, x.ops.id))),
            lst('payments', 'Payments', 'Payment', d.pays.filter((x) => x.payment).map((x) => R.pay(x.payment, x.ops.id))), lst('refunds', 'Refunds', 'Refund', d.pays.filter((x) => x.refund).map((x) => R.refund(x.refund, x.ops.id))),
            lst('invoices', 'Invoices', 'Invoice', d.invoice ? [R.inv(d.invoice)] : []), lst('creditMemos', 'Credit memos', 'CreditMemo', d.memos.map(R.memo)),
            lst('paymentCredits', 'Payment credits', 'PaymentCredit', d.credits.map(R.credit))]);
      }
      case 'FulfillmentOrder': {
        const { o, d, hit: f } = find((x) => fosOf(x).find((y) => y.id === id));
        return page(o, { title: f.number, status: f.status, edit: { values: { Status: f.status, StatusCategory: foCategory(f.status), Type: locOf(f.loc).foType }, statuses: STATUSES.FulfillmentOrder }, fields: [orderRef(o), fld('Type', locOf(f.loc).foType), fld('Fulfilled from', f.loc), fld('Delivery method', o.group.method), fld('Ship to', [o.group.city, o.group.state].join(', ')), fld('Items', f.lines.length, 'num'),
          fld('Products', d.t.product, 'money'), fld('Delivery', d.t.delivery, 'money'), fld('Tax', d.t.tax, 'money'), fld('Total', d.t.grand, 'money'), d.invoice && ref('Invoice', 'Invoice', d.invoice.id, d.invoice.number, d.invoice.status),
          fld('Created', f.created, 'time'), fld('Activated', f.activated, 'time'), fld('Closed', f.closed, 'time')] },
          [lst('lines', 'Items', 'FulfillmentOrderLineItem', f.lines.map(R.line)), lst('shipments', 'Shipments', 'Shipment', d.ships.filter((x) => !x.returnId).map(R.ship)), lst('exceptions', 'Exceptions', 'ProcessException', excOn(o, (r) => r.attachedTo?.id === f.id))]);
      }
      case 'Shipment': {
        const { o, d, hit: s } = find((x, dd) => dd.ships.find((y) => y.id === id)), r = s.returnId && d.returns.find((x) => x.id === s.returnId), f = !r && (s.foId ? fosOf(o).find((x) => x.id === s.foId) : d.fo);
        return page(o, { title: s.number, status: s.status, up: f ? upTo('FulfillmentOrder', f.id, f.number) : null, fields: [orderRef(o), f && ref('Fulfillment order', 'FulfillmentOrder', f.id, f.number, f.status), r && ref('Return', 'ReturnOrder', r.id, r.number, r.status),
          fld('Carrier', s.provider), fld('Tracking number', s.tracking), fld('Tracking link', s.url, 'url'), fld('Ship to', r ? 'Dallas DC' : [o.group.city, o.group.state].join(', ')), fld('Items', s.items.reduce((a, b) => a + b.qty, 0), 'num'),
          fld('Expected delivery', s.expected?.slice(0, 10), 'date'), fld('Delivered', s.delivered?.slice(0, 10), 'date'), fld('Created', s.created, 'time')] },
          [lst('items', 'Items', 'ShipmentItem', s.items.map(R.line))]);
      }
      case 'ReturnOrder': {
        const { o, d, hit: r } = find((x, dd) => dd.returns.find((y) => y.id === id)), kase = r.caseId && Object.values(CONV).flat().find((c) => c.id === r.caseId);
        const ro = o.returns[d.returns.indexOf(r)];
        return page(o, { title: r.number, status: r.status, edit: { values: { Status: r.status, Description: r.description }, statuses: STATUSES.ReturnOrder,
            lines: r.lines.map((l, i) => ({ id: l.id, name: l.name, expected: l.qty, received: ro.lines[i].received || 0, orderItemSummaryId: l.oisId })),
            // Its lines' bundles, as recEdit in om-core-records.js reads them.
            ...(bundlesOf(o.lines, o.rels || []).length && (() => { const bundles = csOrder(o.id).bundles, ls = r.lines.map((l, i) => ({ id: l.id, orderItemSummaryId: l.oisId, qty: l.qty - (ro.lines[i].received || 0) }));
              return { bundles, units: groupFoLines(ls, bundles).units }; })()) },
          fields: [orderRef(o), kase && ref('Case', 'Case', kase.id, kase.ref, kase.status), fld('Notes', r.description), fld('Products', r.total, 'money'), fld('Total', r.total, 'money'), fld('Created', r.created, 'time')] },
          [lst('lines', 'Items', 'ReturnOrderLineItem', r.lines.map((l) => rowOf(l.name, { sub: [l.reason], qty: l.qty, amount: l.amount, open: op('OrderItemSummary', l.oisId) }))),
            lst('shipments', 'Return shipments', 'Shipment', d.ships.filter((x) => x.returnId === r.id).map(R.ship)), lst('exceptions', 'Exceptions', 'ProcessException', [])]);
      }
      case 'OrderPaymentSummary': {
        const { o, hit: x } = find((x, dd) => dd.pays.find((y) => y.ops.id === id)), p = x.ops;
        return page(o, { title: p.method, fields: [orderRef(o), fld('Method', p.method), fld('Type', p.type), fld('Authorized', p.authorized, 'money'), fld('Captured', p.captured, 'money'), fld('Refunded', p.refunded, 'money'),
          fld('Balance', r2(p.authorized - p.captured), 'money'), fld('Available to refund', Math.max(0, r2(p.captured - p.refunded - p.credited)), 'money'), fld('Created', p.created, 'time')] },
          [lst('authorizations', 'Payment authorizations', 'PaymentAuthorization', [R.auth(x.auth)]), lst('payments', 'Payments', 'Payment', x.payment ? [R.pay(x.payment)] : []),
            lst('refunds', 'Refunds', 'Refund', x.refund ? [R.refund(x.refund)] : []), lst('exceptions', 'Exceptions', 'ProcessException', [])]);
      }
      case 'PaymentAuthorization': {
        const { o, hit: x } = find((x, dd) => dd.pays.find((y) => y.auth.id === id)), a = x.auth, s0 = x.ops;
        return page(o, { title: a.number, status: a.status, up: upTo('OrderPaymentSummary', s0.id, s0.method), fields: [ref('Payment summary', 'OrderPaymentSummary', s0.id, s0.method), fld('Amount', a.amount, 'money'), fld('Captured', a.captured, 'money'),
          fld('Balance', r2(a.amount - a.captured), 'money'), fld('Authorized', a.date, 'time'), fld('Processing mode', 'External'), fld('Gateway reference', a.ref), fld('Gateway result', 'Approved'), fld('Created', a.date, 'time')] },
          [lst('payments', 'Payments', 'Payment', x.payment ? [R.pay(x.payment)] : []), lst('exceptions', 'Exceptions', 'ProcessException', [])]);
      }
      case 'Payment': {
        const { o, d, hit: x } = find((x, dd) => dd.pays.find((y) => y.payment?.id === id)), y = x.payment, a = x.auth, s0 = x.ops;
        return page(o, { title: y.number, status: y.status, up: upTo('PaymentAuthorization', a.id, a.number), fields: [ref('Payment authorization', 'PaymentAuthorization', a.id, a.number, a.status), ref('Payment summary', 'OrderPaymentSummary', s0.id, s0.method),
          fld('Type', 'Sale'), fld('Amount', y.amount, 'money'), fld('Refunded', y.refunded, 'money'), fld('Balance', 0, 'money'), fld('Paid', y.date, 'time'), fld('Processing mode', 'External'), fld('Gateway reference', y.ref), fld('Gateway result', 'Approved'), fld('Created', y.date, 'time')] },
          [lst('invoices', 'Invoices paid', 'PaymentLineInvoice', d.invoice ? [rowOf(d.invoice.number, { sub: ['Applied'], amount: y.amount, at: y.date, open: op('Invoice', d.invoice.id) })] : []),
            lst('refunds', 'Refunds', 'RefundLinePayment', x.refund ? [rowOf(x.refund.number, { amount: x.refund.amount, at: x.refund.date, open: op('Refund', x.refund.id) })] : []), lst('exceptions', 'Exceptions', 'ProcessException', [])]);
      }
      case 'Refund': {
        const { o, hit: x } = find((x, dd) => dd.pays.find((y) => y.refund?.id === id)), f = x.refund, s0 = x.ops;
        return page(o, { title: f.number, status: f.status, up: upTo('OrderPaymentSummary', s0.id, s0.method), fields: [ref('Payment summary', 'OrderPaymentSummary', s0.id, s0.method), fld('Type', 'Referenced'), fld('Amount', f.amount, 'money'), fld('Balance', 0, 'money'),
          fld('Refunded', f.date, 'time'), fld('Processing mode', 'External'), fld('Gateway result', 'Approved'), fld('Created', f.date, 'time')] },
          [lst('payments', 'Payments refunded', 'RefundLinePayment', x.payment ? [rowOf(x.payment.number, { amount: f.amount, at: f.date, open: op('Payment', x.payment.id) })] : []), lst('exceptions', 'Exceptions', 'ProcessException', [])]);
      }
      case 'Invoice': {
        const { o, d } = find((x, dd) => dd.invoice?.id === id && dd.invoice), v = d.invoice;
        return page(o, { title: v.number, status: v.status, edit: { values: { Balance: d.payment ? 0 : v.total, ReferenceEntityId: o.id }, statuses: [] }, fields: [ref('Billed for', 'OrderSummary', o.id, o.number, o.status), fld('Invoice date', v.date, 'date'), fld('Due', v.due, 'date'), fld('Total', v.total, 'money'), fld('Tax', r2(v.total - v.total / (1 + TAX)), 'money'),
          fld('Payments applied', d.payment ? v.total : 0, 'money'), fld('Balance', d.payment ? 0 : v.total, 'money'), fld('Created', d.T(31.1), 'time')] },
          [lst('lines', 'Lines', 'InvoiceLine', v.lines.map((l) => rowOf(l.name, { qty: l.qty, amount: l.amount }))),
            lst('payments', 'Payments', 'PaymentLineInvoice', d.pays.filter((x) => x.payment).map((x) => rowOf(x.payment.number, { sub: ['Applied'], amount: x.payment.amount, at: x.payment.date, open: op('Payment', x.payment.id) }))),
            lst('creditMemos', 'Credit memos', 'CreditMemo', d.memos.map(R.memo)), lst('exceptions', 'Exceptions', 'ProcessException', [])]);
      }
      case 'CreditMemo': {
        const { o, hit: m } = find((x, dd) => dd.memos.find((y) => y.id === id));
        return page(o, { title: m.number, status: m.status, edit: { values: { Balance: m.balance, ReferenceEntityId: o.id }, statuses: [] },
          fields: [ref('Credit for', 'OrderSummary', o.id, o.number, o.status), fld('Credit date', m.date, 'date'), fld('Category', 'Price adjustment'), fld('Reason', m.reason), fld('Total', m.total, 'money'), fld('Applied', r2(m.total - m.balance), 'money'), fld('Balance', m.balance, 'money')] },
          [lst('lines', 'Lines', 'CreditMemoLine', m.lines.map((l) => rowOf(l.name, { amount: l.amount }))), lst('exceptions', 'Exceptions', 'ProcessException', [])]);
      }
      case 'PaymentCredit': {
        const { o, hit: c } = find((x, dd) => dd.credits.find((y) => y.id === id));
        return page(o, { title: c.number, up: upTo('OrderPaymentSummary', c.ops.id, c.ops.method), fields: [ref('Payment summary', 'OrderPaymentSummary', c.ops.id, c.ops.method), ref('Credit memo', 'CreditMemo', c.memo.id, c.memo.number, c.memo.status),
          fld('Credit type', c.type), fld('Amount', c.amount, 'money'), fld('Balance', c.amount, 'money'), fld('Applied', 0, 'money'), fld('Effective', c.date, 'date'), fld('Created', c.date, 'time')] }, []);
      }
      case 'OrderItemSummary': {
        const { o, d, hit: l } = find((x) => x.lines.find((y) => y.id === id)), fl = d.fo?.lines?.find((x) => x.oisId === l.id);
        const sis = d.ships.filter((s) => !s.returnId).flatMap((s) => s.items.filter((x) => x.oisId === l.id).map((x) => ({ s, x }))), rls = d.returns.flatMap((r) => r.lines.filter((x) => x.oisId === l.id).map((x) => ({ r, x })));
        return page(o, { title: l.name, status: l.status, fields: [orderRef(o), fld('SKU', l.sku), fld('Product code', l.code), fld('Ordered', l.ordered, 'num'), fld('Fulfilled', l.fulfilled, 'num'), fld('Cancelled', l.canceled, 'num'), fld('Returned', rls.reduce((a, b) => a + b.x.qty, 0), 'num'),
          fld('Unit price', l.unitPrice, 'money'), fld('List price', l.listPrice, 'money'), fld('Total', l.adjusted, 'money')] },
          [lst('fulfillment', 'Fulfillment', 'FulfillmentOrderLineItem', fl ? [rowOf(d.fo.number, { sub: [d.fo.status], qty: fl.qty, open: op('FulfillmentOrder', d.fo.id) })] : []),
            lst('shipments', 'Shipments', 'ShipmentItem', sis.map(({ s, x }) => rowOf(s.number, { sub: [s.status], qty: x.qty, open: op('Shipment', s.id) }))),
            lst('returns', 'Returns', 'ReturnOrderLineItem', rls.map(({ r, x }) => rowOf(r.number, { sub: [x.reason], qty: x.qty, amount: x.amount, open: op('ReturnOrder', r.id) }))),
            lst('changes', 'Changes', 'OrderItemSummaryChange', o.changes.filter((c) => c.OrderItemSummaryId === l.id).map((c) => rowOf('C-' + c.Id.slice(-6), { sub: [c.ChangeType, c.Reason], at: c.CreatedDate, open: op('OrderItemSummaryChange', c.Id) }))),
            lst('exceptions', 'Exceptions', 'ProcessException', [])]);
      }
      case 'OrderItemSummaryChange': {
        const { o, hit: c } = find((x) => x.changes.find((y) => y.Id === id)), l = o.lines.find((x) => x.id === c.OrderItemSummaryId);
        return page(o, { title: 'C-' + c.Id.slice(-6), up: l ? upTo('OrderItemSummary', l.id, l.name) : null, fields: [orderRef(o), l && ref('Order item', 'OrderItemSummary', l.id, l.name), fld('Change type', c.ChangeType), fld('Reason', c.Reason),
          fld('Before fulfillment', /cancel/i.test(c.ChangeType), 'yes'), fld('Made', c.CreatedDate, 'time')] }, []);
      }
      case 'Case': {
        const hit = customers.flatMap((c) => casesOf(c.id).cases.map((k) => ({ c, k }))).find((x) => x.k.Id === id) || gone(), k = hit.k;
        const o = k.order && orders.find((x) => x.id === k.order.id), rs = o ? docsOf(o).returns.filter((r) => r.caseId === k.Id) : [];
        return { obj, label, id, title: k.CaseNumber, status: k.Status, currency: 'USD', accountId: hit.c.id, order: o ? { id: o.id, number: o.number, status: o.status } : null, up: null, recordUrl: null, at: iso(),
          fields: [fld('Subject', k.Subject), o && orderRef(o), fld('Type', k.Type), fld('Priority', k.Priority), fld('Origin', k.Origin), fld('Owner', k.Owner?.Name), fld('Opened', k.CreatedDate, 'time'), fld('Closed', k.ClosedDate, 'time')].filter(Boolean),
          related: [lst('exceptions', 'Exceptions', 'ProcessException', o ? excOn(o, (r) => r.case?.id === k.Id).slice(0, 25) : []), lst('returns', 'Returns', 'ReturnOrder', rs.map(R.ret))] };
      }
      case 'ProcessException': {
        const { o, hit } = find((x) => peGroups(x).map((g) => ({ g, r: g.rows.find((y) => y.id === id) })).find((y) => y.r)), { g, r } = hit, to = r.attachedTo;
        return page(o, { title: r.number, status: r.status, up: to && CS_RECORDS[to.type] ? upTo(to.type, to.id, to.name) : null,
          edit: { values: { Status: r.status, Description: r.description, CaseId: r.case?.id ?? null }, statuses: STATUSES.ProcessException, priorities: CASE_PRIORITIES },
          fields: [orderRef(o), r.case && ref('Case', 'Case', r.case.id, r.case.number), to && ref('Attached to', to.type, to.id, to.name), fld('Category', g.category), fld('Severity', r.severity), fld('Priority', r.priority), fld('Message', r.message),
            fld('Details', r.description), fld('Owner', r.owner), fld('Raised', r.at, 'time'), fld('Last updated', r.updated, 'time')] }, []);
      }
      default: return gone();
    }
  }

  // ---------- the record pages' writes ----------
  // A call the gate permitted (recordGate), saved to the sample org as the org would: the shapes are recordWrite's in om-actions.js.
  const OPEN_PE = /^(New|Triaged|Paused)$/;
  function peOf(id) {
    for (const o of orders) for (const g of peGroups(o)) { const r = g.rows.find((x) => x.id === id); if (r) return { o, g, r }; }
    throw fail('Exception not found', 404);
  }
  function setException(id, b) {
    const { g, r } = peOf(id), stamp = new Date().toISOString();
    if (b.Status) { r.status = b.Status; g.open = g.rows.some((x) => OPEN_PE.test(x.status)); if (g.rows.every((x) => x.status === r.status)) g.status = r.status; }
    if (b.Description !== undefined) r.description = b.Description;
    if (b.CaseId) { const k = customers.flatMap((c) => casesOf(c.id).cases).find((x) => x.Id === b.CaseId); if (!k) throw fail('Case not found', 404); r.case = { id: k.Id, number: k.CaseNumber }; }
    r.updated = stamp;
  }
  // The sample gateway: this test card is declined; any other card the gate lets through gets a token, and a hold is approved.
  const DECLINE_CARD = '4000000000000002', tokens = new Map(), holds = new Map();
  function payWrite(path, body, scope) {
    if (path === '/commerce/payments/payment-methods') {
      const n = String(body.cardPaymentMethod?.cardNumber || '');
      if (n === DECLINE_CARD) return { gatewayResponse: { salesforceResultCode: 'Decline', gatewayMessage: 'The card was declined (the sample test card).' } };
      const id = next('D03O');
      tokens.set(id, n.slice(-4));
      return { paymentMethod: { id, status: 'Active' }, gatewayResponse: { salesforceResultCode: 'Success' } };
    }
    if (path === '/commerce/payments/authorizations') {
      const id = next('D0Xc');
      holds.set(id, { amount: Number(body.amount), methodId: body.paymentMethod?.id, orderId: scope?.orderSummaryId ?? null, released: false });
      return { paymentAuthorization: { id, status: 'Processed', amount: Number(body.amount) }, gatewayResponse: { salesforceResultCode: 'Success', gatewayMessage: 'Approved' },
        paymentGatewayLogs: [{ id: next('D0Xt') }], paymentMethod: { id: body.paymentMethod?.id } };
    }
    if (/\/reversals$/.test(path)) {
      const h = holds.get(path.split('/')[4]);
      if (h) h.released = true;
      return { paymentAuthAdjustment: { id: next('D9Lv') }, gatewayResponse: { salesforceResultCode: 'Success' } };
    }
    // The hold on the order: a payment summary of its own, on the card it was taken on.
    const h = holds.get(body.paymentAuthorizationId), o = orders.find((x) => x.id === body.orderSummaryId);
    if (!h || !o || h.released) throw fail('INVALID_API_INPUT: No such hold or order', 400);
    const known = paysOf(o).find((x) => x.methodId === h.methodId), id = next('DOP');
    o.pays.push({ id, method: known?.method ?? `Visa - ${tokens.get(h.methodId) ?? '0000'}`, type: 'Credit Card', amount: h.amount, refunded: 0, credited: 0, methodId: h.methodId, gatewayId: GATEWAY, hold: true });
    return { success: true, orderPaymentSummaryId: id };
  }
  // Mark fulfilled, as the relay checks and writes it: a fulfillment order a warehouse has, Fulfilled, its lines fulfilled on the
  // order, and the shipment it went out in (every line, all of each) with the ship-to its own.
  function fulfilWrite(steps) {
    const foId = steps.at(-1).url.split('/').pop(), o = orders.find((x) => fosOf(x).some((f) => f.id === foId)), f = o && fosOf(o).find((x) => x.id === foId);
    if (!f) throw fail('Refused: no such fulfillment order', 400);
    if (!['ACTIVATED', 'FULFILLING'].includes(foCategory(f.status))) throw fail('Refused: only a fulfillment order a warehouse has, not yet shipped or cancelled, is marked fulfilled', 400);
    const ship = steps.length > 1 ? steps[1].body : null, items = steps.slice(2, -1).map((x) => x.body), on = f.lines.filter((x) => x.qty > 0), at = new Date().toISOString();
    if (ship && (items.length !== on.length || !on.every((l) => items.some((x) => x.FulfillmentOrderLineItemId === l.id && x.Quantity === l.qty)))) throw fail('Refused: the shipment takes every item on the fulfillment order, all of each', 400);
    for (const l of on) { const ol = lineOf(o, l.oisId); Object.assign(ol, { fulfilled: ol.fulfilled + l.qty, cancelable: Math.max(0, ol.cancelable - l.qty), returnable: ol.returnable + l.qty }); if (ol.fulfilled >= ol.qty) ol.status = 'FULFILLED'; }
    if (f.id === docsOf(o).fo?.id) Object.assign(o, { foStatus: 'Fulfilled', foClosedAt: at }); else Object.assign(f, { status: 'Fulfilled', closed: at });
    if (!ship) return { compositeResponse: [{ referenceId: 'done', httpStatusCode: 204, body: null }] };
    const s = { id: next('DSH'), number: `SH-${o.number}-${(o.shipped || []).length + 2}`, status: 'Shipped', provider: ship.Provider || null, tracking: ship.TrackingNumber || null, url: ship.TrackingUrl || null,
      created: at, expected: ship.ExpectedDeliveryDate || null, delivered: null, foId: f.id, items: on.map((l) => ({ id: next('DSI'), oisId: l.oisId, name: l.name, qty: l.qty })) };
    (o.shipped ||= []).push(s);
    return { compositeResponse: [{ referenceId: 'fo', httpStatusCode: 200, body: { Id: f.id } }, { referenceId: 'ship', httpStatusCode: 201, body: { id: s.id } },
      ...s.items.map((x, i) => ({ referenceId: `i${i + 1}`, httpStatusCode: 201, body: { id: x.id } })), { referenceId: 'done', httpStatusCode: 204, body: null }] };
  }
  function demoMemo(o, id) {
    const memo = docsOf(o).memos.find((x) => x.id === id);
    if (!memo) throw fail('Credit memo not found', 404);
    return memo;
  }

  function ensureDemoFunds(o, action, body) {
    if (action === 'ensure-funds-async') o.captured = true;
    // A credit memo's refund is what's left on it (after any credit). Excess funds are refunded as asked.
    else if (body.creditMemoId) {
      const m = demoMemo(o, body.creditMemoId);
      if (!m.balance) throw fail('INVALID_API_INPUT: Nothing left to refund on this credit memo', 400);
      const mb = m.balance, done = refundTo(o, r2(mb + Math.max(0, Number(body.excessFundsAmount) || 0)), body.sequences);
      m.src.refunded = r2((m.src.refunded || 0) + Math.min(done, mb));
      m.src.pending = memoBalance(o, m.src) > 0.005;
    } else if (Number(body.excessFundsAmount) > 0) refundTo(o, Number(body.excessFundsAmount), body.sequences);
    else throw fail('Nothing to refund', 422);
    return { backgroundOperationId: next('D0Ba') };
  }

  function demoAdjustment(o, body, submit) {
    const items = body.adjustItems || [], kind = items[0]?.adjustmentType;
    const b = { reason: items[0]?.reason, kind: kind === 'Percentage' ? 'percent' : 'amount', withTax: kind === 'AmountWithTax',
      lines: items.map((x) => ({ id: x.orderItemSummaryId, value: -Number(x.amount) })) };
    const r = adjustCore(o, b, submit), x = r.out;
    return { changeBalances: { totalAmount: x.amount, totalTaxAmount: x.tax, grandTotalAmount: x.grandTotal,
      totalAdjustedProductAmount: x.product, totalAdjustedDeliveryAmount: 0, totalFeeAmount: 0,
      totalRefundableAmount: x.refundable, totalExcessFundsAmount: x.excess, totalRequiredFundsAmount: 0 },
    ...(r.id && (r.post ? { postFulfillmentChangeOrderId: r.id } : { inFulfillmentChangeOrderId: r.id })) };
  }

  function demoOrderWrite(path, body) {
    const action = path.match(/\/(?:async-actions\/(ensure-(?:funds|refunds)-async)|actions\/(adjust-item-preview|adjust-item-submit|create-credit-memo|ensure-payment-credit))$/);
    if (!action) throw fail('Refused: not a call this app makes', 400);
    const o = orders.find((x) => path.includes(`/${x.id}/`));
    if (!o) throw fail('Order not found', 404);
    if (action[1]) return ensureDemoFunds(o, action[1], body);
    switch (action[2]) {
      case 'adjust-item-preview':
      case 'adjust-item-submit':
        return demoAdjustment(o, body, action[2] === 'adjust-item-submit');
      case 'create-credit-memo': {
        const m = o.memos.find((x) => x.changeOrderId && body.changeOrderIds?.includes(x.changeOrderId));
        if (!m) throw fail('No change order after fulfillment to make a credit memo for', 422);
        return { creditMemoId: memoDoc(o, m).id };
      }
      case 'ensure-payment-credit': {
        const m = demoMemo(o, body.creditMemo?.id);
        return { paymentCredits: creditOn(o, m.src, body.paymentCreditSequence || []).map((paymentCreditId) => ({ paymentCreditId })) };
      }
    }
  }

  function patchDemoFulfillment(id, body) {
    const o = orders.find((x) => fosOf(x).some((f) => f.id === id)), f = o && fosOf(o).find((x) => x.id === id);
    if (!f) throw fail('Fulfillment order not found', 404);
    if (f.id === docsOf(o).fo?.id) o.foStatus = body.Status; else f.status = body.Status;
    return null;
  }

  function patchDemoReturn(id, body) {
    const o = orders.find((x) => docsOf(x).returns.some((r) => r.id === id));
    const ro = o && o.returns[docsOf(o).returns.findIndex((r) => r.id === id)];
    if (!ro) throw fail('Return order not found', 404);
    if (body.Status) ro.status = body.Status;
    if (body.Description !== undefined) ro.description = body.Description;
    return null;
  }

  function patchDemoRecord(path, body) {
    const id = path.split('/').pop();
    if (/\/sobjects\/PaymentLink\//.test(path)) {
      linkOf(id).status = 'Disabled';
      return {};
    }
    if (path.startsWith('/sobjects/ProcessException/')) { setException(id, body); return null; }
    if (path.startsWith('/sobjects/FulfillmentOrder/')) return patchDemoFulfillment(id, body);
    if (path.startsWith('/sobjects/ReturnOrder/')) return patchDemoReturn(id, body);
    throw fail('Refused: not a call this app makes', 400);
  }

  function caseComposite(steps) {
    const c = steps[0].body, peId = steps[1].url.split('/').pop(), { o } = peOf(peId), n = [...newCases.values()].flat().length + 1;
    const k = { Id: pad('DCS', 300 + n), CaseNumber: String(1200 + n).padStart(8, '0'), Subject: c.Subject, Status: 'New', Priority: c.Priority || 'Medium', Type: null, Origin: 'Phone', IsClosed: false,
      CreatedDate: new Date().toISOString(), ClosedDate: null, Owner: { Name: 'Dana Agent' }, order: { id: o.id, number: o.number } };
    newCases.set(c.AccountId, [...(newCases.get(c.AccountId) || []), k]);
    setException(peId, { ...steps[1].body, CaseId: k.Id });
    return { compositeResponse: [{ referenceId: 'case', httpStatusCode: 201, body: { id: k.Id } }, { referenceId: 'pe', httpStatusCode: 204, body: null }] };
  }

  function demoComposite(steps) {
    if (steps.at(-1)?.referenceId === 'done' && steps.at(-1).body?.Status === 'Fulfilled') return fulfilWrite(steps);
    if (/\/sobjects\/Product2$/.test(steps[0].url)) return productWrite(steps);
    if (/\/sobjects\/Case$/.test(steps[0].url)) return caseComposite(steps);
    // A return order's lines, down to what's still expected back.
    for (const x of steps) {
      const lid = x.url.split('/').pop(), o = orders.find((y) => docsOf(y).returns.some((r) => r.lines.some((l) => l.id === lid)));
      if (!o) throw fail('Return order line not found', 404);
      const d = docsOf(o), j = d.returns.findIndex((r) => r.lines.some((l) => l.id === lid)), i = d.returns[j].lines.findIndex((l) => l.id === lid);
      o.returns[j].lines[i].qty = x.body.QuantityExpected;
    }
    return { compositeResponse: steps.map((x) => ({ referenceId: x.referenceId, httpStatusCode: 204, body: null })) };
  }

  function applyWrite(method, path, body, scope = null) {
    if (method === 'PATCH') return patchDemoRecord(path, body);
    if (method !== 'POST') throw fail('Refused: not a call this app makes', 400);
    if (path === '/sobjects/PaymentLink') {
      const total = cartView(body.CartId).cart.GrandTotalAmount;
      const id = addLink(body.AccountId, body.CartId, 'Active', body.ExpiryTime);
      Object.assign(linkOf(id), { total, currency: body.CurrencyIsoCode });
      return { id, success: true };
    }
    if (/^\/commerce\/payments\//.test(path) || path === '/commerce/order-management/order-payment-summaries') return payWrite(path, body, scope);
    if (path === '/composite') return demoComposite(body.compositeRequest);
    return demoOrderWrite(path, body);
  }

  // Sample returns, with the refunds and credit memos that follow them, so every kind of record has one to open.
  function seedReturnAndPaymentHistory() {
    const refunded = (o, amount, ago) => { refundTo(o, amount); o.refundAt = new Date(now - ago * day).toISOString(); };
    // A return received comes off its line, and answers what it took off the order's total: what its refund gives back.
    const ret = (o, lineIdx, qty, reason, status, ago, caseId = null) => {
      o.returns.push({ status, created: new Date(now - ago * day).toISOString(), caseId, lines: [{ oisId: o.lines[lineIdx].id, name: o.lines[lineIdx].name, qty, reason }] });
      if (!/^(Received|Closed)$/.test(status)) return 0;
      const before = totals(o).grand; returnQty(o.lines[lineIdx], qty); return r2(before - totals(o).grand);
    };
    const [avery, jordan, sam, , , casey] = customers.map((c) => ordersOf(c.id).filter((o) => !o.kit)); // the bundle orders have no history of their own
    // Paid with two cards: most on a Visa, the rest on a Mastercard.
    const split = avery[2], k = orders.indexOf(split) + 1;
    split.pays = [{ id: pad('DOP', k), method: 'Visa - 4242', type: 'Credit Card', amount: 150, refunded: 0, credited: 0, methodId: pad('D03O', k), gatewayId: GATEWAY },
      { id: pad('DOP', k + 500), method: 'Mastercard - 5454', type: 'Credit Card', amount: r2(split.paid - 150), refunded: 0, credited: 0, methodId: pad('D03O', k + 500), gatewayId: GATEWAY }];
    ret(avery[2], 1, 1, 'Not as described', 'Submitted', 3);
    refunded(jordan[1], ret(jordan[1], 0, 1, 'Damaged', 'Received', 6, CONV[customers[1].id][0].id), 5);
    refunded(sam[1], ret(sam[1], 0, 1, 'Wrong size', 'Closed', 12), 10);
    ordersOf(customers[4].id)[0].exceptionCase = CONV[customers[4].id][0]; // Northwind's open case is about the order that has the exceptions
    // A price adjustment after delivery kept as store credit.
    // The adjustment comes off the line, as Order Management's does, so the order's total is what's left once the credit is given.
    const was = totals(casey[1]).grand; paysOf(casey[1]); casey[1].lines[0].adjusted = r2(casey[1].lines[0].adjusted - 12 / (1 + TAX));
    const off = r2(was - totals(casey[1]).grand), kept = { amount: off, reason: 'Price adjustment after delivery', at: new Date(now - 20 * day).toISOString(), pending: false };
    casey[1].memos.push(kept); paysOf(casey[1])[0].credited = off;
    casey[1].credits = [{ memo: kept, payId: paysOf(casey[1])[0].id, amount: off, type: 'Credit', at: kept.at }];
    // One credit memo whose refund hasn't gone out, and one invoice whose payment hasn't been captured, for Refund it and Collect.
    const late = jordan.find((o) => o.status === 'Fulfilled' && o !== jordan[1]);
    if (late) late.memos.push({ amount: 8.5, reason: 'Late delivery credit', at: new Date(now - 2 * day).toISOString(), pending: true });
    const unpaid = customers.slice(2).flatMap((c) => ordersOf(c.id)).find((o) => !o.kit && o.status === 'Fulfilled' && !o.refunded && !o.returns.length && !o.memos.length);
    if (unpaid) unpaid.captured = false;
    // One order short by an item added after its hold, and one charged more than it costs with no credit memo: Take the
    // payment and Finish a refund's direct refund each have one to work on.
    const short = orders.find((o) => !o.kit && !o.captured && o !== split && !o.pays && o.lines.some((l) => l.status === 'ORDERED'));
    if (short) { paysOf(short)[0].amount = r2(short.paid - 26.4); short.changes.push({ Id: pad('D0Pc', 2), ChangeType: 'Modify', Reason: 'Unknown', CreatedDate: at(1), OrderItemSummaryId: short.lines[0].id, ChangeOrderId: pad('D801', 2) }); }
    const over = orders.find((o) => !o.kit && o.captured && o !== unpaid && o !== split && !o.pays && !o.refunded && !o.returns.length && !o.memos.length);
    if (over) paysOf(over)[0].amount = r2(over.paid + 15);
    casey[1].changes.push({ Id: pad('D0Pc', 1), ChangeType: 'ProductAdjustment', Reason: 'Price Adjustment', CreatedDate: new Date(now - 20 * day).toISOString(), OrderItemSummaryId: casey[1].lines[0].id, ChangeOrderId: pad('D801', 1) });
  }

  seedReturnAndPaymentHistory();

  async function route(url, opts = {}) {
    if (latency) await new Promise((r) => setTimeout(r, 120 + Math.random() * 160)); // feels like a network call, so loading states show
    const u = new URL(url, 'http://x'), p = u.pathname, q = (k) => u.searchParams.get(k);
    let m0;
    if ((opts.method || 'GET').toUpperCase() === 'POST') {
      if (p !== '/api/cs/action') throw fail('Not found', 404);
      const b = JSON.parse(opts.body || '{}');
      if (/^customer\./.test(b.op)) return (await customerGate()).run(b);
      // Give a credit, Finish a refund, Mark fulfilled and making a B2C Commerce product's products run in the real gate too
      // (om-actions-money.js, om-actions-fulfillment.js, om-actions.js), with this org behind it.
      if (/^(exception|fostatus|rostatus|roexpected|collect|memorefund|credit|settle|pay|fofulfil|product|paylink)\./.test(b.op) && b.op !== 'paylink.demopay') return (await recordGate()).run(b);
      return { op: b.op, ...(await action(b)) };
    }
    if (p === '/api/cs/customer-form') return { canCreate: true, person: { recordTypeId: RT.person }, business: { recordTypeId: RT.business } };
    if (p === '/api/cs/duplicates') {
      if (!['person', 'business'].includes(q('kind'))) throw fail('Bad input', 400);
      const t = (k) => String(q(k) || '').trim();
      return duplicates({ kind: q('kind'), recordTypeId: q('recordTypeId') || null, firstName: t('firstName'), lastName: t('lastName'), company: t('company'), email: t('email'), phone: t('phone'),
        address: { street: t('street'), city: t('city'), state: t('state'), postalCode: t('postalCode'), country: t('country') },
        contact: { firstName: t('cFirstName'), lastName: t('cLastName'), email: t('cEmail'), phone: t('cPhone') } });
    }
    if (p === '/api/service/search') return search(q('q'));
    // What the customer bought and what's like it, in om-core's csSimilar() shape: their orders' products, newest first, and
    // products of the same family in the catalog they haven't bought, each bought product taking a turn.
    if ((m0 = p.match(/^\/api\/cs\/similar\/([^/]+)$/))) {
      const bought = [];
      for (const o of ordersOf(m0[1])) for (const l of o.lines) {
        const c = CATALOG.find((x) => x.productId === l.productId || x.sku === l.sku);
        if (c && !bought.some((b) => b.productId === c.productId)) bought.push({ productId: c.productId, name: c.name, sku: c.sku, at: at(o.d, 3), quantity: l.qty, family: c.family });
        else if (c) bought.find((b) => b.productId === c.productId).quantity += l.qty;
      }
      const mine = new Set(bought.map((b) => b.productId)), lists = bought.slice(0, 3).map((b) => CATALOG.filter((c) => c.family === b.family && !mine.has(c.productId) && !UNSOLD[c.sku] && !BUNDLES[c.code])
        .map((c) => ({ productId: c.productId, name: c.name, sku: c.sku, price: c.price, listPrice: null, image: null, because: b.name })));
      const suggestions = [];
      for (let i = 0; suggestions.length < 6 && lists.some((l) => l.length > i); i++) for (const l of lists) if (l[i] && !suggestions.some((x) => x.productId === l[i].productId) && suggestions.length < 6) suggestions.push(l[i]);
      const st = storeOf(q('store'));
      return { store: { id: st.id, name: st.name }, bought: bought.map(({ family, ...b }) => b), suggestions, note: bought.length ? null : 'This customer hasn’t bought anything yet.' };
    }
    // Why a fulfillment order went where it did, in om-core's routingFor() shape (Order Management's routing explanation): its
    // location won on score, mostly on fulfillment cost, and filled everything. A reship was placed by hand, so it has none.
    if ((m0 = p.match(/^\/api\/cs\/routing\/([^/]+)$/))) {
      const o = orders.find((x) => fosOf(x).some((f) => f.id === m0[1]));
      if (!o) throw fail('Fulfillment order not found', 404);
      const d = csOrder(o.id), f = d.fulfillment.find((x) => x.id === m0[1]);
      if (f.reship) return { routing: null, note: 'It was assigned by hand, or routed before the org explained routing.' };
      const lines = f.lines.filter((l) => l.qty > 0).map((l) => ({ sku: d.lines.find((x) => x.id === l.orderItemSummaryId)?.sku || l.name, filled: l.qty, requested: l.qty })), n = lines.reduce((s, l) => s + l.filled, 0);
      return { routing: { location: f.location, why: 'Highest Single Location Score', whyTip: 'The highest scoring single location.', score: 178.1,
        scoreTip: 'A score that shows how well this location matched the routing rules. Higher scoring locations are prioritized.', filled: `${n} of ${n}`,
        rules: [{ label: 'Fulfillment Cost', score: 96 }, { label: 'Nearest Location', score: 52.1 }, { label: 'Node Capacity', score: 30 }, { label: 'Overstocked Inventory', score: 0 }], lines }, note: null };
    }
    // Stores near the customer in om-core's csPickup() shape (Order Management's pickup estimate): one that has everything,
    // one a little short, one with none of the first item. A typed postal code moves the customer, so the distances change.
    if (p === '/api/cs/pickup') {
      const asked = String(q('skus') || '').split(',').filter(Boolean).map((x) => x.split(':')).map(([sku, n]) => ({ sku, quantity: Number(n) }));
      const o = q('order') ? await Promise.resolve().then(() => csOrder(q('order'))).catch(() => null) : null, c = custOf(q('account')), g = o?.groups?.[0];
      const from = q('postal') ? { kind: 'typed', city: null, state: null } : g ? { kind: 'order', city: g.city, state: g.state } : c ? { kind: 'saved', city: c.city, state: c.state } : null;
      const when = (h) => new Date(Math.floor(now / day) * day + day + h * 3600e3).toISOString().replace(/\.\d+Z$/, 'Z'), typed = !!q('postal');
      const store = (id, name, distance, short) => { const items = Object.fromEntries(asked.map((x, i) => [x.sku, i === 0 ? Math.max(0, x.quantity + short) : x.quantity + 3]));
        return { id, name, ref: name.toLowerCase().replace(/\W+/g, '-'), distance, unit: 'mi', items, all: asked.every((x) => items[x.sku] >= x.quantity),
          pickupFrom: Object.values(items).some((n) => n > 0) ? when(15) : null, orderBy: Object.values(items).some((n) => n > 0) ? when(13) : null }; };
      const stores = asked.length ? [store(locOf('Austin Downtown').id, 'Austin Downtown', typed ? 3.1 : 2.4, 2), store(pad('D131', 9), 'Dallas Uptown', typed ? 190.4 : 195.2, -99),
        store(locOf('Miami Wynwood').id, 'Miami Wynwood', typed ? 1105.6 : 1110.3, -1)] : [];
      return { stores, from, radius: 25, unit: 'mi', country: 'US', setup: 'demo', note: null, needPostal: !from };
    }
    // Delivery estimates in om-core's csEstimates() shape (Order Management's Estimate Delivery Date API): the plan where
    // everything arrives soonest, with its shipments. Ground splits when there's more than one product; the third method
    // isn't offered by the setup's locations, as FedEx Same Day isn't in the demo org's.
    // An order's items to its ship-to (csOrderEstimates): the same plans, for the SKUs asked or what's still to ship.
    if ((m0 = p.match(/^\/api\/cs\/delivery\/([^/]+)$/)) || p === '/api/cs/estimates') {
      const on = (d) => new Date(now + d * day).toISOString().slice(0, 10) + 'T23:00:00', at = (d) => new Date(now + d * day).toISOString().slice(0, 10) + 'T19:00:00';
      const asked0 = String(q('skus') || '').split(',').filter(Boolean).map((x) => x.split(':')).map(([sku, n]) => ({ sku, quantity: Number(n) }));
      const open = m0 ? (await csOrder(m0[1])).lines.filter((l) => l.cancelable > 0).map((l) => ({ sku: l.sku, quantity: l.cancelable })) : [];
      const skus = m0 ? (asked0.length ? asked0 : open) : (carts.get(q('cart'))?.items || []).map((i) => ({ sku: i.Sku, quantity: Number(i.Quantity) }));
      if (m0 && !skus.length) return { estimates: {}, note: 'Nothing on this order is still to ship.' };
      const ship = (location, name, list, d, s) => ({ location, name, skus: list, from: on(d), to: on(d), shipBy: at(s) });
      const plan = (shipments) => ({ from: shipments.map((x) => x.from).sort()[0], to: shipments.map((x) => x.to).sort().at(-1), shipBy: shipments.map((x) => x.shipBy).sort()[0], cutoff: null, plans: 2, shipments });
      const est = { [pad('D2Dm', 1)]: plan(skus.length > 1 ? [ship('DAL-DC', 'Dallas DC', skus.slice(0, 1), 3, 0), ship('0412', 'Austin Downtown', skus.slice(1), 5, 1)] : [ship('DAL-DC', 'Dallas DC', skus, 3, 0)]),
        [pad('D2Dm', 2)]: plan([ship('DAL-DC', 'Dallas DC', skus, 2, 0)]) };
      const asked = String(q('methods') || '').split(',');
      return { setup: 'demo', note: null, ...(m0 && { skus }), estimates: Object.fromEntries(asked.filter((id) => est[id]).map((id) => [id, est[id]])),
        missing: Object.fromEntries(asked.filter((id) => id === pad('D2Dm', 3)).map((id) => [id, 'None of the setup’s locations offers this method. Assign it to them in Delivery Estimation’s location assignments, then sync the setup.'])) };
    }
    if (p === '/api/cs/find') return find({ q: q('q'), account: q('account'), zip: q('zip'), city: q('city'), domain: q('domain'), recent: q('recent') === '1', open: q('open') === '1' });
    if ((m0 = p.match(/^\/api\/cs\/years\/([^/]+)$/))) return years(m0[1]);
    let m;
    if ((m = p.match(/^\/api\/service\/customer\/([^/]+)$/))) return serviceCustomer(m[1]);
    if ((m = p.match(/^\/api\/account\/([^/]+)$/))) return account(m[1]);
    if ((m = p.match(/^\/api\/cs\/conversations\/([^/]+)$/))) return { items: (CONV[m[1]] || []).map(({ entries, ...x }) => x), objects: { Case: true, LiveChatTranscript: true, MessagingSession: true, EmailMessage: true, VoiceCall: true } };
    if ((m = p.match(/^\/api\/cs\/conversation\/(\w+)\/([^/]+)$/))) {
      const x = Object.values(CONV).flat().find((c) => c.id === m[2]);
      // An older closed case has no conversation behind it, only what was asked and how it ended.
      const old = !x && m[1] === 'case' && customers.flatMap((c) => casesOf(c.id).cases).find((k) => k.Id === m[2]);
      if (old) return { entries: [{ kind: 'message', at: old.CreatedDate, who: 'Description', text: old.Subject + '.' }, { kind: 'message', at: old.ClosedDate, who: old.Owner.Name, text: 'Sorted out with the customer, and closed.' }], recordUrl: null };
      if (!x) throw fail('Not found', 404);
      return m[1] === 'chat' ? { chat: { Id: x.id, Name: x.ref }, entries: x.entries, recordUrl: null } : { entries: x.entries, recordUrl: null };
    }
    if ((m = p.match(/^\/api\/cs\/record\/([^/]+)\/([^/]+)$/))) return record(m[1], m[2]);
    if ((m = p.match(/^\/api\/cs\/order\/([^/]+)$/))) return csOrder(m[1]);
    // A bundle product's parts, in csBundleParts()'s shape (its ProductRelatedComponent rows).
    if ((m = p.match(/^\/api\/cs\/bundle\/([^/]+)$/))) {
      const x = CATALOG.find((c) => c.productId === m[1]);
      return { parts: (BUNDLES[x?.code] || []).map(([c, per, o = {}], i) => { const pp = product(c);
        return { productId: pp.productId, name: pp.name, sku: pp.sku, quantity: per, included: o.included !== false, scale: o.scale || 'Proportional', mainRole: o.mainRole || 'Bundle', partRole: o.partRole || 'BundleComponent',
          componentId: pad('D0dS', CATALOG.indexOf(x) * 10 + i + 1), relationshipTypeId: pad('D0yo', 1) }; }) };
    }
    if (p === '/api/policies') return POLICIES;
    if ((m = p.match(/^\/api\/cs\/cases\/([^/]+)$/))) return casesOf(m[1]);
    if ((m = p.match(/^\/api\/cs\/exceptions\/([^/]+)$/))) return exceptionsOf(m[1]);
    if ((m = p.match(/^\/api\/order\/([^/]+)\/history$/))) return history(m[1]);
    if (p === '/api/cs/stores') return stores(q('account'));
    if (p === '/api/cs/products') return products(q('q'), q('store'), q('pricebook'), q('account'));
    // Omnichannel Inventory in csAvailability()'s shape: two location groups, and stock that runs low or out for a few products.
    if (p === '/api/cs/availability') {
      const groups = [{ id: pad('D0gh', 1), name: 'Northwind DCs', ref: 'nw-dc' }, { id: pad('D0gh', 2), name: 'Northwind Stores', ref: 'nw-stores' }];
      const skus = String(q('skus') || '').split(',').filter(Boolean);
      // Each location holds a different share, and each skips a different product, so no one location has everything.
      // B2C Commerce's own family is stocked by its SKUs whether or not Salesforce has products for them.
      const rowOf = (sku) => { const j = B2CE_ONLY.sizes.findIndex(([s]) => s === sku); return j >= 0 ? 100 + j : CATALOG.findIndex((c) => c.sku === sku); };
      const stock = (k, skip = -1) => Object.fromEntries(skus.map((sku) => { const i = rowOf(sku);
        const qty = i < 0 || i % 5 === skip ? null : Math.round([240, 3, 58, 0, 17, 130, 9, 400, 22, 71, 36, 5, 88, 12, 2][i % 15] * k);
        return [sku, qty == null ? { known: false } : { known: true, qty, atf: qty, ato: qty, onHand: qty, reserved: 0, next: qty < 5 ? { date: new Date(now + 6 * day).toISOString(), qty: 50 } : null }]; }));
      const shares = [0.5, 0.3, 0.2, 0.05, 0];
      if (q('locations')) {
        const ids = q('locations').split(',').filter(Boolean);
        return { available: true, dimension: 'availableToFulfill', unknown: ids.filter((x) => !LOCATIONS.some((l) => l.id === x)),
          byLocation: Object.fromEntries(LOCATIONS.filter((l) => ids.includes(l.id)).map((l) => { const li = LOCATIONS.indexOf(l); return [l.id, stock(shares[li] * (1 + li), li ? li - 1 : -1)]; })) };
      }
      const li = LOCATIONS.findIndex((l) => l.id === q('location'));
      const at = li >= 0 ? { ...LOCATIONS[li], kind: 'location', from: 'chosen' } : { ...(groups.find((g) => g.id === q('group')) || groups[0]), kind: 'group', from: q('group') ? 'chosen' : 'store' };
      return { available: true, at, groups, dimension: 'availableToOrder', bySku: stock(li >= 0 ? shares[li] : at.id === groups[1].id ? 0.1 : 1) };
    }
    if ((m0 = p.match(/^\/api\/cs\/product\/([^/]+)$/))) {
      const x = CATALOG.find((c) => c.productId === m0[1]);
      if (!x) throw fail('Product not found', 404);
      if (UNSOLD[x.code]) throw fail(UNSOLD[x.code], 404);
      const r = omRow(x, q('store'));
      return { id: x.productId, name: x.name, sku: x.sku, kind: r.kind, parentName: r.parentName, description: `${r.parentName || x.name}, from the Northwind ${x.family.toLowerCase()} range.`, image: null, imageAlt: null,
        rule: r.rule, price: { unit: r.price, list: r.listPrice, currency: 'USD' }, options: r.options, variants: r.variants, ...(r.bundle && { bundle: r.bundle, why: r.why, parts: r.parts }) };
    }
    // csPicture()'s shape: the sample catalog has no pictures, so nothing is ever saved (product.image).
    if ((m0 = p.match(/^\/api\/cs\/picture\/([^/]+)$/))) {
      if (!CATALOG.some((c) => c.productId === m0[1])) throw fail('Product not found', 404);
      return { image: null, alt: null, from: null, direct: false, saved: null };
    }
    if ((m = p.match(/^\/api\/cs\/addresses\/([^/]+)$/))) return addresses(m[1]);
    if ((m = p.match(/^\/api\/cs\/cart\/([^/]+)$/))) return cartView(m[1]);
    if ((m = p.match(/^\/api\/cs\/paylinks\/([^/]+)$/))) return { available: true, links: [...links.values()].filter((l) => l.accountId === m[1]).reverse().slice(0, 20).map((l) => linkRow(l)) };
    if ((m = p.match(/^\/api\/cs\/paylink\/([^/]+)$/))) return linkRow(linkOf(m[1]), true);
    if (p === '/api/cs/placed') { const o = placed.get(q('ref')); return o ? { order: { Id: pad('D801', 9), OrderNumber: o.number, Status: 'Activated' }, summary: { Id: o.id, OrderNumber: o.number, Status: o.status } } : { order: null, summary: null }; }
    if (p === '/api/agent/info') return { agent: null };
    throw fail('Not found', 404);
  }
  return { route, customers: () => customers.map((c) => ({ accountId: c.id, name: c.name, email: c.email, city: c.city, state: c.state })) };
}

// A card number's check digit. It mirrors om-actions-payments.js: a change there is a change here.
function luhn(d) {
  let s = 0;
  for (let i = 0; i < d.length; i++) { let n = Number(d[d.length - 1 - i]); if (i % 2) { n *= 2; if (n > 9) n -= 9; } s += n; }
  return s % 10 === 0;
}
