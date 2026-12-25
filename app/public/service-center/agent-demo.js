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
// Agentforce with sample data (?demo=1): a scripted stand-in for the agent, answering from what the page holds, in the same shape
// the real agent is told to use ([[som:go …]] and [[som:fill …]], see org/agent). It reads the page's state directly; the real
// agent gets only the context line and its own read actions.
import { S, hooks } from './ui.js';
import { availableActions } from './order.js';
import { FILLS, fillLines, reasonsOf } from './agent-fill.js';
import { recordOpen } from './record-actions.js';
import { t as tr } from './i18n.js';
import en from './i18n-en.js';
import { FOLLOW_UP } from './agent-look.js';
import { customerAddresses } from './ship-tos.js';

const say = (text, actions = ['OMC_Service_Desk_QueryRecords']) => ({ text, actions, guardHit: false });
const step = (kind, spec) => `[[som:${kind} ${JSON.stringify(spec)}]]`;
const words = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Some of the order to one of the customer's other saved addresses: Edit's new ship-to, its address by reference.
const SHIP_TO = /\b(ship|send)\b.*\bto (her|his|their) (other|work|second|saved) address\b/;
const MARK_FULFILLED = /\b(mark (it |this )?(as )?fulfilled|close (it|this)|it (has )?shipped)\b/;
const VOID_FULFILLMENT = /\b(cancel|void) (this |the )?fulfillment order\b/;
// Which action the words ask for, most specific first.
const ASKS = [
  ['pay', /\b(take (the )?payment|pay the difference|money missing|what[’']s missing)\b/], ['settle', /\bfinish (the|a) refund\b/],
  ['receive', /\b(receive|came back|arrived back|got (it|them) back)\b/], ['edit', SHIP_TO], ['reship', /\b(reship|re-ship|resend|send (a|another) replacement)\b/],
  ['fofulfil', MARK_FULFILLED], ['fovoid', VOID_FULFILLMENT],
  ['fomove', /\b(move|another (location|warehouse|store)|ship from somewhere else)\b/], ['focreate', /\b(fulfil|fulfill|route|create a fulfillment)\b/],
  ['exchange', /\bexchange\b/], ['swap', /\bswap\b/], ['rma', /\b(return order|rma|send (it|them) back|label)\b/], ['return', /\breturn\b/],
  ['credit', /\b(goodwill|store credit|a credit|give (them|her|him) (a )?\$?\d+|credit (them|her|him))\b/],
  ['adjust', /\b(discount|appease|appeasement|refund \d|credit|price ?(match|adjust)|\d+ ?% off|off the price|adjust)\b/],
  ['cancel', /\bcancel\b/], ['edit', /\b(edit|change (the )?(quantity|address|delivery|method|price)|add (a )?product|waive)\b/],
];
const GO = [['exceptions', /\bexceptions?\b/], ['cases', /\bcases?\b/], ['conversations', /\b(conversations?|chats?|emails?|calls?)\b/],
  ['timeline', /\btimeline\b/], ['activity', /\bactivity\b/], ['new', /\bnew order\b/], ['orders', /\borders\b/], ['find', /\b(find|search for|another customer)\b/], ['customer', /\b(customer|their page|profile)\b/]];

// The suggestions and briefs are asked in the person's language (agent.js); the demo reads them in English, so one asked in
// another language is matched to its English text by the same key. A reply stays English.
const ASKED = Object.keys(en).filter((k) => k.startsWith('agent.sug.') || k.startsWith('agent.brief.'));
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function english(text) {
  for (const k of ASKED) {
    const names = [...String(en[k]).matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    if (names.length > 1) continue;
    if (!names.length) { if (tr(k) === text) return en[k]; continue; }
    const got = text.match(new RegExp(`^${tr(k, { [names[0]]: '\u0001' }).split('\u0001').map(escRe).join('(.+?)')}$`));
    if (got) return en[k].replace(`{${names[0]}}`, got[1]);
  }
  return text;
}

export function demoReply(asked, ctx) {
  // A lookup's result coming back (agent-panel.js runAll()): the answer reads it from the context's Last lookup lines.
  if (asked === FOLLOW_UP) {
    const found = (ctx?.facts || []).filter((x) => /^Last (\w+ )?(lookup|suggestions)/.test(x)).map((x) => x.replace(/^Last [^:]*:\s*/, ''));
    return say(found.length ? `Here's what that tells us: ${found.join('; ')}.` : "The lookup didn't find anything I can use.", []);
  }
  const text = english(asked), t = text.toLowerCase(), c = S.cust, d = S.order?.data;
  if (t.startsWith('give me a brief on this order') && d) {
    const o = d.order, a = availableActions(d), exc = (d.exceptions?.groups || []).filter((g) => g.open), n = fillLines(d).length;
    return say(`Here's a quick brief:\n\n- **Order ${o.OrderNumber}**, ${o.Status}, ${n} item${n === 1 ? '' : 's'}.\n- ${exc.length ? `**An open process exception** (${exc[0].category || 'uncategorized'}) is holding it up: ask me to diagnose it.` : 'No open process exceptions.'}\n- ${a.order.length ? `It can still take: ${a.order.map((k) => FILLS[k].label.toLowerCase()).join(', ')}.` : 'Nothing can be changed on it now.'}`, ['OMC_Service_Desk_GetRecordDetails']);
  }
  if (t.startsWith('give me a brief') && !t.includes('this customer') && S.rec?.data) {
    const r = S.rec.data, acts = recordOpen(r);
    return say(`Here's a quick brief:\n\n- **${r.label} ${r.title || ''}**, ${r.status || 'no status'}${r.order ? `, on order ${r.order.number}` : ''}.\n- ${acts.length ? `Here you can: ${acts.map((x) => x.label.toLowerCase()).join(', ')}.` : 'Nothing can be done to it here now.'}`, ['OMC_Service_Desk_GetRecordDetails']);
  }
  if (t.startsWith('give me a brief') && c) {
    const os = c.svc?.orders || [], open = os.filter((o) => !/fulfilled|closed|cancel/i.test(o.Status || ''));
    // Who they are to the store, from the facts the real agent gets (agent.js standing()).
    const fact = (p) => (ctx?.facts || []).find((x) => x.startsWith(p))?.slice(p.length).trim(), loyal = fact('Customer loyalty:'), value = fact('Customer value:'), back = fact('Customer returns:');
    const who = [loyal && `**${loyal.split(',')[0]}**`, value, back && `returns: ${back}`].filter(Boolean).join('; ');
    return say(`Here's a quick brief:\n\n${who ? `- ${who}.\n` : ''}- **${os.length} recent orders**, ${open.length} still open.\n- ${c.exc?.groups?.some((g) => g.open) ? '**An open process exception** is holding an order up: ask me to diagnose it.' : 'No open process exceptions.'}\n- ${c.cases?.open ? `**${c.cases.open} open case${c.cases.open === 1 ? '' : 's'}.**` : 'No open cases.'}`, ['OMC_Service_Desk_GetRecordDetails', 'OMC_Service_Desk_QueryRecords']);
  }
  if (/\b(diagnos|what caused|why .*(stuck|exception|held|blocked))/.test(t)) return diagnose(ctx);
  const rec = recordAsk(t, ctx, text);
  if (rec) return rec;
  if (/what can i do|what.*(options|actions)/.test(t)) {
    if (!d && S.rec?.data?.order) return say(`Opening order **${S.rec.data.order.number}**: ask again there and I'll list what can be done. ${step('go', { to: 'order', id: S.rec.data.order.id })}`, []);
    if (!d) return say('Open one of their orders and I’ll tell you what can be done to it.');
    const a = availableActions(d), fo = a.fo.map(({ t: x, kinds }) => `- **${x.number}** (${x.status}): ${kinds.map((k) => FILLS[k].label).join(', ')}`);
    return say(`On order **${d.order.OrderNumber}** right now:\n\n${a.order.map((k) => `- ${FILLS[k].label}`).join('\n') || '- Nothing on the order itself.'}${fo.length ? `\n\nOn its fulfillment orders:\n\n${fo.join('\n')}` : ''}\n\nTell me what the customer wants and I'll fill it in.`, []);
  }
  if (/which order needs attention/.test(t) && c) {
    const os = c.svc?.orders || [], o = os.find((x) => x.exceptions?.length) || os.find((x) => !/fulfilled|closed|cancel/i.test(x.Status || ''));
    return o ? say(`Order **${o.OrderNumber}** (${o.Status})${o.exceptions?.length ? ' has an open process exception holding it up' : ' is the one still open'}. Opening it. ${step('go', { to: 'order', id: o.Id })}`, []) : say('Nothing needs attention: every order is fulfilled or closed.', []);
  }
  if (/summari[sz]e the open cases/.test(t) && c) return say(`${c.cases?.open ? `**${c.cases.open} open case${c.cases.open === 1 ? '' : 's'}.**` : 'No open cases.'} Here they are. ${step('go', { to: 'cases' })}`, []);
  const look = lookFor(t);
  if (look) return look;
  const ask = ASKS.find(([, re]) => re.test(t))?.[0];
  if (ask) return propose(ask, t, ctx, text);
  const num = t.match(/\b\d{5,}\b/)?.[0], hit = num && (c?.svc?.orders || []).find((o) => String(o.OrderNumber).replace(/^0+/, '') === num.replace(/^0+/, ''));
  if (hit) return say(`Opening order **${hit.OrderNumber}**. ${step('go', { to: 'order', id: hit.Id })}`, ['OMC_Service_Desk_IdentifyRecordByName']);
  const to = /\b(show|open|go|take me|see|list)\b/.test(t) && GO.find(([, re]) => re.test(t))?.[0];
  if (to) {
    if (['timeline', 'activity'].includes(to) && !d) return say('Open an order first, then I can show its timeline.');
    return say(`Here you go. ${step('go', { to, ...(['timeline', 'activity'].includes(to) && { id: d.order.Id }) })}`, []);
  }
  return say('I can take you to their orders, cases, exceptions or conversations, fill in a change on the open order (cancel, return, exchange, discount, move or reship), or diagnose an exception. What does the customer need?', []);
}

// The exception named in the request takes priority over the first open exception.
function exceptionFor(ctx, record) {
  const order = S.order?.data, groups = (order ? order.exceptions?.groups : S.cust?.exc?.groups) || [];
  const focus = ctx.fields?.ProcessException?.[0];
  const group = groups.find((x) => x.rows.some((row) => row.id === focus)) || groups.find((x) => x.open);
  const exception = record?.obj === 'ProcessException' ? record.id : focus || group?.rows[0]?.id;
  const about = group ? `the ${group.category} exception on order ${group.order.number}` : 'this exception';
  const subject = group ? `${group.category} exception on order ${group.order.number}` : 'Process exception';
  return { exception, about, subject };
}

function recordNote(text, fallback) {
  return (text.match(/\bnote(?: saying| that)?:?\s+(.{3,200})$/i)?.[1] || fallback).replace(/^./, (x) => x.toUpperCase());
}

function exceptionReply(t, text, { exception: record, about, subject }) {
  if (!record) return null;
  if (/\b(resolve|resolved|mark .*(done|fixed)|close (the|this) exception|void)\b/.test(t)) {
    const status = /\bvoid/.test(t) ? 'Voided' : 'Resolved';
    const fallback = S.agentLook?.text ? 'Fixed through OM Service Console.' : 'Fixed on the order through OM Service Console.';
    const fill = step('fill', { action: 'exstatus', record, status, note: recordNote(text, fallback) });
    return say(`I can fill in **${status}** for ${about}, with a note of what was done. Check it, tick the box and submit.\n\n${fill}`, []);
  }
  if (/\b(open|create|new|raise) (a )?case\b/.test(t)) {
    const fill = step('fill', { action: 'excase', record, case: 'new', subject, priority: 'High', note: 'Case opened from OM Service Console.' });
    return say(`I can fill in a new case for ${about}. Check the subject and priority, then submit.\n\n${fill}`, []);
  }
  const num = t.match(/\bcase (\d{3,})\b/)?.[1];
  if (/\b(tie|link|attach)\b/.test(t) && num) return say(`I can fill in case ${num} for ${about}.\n\n${step('fill', { action: 'excase', record, case: num })}`, []);
  return null;
}

function recordNoteReply(t, text, r, { exception, about }) {
  if (!/\b(add|write|leave) a note\b/.test(t)) return null;
  if (r?.obj === 'ReturnOrder') {
    const note = recordNote(text, 'Customer contacted about this return.');
    return say(`I can fill in the note on return ${r.title}.\n\n${step('fill', { action: 'ronote', record: r.id, note })}`, []);
  }
  if (!exception) return null;
  const note = recordNote(text, 'Customer contacted.');
  return say(`I can fill in a note on ${about}.\n\n${step('fill', { action: 'exnote', record: exception, note })}`, []);
}

// The order must be on screen before Agentforce can propose a fill for it.
function openOrderForAction(r, kind) {
  const number = r.order.number || r.order.id;
  const navigate = step('go', { to: 'order', id: r.order.id });
  return say(`Open order ${number}, then ask for **${FILLS[kind].label}** on ${r.title} again.\n\n${navigate}`, []);
}

function returnRecordReply(r, t, text) {
  if (/\bapprove\b/.test(t)) return say(`I can fill in **Approved** for return ${r.title}.\n\n${step('fill', { action: 'rostatus', record: r.id, status: 'Approved' })}`, []);
  if (/\bcancel (the |this )?return\b/.test(t)) {
    const note = recordNote(text, 'The customer is keeping the items.');
    return say(`I can fill in cancelling return ${r.title}. Nothing on it has been received, so nothing is refunded.\n\n${step('fill', { action: 'rocancel', record: r.id, note })}`, []);
  }
  if (r.order && /\b(receive|came back)\b/.test(t)) return openOrderForAction(r, 'receive');
  return null;
}

function fulfillmentRecordReply(r, t, text) {
  const st = text.match(/\bset it to (.+?)\.?$/i)?.[1];
  if (st) return say(`I can fill in **${st}** for ${r.title}.\n\n${step('fill', { action: 'fostatus', record: r.id, status: st })}`, []);
  if (MARK_FULFILLED.test(t)) return openOrderForAction(r, 'fofulfil');
  if (/\bmove\b/.test(t)) return openOrderForAction(r, 'fomove');
  if (/\bcancel (this|the|it)\b/.test(t)) return openOrderForAction(r, 'fovoid');
  if (/\breship\b/.test(t)) return openOrderForAction(r, 'reship');
  return null;
}

// A record's own actions: an exception's status, note or case; a return's status; an invoice's or credit memo's balance.
function recordAsk(t, ctx, text = t) {
  const r = S.rec?.data, exception = exceptionFor(ctx, r);
  const reply = exceptionReply(t, text, exception) || recordNoteReply(t, text, r, exception);
  if (reply) return reply;
  if (r?.obj === 'ReturnOrder') return returnRecordReply(r, t, text);
  if (r?.obj === 'FulfillmentOrder' && r.order) return fulfillmentRecordReply(r, t, text);
  if (r?.obj === 'Invoice' && /\bcollect\b/.test(t)) return say(`I can fill in collecting what's owed on invoice ${r.title}.\n\n${step('fill', { action: 'collect', record: r.id })}`, []);
  if (r?.obj === 'CreditMemo' && /\brefund\b/.test(t)) return say(`I can fill in refunding what's left on credit memo ${r.title}.\n\n${step('fill', { action: 'memorefund', record: r.id })}`, []);
  return null;
}

// Questions only a lookup answers: what they bought and what's like it, pickup near the customer, stock, delivery dates and where it ships from, and the store's products.
function lookFor(t) {
  const d = S.order?.data, named = d?.lines.filter((l) => words(l.name).split(' ').some((w) => w.length > 3 && words(t).split(' ').includes(w))).map((l) => l.name) || [];
  const items = { ...(named.length && { items: named }), ...(!d && S.rec?.data?.order && { order: S.rec.data.order.id }) };
  if (/\b(routing|routed|why .*\b(go|went|sent|ship(s|ped)?) (to|from|there)|why (this|that) (location|warehouse|store))\b/.test(t))
    return say(`Here's why Order Management sent it there:\n\n${step('look', { what: 'routing', ...(S.rec?.data?.obj === 'FulfillmentOrder' && { target: S.rec.data.title }), ...(!d && S.rec?.data?.order && { order: S.rec.data.order.id }) })}`, []);
  if (/\b(bought before|bought|purchase history|similar|what else|recommend)\b/.test(t))
    return say(`Here's what they bought, and what's like it in the store:\n\n${step('look', { what: 'suggest', ...(!d && S.rec?.data?.order && { order: S.rec.data.order.id }) })}`, []);
  if (/\b(pick ?(it |them )?up|collect|near (me|them|her|him)|close by|nearby store|in store)\b/.test(t))
    return say(`Here are the stores near them that can hand it over, with when it's ready and the stock at each:\n\n${step('look', { what: 'pickup', ...items })}`, []);
  if (/\b(closest|nearest|which (location|warehouse|store)|where .*ship(s|ped)? from|ship from)\b/.test(t))
    return say(`Delivery Estimation picks the location that gets it to the customer soonest, so that's the nearest one with stock. Here's what it says, and stock at each location:\n\n${step('look', { what: 'delivery', ...items })}\n${step('look', { what: 'stock', ...items })}`, []);
  if (/\b(when will|arrive|arrives|delivery date|get it|get them|how long|eta)\b/.test(t))
    return say(`Here's when it would arrive at the order's ship-to, by each delivery method the store offers:\n\n${step('look', { what: 'delivery', ...items })}`, []);
  if (/\b(in stock|stock|available|inventory|how many left)\b/.test(t) && !/\b(find|search|look up)\b/.test(t))
    return say(`Stock at each location that can ship it:\n\n${step('look', { what: 'stock', ...items })}`, []);
  const q = t.match(/\b(?:find|search for|look up|do (?:we|you) have|show me|any)\s+(?:a |an |the |some )?([a-z0-9][a-z0-9 -]{1,40}?)(?:\?|$| in | for )/)?.[1];
  if (q && !GO.some(([, re]) => re.test(q))) return say(`From the store's catalog, with prices and stock:\n\n${step('look', { what: 'products', q: q.trim() })}`, []);
  return null;
}

// A bundle is one item, by its main line, and a part named stands for its bundle.
function proposalItems(d, scope, target) {
  if (scope === 'order') return { lines: fillLines(d), raw: d.lines, mainOf: (line) => line.bundleId || line.id };
  if (scope === 'ro') return { lines: target.lines, raw: target.lines, mainOf: (line) => line.id };
  const units = new Map((target.bundles || []).flatMap((unit) => unit.lines.map((id) => [id, unit])));
  const mainOf = (line) => {
    const unit = units.get(line.id);
    if (!unit) return line.id;
    return target.lines.find((m) => unit.lines.includes(m.id) && m.orderItemSummaryId === unit.bundleId)?.id || line.id;
  };
  return { lines: target.lines.filter((line) => mainOf(line) === line.id), raw: target.lines, mainOf };
}

function fitsProposal(kind, line) {
  if (kind === 'cancel' || kind === 'swap') return line.cancelable > 0;
  if (['return', 'rma', 'exchange'].includes(kind)) return line.returnable > 0;
  if (kind === 'adjust') return (line.lineAmount ?? 0) > 0;
  if (kind === 'focreate') return line.toFulfill > 0;
  return true;
}

function proposalLine(kind, { lines, raw, mainOf }, said) {
  const named = lines.find(said) || lines.find((m) => raw.some((line) => said(line) && mainOf(line) === m.id));
  return named && fitsProposal(kind, named) ? named : lines.find((line) => fitsProposal(kind, line)) || lines[0];
}

function proposalReason(t, list) {
  const mention = words(t);
  return list?.find((reason) => mention.includes(words(reason)))
    || (/(late|delay)/.test(t) && list?.find((reason) => /late|delay/i.test(reason)))
    || (/damag/.test(t) && list?.find((reason) => /damag/i.test(reason)))
    || list?.[0];
}

function adjustmentInputs(t, line, quantity) {
  const percent = Number(t.match(/(\d{1,3})\s*%/)?.[1]) || null;
  if (percent) return { lines: [{ item: line.name, percent }] };
  return { lines: [{ item: line.name, amount: quantity || 10 }] };
}

function proposalInputs(kind, t, line) {
  const quantity = Number(t.match(/\b(\d{1,3})\b(?!\s*%)/)?.[1]) || null;
  if (kind === 'receive') return { all: true };
  if (kind === 'credit') return { amount: quantity || 10, note: /late|delay/.test(t) ? 'Late delivery' : 'Goodwill credit' };
  if (kind === 'adjust') return adjustmentInputs(t, line, quantity);
  if (kind === 'edit') return { lines: [{ item: line.name, quantity: quantity ?? line.qty }] };

  const inputs = {};
  if (['cancel', 'return', 'rma', 'exchange', 'focancel', 'fomove', 'reship', 'focreate'].includes(kind)) {
    inputs.lines = [{ item: line.name, quantity: quantity || 'all' }];
  }
  if (kind === 'swap') inputs.item = line.name;
  const wanted = t.match(/\bfor (?:a |an |the |some )?([a-z][a-z0-9 ]{2,30})$/)?.[1];
  if ((kind === 'swap' || kind === 'exchange') && wanted) inputs.replacement = wanted;
  return inputs;
}

function shipmentInputs(text) {
  const tracking = text.match(/\btracking(?: number)?:? ([A-Z0-9]{8,})\b/i)?.[1];
  const carrier = ['UPS', 'FedEx', 'USPS'].find((name) => new RegExp(`\\b${name}\\b`, 'i').test(text));
  return { ...(tracking && { tracking }), ...(carrier && { carrier }) };
}

function proposalSpec(kind, t, d, target, line, text) {
  const scope = { action: kind, ...(target && { target: target.number }) };
  if (kind === 'fofulfil') return { ...scope, ...shipmentInputs(text) };
  const spec = { ...scope, ...proposalInputs(kind, t, line) };
  if (['fomove', 'focreate', 'reship'].includes(kind)) {
    const loc = (d.locations || []).find((l) => l.id !== target?.locationId);
    if (loc) spec.location = loc.name;
  }
  if (kind === 'reship') spec.method = d.deliveryMethods?.[0]?.name;
  if (!['receive', 'fomove', 'focreate', 'reship'].includes(kind)) {
    spec.reason = proposalReason(t, ['rma', 'exchange'].includes(kind) ? d.returnReasons : reasonsOf(d, kind));
  }
  if (['cancel', 'return'].includes(kind) && /shipping|delivery/.test(t)) spec.refundShipping = true;
  return spec;
}

function shipToReply(d, t, item, list) {
  const at = (list || []).find((x) => !x.isDefault && x.ref);
  const to = { ...(at && { address: at.ref }), ...(item && { lines: [{ item: item.name, quantity: 1 }] }) };
  const address = at ? ` at their ${String(at.source || 'saved').toLowerCase()} address` : '';
  const moved = item ? `, and one ${item.name} moved there` : '';
  const detail = at ? 'The page fills the address in from the one they saved' : 'They have no other saved address, so type it in its card';
  const fill = step('fill', { action: 'edit', shipTos: [to], reason: proposalReason(t, reasonsOf(d, 'edit')) });
  return say(`I can fill in **${FILLS.edit.label}** on order ${d.order.OrderNumber} with a new ship-to${address}${moved}. `
    + `${detail}, and the store prices it there. Select the step, then preview the change with the customer, tick their agreement, and submit when they're happy.\n\n`
    + fill);
}

// Edit a new ship-to at the first saved address other than the default, using the address reference rather than the address.
function proposeShipTo(d, t, lines, said) {
  const movable = lines.filter((l) => l.editable && !l.bundleId);
  const item = movable.find(said) || movable[0];
  if (S.cust?.addr) return shipToReply(d, t, item, S.cust.addr.list);
  return customerAddresses(S.cust).then((addresses) => shipToReply(d, t, item, addresses?.list));
}

function proposeNewestOrder() {
  const o = S.cust?.svc?.orders?.[0];
  return o ? say(`Which order? I'll start with their newest, **${o.OrderNumber}**: open it and ask again. ${step('go', { to: 'order', id: o.Id })}`, [])
    : say('Find the customer and open the order first.', []);
}

// A change on the open order (or their newest), filled in from the words: the item named, else the first one it fits.
function proposalTarget(candidates, kind, t) {
  const eligible = candidates.filter((entry) => entry.kinds.includes(kind));
  const named = eligible.find(({ t: record }) => record.number && t.includes(String(record.number).toLowerCase()));
  return (named || eligible[0])?.t;
}

function propose(kind, t, ctx, text) {
  const d = S.order?.data;
  if (!d) return proposeNewestOrder();
  const a = availableActions(d), scope = FILLS[kind].scope;
  const target = scope === 'order' ? null : proposalTarget(a[scope], kind, t);
  if (scope === 'order' && !a.order.includes(kind)) {
    if (kind === 'cancel' && a.fo.some((x) => x.kinds.includes('focancel'))) return propose('focancel', t, ctx, text);
    return say(`**${FILLS[kind].label}** isn't open on order ${d.order.OrderNumber} right now. Ask me what can be done instead.`, []);
  }
  if (scope !== 'order' && !target) return say(`Nothing on order ${d.order.OrderNumber} can take **${FILLS[kind].label}** right now.`, []);
  // The money's fixes open with nothing in them: the person chooses the card or where the refund goes.
  if (kind === 'pay') return say(`I've opened **${FILLS.pay.label}** on order ${d.order.OrderNumber} for the $${d.money.missing.toFixed(2)} that's missing. Choose the card with the customer, preview it, tick their agreement, and take it when they're happy. I don't fill in a card.\n\n${step('fill', { action: 'pay' })}`, []);
  if (kind === 'settle') return say(`I've opened **${FILLS.settle.label}** on order ${d.order.OrderNumber}. Choose with the customer where the money goes, then preview it and submit.\n\n${step('fill', { action: 'settle' })}`, []);

  return proposeOrderChange(kind, t, d, scope, target, text);
}

function proposeOrderChange(kind, t, d, scope, target, text) {
  if (kind === 'fofulfil') {
    const fill = step('fill', proposalSpec(kind, t, d, target, null, text));
    return say(`I can fill in **${FILLS[kind].label}** for ${target.number} on order ${d.order.OrderNumber}. Select the step, then preview and submit. Once it’s submitted, the org invoices it and charges the order’s payment.\n\n${fill}`, []);
  }
  const items = proposalItems(d, scope, target), asked = words(t).split(' ');
  const said = (l) => words(l.name).split(' ').some((w) => w.length > 3 && asked.includes(w));
  if (kind === 'edit' && SHIP_TO.test(t)) return proposeShipTo(d, t, items.lines, said);
  const line = proposalLine(kind, items, said), spec = proposalSpec(kind, t, d, target, line, text);
  const itemText = line ? ` for ${line.name}` : '';
  const targetText = target ? ` on ${target.number}` : '';
  return say(`I can fill in **${FILLS[kind].label}**${itemText}${targetText} on order ${d.order.OrderNumber}. Select the step, then preview the change with the customer, tick their agreement, and submit when they're happy.\n\n${step('fill', spec)}`);
}

// An exception: what it says, what it means, and the action that would clear it, where there is one.
async function diagnose(ctx) {
  const open = S.order?.data, groups = (open ? open.exceptions?.groups : S.cust?.exc?.groups) || [];
  const ids = new Set(ctx.fields?.ProcessException || []);
  const g = groups.find((x) => x.rows.some((r) => ids.has(r.id)) && x.open) || groups.find((x) => x.open);
  if (!g) return say('There are no open process exceptions here. Open the order or the Exceptions tab and ask again.', []);
  const why = g.description || g.message || 'No message on it.';
  if (/fulfil|stock|allocat|rout|inventory/i.test(`${g.category} ${why}`)) {
    // The real agent reads the order with its own read actions; the demo reads it the way the page does.
    const d = open?.order.Id === g.order.id ? open : await hooks.j(`/api/cs/order/${g.order.id}`).catch(() => null);
    if (!d) return say(`**${g.category} exception on order ${g.order.number}**: ${why} ${step('go', { to: 'order', id: g.order.id })}`, ['OMC_Service_Desk_GetRecordDetails']);
    const a = availableActions(d), move = a.fo.find((x) => x.kinds.includes('fomove')), loc = (d.locations || []).find((l) => l.id !== move?.t.locationId);
    const fix = move && loc ? [`Move it to **${loc.name}**, which has stock: the fulfillment order is released and made again there.`, step('fill', { action: 'fomove', order: d.order.Id, target: move.t.number, location: loc.name, label: `Fill in Move to ${loc.name}` })]
      : a.order.includes('focreate') && loc ? [`Create the fulfillment order from **${loc.name}**.`, step('fill', { action: 'focreate', order: d.order.Id, all: true, location: loc.name })]
      : a.order.includes('cancel') ? ['If the customer would rather not wait, cancel what can’t ship.', step('fill', { action: 'cancel', order: d.order.Id, all: true, reason: reasonsOf(d, 'cancel')?.[0] })] : ['Nothing on the order can be changed to clear it here.'];
    return say(`**${g.category} exception${g.count > 1 ? ` (×${g.count})` : ''} on order ${g.order.number}**\n\n- **What it says:** ${why}\n- **What it means:** routing couldn't place the items at the location it chose, so the fulfillment order is stuck before it reaches a warehouse.\n- **Fix:** ${fix[0]}\n- **Then:** once it's submitted, ask me to resolve the exception, and I'll fill in Resolved with a note.\n\n${fix[1] || ''}`, ['OMC_Service_Desk_GetRecordDetails', 'OMC_Service_Desk_QueryRecords']);
  }
  if (/payment|auth|capture/i.test(`${g.category} ${why}`)) {
    // A refund that didn't start can be finished here, and so can a payment that was turned down, where a card can be taken.
    const d = open?.order.Id === g.order.id ? open : await hooks.j(`/api/cs/order/${g.order.id}`).catch(() => null);
    if (d?.can?.settle && /refund/i.test(`${g.category} ${why}`)) return say(`**${g.category} exception on order ${g.order.number}**\n\n- **What it says:** ${why}\n- **What it means:** a credit memo on the order has money Order Management didn't send back.\n- **Fix:** Finish a refund sends it, to the payment method or as store credit, whichever you choose.\n\n${step('go', { to: 'order', id: g.order.id })}`, ['OMC_Service_Desk_GetRecordDetails']);
    if (d?.can?.pay) return say(`**${g.category} exception on order ${g.order.number}**\n\n- **What it says:** ${why}\n- **What it means:** the payment gateway turned down the authorization or capture, so $${d.money.missing.toFixed(2)} of the order isn't paid.\n- **Fix:** Take the payment holds what's missing on a card on the order or a new one, as the customer chooses.\n\n${step('fill', { action: 'pay', order: g.order.id })}`, ['OMC_Service_Desk_GetRecordDetails']);
    return say(`**${g.category} exception on order ${g.order.number}**\n\n- **What it says:** ${why}\n- **What it means:** the payment gateway turned down the authorization or capture.\n- **Next:** check the payment on the order's timeline. No card can be taken for this order here, so ask the customer to update their card through the store.\n\n${step('go', { to: 'timeline', id: g.order.id })}`, ['OMC_Service_Desk_GetRecordDetails']);
  }
  // Nothing on the order clears it: the exception itself is triaged, and a case keeps it in front of whoever owns it.
  return say(`**${g.category} exception on order ${g.order.number}**: ${why}\n\nNothing on the order clears this one here. I can fill in **Triaged** with a note; ask me to open a case for it if someone else needs to pick it up.\n\n${step('fill', { action: 'exstatus', record: g.rows[0].id, status: 'Triaged', note: 'Looked at in OM Service Console: nothing on the order clears it.' })}`, ['OMC_Service_Desk_GetRecordDetails']);
}
