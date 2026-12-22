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
// Agentforce panel: the launcher, the chat panel, per-view sessions and the context line.
// It talks only to j('/api/agent/…'), like every other panel; om-agent.js (server or om-browser.js) makes the real calls.
// Pure helpers are exported for tests, and nothing touches `document` until mountAgent() runs.
import { isReadAction } from './om-agent.js';

export const PROMPTS = {
  console: ['What needs attention right now?', 'Which locations are falling behind?', "Summarise today's exceptions"],
  dashboard: ['Why did this change?', 'Break this down by…', 'Show me examples'],
  limits: ['What is closest to its limit?', 'What is using the most API calls?', 'Will we run out today?'],
  som: ['What can I do for this order?', 'Why is this order stuck?', 'Diagnose the open exceptions'],
};
export const BRIEF = 'Give me a brief on this customer: 3–5 bullets.';
// Who the row says the context is when no one is open. OM Service Console names no view: it's about a person, or no one yet.
const VIEW_LABEL = { console: 'Operations Console', dashboard: 'Dashboard', limits: 'Org Limits' };
// OM Service Console sends record Ids and lowercase screen and action identifiers. The other views send view state.
// `facts` (what the page shows, minus anything personal) go in a second block; `label` and `who` (the open customer's name)
// are display only and never sent.
const FIELDS = { console: ['range', 'layer', 'location'], dashboard: ['tab', 'period', 'panel', 'object', 'filter'], limits: ['live'],
  som: ['Account', 'OrderSummary', 'FulfillmentOrder', 'ReturnOrder', 'Case', 'ProcessException', 'screen', 'action'] };
const ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const TOKEN_KEYS = new Set(['screen', 'action']), TOKEN = /^[a-z][a-z0-9-]{0,40}$/;
// Catches emails, phone numbers and street addresses; it can't recognise a name, so what may be shown is decided by the AGENT flag on panel() in index.html.
const PII = [/@/, /^[+\d\s().-]*$/, /\b\d+\s+\w+(\s+\w+)?\s+(st|street|ave|avenue|rd|road|blvd|boulevard|ln|lane|dr|drive|way|ct|court|pl|place)\b/i];
const looksPersonal = (v) => PII[0].test(v) || (PII[1].test(v) && (v.match(/\d/g) || []).length >= 7) || PII[2].test(v);
// `;` `]` `[` `=` and line breaks would let a value end the context line or forge a key, so they become spaces.
const clean = (v) => String(v).replace(/[;[\]=\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

function values(view, key, v) {
  const list = (Array.isArray(v) ? v : [v]).filter((x) => x != null && x !== '').map(clean).filter(Boolean);
  if (view !== 'som') return list.filter((x) => !looksPersonal(x));
  return list.filter((x) => (TOKEN_KEYS.has(key) ? TOKEN : ID).test(x));
}
function entries(ctx) {
  const keys = FIELDS[ctx?.view]; if (!keys) return null;
  return keys.map((k) => [k, values(ctx.view, k, ctx.fields?.[k])]).filter(([, vs]) => vs.length);
}

// Facts are longer than field values but get the same treatment: no brackets or line breaks, `;` stays the separator.
const cleanFact = (v) => String(v).replace(/[[\]\r\n]+/g, ' ').replace(/;/g, ',').replace(/\s+/g, ' ').trim().slice(0, 160);
export const MAX_FACTS = 15;
// OM Service Console sends everything on screen (an order's lines, its fulfillment and return orders, a record's lists, a new order's
// lines), so its facts fill a budget of characters instead of a count: a question and its context go out as one message of
// at most MESSAGE_MAX (the limit om-agent.js agentMessage() checks), and service/agent.js packs what's open first and names
// by Id what doesn't fit.
export const MESSAGE_MAX = 4000;
export const OM_BUDGET = 3200;
export function contextFacts(ctx) {
  const all = (Array.isArray(ctx?.facts) ? ctx.facts : []).filter((x) => x != null && x !== '').map(cleanFact).filter((x) => x && !looksPersonal(x));
  if (ctx?.view !== 'som') return all.slice(0, MAX_FACTS);
  const out = [];
  let used = 0;
  for (const f of all) {
    const add = f.length + (out.length ? 2 : 0); // joined with '; '
    if (used + add > OM_BUDGET) break;
    out.push(f); used += add;
  }
  return out;
}

export function contextLine(ctx) {
  const e = entries(ctx); if (!e) return '';
  const facts = contextFacts(ctx);
  return `[Context: ${[`view=${ctx.view}`, ...e.map(([k, vs]) => `${k}=${vs.join(',')}`)].join('; ')}]${facts.length ? `\n[On screen: ${facts.join('; ')}]` : ''}`;
}

const NOUN = { Account: 'Account', OrderSummary: 'Order summary', Case: ['case', 'cases'], ProcessException: ['exception', 'exceptions'],
  FulfillmentOrder: ['fulfillment order', 'fulfillment orders'], ReturnOrder: ['return order', 'return orders'] };
// Who the context is (the open customer, else the view), then what's on screen (the row shows it boldest), then its details.
// A page's label uses ` · ` between them.
const oneLine = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
export function contextParts(ctx) {
  const e = entries(ctx); if (!e) return null;
  const parts = ctx.label ? oneLine(ctx.label, 200).split(' · ').filter(Boolean)
    : e.map(([k, vs]) => Array.isArray(NOUN[k]) ? `${vs.length} ${NOUN[k][vs.length === 1 ? 0 : 1]}` : `${NOUN[k] || k} ${vs.join(', ')}`);
  return { who: oneLine(ctx.who, 80) || VIEW_LABEL[ctx.view] || '', parts };
}
export function contextLabel(ctx) {
  const p = contextParts(ctx);
  return p ? [p.who, ...p.parts].filter(Boolean).join(' · ') : '';
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// A record link the agent writes: [label](ObjectApiName/Id), or a Lightning record address (…/lightning/r/Object/Id/view).
// Anything else in a link's parentheses is no record: its label shows as text and the address is dropped.
const LINK = /\[([^\]\n]{1,120})\]\(([^)\s]{1,300})\)/g;
const LIGHTNING = /^(?:https:\/\/[^/]+)?\/lightning\/r\/([A-Za-z][A-Za-z0-9_]{0,79})\/([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)\/view$/;
const OBJ_ID = /^(?:record:)?([A-Za-z][A-Za-z0-9_]{0,79})\/([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)$/;
export function recordRef(target) {
  const m = String(target).match(LIGHTNING) || String(target).match(OBJ_ID);
  return m ? { obj: m[1], id: m[2] } : null;
}
// Agent text is escaped first; then only paragraphs, `-` bullets, **bold** and record links become markup. A record link is
// a button (data-agent-rec) only when `canOpen(obj)` says the page can open that object; other links show their label.
export function renderText(s, { canOpen = () => false } = {}) {
  const inline = (t) => {
    const links = [];
    // Links become placeholders first (NUL can't come from the agent: it's stripped), so **bold** can wrap them.
    const raw = String(t).replace(/\0/g, '').replace(LINK, (m, label, target) => {
      const r = recordRef(target), name = esc(label.trim());
      links.push(r && canOpen(r.obj) ? `<button type="button" class="agent-rec" data-agent-rec="${esc(r.obj)}:${esc(r.id)}">${name}</button>` : name);
      return `\0${links.length - 1}\0`;
    });
    return esc(raw).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\0(\d+)\0/g, (m, i) => links[i]);
  };
  return String(s ?? '').trim().split(/\n\s*\n/).map((block) => {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length && lines.every((l) => /^[-*•]\s+/.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^[-*•]\s+/, ''))}</li>`).join('')}</ul>`;
    return lines.length ? `<p>${lines.map(inline).join('<br>')}</p>` : '';
  }).join('');
}

// The auto-brief runs once per thing per page session. A page says what it's about (ctx.brief: { key, text }, null while
// that's still loading); without one it's the customer.
export const briefOf = (c) => (c?.brief !== undefined ? c.brief : c?.customer ? { key: c.customer, text: BRIEF } : null);
export function createBriefs() {
  const done = new Set();
  return { take: (id) => { if (!id || done.has(id)) return false; done.add(id); return true; } };
}

// One agent session per view, started on the first question and kept for the ones after it. Its questions go out one at a
// time, in the order asked: two out at once (the agent's brief, and a question asked before it's answered), and the Agent API
// answers one of them with empty text. One that's waiting when New chat ends its session goes nowhere.
// A session the server says has ended is restarted and the question resent once. Idle sessions end after idleMs.
export function createSessions({ j, idleMs = 15 * 60 * 1000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const live = new Map(); // view -> { id: Promise<string>, turn: Promise (settles when the last question queued is done), timer, inFlight, ended }
  const ending = new Set();
  let closeOnDisconnect;
  const post = (url, body) => j(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  const endSession = (id, opts) => j(`/api/agent/session/${encodeURIComponent(id)}`, { method: 'DELETE', ...opts });
  function ensure(view) {
    let s = live.get(view);
    if (!s) {
      s = { id: post('/api/agent/session').then((r) => r.sessionId), turn: Promise.resolve(), timer: null, inFlight: 0, ended: false };
      s.id.catch(() => { if (live.get(view) === s) live.delete(view); });
      live.set(view, s);
    }
    return s;
  }
  function end(view, opts = {}) {
    const s = live.get(view); if (!s) return;
    live.delete(view); clearTimer(s.timer); s.ended = true;
    const pending = s.id.then((id) => closeOnDisconnect ? closeOnDisconnect(id) : endSession(id, opts))
      .catch(() => {}).finally(() => ending.delete(pending));
    ending.add(pending);
    return pending;
  }
  async function send(view, text) {
    for (let attempt = 0; ; attempt++) {
      const s = ensure(view);
      // The idle clock stops while a question is out or waiting, so a slow answer can't end its own session.
      clearTimer(s.timer); s.timer = null; s.inFlight++;
      const turn = s.turn.then(async () => {
        const id = await s.id;
        // Its session ended while it waited: New chat drops it, and one that expired under an earlier question sends it again.
        if (live.get(view) !== s) throw Object.assign(new Error('The chat ended.'), { kind: s.ended ? 'ended' : 'expired' });
        return post('/api/agent/message', { sessionId: id, text });
      });
      s.turn = turn.catch(() => {});
      try {
        return await turn;
      } catch (e) {
        if (s.ended || e.kind !== 'expired' || attempt > 0) throw e;
        if (live.get(view) === s) { live.delete(view); clearTimer(s.timer); }
      } finally {
        if (--s.inFlight === 0 && live.get(view) === s) s.timer = setTimer(() => end(view), idleMs);
      }
    }
  }
  function endAll(opts, close) {
    if (close) closeOnDisconnect = (id) => close(id, opts);
    for (const view of live.keys()) end(view, opts);
    return Promise.all(ending).finally(() => { closeOnDisconnect = undefined; });
  }
  return { send, end, endAll };
}

const ERRORS = {
  auth: "Agentforce didn't accept your session. Sign in again to use it.",
  missing: "Agentforce isn't set up in this org.",
  unavailable: "Agentforce isn't available right now. Check that the agent is active and that Agentforce is on in Setup.",
  forbidden: "This app isn't connected to the agent. In Setup → Agentforce Agents → OM Console Assistant → Connections, add Salesforce Order Management Operations Console under API.",
  scope: 'Sign in again to turn on Agentforce. The app needs the chatbot_api and sfap_api scopes.',
  credits: 'Agentforce has no credits left in this org. An admin can check Flex Credits in Setup → Digital Wallet.',
};
// The errors an admin fixes in Setup get a link to the steps for turning Agentforce on (the README's "Turn on Agentforce").
export const SETUP_URL = 'https://github.com/salesforce/order-management-operations-console#turn-on-agentforce';
export const SETUP_KINDS = ['missing', 'unavailable', 'forbidden', 'scope', 'credits'];
// Planner bundles prefix action names with the topic (OMC_Order_Lookup_QueryRecords → Query Records), and live replies
// can name them as copilotActionOutput/OMC_Analysis_QueryRecordsWithAggregate.
export const actionLabel = (a) => String(a).replace(/^.*\//, '').replace(/^OMC_(Order_Lookup|Analysis|Service_Desk)_/, '').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');

// The panel's own words. A page in another language passes `text` to mountAgent with any of these replaced; what it leaves out
// stays English (the console passes nothing). {name} is filled from the values the panel has (actions, message).
export const TEXT = {
  open: 'Agentforce (A)', badge: 'Brief ready', title: 'Agentforce', newChat: 'New chat', close: 'Close', context: 'Context', sentWith: 'Sent with each question', sentWithFacts: 'Sent with each question:',
  placeholder: 'Ask about orders, exceptions or these numbers', placeholderOm: 'Ask, or say what the customer needs', message: 'Message', send: 'Send', thinking: 'Thinking', retry: 'Retry', signIn: 'Sign in',
  hiOm: 'Ask about this customer and their orders, or ask me to take you somewhere or fill in a change. I never submit anything: you check the preview and submit it.',
  guard: 'The agent used an action that may have changed data: {actions}. Check the record in Salesforce.',
  setup: 'Setup steps', noAnswer: '(No answer.)', checkFailed: "Agentforce couldn't be checked: {message}", noReply: "Agentforce didn't answer.", didntWork: "That didn't work.",
  errors: {},
};
const fmt = (s, vars = {}) => String(s).replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(vars, k) ? vars[k] : m));

// Inside a frame taller than the screen, the bottom of the page is out of sight until the page around the frame scrolls:
// Order Management's web tab is 1,100 px tall, and a laptop shows about 650 px of it. An IntersectionObserver sees the part
// of the frame that's on screen, even from another origin, so the page's styles can sit the launcher (and anything else pinned to
// the bottom) at that part's bottom: --view-gap is how far above the frame's bottom it is, --view-h how tall it is.
// Outside a frame neither is set, and each page's defaults (0px and 100vh) keep the window's own bottom.
// The frame is watched as a column of thin strips: an observer reports only when how much of a target shows changes, and
// one tall target shows as much in the middle of a scroll as at its start. Each strip reports as it comes into sight or
// leaves it, in tenths: on a 1,100 px frame, within 6 px.
export function followView({ win = window, doc = document, strips = 20 } = {}) {
  if (win.top === win || typeof win.IntersectionObserver !== 'function') return;
  const root = doc.documentElement, seen = new Map(), targets = [];
  const io = new win.IntersectionObserver((entries) => {
    for (const e of entries) seen.set(e.target, e.intersectionRect);
    const on = [...seen.values()].filter((r) => r.height > 0);
    if (!on.length) return; // the frame is out of sight: there's nothing to place
    const top = Math.min(...on.map((r) => r.top)), bottom = Math.max(...on.map((r) => r.bottom));
    root.style.setProperty('--view-gap', `${Math.max(0, Math.round(win.innerHeight - bottom))}px`);
    root.style.setProperty('--view-h', `${Math.round(bottom - top)}px`);
  }, { threshold: Array.from({ length: 11 }, (_, i) => i / 10) });
  for (let i = 0; i < strips; i++) {
    const strip = doc.createElement('div');
    for (const [k, v] of [['position', 'fixed'], ['left', '0'], ['top', `${(i * 100) / strips}%`], ['width', '1px'], ['height', `${100 / strips}%`], ['pointer-events', 'none']]) strip.style.setProperty(k, v);
    strip.setAttribute('aria-hidden', 'true');
    doc.body.append(strip);
    targets.push(strip);
    io.observe(strip);
  }
  return () => {
    io.disconnect();
    for (const strip of targets) strip.remove();
    root.style.removeProperty('--view-gap');
    root.style.removeProperty('--view-h');
  };
}

// directives (OM Service Console): parse(text) takes the page's instructions out of a reply ({ text, items }, each item with a
// label). run(item, current) handles a step while its reply still belongs to the active chat.
// Optional capture() checks whether the person is still on the original screen. Optional canAutoRun(item) selects which steps
// can run on arrival, and optional followUp(item) supplies the next question when an automatic lookup has found something.
// records (optional): { canOpen(obj), open(obj, id) }, how the page opens a record the agent links to by name.
// The launcher's and the panel's icon: a plain chat bubble drawn here in the theme's Agentforce colour (currentColor), named
// by the button's title and the panel's label, so it's aria-hidden. It's generic on purpose: the repo is Apache-2.0, which
// would also license any icon in it, so no Salesforce or Agentforce icon ships here. It has no four-point sparkle, the
// common "AI" motif, so it can't read as one of those icons.
export const AGENT_ICON = '<svg class="agent-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';

function panelMarkup(T) {
  return `
    <button class="agent-btn" id="agentBtn" type="button" aria-expanded="false" aria-controls="agentPanel" title="${esc(T.open)}">
      ${AGENT_ICON}<span class="agent-badge hide" aria-label="${esc(T.badge)}"></span></button>
    <section class="agent-panel hide" id="agentPanel" role="dialog" aria-label="${esc(T.title)}">
      <header>${AGENT_ICON}<b>${esc(T.title)}</b>
        <button type="button" class="chip" data-a="new">${esc(T.newChat)}</button><button type="button" class="agent-x" data-a="close" aria-label="${esc(T.close)}">×</button></header>
      <div class="agent-ctx"></div>
      <div class="agent-msgs" aria-live="polite"></div>
      <div class="agent-prompts"></div>
      <form class="agent-in"><textarea rows="2" maxlength="3500" placeholder="${esc(T.placeholder)}" aria-label="${esc(T.message)}"></textarea><button type="submit" class="chip">${esc(T.send)}</button></form>
    </section>`;
}

function createPanelState(options) {
  const { root, text: words, demo = false, j } = options;
  const host = root || document.body;
  const T = { ...TEXT, ...words };
  host.insertAdjacentHTML('beforeend', panelMarkup(T));
  const btn = host.querySelector('#agentBtn'), panel = host.querySelector('#agentPanel');
  const stopFollowing = followView(); // in a frame taller than the screen (an Order Management tab), stay in sight
  const $ = (selector) => panel.querySelector(selector);
  return {
    ...options, demo, host, T, btn, panel, $, input: $('textarea'), stopFollowing, listeners: new AbortController(),
    errs: { ...ERRORS, ...T.errors }, sessions: createSessions({ j }), briefs: createBriefs(),
    chats: { console: [], dashboard: [], som: [] }, pending: { console: 0, dashboard: 0, som: 0 },
    open: false, disposed: false, checked: demo ? Promise.resolve(true) : null, unavailable: null, busy: 0, badge: false,
    briefWanted: false, briefCustomer: null, shown: null, promptsShown: null,
  };
}

const panelContext = (ui) => ui.getContext() || { view: 'console', fields: {} };
const panelView = (ui) => (ui.chats[panelContext(ui).view] ? panelContext(ui).view : 'console');

function setupLink(ui, kind) {
  if (!SETUP_KINDS.includes(kind)) return '';
  return ` <a href="${SETUP_URL}" target="_blank" rel="noopener">${esc(ui.T.setup)} ↗</a>`;
}

function signInButton(ui, kind) {
  if (kind !== 'scope' && kind !== 'auth') return '';
  return ` <button type="button" class="chip" data-a="signin">${esc(ui.T.signIn)}</button>`;
}

// The row shows what the page is about; hovering lists the facts that go with each question.
function showContext(ui, context) {
  const el = ui.$('.agent-ctx'), facts = contextFacts(context), parts = contextParts(context);
  const part = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text }, cls ? { className: cls } : {});
  const about = part('div', '', 'agent-about');
  about.append(part('span', ui.T.context, 'agent-where'), ...(parts?.who ? [part('b', parts.who, 'agent-who')] : []));
  el.replaceChildren(...(parts ? [about, ...parts.parts.map((x, i) => part(i ? 'span' : 'b', x))] : []));
  el.title = facts.length ? `${ui.T.sentWithFacts}\n${facts.join('\n')}` : ui.T.sentWith;
}

function directiveMarkup(item, index) {
  const disabled = item.busy ? ' disabled' : '';
  const note = item.note ? `<span class="agent-note">${esc(item.note)}</span>` : '';
  const card = item.card ? `<div class="agent-card" data-card="${index}"></div>` : '';
  return `<div class="agent-do"><button type="button" class="chip" data-do="${index}"${disabled}>${esc(item.label)}</button>${note}</div>${card}`;
}

function replyMarkup(ui, reply, index) {
  let guard = '';
  if (reply.guardHit) {
    const actions = reply.actions.filter((action) => !isReadAction(action)).join(', ');
    guard = `<div class="agent-guard">${esc(fmt(ui.T.guard, { actions }))}</div>`;
  }
  const text = renderText(reply.text, { canOpen: (obj) => !!ui.records?.canOpen?.(obj) });
  const steps = reply.items?.map((item, k) => directiveMarkup(item, `${index}:${k}`)).join('');
  const labels = reply.actions?.map((action) => `<span>${esc(actionLabel(action))}</span>`).join('');
  const items = steps ? `<div class="agent-dos">${steps}</div>` : '';
  const actions = labels ? `<div class="agent-acts">${labels}</div>` : '';
  return `<div class="agent-m bot" data-reply="${index}">${guard}${text}${items}${actions}</div>`;
}

function messageMarkup(ui, message, index) {
  if (message.role === 'error') {
    return `<div class="agent-err">${esc(message.text)}${signInButton(ui, message.kind)}${setupLink(ui, message.kind)}</div>`;
  }
  if (message.role !== 'user') return replyMarkup(ui, message, index);
  const failed = message.failed ? ' failed' : '';
  const retry = message.failed
    ? `<div class="agent-fail">${esc(message.failed)} <button type="button" class="linkbtn" data-retry="${index}">${esc(ui.T.retry)}</button></div>` : '';
  return `<div class="agent-m me${failed}">${esc(message.text)}${retry}</div>`;
}

function chatMarkup(ui, view) {
  const list = ui.chats[view], { T, unavailable } = ui;
  let intro = '';
  if (unavailable) {
    const kind = SETUP_KINDS.find((key) => ui.errs[key] === unavailable);
    intro = `<div class="agent-err">${esc(unavailable)}${setupLink(ui, kind)}</div>`;
  } else if (!list.length) {
    const scope = view === 'dashboard' ? 'these numbers' : 'anything in the console';
    const greeting = view === 'som' ? esc(T.hiOm) : `Ask about ${scope}. I can read data, not change it.`;
    intro = `<div class="agent-hi">${greeting}</div>`;
  }
  const messages = list.map((message, index) => messageMarkup(ui, message, index)).join('');
  const typing = ui.pending[view] ? `<div class="agent-m bot typing" aria-label="${esc(T.thinking)}"><i></i><i></i><i></i></div>` : '';
  return intro + messages + typing;
}

function paintPanel(ui) {
  if (ui.disposed) return;
  const context = panelContext(ui), view = panelView(ui);
  ui.shown = view;
  ui.btn.classList.toggle('off', !!ui.unavailable); ui.btn.title = ui.unavailable || ui.T.open;
  ui.btn.classList.toggle('thinking', ui.busy > 0);
  ui.btn.querySelector('.agent-badge').classList.toggle('hide', !ui.badge);
  showContext(ui, context);
  ui.input.placeholder = view === 'som' ? ui.T.placeholderOm : ui.T.placeholder;
  const box = ui.$('.agent-msgs');
  box.innerHTML = chatMarkup(ui, view);
  paintPrompts(ui, context, view);
  mountCards(ui); // include any cards before scrolling to the latest message
  box.scrollTop = box.scrollHeight;
}

// The suggestions are supplied by the current screen when it has its own.
function paintPrompts(ui, context, view = panelView(ui)) {
  const prompts = Array.isArray(context.prompts) && context.prompts.length ? context.prompts : PROMPTS[view];
  const list = ui.unavailable ? [] : prompts.slice(0, 4), key = list.join('\n');
  if (key === ui.promptsShown) return;
  ui.promptsShown = key;
  ui.$('.agent-prompts').innerHTML = list.map((prompt) => `<button type="button" class="chip" data-p="${esc(prompt)}">${esc(prompt)}</button>`).join('');
}

// A step's card is drawn by the page with its own DOM builder.
function mountCards(ui) {
  if (!ui.directives?.mount) return;
  for (const el of ui.panel.querySelectorAll('[data-card]')) {
    const [i, k] = el.dataset.card.split(':').map(Number), item = ui.chats[ui.shown]?.[i]?.items?.[k];
    if (item?.card) ui.directives.mount(item, el);
  }
}

function refreshPanelContext(ui) {
  if (ui.disposed) return;
  if (panelView(ui) !== ui.shown) paintPanel(ui);
  else {
    const context = panelContext(ui), box = ui.$('.agent-msgs');
    showContext(ui, context);
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 8;
    paintPrompts(ui, context);
    mountCards(ui);
    if (atEnd) box.scrollTop = box.scrollHeight;
  }
  maybeBrief(ui);
}

function checkAgent(ui) {
  // Only a found agent is remembered. Retry a miss in case it was just deployed.
  return (ui.checked ||= ui.j('/api/agent/info').then((result) => {
    if (result?.agent) return true;
    ui.checked = null;
    ui.unavailable = ui.errs.missing;
    return false;
  }).catch((error) => {
    ui.checked = null;
    ui.unavailable = ui.errs[error.kind] || fmt(ui.T.checkFailed, { message: error.message });
    return false;
  }));
}

function stillInContext(ui, view, fields) {
  return panelView(ui) === view && JSON.stringify(panelContext(ui).fields) === JSON.stringify(fields);
}

function receiveReply(ui, result, { list, message, view, context, quiet, current }) {
  if (ui.disposed || ui.chats[view] !== list) return;
  const text = result?.text || '';
  const parsed = ui.directives ? ui.directives.parse(text) : { text, items: [] };
  const reply = {
    role: 'agent', text: parsed.text || (parsed.items.length ? '' : ui.T.noAnswer),
    actions: result?.actions || [], guardHit: !!result?.guardHit, items: result?.guardHit ? [] : parsed.items, current,
  };
  if (reply.guardHit) console.warn('Agentforce used an action outside the read-only list:', reply.actions);
  list.splice(list.indexOf(message) + 1, 0, reply);
  if (!ui.open) ui.badge = true;
  const automatic = reply.items.filter((item) => ui.directives?.canAutoRun?.(item));
  if (automatic.length) queueMicrotask(() => runAutomatic(ui, automatic, reply, quiet, context, view));
}

function showAskError(ui, error, list, message, quiet) {
  // A 401 from Agentforce only decides the agent session. The page's own reads decide its session.
  const known = ui.errs[error.kind];
  if (known) {
    list.splice(list.indexOf(message) + 1, 0, { role: 'error', text: known, kind: error.kind });
    if (['missing', 'unavailable', 'credits'].includes(error.kind)) ui.unavailable = known;
  } else if (quiet) list.splice(list.indexOf(message) + 1, 0, { role: 'error', text: error.message || ui.T.noReply });
  else message.failed = error.message || ui.T.noReply;
}

// A quiet follow-up is attached to a reply rather than shown as another question.
async function askAgent(ui, text, { retryOf, quiet } = {}) {
  if (ui.disposed) return;
  const view = panelView(ui), context = panelContext(ui), list = ui.chats[view];
  if (quiet && !list.includes(quiet)) return; // New chat cleared it
  const message = quiet || retryOf || { role: 'user', text };
  const inScope = ui.directives?.capture?.();
  const current = () => !ui.disposed && ui.chats[view] === list && panelView(ui) === view && (!inScope || inScope());
  if (!quiet && !retryOf) list.push(message);
  const available = await checkAgent(ui);
  if (ui.disposed) return;
  if (!available) {
    if (!quiet) message.failed = ui.unavailable;
    return paintPanel(ui);
  }

  ui.unavailable = null;
  if (!quiet) message.failed = null;
  ui.busy++; ui.pending[view]++; paintPanel(ui);
  const full = `${text}\n\n${contextLine(context)}`.slice(0, MESSAGE_MAX);
  try {
    const result = ui.demo ? await new Promise((resolve) => setTimeout(() => resolve(ui.demoReply(text, context)), 700))
      : await ui.sessions.send(view, full);
    receiveReply(ui, result, { list, message, view, context, quiet, current });
  } catch (error) {
    if (!ui.disposed) showAskError(ui, error, list, message, quiet);
  } finally {
    ui.busy--; ui.pending[view]--; paintPanel(ui);
  }
}

async function runDirective(ui, item, current) {
  if (!ui.directives || item.busy) return;
  item.busy = true; item.note = null; paintPanel(ui);
  try { item.note = await ui.directives.run(item, current); } catch (error) { item.note = error?.message || ui.T.didntWork; }
  item.busy = false; paintPanel(ui);
}

// A read-only lookup can send one follow-up while the person is still where they asked.
async function runAutomatic(ui, items, reply, quiet, context, view) {
  for (const item of items) {
    if (!reply.current()) return;
    await runDirective(ui, item, reply.current);
  }
  if (quiet || !reply.current() || !stillInContext(ui, view, context.fields)) return;
  const question = items.map((item) => ui.directives?.followUp?.(item)).find(Boolean);
  if (question) await askAgent(ui, question, { quiet: reply });
}

// Brief what's on screen when the panel opens or when a different customer opens while the panel is visible.
function maybeBrief(ui) {
  if (!ui.open || ui.disposed) return;
  const context = panelContext(ui);
  if (context.view !== 'som') return;
  if (context.customer && context.customer !== ui.briefCustomer) {
    ui.briefCustomer = context.customer;
    ui.briefWanted = true;
  }
  const brief = briefOf(context);
  if (!ui.briefWanted || !brief?.key) return;
  ui.briefWanted = false;
  checkAgent(ui).then((ok) => {
    if (ok && ui.open && !ui.disposed && briefOf(panelContext(ui))?.key === brief.key && ui.briefs.take(brief.key)) askAgent(ui, brief.text);
  });
}

function setPanelOpen(ui, open) {
  if (ui.disposed || (open && ui.btn.classList.contains('hide'))) return;
  ui.open = open;
  ui.panel.classList.toggle('hide', !open);
  ui.btn.setAttribute('aria-expanded', String(open));
  if (open) {
    ui.badge = false; ui.briefWanted = true;
    paintPanel(ui);
    checkAgent(ui).then(() => { paintPanel(ui); maybeBrief(ui); });
    ui.input.focus();
  } else {
    paintPanel(ui);
    if (ui.panel.contains(document.activeElement)) ui.btn.focus();
  }
}

function clearChat(ui) {
  const view = panelView(ui);
  ui.sessions.end(view);
  ui.chats[view] = [];
  paintPanel(ui);
  ui.input.focus();
}

function choosePrompt(ui, prompt) {
  if (!prompt.endsWith('…')) { askAgent(ui, prompt); return; }
  ui.input.value = prompt.slice(0, -1) + ' ';
  ui.input.focus();
}

function openAgentRecord(ui, button, record) {
  const row = button.closest('[data-reply]'), reply = row && ui.chats[panelView(ui)][Number(row.dataset.reply)];
  if (!reply || reply.guardHit) return;
  const separator = record.indexOf(':'), obj = record.slice(0, separator), id = record.slice(separator + 1);
  if (ui.records?.canOpen?.(obj) && ID.test(id)) ui.records.open(obj, id, reply.current);
}

function handlePanelClick(ui, event) {
  const button = event.target.closest('button');
  if (!button) return;
  const { a, p, do: directive, agentRec, retry } = button.dataset;
  if (a === 'close') setPanelOpen(ui, false);
  else if (a === 'new') clearChat(ui);
  else if (a === 'signin') ui.onSignedOut?.({});
  else if (p) choosePrompt(ui, p);
  else if (directive) {
    const [i, k] = directive.split(':').map(Number), reply = ui.chats[panelView(ui)][i], item = reply?.items?.[k];
    if (item) runDirective(ui, item, reply.current);
  } else if (agentRec) openAgentRecord(ui, button, agentRec);
  else if (retry) {
    const message = ui.chats[panelView(ui)][retry];
    if (message) askAgent(ui, message.text, { retryOf: message });
  }
}

function bindPanel(ui) {
  const form = ui.$('form'), { signal } = ui.listeners;
  ui.btn.onclick = () => setPanelOpen(ui, !ui.open);
  ui.panel.addEventListener('click', (event) => handlePanelClick(ui, event), { signal });
  form.onsubmit = (event) => {
    event.preventDefault();
    const text = ui.input.value.trim();
    if (!text) return;
    ui.input.value = '';
    askAgent(ui, text);
  };
  ui.input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    form.requestSubmit();
  }, { signal });
  addEventListener('pagehide', () => { if (!ui.demo) ui.sessions.endAll({ keepalive: true }); }, { signal });
}

function checkLauncher(ui) {
  if (ui.demo) return;
  checkAgent(ui).then((ok) => {
    if (ok || ui.disposed) return;
    if (ui.unavailable !== ui.errs.missing) { paintPanel(ui); return; }
    // An org without an active agent hides the launcher and its inline Ask buttons.
    ui.btn.classList.add('hide');
    ui.host.classList.add('agent-none');
    if (ui.open) setPanelOpen(ui, false);
  });
}

function askFromPage(ui, text) {
  if (ui.btn.classList.contains('hide')) return;
  if (!ui.open) setPanelOpen(ui, true);
  askAgent(ui, text);
}

function disposePanel(ui, endSession) {
  if (ui.disposed) return;
  ui.disposed = true;
  ui.listeners.abort();
  ui.stopFollowing?.();
  ui.host.classList.remove('agent-none');
  ui.btn.remove();
  ui.panel.remove();
  return ui.sessions.endAll({ keepalive: true }, endSession);
}

export function mountAgent(options) {
  const ui = createPanelState(options);
  bindPanel(ui);
  paintPanel(ui);
  checkLauncher(ui);
  return {
    available: () => !ui.btn.classList.contains('hide'),
    open: () => setPanelOpen(ui, true),
    close: () => setPanelOpen(ui, false),
    toggle: () => setPanelOpen(ui, !ui.open),
    isOpen: () => ui.open,
    ask: (text) => askFromPage(ui, text),
    contextChanged: () => refreshPanelContext(ui),
    dispose: (endSession) => disposePanel(ui, endSession),
  };
}
