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
// Sample data for the design study. It pretends to be an org with 2.4 million customers: name searches report realistic
// match counts, narrowing by ZIP, city, email domain or recent activity divides them the way real data would, and query
// recognition picks the lookup that scales (an indexed exact match, or the search index for names). Nothing calls an org.
export const TOTAL = 2418903;
const DAY = 864e5;
export const daysAgo = (n) => new Date(Date.now() - n * DAY).toISOString();

const FIRST = ['Jennifer', 'Avery', 'Jordan', 'Sam', 'Riley', 'Casey', 'Michael', 'Maria', 'David', 'Priya', 'Wei', 'Aisha', 'Lucas', 'Emma', 'Noah', 'Olivia', 'Mateo', 'Hana'];
const LAST = ['Smith', 'Chen', 'Diaz', 'Patel', 'Morgan', 'Nguyen', 'Garcia', 'Johnson', 'Okafor', 'Kim', 'Rossi', 'Haddad'];
const PLACES = [['Austin', 'TX', '78704'], ['Austin', 'TX', '78702'], ['Denver', 'CO', '80205'], ['Seattle', 'WA', '98101'], ['Atlanta', 'GA', '30309'], ['Chicago', 'IL', '60606'],
  ['San Francisco', 'CA', '94110'], ['Brooklyn', 'NY', '11215'], ['Portland', 'OR', '97214'], ['Phoenix', 'AZ', '85004'], ['Columbus', 'OH', '43215'], ['Miami', 'FL', '33130']];
const DOMAINS = ['gmail.com', 'outlook.com', 'icloud.com', 'yahoo.com', 'example.com'];
const TIERS = [null, null, 'Silver', 'Gold', 'Platinum'];
const CHANNELS = ['Phone', 'Chat', 'Email', 'Messaging', 'Web'];

// A deterministic pseudo-random sequence, so the sample reads the same on every load.
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (a) => a[Math.floor(rnd() * a.length)];

export const people = [];
for (let i = 0; i < 180; i++) {
  const first = i < 40 ? 'Jennifer' : pick(FIRST), last = i < 40 ? 'Smith' : i < 60 ? 'Chen' : pick(LAST), [city, state, zip] = pick(PLACES);
  const domain = pick(DOMAINS), spend = Math.round(40 + rnd() ** 2 * 18000), orders = Math.max(1, Math.round(spend / (60 + rnd() * 140)));
  people.push({ id: `001${String(i).padStart(15, '0')}`, name: `${first} ${last}`, first, last,
    email: `${first}.${last}${i % 3 ? i : ''}`.toLowerCase() + `@${domain}`, domain,
    phone: `(${['512', '303', '206', '404', '312', '415', '718', '503'][i % 8]}) 555-${String(1000 + ((i * 37) % 9000)).slice(0, 4)}`,
    city, state, zip, tier: pick(TIERS), spend, orders, lastOrder: Math.round(rnd() ** 1.6 * 700), since: 2014 + Math.floor(rnd() * 12),
    openCases: rnd() < 0.18 ? 1 + Math.floor(rnd() * 2) : 0, openExceptions: rnd() < 0.1 ? 1 : 0, business: rnd() < 0.06, lastChannel: pick(CHANNELS) });
}
// The customer every customer page shows.
export const avery = { id: '001DEMO00000000AVC', name: 'Avery Chen', first: 'Avery', email: 'avery.chen@example.com', phone: '(512) 555-0110', city: 'Austin', state: 'TX', zip: '78704',
  street: '1408 Barton Springs Rd', tier: 'Gold', points: 6210, program: 'Northwind Rewards', spend: 61840, orders: 216, aov: 286, last12: 12880, since: '2021-07-30', rankSpend: 14, of: 1772,
  returnRate: 0.035, topReturnReason: 'Wrong size', lastOrder: 2, openCases: 1, openExceptions: 1, business: false };
people.unshift({ ...avery, id: avery.id, last: 'Chen', domain: 'example.com', lastOrder: 2, since: 2021, lastChannel: 'Chat' });
// The people the inbound queue needs by name: a chat customer, and a business that shares its phone line with its buyer.
const jordan = { id: '001DEMO00000000JDZ', name: 'Jordan Diaz', first: 'Jordan', last: 'Diaz', email: 'jordan.diaz@example.com', domain: 'example.com', phone: '(303) 555-0142', city: 'Denver', state: 'CO', zip: '80205',
  tier: 'Platinum', spend: 88410, orders: 99, lastOrder: 1, since: 2019, openCases: 1, openExceptions: 0, business: false, lastChannel: 'Phone' };
const northwind = { id: '001DEMO00000000NWO', name: 'Northwind Outfitters', first: 'Northwind', last: 'Outfitters', email: 'orders@northwind.example', domain: 'northwind.example', phone: '(312) 555-0190',
  city: 'Chicago', state: 'IL', zip: '60606', tier: null, spend: 214300, orders: 340, lastOrder: 4, since: 2016, openCases: 1, openExceptions: 1, business: true, lastChannel: 'Email' };
const pat = { ...northwind, id: '001DEMO00000000PBY', name: 'Pat Buyer', first: 'Pat', last: 'Buyer', email: 'pat@northwind.example', spend: 18200, orders: 41, business: false, openCases: 0, openExceptions: 0, lastChannel: 'Phone' };
people.push(jordan, northwind, pat);

// ---------- query recognition: what did the agent type, and which lookup answers it at scale? ----------
const digits = (q) => q.replace(/\D/g, '');
export function classify(raw) {
  const q = String(raw || '').trim();
  if (!q) return { kind: 'empty' };
  if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(q)) return { kind: 'email', value: q.toLowerCase(), label: 'Email', how: 'Exact match on email. Indexed, so it answers instantly at any size.' };
  if (q.includes('@')) return { kind: 'partial-email', value: q.toLowerCase(), label: 'Part of an email', how: 'Partial emails go to the search index. Type the whole address for an exact match.' };
  const d = digits(q);
  if (/^[+(]?[\d\s().-]{7,}$/.test(q) && (d.length === 10 || (d.length === 11 && d[0] === '1') || /[()+\s-]/.test(q)) && d.length >= 10)
    return { kind: 'phone', value: `+1 ${d.slice(-10, -7)} ${d.slice(-7, -4)} ${d.slice(-4)}`, label: 'Phone', how: 'Normalised to +1 and matched in the search index, which ignores formatting.' };
  if (/^\d{5}(-\d{4})?$/.test(q)) return { kind: 'zip', value: q.slice(0, 5), label: 'ZIP code', how: 'A ZIP code narrows a search. On its own it matches a few hundred customers.' };
  if (/^#?\d{6,10}$/.test(q.replace(/^order\s+|^case\s+/i, ''))) {
    const n = digits(q).padStart(8, '0');
    return { kind: /^case/i.test(q) ? 'case' : 'number', value: n, label: /^case/i.test(q) ? 'Case number' : 'Order or case number', how: 'Exact match on order number and case number. Both are indexed.' };
  }
  if (/^[a-zà-ÿ'’ -]{2,}$/i.test(q)) return { kind: 'name', value: q, label: 'Name', how: 'Names go to the search index (SOSL), never a table scan, so a common name still answers in under a second.' };
  return { kind: 'text', value: q, label: 'Text', how: 'Searched in the search index across name, email and phone.' };
}

// How many customers a name matches in the whole org: common names honestly, rare ones a handful.
const COMMON = { smith: 21436, jennifer: 31220, 'jennifer smith': 4182, chen: 8211, 'avery chen': 3, garcia: 12880, nguyen: 9140, patel: 7034, johnson: 17902, diaz: 5120, morgan: 3410, kim: 11240 };
const hash = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
export function nameCount(q) {
  const k = q.trim().toLowerCase().replace(/\s+/g, ' ');
  if (COMMON[k] != null) return COMMON[k];
  const words = k.split(' ').filter(Boolean);
  if (words.length > 1 && words.every((w) => COMMON[w])) return Math.max(2, Math.round(Math.min(...words.map((w) => COMMON[w])) / 5));
  return k.length < 3 ? 48000 + (hash(k) % 9000) : 1 + (hash(k) % (words.length > 1 ? 40 : 900));
}
// Each extra clue divides the count the way it would in real data.
export const NARROW = { zip: 900, city: 60, domain: 9, recent: 3.2, open: 14, tier: 6 };
export function narrowed(count, clues) {
  let n = count;
  for (const [k, v] of Object.entries(clues)) if (v) n /= NARROW[k] || 1;
  return Math.max(Object.values(clues).some(Boolean) ? 0 : 1, Math.round(n));
}

// The sample rows a search shows, filtered by the same clues.
export function sampleMatches(q, clues = {}) {
  const c = classify(q), t = String(q || '').trim().toLowerCase();
  let list = people.filter((p) => {
    if (c.kind === 'email') return p.email === c.value;
    if (c.kind === 'partial-email') return p.email.includes(c.value);
    if (c.kind === 'phone') return digits(p.phone) === digits(c.value).slice(-10);
    if (c.kind === 'zip') return p.zip === c.value;
    if (c.kind === 'number' || c.kind === 'case') return p.id === avery.id && /0*3580\d|0*1042/.test(c.value);
    return t.split(/\s+/).every((w) => p.name.toLowerCase().includes(w));
  });
  if (clues.zip) list = list.filter((p) => p.zip.startsWith(clues.zip));
  if (clues.city) list = list.filter((p) => p.city.toLowerCase().startsWith(clues.city.toLowerCase()));
  if (clues.domain) list = list.filter((p) => p.domain.startsWith(clues.domain.toLowerCase().replace(/^@/, '')));
  if (clues.recent) list = list.filter((p) => p.lastOrder <= 90);
  if (clues.open) list = list.filter((p) => p.openCases || p.openExceptions);
  if (clues.tier) list = list.filter((p) => p.tier === clues.tier);
  return list.sort((a, b) => a.lastOrder - b.lastOrder);
}
// Total matches in the org for a query and clues (the sample rows are only the first page of these).
export function totalFor(q, clues = {}) {
  const c = classify(q);
  if (['email', 'number', 'case'].includes(c.kind)) return sampleMatches(q).length;
  if (c.kind === 'phone') return Math.max(sampleMatches(q).length, 0);
  const base = c.kind === 'zip' ? 312 : c.kind === 'name' || c.kind === 'text' || c.kind === 'partial-email' ? nameCount(c.value) : 0;
  // Once a search is down to a page of people, the count is exactly the rows shown, never an estimate.
  const rows = sampleMatches(q, clues).length, est = narrowed(base, clues);
  return est <= 25 ? rows : Math.max(rows, est);
}

// ---------- one customer in full ----------
export const orders = [
  { number: '00035800', at: daysAgo(2), status: 'Approved', stage: 1, total: 317.16, items: ['Summit rain shell', 'Trek socks 3-pack ×2', 'Merino tee'], ship: 'Ground to Austin, TX', open: true },
  { number: '00035793', at: daysAgo(9), status: 'Waiting to Fulfill', stage: 2, total: 212.16, items: ['Trail runner', 'Headlamp 400'], ship: '2-Day Express to Austin, TX', open: true, exception: 'Fulfillment order could not be allocated' },
  { number: '00035786', at: daysAgo(38), status: 'Fulfilled', stage: 4, total: 215.41, items: ['Ridge 28L daypack', 'Insulated bottle 1L ×2'], ship: 'Delivered Sep 7', open: false },
  { number: '00035779', at: daysAgo(120), status: 'Fulfilled', stage: 4, total: 114.70, items: ['Alpine fleece'], ship: 'Delivered Jun 17', open: false },
];
export const STAGES = ['Placed', 'Approved', 'Fulfilling', 'Shipped', 'Delivered'];
export const cases = [
  { number: '00001042', subject: 'Change delivery address', status: 'Working', open: true, at: daysAgo(1), order: '00035800', owner: 'Dana Agent', channel: 'Web', priority: 'High',
    note: 'Avery moved and needs order 00035800 to ship to the new address. Called back and confirmed the details.' },
  { number: '00001001', subject: 'Question about sizing', status: 'Closed', open: false, at: daysAgo(40), order: null, owner: 'Lee Morgan', channel: 'Email', priority: 'Low', note: 'Sent the size chart; customer is happy.' },
  { number: '00000980', subject: 'Gift receipt request', status: 'Closed', open: false, at: daysAgo(118), order: '00035779', owner: 'Lee Morgan', channel: 'Email', priority: 'Medium', note: 'Gift receipt emailed.' },
];
export const exceptions = [
  { category: 'Fulfillment', status: 'New', open: true, count: 2, order: '00035793', at: daysAgo(8), message: 'Fulfillment order could not be allocated', priority: 'High' },
  { category: 'Payment', status: 'Resolved', open: false, count: 1, order: '00035786', at: daysAgo(37), message: 'Payment capture was declined, then retried', priority: 'Medium' },
];
export const conversations = [
  { kind: 'case', title: 'Change delivery address', at: daysAgo(1), who: 'Dana Agent', channel: 'Case 00001042', open: true },
  { kind: 'chat', title: 'Chat about order 00035800', at: daysAgo(1.1), who: 'Dana Agent', channel: 'Chat',
    lines: [['Avery', 'I moved last week. Can order 00035800 go to my new address?'], ['Dana Agent', "I've opened a case and I'll take care of it today."]] },
  { kind: 'messaging', title: 'Is 00035793 still on track?', at: daysAgo(6), who: 'Lee Morgan', channel: 'SMS', lines: [['Avery', 'Hi, is order 00035793 still on track?'], ['Lee Morgan', 'It is! It should arrive in 2 days.']] },
  { kind: 'email', title: 'Re: Your order 00035793', at: daysAgo(12), who: 'Avery Chen', channel: 'Email', lines: [['Avery', 'Could you check whether I can still use my Gold discount on my next order?']] },
  { kind: 'call', title: 'Inbound call, 4 min', at: daysAgo(20), who: 'Priya Shah', channel: 'Phone' },
  { kind: 'case', title: 'Question about sizing', at: daysAgo(40), who: 'Lee Morgan', channel: 'Case 00001001' },
];
// Everything that happened, newest first: orders, fulfilment, money, cases, conversations.
export const events = [
  { at: daysAgo(1.02), kind: 'case', title: 'Case opened: change delivery address', detail: 'Case 00001042, high priority', tone: 'open' },
  { at: daysAgo(1.1), kind: 'chat', title: 'Chat with Dana Agent', detail: '“I moved last week. Can order 00035800 go to my new address?”', tone: 'neutral' },
  { at: daysAgo(2.3), kind: 'order', title: 'Ordered 00035800', detail: 'Summit rain shell, Trek socks 3-pack ×2, Merino tee', amount: 317.16, tone: 'neutral' },
  { at: daysAgo(6.15), kind: 'messaging', title: 'SMS with Lee Morgan', detail: '“Is order 00035793 still on track?”', tone: 'neutral' },
  { at: daysAgo(8.4), kind: 'exception', title: 'Fulfillment exception on 00035793', detail: 'Fulfillment order could not be allocated ×2', tone: 'warn' },
  { at: daysAgo(9.2), kind: 'order', title: 'Ordered 00035793', detail: 'Trail runner, Headlamp 400', amount: 212.16, tone: 'neutral' },
  { at: daysAgo(12.6), kind: 'email', title: 'Email from Avery', detail: '“Can I still use my Gold discount?”', tone: 'neutral' },
  { at: daysAgo(20.3), kind: 'call', title: 'Call with Priya Shah', detail: '4 minutes, resolved', tone: 'neutral' },
  { at: daysAgo(35.5), kind: 'delivery', title: 'Delivered 00035786', detail: 'UPS, left at front door', tone: 'done' },
  { at: daysAgo(37.1), kind: 'refund', title: 'Payment retried on 00035786', detail: 'Capture declined, then succeeded', tone: 'done' },
  { at: daysAgo(38.7), kind: 'order', title: 'Ordered 00035786', detail: 'Ridge 28L daypack, Insulated bottle 1L ×2', amount: 215.41, tone: 'neutral' },
  { at: daysAgo(40.2), kind: 'case', title: 'Case closed: question about sizing', detail: 'Case 00001001', tone: 'done' },
  { at: daysAgo(118.4), kind: 'case', title: 'Case closed: gift receipt request', detail: 'Case 00000980', tone: 'done' },
  { at: daysAgo(120.6), kind: 'order', title: 'Ordered 00035779', detail: 'Alpine fleece', amount: 114.70, tone: 'neutral' },
];

// ---------- people waiting to be helped (the inbound queue) ----------
export const inbound = [
  { id: 'in1', channel: 'Phone', from: '+1 (512) 555-0110', waited: 34, said: 'IVR: “Where is my order?”', matches: [{ person: avery, on: 'Phone number', sure: true }] },
  { id: 'in2', channel: 'Chat', from: 'jordan.diaz@example.com', waited: 75, said: '“Hi, my down vest still hasn’t shipped.”', matches: [{ person: jordan, on: 'Email', sure: true }] },
  { id: 'in3', channel: 'Email', from: 'casey.n@gmail.com', waited: 1260, said: 'Subject: “Re: Order 00035786, item damaged”', matches: [{ person: avery, on: 'Order 00035786', sure: false, why: 'The order belongs to Avery Chen, but the email is from a different address.' }] },
  { id: 'in4', channel: 'Phone', from: '+1 (312) 555-0190', waited: 12, said: 'IVR: “Change an order”', matches: [northwind, pat].map((person) => ({ person, on: 'Phone number', sure: false, why: 'A shared business line: the company and its buyer both use it. Ask who’s calling.' })) },
  { id: 'in5', channel: 'Chat', from: 'Guest', waited: 140, said: '“This is Jennifer Smith, I need to return a jacket.”', matches: [], name: 'Jennifer Smith' },
];

export const money = (v, d = 2) => Number(v).toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: d, minimumFractionDigits: d });
export const count = (n) => Number(n).toLocaleString();
export const ago = (iso) => {
  const m = (Date.now() - new Date(iso)) / 60000;
  return m < 60 ? `${Math.max(1, Math.round(m))} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : m < 2 * 1440 ? 'yesterday' : m < 60 * 1440 ? `${Math.round(m / 1440)} days ago` : `${Math.round(m / 43200)} months ago`;
};
export const day = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
