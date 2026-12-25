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
// Edit's new ship-to cards, under the order's own (edit-view.js editCards) and laid out as they are. ship-tos.js holds their
// state and what they send; change.js puts the edit together. Each card has:
// - its address: "Use a saved address" (the customer's saved addresses and past ship-tos, ship-tos.js customerAddresses) or
//   typed field by field;
// - what the store said about it, by the reason Preview reads (ship-tos.js shipReason): still asking, priced before the last
//   change, why not (the checkout's own words, with "Ask again" for a checkout that failed), a hand-off inside Salesforce
//   before API access, else its delivery methods with their fees, when the chosen one arrives, and whether the store taxed it;
// - a table with Edit's columns: the products added to it (edit-view.js more({ ship })), each item moved there from another
//   ship-to, and its delivery charge; then "+ Add a product", "Move items here" (the order's lines that can move), Remove and
//   its subtotal.
// The order's own cards (edit-view.js shipHead) get when their items arrive (Order Management's estimate by order and group,
// ship-tos.js estimateOf) and what the store said about them with "Reprice in store" (shipStatus), by the same reasons
// (ship-tos.js groupReason).
// Every figure is the request this draw built (p.taxView: change.js editPlan, ship-tos.js shipParts), so what's shown is what's
// sent. Every field has a data-key, so a redraw keeps focus, and a control that goes away hands focus on (focusKey).
import { S, h, money, num, r2, handOffParts, rerender } from './ui.js';
import { t } from './i18n.js';
import { field, select, textField, intOr, taxSum, productSearch, productResults, hitBlock, makeAt } from './panel-kit.js';
import { SHIP_MAX, NEEDS, addShip, removeShip, movesOf, movedOf, shipProducts, shipKey, checkoutOf, shipReason, groupReason, groupPick, shipBlocker, shipTitle, methodOf,
  chargeless, useSaved, addressByRef, estimateOf } from './ship-tos.js';
import { estimateText } from './oobo.js';
import { editCols, cardTotal, typed, dash, fixed, under, rateOf, focusKey, methodLabel, addIn } from './edit-view.js';
import { linesTable, groupName, lv, PAGE } from './lines-table.js';
import { hashOf } from './routes.js';

const plus = (text) => [h('span', { 'aria-hidden': 'true' }, '+ '), text];
const FIELDS = [['name', 'common.name'], ['street', 'common.street'], ['city', 'common.city'], ['state', 'common.state'], ['postalCode', 'common.postalCode'], ['country', 'common.country']];
const blank = (s, k) => !String(s.ship[k] ?? '').trim();
const firstGroup = (d) => d.groups?.[0]?.id ?? null;
const whereOf = (d, l) => groupName(d, l.groupId || firstGroup(d));
// A line whose items can move to a new ship-to (ship-tos.js movesOf): one that can still change, outside a bundle, with items
// on it at the quantity asked for.
const canMove = (l, qtyOf) => l.editable && !l.bundleId && qtyOf(l) > 0;
// What a new line comes to: its amount, less its discounts (never below 0), plus its tax.
const paid = (a) => r2((a.lineAmount ?? 0) - Math.min((a.adjustments || []).reduce((s, x) => s + (x.amount || 0), 0), Math.max(a.lineAmount ?? 0, 0)) + taxSum(a.tax));
// The focused field, while the page is drawn again (keepFocus draws before the old field goes).
const focused = (key) => document.activeElement?.dataset?.key === key;

// What each card keeps between draws, by panel: the last answer it showed (while the store is asked again about the same
// address and products, another method or "Ask again", the card keeps its method picker, so focus can stay on it), and the
// ship-tos whose delivery discount was typed in (its field stays, even cleared on a method that ships free). Those are kept
// by the ship-to itself, not its ref, so they go with it: one removed, or a new form's (a fill's) that takes its ref again,
// starts without the field.
const SEEN = new WeakMap(), DISC = new WeakMap();
const seenOf = (p) => SEEN.get(p) || SEEN.set(p, {}).get(p);
const discOf = (p) => DISC.get(p) || DISC.set(p, new WeakSet()).get(p);

// ---------- the address ----------
// The customer's saved addresses and past ship-tos (S.cust.addr, read once a visit), each by its kind and street. Picking one
// fills the address from its record and keeps its ref (ship-tos.js useSaved), and the name only while it's empty. Typing in a
// field lets go of it (s.from = null).
const savedRef = (a, i) => a.ref || `#${i}`;
function savedPicker(s) {
  const addr = S.cust?.addr, label = t('editShip.useSaved');
  if (!addr) return h('p', { class: 'muted small' }, t('editShip.readingSaved'));
  if (addr.error) return h('p', { class: 'muted small' }, t('editShip.savedFailed', { error: addr.error }));
  const list = addr.list || [];
  if (!list.length) return null;
  const at = s.from ? list.indexOf(addressByRef(list, s.from)) : -1;
  const options = list.map((a, i) => [savedRef(a, i), t('editShip.savedOption', { kind: a.source || t('oobo.saved'), street: a.street || a.city || '' })]);
  return h('label', { class: 'fld sc-saved' }, h('span', label),
    select(`ns:${s.ref}:from`, at >= 0 ? savedRef(list[at], at) : '', [['', t('editShip.typeOne')], ...options], label, (v) => {
      const a = list.find((x, k) => savedRef(x, k) === v);
      if (!a) { s.from = null; return; }
      const named = !blank(s, 'name');
      useSaved(s, a);
      if (!named) s.ship.name = a.name ?? '';
    }));
}
// `ring`: the field Agentforce's change still needs (agent-next).
function addressFields(s, ring) {
  return h('div', { class: 'addr' }, FIELDS.map(([k, key]) => {
    const el = textField(`ns:${s.ref}:${k}`, s.ship[k], t(key), (v) => { s.ship[k] = v; s.from = null; }, { grow: k === 'street' });
    if (ring === k) el.children[1].classList.add('agent-next');
    return el;
  }));
}

// ---------- what the store said ----------
// The card's view of its ship-to's reason (`r`, ship-tos.js shipReason): a hand-off (`away`, 'handOff' or 'authorize'), a
// note, a warning, the checkout's own words (`error`, with "Ask again" where it failed), and the facts the method picker reads:
// the answer for the ship-to as it is now, or while it's asked about the same address and products, the last one shown.
function storeView(p, d, s, qtyOf, r) {
  const ref = s.ref, facts = checkoutOf(p, d, ref, qtyOf);
  if (facts?.methods?.length) seenOf(p)[ref] = facts;
  switch (r?.kind ?? null) {
    case null: return { facts };
    case 'discountOver': return { facts, warn: r.text };
    case 'methodChanged': return { facts, note: r.text };
    case 'waiting': case 'asking': {
      const seen = seenOf(p)[ref], key = shipKey(s.ship, shipProducts(p, d, ref, qtyOf));
      return { note: r.text, facts: seen?.key === key ? seen : null };
    }
    case 'handOff': case 'authorize': return { away: r.kind };
    case 'failed': return { error: r.text, again: true };
    case 'noDelivery': return { error: r.text };
    default: return { note: r.text }; // needsAddress, needsProduct, noStore, stale
  }
}
// Ask the store again about a ship-to (a new one's `ref`, or one of the order's delivery groups' Id): what it answered goes,
// and so does what was last asked for, so the store is asked (kit.ask: ship-tos.js askShips, a moment later, as after any
// change). Focus goes to the store's answer, which says it's asking.
function askAgain(p, d, ref, kit) {
  if (p.checkouts) delete p.checkouts[ref];
  p.asked = null;
  kit.ask(p, d);
  rerender();
  focusKey(`nsa:${ref}`);
}
// A product's name by its SKU, for an estimate that ships in parts.
const skuName = (p, d) => { const names = new Map([...d.lines.map((l) => [l.sku, l.name]), ...(p.f.add || []).map((a) => [a.sku, a.name])]); return (sku) => names.get(sku) || null; };
// When a ship-to's items arrive by its method (`e`, an estimate's plan: oobo.js estimateText), else why that method has no
// date (`why`), else why there's no estimate at all (`note`); null when there's nothing to say.
function arrival(p, d, e, why, note) {
  const est = estimateText(e, skuName(p, d));
  return est ? h('div', { class: 'sc-est' }, h('b', { class: 'small' }, est.main), est.detail.map((x) => h('span', { class: 'muted small' }, x)))
    : why ? h('p', { class: 'muted small' }, t('oobo.noDate', { why })) : note ? h('p', { class: 'muted small' }, t('oobo.noEstimate', { note })) : null;
}
// The store's delivery methods for the ship-to with their fees, the one it goes by (methodOf: the one picked where the store
// offers it, else the store's pick, else its first) chosen; when it arrives, or why there's no date; that the store gave no
// tax for the address; and that a method with a fee has no charge product, so nothing is charged for it.
function methodBlock(p, d, s, facts, ring) {
  const m = methodOf(s, facts), label = t('editShip.methodFor', { name: shipTitle(p, s.ref) });
  const pick = h('label', { class: 'fld' }, h('span', t('common.deliveryMethod')), select(`ns:${s.ref}:method`, m?.id ?? '',
    facts.methods.map((x) => [x.id, methodLabel(x)]), label, (v) => { s.methodId = v; }));
  if (ring === 'method') pick.children[1].classList.add('agent-next');
  return [pick,
    arrival(p, d, m ? facts.est?.[m.id] : null, m ? facts.estMissing?.[m.id] : null, facts.estNote),
    !facts.rates?.taxed ? h('p', { class: 'muted small' }, t('editShip.noStoreTax')) : null,
    chargeless(d, m) ? h('p', { class: 'warn small' }, t('editShip.noChargeProduct', { method: m.name })) : null];
}
// The hand-off: why, its one-time step, the full app and "Check again" (keyed in this card). After a checkout that needed
// API access ('authorize'), "Check again" asks the store again too, so it's the one way to try again.
function awayParts(p, d, s, kit, kind) {
  const x = handOffParts('shipto', hashOf.action(S.cust?.id, d.order.Id, 'edit')), check = x.foot.find((e) => e instanceof Element && e.tagName === 'BUTTON');
  if (check) {
    check.dataset.key = `nsc:${s.ref}`;
    if (kind === 'authorize') check.addEventListener('click', () => askAgain(p, d, s.ref, kit));
  }
  return [h('p', { class: 'muted small' }, x.what), x.body, h('div', { class: 'row' }, x.foot)];
}
function storeBlock(p, d, s, kit, v, ring) {
  const again = v.again ? h('div', { class: 'row' }, h('button', { type: 'button', class: 'ghost tiny', data: { key: `nsr:${s.ref}` }, onclick: () => askAgain(p, d, s.ref, kit) }, t('editShip.askAgain'))) : null;
  return h('div', { class: 'sc-store', tabindex: '-1', data: { key: `nsa:${s.ref}` } },
    v.away ? awayParts(p, d, s, kit, v.away) : null,
    v.note ? h('p', { class: 'muted small' }, v.note) : null,
    v.warn ? h('p', { class: 'warn small' }, v.warn) : null,
    v.error ? h('div', { class: 'err' }, v.error, again) : null,
    v.facts ? methodBlock(p, d, s, v.facts, ring) : null);
}

// ---------- its table ----------
// How many of a line go to this ship-to: in the card's own row for it (`mv:`), and in "Move items here" (`mvh:`, where a
// cleared field takes the line off the card, with the tax typed for it), at most what's on the line less what goes to the
// other new ship-tos.
function moveField(p, d, s, l, key, qtyOf, drop) {
  const elsewhere = (movedOf(p, d)[l.id] || 0) - Math.max(0, intOr(s.move[l.id], 0));
  return field({ key, value: s.move[l.id] ?? '', min: 0, max: Math.max(0, qtyOf(l) - elsewhere), placeholder: '0', label: t('editShip.moveHow', { name: l.name, where: shipTitle(p, s.ref) }),
    set: (v) => { if (drop && v === '') { delete s.move[l.id]; if (p.f.x?.storeNew) delete p.f.x.storeNew[`move:${s.ref}:${l.id}`]; } else s.move[l.id] = v; } });
}
// Each item moved here, as shipParts sends it (its `add` entries for this ship-to, in movesOf's order): where it's from, how
// many, its unit price, its share of its line's discounts, its tax (a field: what's typed, else the store's rates on it) and
// what they pay. A row stays while its line is in `s.move`, even at 0 or with its line taken to 0, so it can be put right.
function movedRows(d, p, s, kit) {
  const ref = s.ref, x = p.f.x, c = p.taxView.c, qtyOf = kit.qtyOf(p.f);
  const sent = (c.ships?.add || []).filter((a) => a.newGroup === ref && a.kind !== 'charge'), moves = movesOf(p, d).filter((m) => m.ref === ref);
  const byLine = new Map(moves.map((m, i) => [m.line.id, sent[i]]));
  return Object.keys(s.move || {}).map((id) => d.lines.find((l) => l.id === id)).filter((l) => l && l.editable && !l.bundleId).map((l) => {
    const a = byLine.get(l.id), key = `move:${ref}:${l.id}`, fr = c.fresh.find((y) => y.key === key), off = a ? r2((a.adjustments || []).reduce((sum, y) => sum + (y.amount || 0), 0)) : 0;
    return h('tr', { class: 'moved' },
      h('td', h('b', l.name), h('div', { class: 'muted small' }, t('editShip.movedFrom', { where: whereOf(d, l) }))),
      h('td', moveField(p, d, s, l, `mv:${ref}:${l.id}`, qtyOf, false)),
      h('td', a ? money(a.unitPrice) : dash()),
      h('td', off >= 0.005 ? money(off) : dash()),
      h('td', a && fr ? [field({ key: `sn:${key}`, value: x.storeNew[key] ?? fixed(fr.amount), step: '0.01', placeholder: fixed(fr.store), label: t('editView.taxOn', { name: l.name }), set: (v) => { x.storeNew[key] = v; } }),
        under(rateOf(fr.lines))] : dash()),
      h('td', a ? h('b', { class: 'pays' }, money(paid(a))) : dash()));
  });
}
// The ship-to's delivery charge, by the method it goes by in the checkout's answer for it as it is now (`facts`): its fee while
// a charge goes, else "Ships free" (a fee of 0, or a method with no charge product); a discount on it (a field while a charge
// goes, or once one was typed in, or while it has focus; never for a method with no charge product, where none goes) and its
// tax, with "type the tax" where the store gave none (shipParts' `ask`); what they pay. `ring` 'disc': the discount, for Agentforce.
function chargeRows(d, p, s, facts, ring) {
  const m = facts ? methodOf(s, facts) : null, ref = s.ref, dk = `ndc:${ref}`;
  // The discount's field going away while it has focus: focus goes on to the method, else the store's answer, once drawn.
  const handOn = () => { if (focused(dk)) queueMicrotask(() => focusKey(`ns:${ref}:method`, `nsa:${ref}`)); };
  if (!m) { handOn(); return []; }
  const x = p.f.x, c = p.taxView.c, key = `charge:${ref}`;
  const a = (c.ships?.add || []).find((y) => y.newGroup === ref && y.kind === 'charge'), fr = c.fresh.find((y) => y.key === key);
  // A fee with no charge product charges nothing (its note says so: methodBlock), so no discount on it goes either.
  const disc = !chargeless(d, m) && (a || typed(s.disc) || discOf(p).has(s) || focused(dk))
    ? field({ key: dk, value: s.disc ?? '', step: '0.01', placeholder: '0.00', label: t('editShip.chargeDiscount', { name: shipTitle(p, ref) }), set: (v) => { s.disc = v; discOf(p).add(s); } }) : null;
  if (!disc) handOn();
  if (disc && ring === 'disc') disc.classList.add('agent-next');
  return [h('tr', { class: 'charge' },
    h('td', h('b', m.name), h('div', { class: 'muted small' }, t('editExtras.deliveryCharge'))),
    h('td', num(1)),
    h('td', a ? money(a.unitPrice) : t('editShip.shipsFree')),
    h('td', disc || dash()),
    h('td', a && fr ? [field({ key: `sn:${key}`, value: x.storeNew[key] ?? fixed(fr.amount), step: '0.01', placeholder: fixed(fr.store), label: t('editView.taxOn', { name: m.name }), set: (v) => { x.storeNew[key] = v; } }),
      fr.ask ? h('div', { class: 'muted small' }, t('editShip.typeTax')) : under(rateOf(fr.lines))] : dash()),
    h('td', h('b', { class: 'pays' }, money(a ? paid(a) : 0))))];
}
// Edit's columns over no lines of the order's (linesTable with a group that's none of its delivery groups): the products
// added here, what moves here, then the charge.
function cardTable(d, p, s, kit, facts, ring) {
  const base = editCols(kit), ref = s.ref;
  const more = (dd, pp, { span }) => {
    const rows = [...base.more(d, p, { ship: ref }), ...movedRows(d, p, s, kit), ...chargeRows(d, p, s, facts, ring)];
    return rows.length ? rows : [h('tr', h('td', { colspan: String(span), class: 'muted' }, t('editShip.nothingYet')))];
  };
  return linesTable(d, p, { ...base, more }, { group: ref, bar: false });
}
// "Move items here": the order's lines that can move (no bundle, nothing a warehouse has, none taken to 0), those the order's
// search finds, each with where it is, how many are on it, and how many go here. Up to a page of them.
function moveTable(p, d, s, kit) {
  const qtyOf = kit.qtyOf(p.f), q = lv().q.trim(), ws = q.toLowerCase().split(/\s+/).filter(Boolean);
  const movable = d.lines.filter((l) => canMove(l, qtyOf)), all = movable.filter((l) => ws.every((w) => `${l.name} ${l.sku || ''} ${l.code || ''}`.toLowerCase().includes(w)));
  if (!movable.length) return h('p', { class: 'muted small' }, t('editShip.nothingToMove'));
  if (!all.length) return h('p', { class: 'muted small' }, t('editShip.noMoveMatch', { q }));
  return [h('div', { class: 'card tablecard' }, h('table', { class: 'lines sc-move' },
    h('thead', h('tr', [t('common.product'), t('editShip.colWhere'), t('editShip.colOnOrder'), t('editShip.colMove')].map((x) => h('th', x)))),
    h('tbody', all.slice(0, PAGE).map((l) => h('tr', h('td', h('b', l.name)), h('td', whereOf(d, l)), h('td', num(qtyOf(l))), h('td', moveField(p, d, s, l, `mvh:${s.ref}:${l.id}`, qtyOf, true))))))),
    all.length > PAGE ? h('p', { class: 'muted small' }, t('editShip.moreToMove', { n: all.length - PAGE })) : null];
}

// ---------- the cards ----------
// `r` is the ship-to's reason (shipReason), `first` what Preview is off for (shipBlocker), `prev` the heading before the
// card, which takes focus after Remove when "+ Add another ship-to" isn't there.
function shipCard(d, p, s, kit, { qtyOf, r, first, prev }) {
  const f = p.f, ref = s.ref, title = shipTitle(p, ref), v = storeView(p, d, s, qtyOf, r), open = !!f.moveOpen?.[ref];
  // In a change Agentforce filled in, while this ship-to is why Preview is off: its first empty address field, its delivery
  // discount when that's above the fee, else its method.
  const ring = !p.fillId || first?.ref !== ref ? null : first.kind === 'needsAddress' ? NEEDS.find((k) => blank(s, k)) || null : first.kind === 'discountOver' ? 'disc' : v.facts ? 'method' : null;
  const searching = f.searchIn === ref;
  const search = searching ? productResults(p, { search: (text) => productSearch(p, d, text), block: (x) => hitBlock(d, x), make: makeAt(d), add: addIn(kit, ref) })
    : h('button', { type: 'button', class: 'link small sc-add', data: { key: `pq:${ref}` }, onclick: () => { f.searchIn = ref; rerender(); focusKey('pq'); } }, plus(t('panelKit.addProduct')));
  const toggle = h('button', { type: 'button', class: 'link small sc-add', 'aria-expanded': String(open), data: { key: `nsm:${ref}` },
    onclick: () => { f.moveOpen = { ...f.moveOpen, [ref]: !open }; rerender(); } }, t('editShip.moveHere'), h('span', { 'aria-hidden': 'true' }, open ? ' ▴' : ' ▾'));
  const remove = h('button', { type: 'button', class: 'ghost tiny', 'aria-label': t('editShip.removeNamed', { name: title }), data: { key: `nsx:${ref}` },
    onclick: () => { removeShip(p, d, ref); rerender(); if (!focusKey('addship', prev)) document.querySelector('#work')?.focus(); } }, t('editShip.remove'));
  return h('section', { class: 'card shipcard new', 'aria-label': t('editView.shipTo', { name: title }) },
    h('div', { class: 'sc-head' }, h('div', { class: 'sc-who' }, h('h5', { tabindex: '-1', data: { key: `nsh:${ref}` } }, title)), remove),
    savedPicker(s), addressFields(s, ring), storeBlock(p, d, s, kit, v, ring),
    cardTable(d, p, s, kit, checkoutOf(p, d, ref, qtyOf), ring),
    searching ? search : null,
    h('div', { class: 'row sc-tools' }, searching ? null : search, toggle),
    open ? moveTable(p, d, s, kit) : null,
    h('div', { class: 'sc-sub' }, h('span', t('editView.subtotal')), h('b', money(cardTotal(d, p.taxView.body, ref)))));
}
// A card for each new ship-to, in the order they were added. Drawn after editCards(), which works the edit out for the draw.
export function newShipCards(d, p, kit) {
  const ships = p.f.newShips || [];
  if (!ships.length) return [];
  const qtyOf = kit.qtyOf(p.f), first = shipBlocker(p, d, qtyOf), last = `sch:${d.groups?.length ? d.groups.at(-1).id : ''}`;
  return ships.map((s, i) => shipCard(d, p, s, kit, { qtyOf, r: shipReason(p, d, s, qtyOf), first, prev: i ? `nsh:${ships[i - 1].ref}` : last }));
}
// "+ Add another ship-to", while the order has a web store to price one through and fewer than SHIP_MAX: focus goes into the
// new card.
export function addShipButton(d, p) {
  if (!d.store?.id || (p.f.newShips || []).length >= SHIP_MAX) return null;
  return h('div', h('button', { type: 'button', class: 'link small sc-add', data: { key: 'addship' },
    onclick: () => { const s = addShip(p, d); rerender(); if (s) focusKey(`ns:${s.ref}:from`, `ns:${s.ref}:name`); } }, plus(t('editShip.addAnother'))));
}
// What one of the order's own ship-tos (`ref`, its delivery group's Id) says in its card's head (edit-view.js shipHead):
// - when its items arrive by the method the change order sends (ship-tos.js estimateOf: Order Management's estimate by order
//   and group), or why there's no date, and how many items it leaves out (SKUs the estimate can't take, or past its 50); for
//   an address changed on the card, that there's none until the change is made; nothing while it's asked;
// - with "Reprice in store", what the store says about it, by the reason Preview reads (ship-tos.js groupReason): still
//   asking, or priced before the last change (both keep Preview off); why it can't be asked (an address it needs, API access);
//   or that its checkout failed (with "Ask again") or offers no method there, which doesn't keep Preview off: its lines' tax
//   is the store's cart's, else their own rate. Once it has answered, its methods and fees are in the card's method picker
//   (shipHead), and this says when the store doesn't offer the method it's asked at (it stays as it is: ship-tos.js
//   groupPick), and when the store gave no tax there and its cart gave none either.
// While this has focus ("Ask again" puts it here), it's drawn even with nothing left to say, so focus never drops to the page.
export function shipStatus(d, p, ref, kit) {
  const g = (d.groups || []).find((x) => x.id === ref), qtyOf = kit.qtyOf(p.f), key = `nsa:${ref}`;
  if (!g) return null;
  const x = estimateOf(p, d, g, qtyOf), when = p.f.ships?.[ref] ? [h('p', { class: 'muted small' }, t('editShip.noEstimateMoved'))]
    : x ? [arrival(p, d, x.est, x.missing, x.note), x.left > 0 ? h('p', { class: 'muted small' }, t('editShip.estimateLeavesOut', { n: x.left })) : null].filter(Boolean) : [];
  const cart = p.f.pricing === 'cart', r = cart ? groupReason(p, d, g, qtyOf) : null, facts = cart && !r ? checkoutOf(p, d, ref, qtyOf) : null, kept = cart && !r ? groupPick(p, d, g, qtyOf)?.kept : null;
  const again = h('div', { class: 'row' }, h('button', { type: 'button', class: 'ghost tiny', data: { key: `nsr:${ref}` }, onclick: () => askAgain(p, d, ref, kit) }, t('editShip.askAgain')));
  const say = !cart ? []
    : r?.kind === 'failed' || r?.kind === 'authorize' ? [h('div', { class: 'warn small' }, r.text, again)]
      : r?.kind === 'noDelivery' ? [h('p', { class: 'warn small' }, r.text)]
        : r ? [h('p', { class: 'muted small' }, r.text)]
          : [kept ? h('p', { class: 'muted small' }, t('editShip.methodNotOffered', { method: kept.name })) : null,
            facts && !facts.rates?.taxed && !p.taxView?.cart?.taxed ? h('p', { class: 'muted small' }, t('editShip.noStoreTaxOwn')) : null].filter(Boolean);
  return when.length || say.length || focused(key) ? h('div', { class: 'sc-store', tabindex: '-1', data: { key } }, when, say) : null;
}
