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
// Command Console's own words and formatting locale. URL overrides are session-only.
import en from './i18n-en.js';
import { createCoreI18n, createI18n } from '../shared/ui/i18n.js';
const i18n = createCoreI18n(en, {
  da: () => import('./i18n-da.js'), de: () => import('./i18n-de.js'), es: () => import('./i18n-es.js'), 'es-MX': () => import('./i18n-es-MX.js'),
  fi: () => import('./i18n-fi.js'), fr: () => import('./i18n-fr.js'), it: () => import('./i18n-it.js'), ja: () => import('./i18n-ja.js'),
  ko: () => import('./i18n-ko.js'), nl: () => import('./i18n-nl.js'), no: () => import('./i18n-no.js'), pt: () => import('./i18n-pt.js'),
  'pt-BR': () => import('./i18n-pt-BR.js'), 'pt-PT': () => import('./i18n-pt-PT.js'), ru: () => import('./i18n-ru.js'),
  sv: () => import('./i18n-sv.js'), th: () => import('./i18n-th.js'), 'zh-CN': () => import('./i18n-zh-CN.js'), 'zh-TW': () => import('./i18n-zh-TW.js')
});
const englishI18n = createI18n(en, {}, () => {});
const englishLabels = new Map();
export const t = (key, vars) => {
  const value = i18n.t(key, vars);
  if (typeof value === 'string') {
    englishLabels.set(value, englishI18n.t(key, vars));
    if (englishLabels.size > 1024) englishLabels.delete(englishLabels.keys().next().value);
  }
  return value;
};
export const english = i18n.inEnglish;
export const englishText = (value) => englishLabels.get(value) || value;
export const locale = i18n.locale;
export const language = i18n.language;
export const setLanguage = i18n.setLanguage;
export const translateDom = i18n.translateDom;
export function preferences(params, user = {}, browserLanguage = 'en') {
  const lang = params.get('lang');
  return lang ? { language: lang } : user?.language ? user : { language: browserLanguage };
}
// Match Service Console's remembered settings: show the saved pack before refreshing it in the background.
export async function loadUserLanguage({ params, storage, read, apply, changed, signal }) {
  if (signal?.aborted) return;
  if (params.get('lang')) return apply();
  let seen = null;
  try { seen = JSON.parse(storage().getItem('omc.lang') || 'null'); } catch {}
  const refresh = async () => {
    if (signal?.aborted) return;
    let user;
    try { user = await read(); } catch { return; }
    if (signal?.aborted || !user?.language || (seen?.language === user.language && seen?.locale === user.locale)) return;
    await apply(user);
    if (signal?.aborted) return;
    try { storage().setItem('omc.lang', JSON.stringify({ language: user.language, locale: user.locale })); } catch {}
    if (seen) await changed();
  };
  if (seen?.language) {
    await apply(seen);
    void refresh().catch(() => {}); // A failed background redraw must not interrupt the active session.
  } else await refresh();
}
// HTML renderers use escaped text; callers supply text values, never HTML, as placeholders.
export const escapeText = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
export const ht = (key, vars) => escapeText(t(key, vars));

export const msg = t;
export const htmlMsg = ht;
// Only explicit label references are resolved. API values and identifiers remain plain strings.
const labelProxies = new WeakMap();
export function localized(value) {
  if (typeof value === 'string') return value.startsWith('@i18n:') ? t(value.slice(6)) : value;
  if (!value || typeof value !== 'object') return value;
  if (!labelProxies.has(value)) labelProxies.set(value, new Proxy(value, { get: (target, key, receiver) => localized(Reflect.get(target, key, receiver)) }));
  return labelProxies.get(value);
}

const AGENT_TEXT_KEYS = {
  "open": "agent.panel.open",
  "badge": "agent.panel.badge",
  "title": "agent.panel.title",
  "newChat": "agent.panel.newChat",
  "close": "agent.panel.close",
  "context": "agent.panel.context",
  "sentWith": "agent.panel.sentWith",
  "sentWithFacts": "agent.panel.sentWithFacts",
  "placeholder": "agent.panel.placeholder",
  "placeholderOm": "agent.panel.placeholderOm",
  "message": "agent.panel.message",
  "send": "agent.panel.send",
  "thinking": "agent.panel.thinking",
  "retry": "agent.panel.retry",
  "signIn": "agent.panel.signIn",
  "hiOm": "agent.panel.hiOm",
  "guard": "agent.panel.guard",
  "setup": "agent.panel.setup",
  "noAnswer": "agent.panel.noAnswer",
  "checkFailed": "agent.panel.checkFailed",
  "noReply": "agent.panel.noReply",
  "didntWork": "agent.panel.didntWork"
};
export function agentText() {
 const text = Object.fromEntries(Object.entries(AGENT_TEXT_KEYS).map(([name, key]) => [name, t(key)]));
 text.errors = Object.fromEntries(['auth','missing','unavailable','forbidden','scope','credits'].map((kind) => [kind, t('agent.panel.err.' + kind)]));
 return text;
}
export const agentPrompts = (mode) => [1, 2, 3].map((n) => t('agent.' + mode + n));

// Explicit trusted fragments let a translated sentence retain a generated button/link.
// All ordinary placeholders and all text from the pack are escaped.
const TRUSTED = Symbol('rendered markup');
export const trustedHtml = (value) => ({ [TRUSTED]: String(value) });
export function richMsg(key, vars) {
  const safe = Object.fromEntries(Object.entries(vars).map(([name, value]) => [name, value?.[TRUSTED] !== undefined ? value : escapeText(typeof value === 'number' && Number.isFinite(value) ? new Intl.NumberFormat(locale()).format(value) : value)]));
  return escapeText(i18n.t(key)).replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(safe, name) ? safe[name]?.[TRUSTED] ?? safe[name] : match);
}

const DISPLAY_KEYS = {
  ...Object.fromEntries(Object.entries(en).filter(([, value]) => typeof value === 'string' && !value.includes('{')).map(([key, value]) => [value, key])),
  hour: 'extra.hour',
  "All": "common.all",
  "Cases": "common.cases",
  "Exceptions": "common.exceptions",
  "Orders": "dash-view.orders",
  "Returns": "dash-view.returns",
  "Fulfillment": "dash-view.fulfillment",
  "Created": "common.created",
  "Approved": "display.approved",
  "Fulfilling": "display.fulfilling",
  "Fulfilled": "display.fulfilled",
  "Cancelled": "common.cancelled",
  "Order": "dash-view.order",
  "Order Summary": "display.order_summary",
  "Fulfillment Order": "display.fulfillment_order",
  "Return Order": "display.return_order",
  "Case": "common.case",
  "Shipment": "display.shipment",
  "Shipments": "dash-view.shipments",
  "Status": "dash-view.status",
  "Customer": "drawers.customer",
  "Channel": "drawers.channel",
  "Total": "drawers.total",
  "Fulfillment order": "display.fulfillment_order",
  "From": "drawers.from",
  "Ship to": "drawers.ship_to",
  "Carrier · tracking": "display.carrier_tracking",
  "Delivery": "drawers.delivery",
  "Return": "dash-view.return",
  "Value": "drawers.value",
  "Subject": "drawers.subject",
  "Type · origin": "display.type_origin",
  "Order Summaries": "display.order_summaries",
  "Fulfillment Orders": "display.fulfillment_orders",
  "Return Orders": "display.return_orders",
  "Daily API requests": "display.daily_api_requests",
  "Data storage": "display.data_storage",
  "File storage": "display.file_storage",
  "Daily async Apex": "display.daily_async_apex",
  "Org limit": "display.org_limit",
  "Entitlement": "display.entitlement",
  "User licence": "display.user_licence",
  "Permission set licence": "display.permission_set_licence",
  "Ops Console": "display.ops_console",
  "Dashboard": "page.dashboard",
  "Service": "page.service",
  "This tab": "display.this_tab",
  "5 minutes": "display.5_minutes",
  "15 minutes": "page.15_minutes",
  "1 hour": "display.1_hour"
};
export const displayText = (value) => Object.hasOwn(DISPLAY_KEYS, value) ? t(DISPLAY_KEYS[value]) : value;

// The panel displays localized context, while only the English facts/fields go to the agent.
export function localizedContext(make) {
  const visible = make(), machine = english(make);
  const viewName = { console: 'Operations Console', dashboard: 'Dashboard', limits: 'Org Limits' }[machine.view] || '';
  return { ...machine, label: visible.label, who: visible.who || displayText(viewName) };
}
