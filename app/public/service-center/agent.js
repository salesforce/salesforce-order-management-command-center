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
// Agentforce in OM Service Console: the Agentforce panel (agent-panel.js, the console's), told what's on screen, and able to take the
// person to a screen or open an action filled in (agent-fill.js reads its steps out of a reply). The agent's own actions are
// all reads, as in the console. The person chooses which proposals to open, then uses the page's Preview, confirmation and Submit.
// What goes out with each question is record Ids, the screen's name, and facts with no names, emails, phones or addresses:
// products, statuses, amounts, what each action allows, the store's policies, the org's reason picklists, the customer's
// standing (value, loyalty, returns) and their latest conversations by Id, for the agent to read itself.
import { S, hooks, h, mount, money, money0, num, date, handOff, sleep, toast, rowsTable } from './ui.js';
import { ACTIONS, availableActions, policyBlocked, fillNext, FILL_TIMED_OUT, panelWhy, approval } from './order.js';
import { destinations } from './money.js';
import { lookup, lookCard, summary, FOLLOW_UP } from './agent-look.js';
import { FILLS, RECORD_FILLS, recordNounText, fillLabel, recordFillLabel, parseDirectives, goHash, findTarget, nextPress, fillLines } from './agent-fill.js';
import { fillRecordAction, recordApproval, recordOpen } from './record-actions.js';
import { policyRule } from '../shared/data/om-rules.js';
import { shipStates, isAddressRef } from './ship-tos.js';
import { ID, hashOf, OPEN, sameId } from './routes.js';
import { t } from './i18n.js';
import { OM_BUDGET } from '../shared/agent/agent-panel.js';

export async function mountServiceAgent({ demo = false, current }) {
  const [m, d] = await Promise.all([import('../shared/agent/agent-panel.js'), demo ? import('./agent-demo.js') : null]);
  if (!current()) return;
  const listeners = new AbortController();
  const agent = m.mountAgent({ text: panelText(), j: hooks.j, getContext: context, demo, demoReply: d?.demoReply, onSignedOut: () => hooks.gate({}), root: document.getElementById('app'),
    directives: { parse: parseDirectives, capture: captureScope, canAutoRun: (it) => it.kind === 'look', run, mount: drawCard, followUp },
    // A record Agentforce names by link opens on its page: the customer, an order, or a record page OM Service Console has.
    records: { canOpen: (o) => opensRecord(o, S.cust?.id), open: async (o, id, current) => {
      const note = await go(recordDestination(o, id), current);
      if (note) toast(note);
    } } });
  const changed = () => { if (current()) agent.contextChanged(); };
  hooks.agentChanged = changed;
  // A question from a button on the page (Diagnose on an exception), with the records it's about.
  hooks.askAgent = (text, focus = null) => {
    if (!current()) return;
    S.agentFocus = focus && { ...focus, screen: screenOf() };
    agent.ask(text);
  };
  document.addEventListener('keydown', (e) => {
    if (current() && e.key.toLowerCase() === 'a' && !e.metaKey && !e.ctrlKey && !e.altKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) agent.toggle();
  }, { signal: listeners.signal });
  return (endSession) => {
    listeners.abort();
    if (hooks.agentChanged === changed) {
      delete hooks.agentChanged;
      delete hooks.askAgent;
    }
    return agent.dispose(endSession);
  };
}

// Whether a record Agentforce links to opens here: the customer, an order (go() finds its customer), or a record page, which
// opens under the open customer, so with none open (Find) it shows as its name rather than a button that does nothing.
export const opensRecord = (obj, cust) => OPEN.has(obj) && (obj === 'Account' || obj === 'OrderSummary' || !!cust);

// The panel's own words (agent-panel.js's TEXT), in the person's language.
const panelText = () => ({
  open: t('agent.panel.open'), badge: t('agent.panel.badge'), title: t('agent.panel.title'), newChat: t('agent.panel.newChat'), close: t('common.close'), context: t('agent.panel.context'),
  sentWith: t('agent.panel.sentWith'), sentWithFacts: t('agent.panel.sentWithFacts'), placeholder: t('agent.panel.placeholder'), placeholderOm: t('agent.panel.placeholderOm'),
  message: t('agent.panel.message'), send: t('agent.panel.send'), thinking: t('agent.panel.thinking'), retry: t('agent.panel.retry'), signIn: t('agent.panel.signIn'), hiOm: t('agent.panel.hi'),
  guard: t('agent.panel.guard', { actions: '{actions}' }), noAnswer: t('agent.panel.noAnswer'), checkFailed: t('agent.panel.checkFailed', { message: '{message}' }), noReply: t('agent.panel.noReply'),
  didntWork: t('agent.panel.didntWork'), setup: t('agent.panel.setup'),
  errors: { auth: t('agent.panel.err.auth'), missing: t('agent.panel.err.missing'), unavailable: t('agent.panel.err.unavailable'), forbidden: t('agent.panel.err.forbidden'), scope: t('agent.panel.err.scope'), credits: t('agent.panel.err.credits') },
});

// ---------- what's on screen ----------
const screenOf = () => (!S.cust ? 'find' : S.oobo ? 'new-order' : S.rec ? 'record' : S.order ? `order-${S.order.view || 'details'}` : S.tab || 'customer');
// i18n:agent-english begin (what the agent reads stays English; test/i18n-packs.test.mjs skips it)
const SCREEN_TEXT = { find: 'Find a customer', customer: 'the customer’s page', orders: 'their orders', cases: 'their cases', exceptions: 'their process exceptions', conversations: 'their conversations',
  'new-order': 'a new order on their behalf', record: 'a record page', 'order-details': 'an order', 'order-activity': 'an order’s activity', 'order-timeline': 'an order’s timeline' };
// The same screens as the row at the top of the panel shows them (the facts above stay English: they go to the agent).
const SCREEN_LABEL = { find: 'agent.screen.find', customer: 'agent.screen.customer', orders: 'agent.screen.orders', cases: 'agent.screen.cases', exceptions: 'agent.screen.exceptions', conversations: 'agent.screen.conversations',
  'new-order': 'agent.screen.newOrder', record: 'agent.screen.record', 'order-details': 'agent.screen.order', 'order-activity': 'agent.screen.orderActivity', 'order-timeline': 'agent.screen.orderTimeline' };
const screenLabel = (screen) => (Object.hasOwn(SCREEN_LABEL, screen) ? t(SCREEN_LABEL[screen]) : String(screen).replace(/^./, (x) => x.toUpperCase()));
const short = (v) => String(v ?? '').replace(/["\n]+/g, ' ').trim().slice(0, 60);
const daysAgo = (at) => { const n = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 864e5)); return n === 0 ? 'today' : n === 1 ? '1 day ago' : `${num(n)} days ago`; };

// Who the customer is to the store, from the figures the customer page shows (customer.js brief()): what they've spent and
// how they rank, their loyalty tier, and how much they return. Never a name or a membership number.
function standing(c) {
  const v = c.acct?.value, r = c.acct?.returns, m = c.acct?.loyalty?.members?.[0], out = [];
  if (v?.orders) {
    const rk = v.rank?.spend;
    out.push(`Customer value: ${num(v.orders)} ${v.orders === 1 ? 'order' : 'orders'}${v.first ? ` since ${date(v.first)}` : ''}, ${money0(v.spend)} spent${v.aov ? `, ${money0(v.aov)} on average` : ''}`);
    const when = [rk?.pos && `#${num(rk.pos)}${rk.capped ? '+' : ''} of ${num(rk.of)} shoppers by spend this year`, v.last && `last ordered ${daysAgo(v.last)}`].filter(Boolean);
    if (when.length) out.push(`Customer standing: ${when.join(', ')}`);
  }
  if (m) {
    const tier = m.tiers?.[0]?.LoyaltyTier?.Name, points = m.points?.[0]?.PointsBalance;
    out.push(`Customer loyalty: ${[tier ? `${short(tier)} tier in ${short(m.Program?.Name || 'the loyalty program')}` : `member of ${short(m.Program?.Name || 'the loyalty program')}`,
      points != null && `${num(points)} points`, m.MemberStatus && !/^active$/i.test(m.MemberStatus) && `membership ${short(m.MemberStatus)}`].filter(Boolean).join(', ')}`);
  }
  if (r) out.push(!r.n ? 'Customer returns: has never returned anything' : `Customer returns: ${r.n} ${r.n === 1 ? 'return' : 'returns'}${r.rate != null ? `, ${Math.round(r.rate * 1000) / 10}% of spend` : ''}${r.reasons?.[0]?.key ? `, most often ${short(r.reasons[0].key)}` : ''}`);
  return out;
}
// The latest conversations, newest first, by Id for the agent to read itself: their kind, when, which way an email went and
// the case they're on. Never a subject or a snippet: those are free text.
const CONV_WORD = { chat: 'chat', messaging: 'messaging session', email: 'email', call: 'call', case: 'case' };
function conversationRows(c) {
  const parts = (c.conv?.items || []).filter((x) => ID.test(x.id || '') && x.at).slice(0, 3).map((x) => `${CONV_WORD[x.kind] || 'contact'} Id ${x.id} ${daysAgo(x.at)}`
    + `${x.kind === 'email' ? (x.incoming ? ' from the customer' : ' to the customer') : ''}${x.kind === 'case' && x.ref ? ` (case ${short(x.ref)})` : x.case?.number ? ` on case ${short(x.case.number)}` : ''}`);
  return chunked('Latest conversations, newest first: ', parts).map((r) => r.text);
}

// What's on screen goes in groups, in this order, until OM_BUDGET runs out: the head (the screen, the open record or order
// and what it can do, the last lookup, the customer's orders, cases and exceptions) always; then what's open (the open
// action's entries, a record page's list rows, a new order's lines); the order's items; its fulfillment orders and their
// items; its return orders and their lines; the rest (reasons, policies, locations, money). A group that doesn't fit ends
// with "N more <kind>: Ids …" (or how to name them), for the agent to read itself, so each group keeps room for that line.
// A fact is at most 160 characters (agent-panel.js cleanFact), so a long list of items is split into several.
const MORE_LEN = 160;
// The most saved addresses named for a new ship-to: the head always goes out whole, so it stays a few facts long.
const ADDR_MAX = 6;
// The customer's addresses as Edit's new ship-to names them ("address"): each one's ref and kind, in the list's order. The
// default, the account's own (account:shipping / account:billing, or an entry that's the same address) and past ship-tos (this
// order's included) are never cut; the others fill what's left of ADDR_MAX, and a cut list says how many more the card has.
function addressParts(list, groups) {
  const own = new Set(['account:shipping', 'account:billing']), shipTos = (groups || []).map((g) => g.id).filter(Boolean);
  const kept = (x) => x.isDefault || x.source === 'Recent order' || [x.ref, ...(Array.isArray(x.refs) ? x.refs : [])].some((r) => own.has(r) || shipTos.some((g) => sameId(g, r)));
  const ok = (list || []).filter((x) => isAddressRef(x.ref)), room = Math.max(0, ADDR_MAX - ok.filter(kept).length);
  let others = 0;
  const shown = ok.filter((x) => kept(x) || others++ < room);
  const parts = shown.map((x) => `${x.ref} (${short(x.source) || 'Saved'}${x.isDefault ? ', default' : ''})`);
  if (shown.length < ok.length) parts.push(`${ok.length - shown.length} more: the person picks them in the card`);
  return parts;
}
export function packFacts(groups, budget = OM_BUDGET) {
  const out = [];
  let used = 0;
  const cost = (x) => x.length + (out.length ? 2 : 0), put = (x) => { used += cost(x); out.push(x); };
  const live = groups.map((g) => ({ ...g, rows: (g.rows || []).filter((r) => r?.text) }));
  live.forEach((g, i) => {
    if (g.kind === 'head') return g.rows.forEach((r) => put(r.text));
    const later = live.slice(i).filter((x) => x.kind !== 'head' && x.kind !== 'rest' && x.rows.length).length, room = budget - (MORE_LEN + 2) * later;
    let n = 0;
    while (n < g.rows.length && used + cost(g.rows[n].text) <= (g.kind === 'rest' ? budget : room)) put(g.rows[n++].text);
    if (n === g.rows.length || g.kind === 'rest') return;
    const left = g.rows.slice(n), ids = [...new Set(left.map((r) => r.id).filter(Boolean))];
    let more = `${ids.length || left.length} more ${g.kind}: ${ids.length ? 'Ids ' : 'name them by product name or SKU'}`;
    if (ids.length) { const list = []; for (const id of ids) { if (`${more}${[...list, id].join(',')}`.length > MORE_LEN) break; list.push(id); } more += list.join(','); }
    if (used + cost(more) <= budget) put(more);
  });
  return out;
}
// The last lookup's summary as facts a fact's length each, split where its parts are ("; "), so Agentforce gets all of it.
function lookFacts(text) {
  const out = [];
  let cur = '';
  for (const part of String(text).split('; ')) {
    const next = cur ? `${cur}; ${part}` : out.length ? `Last lookup, continued: ${part}` : part;
    if (cur && next.length > MORE_LEN) { out.push(cur); cur = `Last lookup, continued: ${part}`; } else cur = next;
    while (cur.length > MORE_LEN) { const at = cur.lastIndexOf(' ', MORE_LEN - 1); out.push(cur.slice(0, at > 40 ? at : MORE_LEN)); cur = `Last lookup, continued: ${cur.slice(at > 40 ? at + 1 : MORE_LEN)}`; }
  }
  if (cur) out.push(cur);
  return out;
}
// What the next question carries about a lookup: its summary, or nothing when it failed or handed off (so no earlier
// answer is repeated as if it were this one's).
export const lastLook = (customer, r) => { const text = summary(r); return text ? { customer, text } : null; };
// "FO 0042 items: Headlamp 400 ×2, …" split so no fact is longer than a fact may be.
function chunked(prefix, parts, id = null, sep = ', ') {
  const rows = [];
  let cur = [];
  for (const x of parts) {
    if (cur.length && `${prefix}${[...cur, x].join(sep)}`.length > MORE_LEN) { rows.push({ text: `${prefix}${cur.join(sep)}`, id }); cur = []; }
    cur.push(x);
  }
  if (cur.length) rows.push({ text: `${prefix}${cur.join(sep)}`, id });
  return rows;
}
const facts = (...xs) => xs.flat().filter(Boolean).map((x) => (typeof x === 'string' ? { text: x } : x));

// What the open action has entered: quantities by item, added products, replacements. Edit's `add` is a list; Swap's is its
// one replacement. Edit's new ship-tos say where each one's address came from (a saved address's ref), never what it is.
const STORE_WORD = { asking: 'asking', priced: 'priced', untaxed: 'no tax', failed: 'failed', none: 'not asked' };
function panelRows(p, d) {
  if (!p?.f) return [];
  const nameOf = (id) => d.lines.find((l) => l.id === id)?.name || (d.fulfillment || []).flatMap((x) => x.lines || []).find((l) => l.id === id)?.name || null;
  const qty = Object.entries(p.f.qty || {}).filter(([, v]) => Number(v) > 0).map(([id, v]) => `${short(nameOf(id) || id)} ×${Number(v)}`);
  const ships = p.kind === 'edit' ? shipStates(p, d).map((x) => `New ship-to ${x.ref}: address ${x.from ? `from ${isAddressRef(x.from) ? x.from : 'a saved address'}` : x.complete ? 'typed' : 'missing'}, `
    + `${x.moved} moved, ${x.added} added, store ${STORE_WORD[x.store] || 'not asked'}`) : [];
  return [...chunked(`Entered in ${p.kind}: `, qty), ...ships,
    ...[].concat(p.f.add || []).map((a) => `Added in ${p.kind}: ${short(a.name)} ×${a.quantity}${a.unitPrice != null ? ` ${money(a.unitPrice)}` : ''}`),
    ...(p.f.repl || []).map((x) => `Replacement in ${p.kind}: ${short(x.name)}${x.sku ? ` SKU ${short(x.sku)}` : ''} ×${x.quantity}`)].map((x) => (typeof x === 'string' ? { text: x } : x));
}
// A record page's lists, a row each: its title (not a case's: its subject is free text), what the page shows beside it, and
// the record's Id for the agent to read.
function recordRows(rec) {
  return (rec.related || []).flatMap((l) => (l.rows || []).map((row) => {
    const isCase = l.key === 'cases' || row.open?.obj === 'Case';
    const bits = [isCase ? null : row.title, ...(row.sub || []), row.status, row.qty != null ? `×${row.qty}` : null, row.amount != null ? money(row.amount, row.cur || undefined) : null, row.at ? date(row.at) : null];
    return { text: `${short(l.label)}: ${bits.filter((x) => x != null && x !== '').map(short).join(' ')}`, id: row.open?.id || null };
  }));
}
// A new order's lines, with their options and the stock New order shows.
// How the customer can pay, and where a Pay Now link stands: its number and status, never its address. Agentforce never makes or
// disables a link: the person does, on the page (paylink.create and paylink.disable aren't fill actions).
const payRows = (o) => {
  const st = o.stores?.stores?.find((x) => x.id === o.storeId);
  if (!st?.payment) return [];
  return [{ text: `New order payment choices: ${st.payLink ? 'card, link' : 'card'}${st.payLink ? `; chosen: ${o.pay === 'link' ? 'link' : 'card'}` : ''}` },
    ...(o.link ? [{ text: `New order payment link ${short(o.link.number)}: ${o.link.status}, expires ${o.link.expires}. The items, store, address and delivery are held while it is open` }] : [])];
};
function newOrderRows(o) {
  return [...payRows(o), ...(o.lines || []).map((l) => {
    const st = l.sku && o.stock?.bySku?.[l.sku], values = Object.entries(l.values || {}).map(([k, v]) => `${short(k)} ${short(v)}`).join(' ');
    return { text: `New order line: ${short(l.name)}${l.sku ? ` SKU ${short(l.sku)}` : ''}${values ? ` ${values}` : ''} ×${l.quantity}${l.price != null ? ` ${money(l.price)}` : ''}${st?.known ? `, ${st.qty} in stock` : st && !st.known ? ', not stocked' : ''}` };
  })];
}

export function context() {
  const c = S.cust, screen = screenOf();
  if (!c) return { view: 'som', customer: null, label: screenLabel('find'), fields: { screen }, facts: ['Screen: Find a customer. No customer is open yet.'], local: { screen }, prompts: [t('agent.sug.whatCanIDo'), t('agent.sug.whyStuck'), t('agent.sug.diagnoseOpen')] };
  const so = S.order, d = so?.data, o = d?.order, p = S.panel && S.panel.orderId === o?.Id ? S.panel : null;
  const focus = S.agentFocus?.screen === screen ? S.agentFocus : null;
  const head = [`Screen: ${SCREEN_TEXT[screen] || screen}${S.rec?.data ? ` (${S.rec.data.label} ${short(S.rec.data.title)})` : ''}`];
  const open = [], items = [], fos = [], ros = [], rest = [];
  if (S.agentLook?.customer === c.id) head.push(...lookFacts(S.agentLook.text)); // what the last lookup card showed, all of it
  const os = c.svc?.orders || [];
  if (os.length) head.push(`Recent orders: ${os.slice(0, 3).map((x) => `${x.OrderNumber} (Id ${x.Id}) ${x.Status}${x.exceptions?.length ? ', exceptions' : ''}`).join('; ')}`);
  if (c.cases?.open) head.push(`Open cases: ${c.cases.open}`);
  head.push(...standing(c), ...conversationRows(c));
  const excGroups = d ? d.exceptions?.groups || [] : c.exc?.groups || [];
  for (const g of excGroups.filter((x) => x.open).slice(0, 4)) head.push(`Open exception: ${g.category || 'Uncategorized'} on order ${g.order?.number || ''}${g.count > 1 ? `, ${g.count} times` : ''}, ${g.status}, Ids ${g.rows.slice(0, 3).map((r) => r.id).join(',')}`);
  if (excGroups.some((x) => x.open)) head.push('Each exception takes exstatus, exnote and excase on its record: name it with "record": its Id');
  // A record page: what its own actions can do now, with the statuses each offers, then the rows of its lists.
  const rec = S.rec?.data;
  if (rec) {
    head.push(`Open record: ${rec.label}${rec.obj === 'Account' ? '' : ` ${short(rec.title)}`} (Id ${rec.id}), status ${rec.status || 'none'}${rec.order ? `, on order ${rec.order.number}` : ''}`);
    const acts = recordOpen(rec);
    head.push(`Actions open on this record: ${acts.map((x) => `${x.kind} (${x.label}${x.statuses.length ? `: ${x.statuses.join(', ')}` : ''})`).join('; ') || 'none'}`);
    if (rec.obj === 'ProcessException') {
      const tied = rec.edit?.values?.CaseId, openCases = (c.cases?.cases || []).filter((x) => !x.IsClosed);
      head.push(`Tied to a case: ${tied ? `yes, ${openCases.find((k) => k.Id === tied)?.CaseNumber || 'one'} (Id ${tied})` : 'no'}`);
      if (openCases.length) head.push(`The customer’s other open cases (not tied to this exception): ${openCases.filter((k) => k.Id !== tied).slice(0, 5).map((k) => `${k.CaseNumber} (Id ${k.Id}) ${k.Status}${k.Priority ? `, ${k.Priority}` : ''}`).join('; ')}`);
    }
    open.push(...recordRows(rec));
  }
  if (S.oobo) open.push(...newOrderRows(S.oobo));
  let fo = [], ro = [];
  if (d) {
    const a = availableActions(d);
    head.push(`Open order ${o.OrderNumber} (Id ${o.Id}): ${o.Status}, ${money(o.GrandTotalAmount)}, placed ${date(o.OrderedDate || o.CreatedDate)}${d.store ? `, store type ${d.store.type || 'unknown'}` : ''}${d.managed ? '' : ', not managed by Order Management'}`);
    head.push(`Actions open on this order: ${a.order.map((k) => `${k} (${FILLS[k].label})`).join(', ') || 'none'}`);
    // What a policy keeps off that list, and why, one line a policy (a return policy closes return, rma and exchange together).
    const off = policyBlocked(d);
    for (const why of new Set(off.map((x) => x.why))) {
      const ks = off.filter((x) => x.why === why), text = `Not open on this order: ${ks.map((x) => x.k).join(', ')}. ${why}`;
      head.push(ks[0].policy && text.length + ks[0].policy.length + 3 <= MORE_LEN ? `${text} (${ks[0].policy})` : text);
    }
    // Edit order can lower a quantity, which is the same cancel: Agentforce offered it in its place every time (2026-10-27). The page
    // and the gate refuse it now; a swap goes only with the person's override (policyCheck in om-rules.js).
    const noCancel = off.some((x) => x.k === 'cancel');
    if (noCancel) head.push('The cancel policy covers Edit order and Swap an item too: a lower quantity is a cancel. A swap needs the person to override it on its panel');
    // An item's "can cancel" and "return" are Order Management's; when the action isn't open, the item says so instead.
    const closed = (ks, n, word) => (n > 0 && !ks.some((k) => a.order.includes(k)) ? `${word} not open` : null);
    if (p) head.push(`Open action: ${p.kind}${p.target ? ` on ${(d.fulfillment || []).concat(d.returns || []).find((x) => x.id === p.target)?.number || p.target}` : ''}${p.preview ? ', previewed and waiting for the person' : ''}`);
    // The customer's saved addresses and past ship-tos once they're read, by the reference Edit's new ship-to takes as its
    // "address" and their kind: never a street, city or postal code. The page fills the card in from that record (agent-fill.js).
    const saved = addressParts(c.addr?.list, d.groups);
    if (saved.length && a.order.includes('edit')) head.push(...chunked(`Addresses for a new ship-to (edit's "address"): `, saved, null, '; ').map((r) => r.text));
    // Amounts and credit types only: never a payment method's label.
    const paid = destinations(d).reduce((sum, x) => sum + x.refundable, 0), owed = Number(p?.preview?.raw?.preview?.required) || 0;
    if (owed > 0.005) head.push(`This change costs ${money(owed)} more than the customer has paid. After Submit the person takes the payment on a card`);
    // What the order is missing or owed back (its money), as amounts; Take the payment and Finish a refund are its fixes.
    const m = d.money, back = (m?.memo || 0) + (m?.excess || 0);
    // An exchange order's return pays for part of it: Order Management counts that as owed, but it's never missing.
    if (m?.exchange?.covers > 0.005) head.push(`Exchange order: its return order ${m.exchange.returnOrderId} pays ${money(m.exchange.covers)} of it, so that isn't missing`);
    if (m?.missing > 0.005) head.push(`Money missing on this order: ${money(m.missing)}`);
    if (back > 0.005) head.push(`Refund needed on this order: ${money(back)}`);
    open.unshift(...panelRows(p, d));
    // A bundle is one item, its parts named with it (fillLines), and what it can do is the whole bundle's.
    const kitOf = (l) => (d.bundles || []).find((b) => b.id === l.id);
    const parts = (b) => `, a bundle with ${b.parts.map((x) => `${x.per == null ? `${d.lines.find((y) => y.id === x.id)?.qty ?? 1} ${short(x.name)} (once an order)` : `${x.per} ${short(x.name)}`}`).join(', ')}, each bundle`;
    for (const l of fillLines(d)) items.push({ text: `Item "${short(l.name)}"${l.sku ? ` SKU ${short(l.sku)}` : ''}${kitOf(l) ? parts(kitOf(l)) : ''}: ${l.qty} × ${money(l.unitPrice)}, ${l.status}; ${closed(['cancel'], l.cancelable, 'cancel') || `can cancel ${l.cancelable ?? 0}`}, ${closed(['return', 'rma', 'exchange'], l.returnable, 'return') || `return ${l.returnable ?? 0}`}${l.toFulfill ? `, unrouted ${l.toFulfill}` : ''}${l.toReship ? `, reship ${l.toReship}` : ''}${l.editable ? (noCancel ? ', editable (its price, not its quantity)' : ', editable') : ''}` });
    for (const tx of d.fulfillment || []) {
      const kinds = a.fo.find((x) => x.t.id === tx.id)?.kinds || [];
      fos.push({ text: `Fulfillment order ${tx.number} (Id ${tx.id}): ${tx.status}${tx.location ? ` at ${short(tx.location)}` : ''}${tx.reship ? ', a reship' : ''}; actions: ${kinds.join(', ') || 'none'}`, id: tx.id },
        ...chunked(`FO ${tx.number} items: `, (tx.lines || []).map((l) => `${short(l.name)} ×${l.qty}`), tx.id));
    }
    for (const tx of d.returns || []) {
      const kinds = a.ro.find((x) => x.t.id === tx.id)?.kinds || [];
      ros.push({ text: `Return order ${tx.number} (Id ${tx.id}): ${tx.status}; actions: ${kinds.join(', ') || 'none'}`, id: tx.id },
        ...chunked(`RO ${tx.number} lines: `, (tx.lines || []).map((l) => `${short(l.name)} expected ${l.expected ?? 0} received ${l.received ?? 0} returned ${l.returned ?? 0}${l.reason ? ` ${short(l.reason)}` : ''}`), tx.id));
    }
    // Each action offers its own change reasons, so the agent picks from the list the panel shows.
    for (const [action, list] of Object.entries(d.reasonsFor || { all: d.reasons })) if (list?.length) rest.push(`${action === 'all' ? 'Change' : `${action[0].toUpperCase()}${action.slice(1)}`} reasons: ${list.join(', ')}`);
    if (d.returnReasons?.length) rest.push(`Return reasons: ${d.returnReasons.join(', ')}`);
    // The store's policies, so a proposal stays inside them (one that blocks also keeps its action out of the list above).
    const pols = Object.values(d.policy || {}).filter(Boolean);
    if (pols.length) rest.push(`Policies: ${pols.map((x) => `${policyRule(x, { money })} (${x.enforce === 'warn' ? 'warns' : 'blocks'})`).join('; ')}`);
    if (d.locations?.length) rest.push(`Locations: ${d.locations.slice(0, 8).map((l) => short(l.name)).join(', ')}`);
    if (d.payments?.length) rest.push(`Refundable to the customer’s payment methods: ${money(paid)}`);
    if (d.creditTypes?.length) rest.push(`Credit types: ${d.creditTypes.slice(0, 8).map(short).join(', ')}`);
    fo = (d.fulfillment || []).map((x) => x.id); ro = (d.returns || []).map((x) => x.id);
  }
  const packed = packFacts([{ kind: 'head', rows: facts(head) }, { kind: 'rows', rows: open }, { kind: 'items', rows: items }, { kind: 'fulfillment', rows: fos }, { kind: 'returns', rows: ros }, { kind: 'rest', rows: facts(rest) }]);
  const label = d ? `${t('agent.label.order', { n: o.OrderNumber, status: o.Status })}${p ? ` · ${t('agent.label.actionOpen', { action: fillLabel(p.kind) })}` : ''}` : rec ? `${rec.label} ${rec.title || ''}${S.rec.act ? ` · ${t('agent.label.actionOpen', { action: recordFillLabel(S.rec.act.kind) })}` : ''}` : screenLabel(screen);
  return {
    view: 'som', customer: c.id, label, facts: packed,
    who: c.svc?.account?.Name || c.acct?.account?.Name, // shown in the panel's context row; never sent
    fields: { Account: c.id, OrderSummary: o?.Id || focus?.OrderSummary || rec?.order?.id, FulfillmentOrder: rec?.obj === 'FulfillmentOrder' ? [rec.id] : fo.slice(0, 5), ReturnOrder: rec?.obj === 'ReturnOrder' ? [rec.id] : ro.slice(0, 5),
      Case: (d?.cases || []).filter((x) => !x.IsClosed).map((x) => x.Id).slice(0, 5),
      ProcessException: rec?.obj === 'ProcessException' ? [rec.id] : focus?.ProcessException || excGroups.filter((g) => g.open).flatMap((g) => g.rows.slice(0, 2).map((r) => r.id)).slice(0, 6), screen, action: p?.kind || S.rec?.act?.kind || null },
    local: { screen }, // for the demo agent only; never sent
    prompts: suggestions(c, d, rec, excGroups), // the chips under the chat; never sent
    brief: briefOn(so, d, rec, c), // what Agentforce's first question is about; asked as typed
  };
}
// i18n:agent-english end
// The order or the record on screen, once it has loaded (nothing while it loads, so the customer's brief doesn't go first);
// elsewhere the panel's own, the customer.
function briefOn(so, d, rec, c) {
  const customer = { key: c.id, text: t('agent.brief.customer') };
  if (S.oobo) return customer;
  if (S.rec) return rec ? { key: rec.id, text: t('agent.brief.record', { noun: rec.label.toLowerCase() }) } : null;
  if (so) return d ? { key: d.order.Id, text: t('agent.brief.order') } : null;
  return customer;
}

// ---------- what to suggest ----------
// Four questions at most for the screen it's on, from what can be done there now: the record's own actions on a record page,
// the order's open actions on an order. Each is asked as typed, so it goes out with the same context as any question.
export function suggestions(c, d, rec, excGroups = []) {
  const out = [], add = (x) => { if (x && !out.includes(x)) out.push(x); };
  const openExc = excGroups.some((g) => g.open);
  if (rec) {
    const acts = new Map(recordOpen(rec).map((x) => [x.kind, x])), next = (k, re) => acts.get(k)?.statuses.find((x) => re.test(x));
    if (rec.obj === 'ProcessException') {
      add(t('agent.sug.diagnoseException'));
      if (acts.has('exstatus') && next('exstatus', /resolv/i)) add(t('agent.sug.resolve'));
      if (acts.has('excase') && !rec.edit?.values?.CaseId) add(t('agent.sug.openCase'));
      if (acts.has('exnote')) add(t('agent.sug.addNote'));
    } else if (rec.obj === 'FulfillmentOrder') {
      add(t('agent.sug.whenGet'));
      const st = acts.has('fostatus') && (next('fostatus', /pick/i) || next('fostatus', /pack/i));
      if (st) add(t('agent.sug.setTo', { status: st }));
      if (/^(DRAFT|ACTIVATED|FULFILLING)$/i.test(rec.edit?.values?.StatusCategory || '') || (!rec.edit?.values?.StatusCategory && !/fulfil|cancel|reject/i.test(rec.status || ''))) { add(t('agent.sug.moveLocation')); add(t('agent.sug.cancelFo')); }
      else if (/^CLOSED$/i.test(rec.edit?.values?.StatusCategory || '') || /fulfil/i.test(rec.status || '')) add(t('agent.sug.reship'));
    } else if (rec.obj === 'ReturnOrder') {
      if (acts.has('rostatus') && next('rostatus', /approv/i)) add(t('agent.sug.approveReturn'));
      if (!/^(closed|cancel)/i.test(rec.status || '')) add(t('agent.sug.receive'));
      if (acts.has('rocancel')) add(t('agent.sug.cancelReturn'));
      if (acts.has('ronote')) add(t('agent.sug.addNote'));
    } else if (rec.obj === 'Invoice' && acts.has('collect')) add(t('agent.sug.collect'));
    else if (rec.obj === 'CreditMemo' && acts.has('memorefund')) add(t('agent.sug.refundLeft'));
    if (rec.order) add(t('agent.sug.whatCanIDo'));
    return out.slice(0, 4);
  }
  if (d) {
    const a = availableActions(d);
    if (openExc) add(t('agent.sug.diagnoseOpen'));
    // Money to sort out comes before any change: what's missing, then what's owed back.
    if (a.order.includes('pay')) add(t('agent.sug.pay'));
    if (a.order.includes('settle')) add(t('agent.sug.settle'));
    if (a.order.includes('cancel')) add(t('agent.sug.whenGet'));
    if (a.fo.some((x) => x.kinds.includes('fomove'))) add(t('agent.sug.closest'));
    for (const [k, q] of [['return', 'agent.sug.returnItem'], ['exchange', 'agent.sug.exchangeItem'], ['cancel', 'agent.sug.cancelItem'], ['credit', 'agent.sug.credit'], ['adjust', 'agent.sug.discount'], ['reship', 'agent.sug.reship']])
      if (a.order.includes(k) || a.fo.some((x) => x.kinds.includes(k))) add(t(q));
    add(t('agent.sug.whatCanIDo'));
    return out.slice(0, 4);
  }
  if (openExc) add(t('agent.sug.diagnoseOpen'));
  if (S.tab === 'cases' || c.cases?.open) add(t('agent.sug.summariseCases'));
  add(t('agent.sug.whichOrder'));
  add(t('agent.sug.showOrders'));
  return out.slice(0, 4);
}

// ---------- carrying out a step ----------
// A lookup that found something goes back to Agentforce once, so its answer can use the figures (agent-panel.js runAutomatic()).
export const followUp = (it) => (it.kind === 'look' && summary(it.result) ? FOLLOW_UP : null);
function captureScope() {
  const { cust, order, rec } = S, hash = location.hash;
  return () => S.cust === cust && S.order === order && S.rec === rec && location.hash === hash;
}
let seq = 0;
async function run(it, current) {
  if (!current()) return t('agent.scopeChanged');
  it.id ||= `step${++seq}`;
  if (it.kind === 'go') return go(it.spec, current);
  if (it.kind === 'fill') { const r = await fill(it.spec, it.id); it.card = r?.filled ? 'approval' : null; return r?.note ?? r; }
  if (it.kind === 'look') {
    const result = await lookup(it.spec).catch((e) => ({ error: e?.message || t('agent.lookupFailed') }));
    if (!current()) return t('agent.scopeChanged');
    Object.assign(it, { card: 'look', result, current });
    if (S.cust) S.agentLook = lastLook(S.cust.id, result);
    return null;
  }
  return t('agent.stepUnreadable');
}

// The pickup card's "Search near": the same lookup from the postal code the person typed. The answer replaces the card and
// the last lookup's summary, and focus goes to the card's heading, since the button it was on is drawn again.
async function searchNear(it, el, postal, country) {
  if (!it.current()) return;
  const heading = () => el.querySelector('.look-card h4')?.focus();
  it.result = { ...it.result, busy: true };
  drawCard(it, el); heading();
  const result = await lookup(it.spec, { postal, country }).catch((e) => ({ error: e?.message || t('agent.lookupFailed') }));
  it.result = it.current() ? result : { error: t('agent.scopeChanged') };
  if (it.current() && S.cust) S.agentLook = lastLook(S.cust.id, result);
  drawCard(it, el); heading();
}

// ---------- the cards under a step ----------
function drawCard(it, el) {
  if (it.card === 'look' && !it.current()) return mount(el);
  if (it.card === 'look') return mount(el, it.result ? lookCard(it.result, { search: it.spec?.what === 'pickup' ? (postal, country) => searchNear(it, el, postal, country) : null }) : h('div', { class: 'look-card muted small' }, t('agent.lookingUp')));
  if (it.card === 'approval') return mount(el, approvalCard(it));
}
// A change Agentforce filled in, to approve here or in its panel: the same preview, the same tick and the same Submit. What to
// press next is ringed, here and in the panel (nextPress()).
function approvalCard(it) {
  const a = approval(it.id) || recordApproval(it.id);
  if (!a) return h('div', { class: 'look-card muted small' }, t('agent.panelClosed'));
  if (a.done) return h('div', { class: 'look-card done' }, h('b', a.record ? t('agent.doneForRecord', { label: a.label, of: a.of }) : t('agent.doneForOrder', { label: a.label, order: a.order })), h('div', { class: 'muted small' }, a.record ? t('agent.recordShows') : t('agent.orderShows')));
  const head = h('h4', a.record ? t('agent.headRecord', { label: a.label, of: a.of }) : t('agent.headOrder', { label: a.label, order: a.order })), nx = nextPress(a), next = (k) => nx === k && 'agent-next';
  if (a.waiting) return h('div', { class: 'look-card approve' }, head, h('p', { class: 'muted small' }, t('agent.finishInPanel')));
  if (a.busy === 'preview') return h('div', { class: 'look-card approve' }, head, h('p', { class: 'muted small' }, t('agent.askingPreview')));
  if (!a.fresh) return h('div', { class: 'look-card approve' }, head,
    h('p', { class: ['small', next('need')] }, a.need || (a.changed ? t('agent.changedSincePreview') : t('agent.notPreviewed'))),
    a.error ? h('p', { class: 'err small' }, a.error) : null,
    !a.need ? h('button', { class: ['chip', next('preview')], onclick: a.preview }, a.changed ? t('common.previewAgain') : t('common.preview')) : h('p', { class: 'muted small' }, t('agent.fillThenPreview')));
  return h('div', { class: 'look-card approve' }, head, a.title ? h('div', { class: 'muted small' }, a.title) : null, a.box ? a.box() : rowsTable(a.rows),
    a.blocked ? h('p', { class: 'err small' }, a.blocked) : null, a.error ? h('p', { class: 'err small' }, a.error) : null,
    h('label', { class: ['chk small', next('confirm')] }, h('input', { type: 'checkbox', checked: a.confirm, disabled: !!a.blocked || !!a.busy, onchange: (e) => a.setConfirm(e.target.checked) }), ` ${a.confirmLabel || t('agent.customerAgreed')}`),
    h('div', { class: 'row' }, h('button', { class: ['primary danger', next('submit')], disabled: !a.confirm || !!a.busy || !!a.blocked, onclick: a.submit }, a.busy === 'submit' ? t('common.submitting') : a.verb)));
}
function recordDestination(object, id) {
  if (object === 'Account') return { to: 'customer', id };
  if (object === 'OrderSummary') return { to: 'order', id };
  return { to: 'record', object, id };
}

const matchesOptionalId = (expected, actual) => expected == null || sameId(expected, actual);

async function orderDestination(spec, customer) {
  const order = sameId(S.order?.data?.order.Id, spec.id) ? S.order.data
    : await hooks.j(`/api/cs/order/${spec.id}`).catch(() => null);
  if (!order?.order?.AccountId) return { error: t('agent.orderNotFound') };
  if (customer && !sameId(order.order.AccountId, customer)) return { error: t('agent.scopeChanged') };
  return { hash: hashOf.order(customer || order.order.AccountId, order.order.Id, spec.to) };
}

async function checkRecordDestination(spec, customer) {
  const open = S.rec?.data;
  const record = sameId(open?.id, spec.id) && open.obj === spec.object ? open
    : await hooks.j(`/api/cs/record/${spec.object}/${spec.id}`).catch(() => null);
  if (!record) return t('agent.recordNotFound');
  return sameId(record.accountId, customer) ? null : t('agent.scopeChanged');
}

async function go(spec, current) {
  if (!current()) return t('agent.scopeChanged');
  const acc = S.cust?.id, to = spec?.to;
  if (acc && !matchesOptionalId(spec.customer, acc)) return t('agent.scopeChanged');
  if (acc && to === 'customer' && !matchesOptionalId(spec.id, acc)) return t('agent.scopeChanged');
  const orderish = ['order', 'activity', 'timeline'].includes(to) || (to === 'record' && spec.object === 'OrderSummary');
  let route = goHash({ ...spec, customer: acc || spec?.customer }, orderish ? null : acc, OPEN);
  if (route.error) return route.error;
  if (orderish) route = await orderDestination(spec, acc);
  else if (to === 'record') route.error = await checkRecordDestination(spec, acc);
  if (!current()) return t('agent.scopeChanged');
  if (route.error) return route.error;
  hooks.go(route.hash);
  return null;
}
async function recordFill(spec, id) {
  const kind = spec.action, obj = RECORD_FILLS[kind].obj, rec = S.rec, d = rec?.data, acc = S.cust?.id;
  if (d?.obj !== obj || !sameId(d.accountId, acc) || !matchesOptionalId(spec.record, d.id) || !matchesOptionalId(spec.order, d.order?.id)) return t('agent.openTargetRecord');
  if (rec.act) return t('agent.closeAction');
  const hash = hashOf.record(acc, obj, rec.id, kind);
  hooks.go(hash);
  const current = () => S.rec === rec && location.hash === hash;
  for (const end = Date.now() + 20000; current() && Date.now() < end; await sleep(100)) {
    if (rec.act?.kind !== kind) continue;
    const r = await fillRecordAction(kind, spec, id, current);
    if (r.error) return t('agent.notOpenOnRecord', { action: recordFillLabel(kind), noun: recordNounText(obj), error: r.error });
    return { filled: true, note: r.notes.length ? t('agent.filledWithNotes', { notes: r.notes.join(' ') }) : t('agent.filledRecord') };
  }
  return current() ? t('agent.recordTimeout') : t('agent.scopeChanged');
}
function targetForOrderAction(kind, spec, d) {
  const available = availableActions(d), scope = FILLS[kind].scope;
  if (scope === 'order') {
    if (available.order.includes(kind)) return { target: null };
    return { error: t('agent.notOpenOnOrder', { action: fillLabel(kind), why: panelWhy(kind, d) || '' }).trim() };
  }
  const choices = scope === 'fo' ? available.fo : available.ro;
  const records = scope === 'fo' ? d.fulfillment : d.returns;
  const result = findTarget(records, spec.target, (tx) => choices.some(({ t: record, kinds }) => record.id === tx.id && kinds.includes(kind)));
  return result.error ? { error: result.error } : { target: result.target.id };
}

async function fill(spec, id) {
  const kind = spec?.action, acc = S.cust?.id, order = S.order, d = order?.data;
  if (!matchesOptionalId(spec?.customer, acc)) return t('agent.scopeChanged');
  if (Object.hasOwn(RECORD_FILLS, kind)) return recordFill(spec, id);
  if (!Object.hasOwn(FILLS, kind) || !ACTIONS.includes(kind)) return t('agent.notAction', { kind: short(kind) });
  if (!d || !sameId(d.order.AccountId, acc) || !matchesOptionalId(spec.order, order.id)) return t('agent.openTargetOrder');
  if (S.panel) return t('agent.closeAction');
  const { target, error } = targetForOrderAction(kind, spec, d);
  if (error) return error;
  const hash = hashOf.action(acc, order.id, kind, target);
  const done = fillNext(kind, target, spec, id, () => S.order === order && location.hash === hash);
  hooks.go(hash);
  const notes = await done;
  if (notes === FILL_TIMED_OUT) return t('agent.panelTimeout');
  if (notes === null) return t('agent.replaced');
  if (handOff(kind, d)) return t('agent.fullApp', { action: fillLabel(kind) });
  return { filled: true, note: notes.length ? t('agent.filledWithNotes', { notes: notes.join(' ') }) : t('agent.filledOrder') };
}
