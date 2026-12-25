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
// The stand-in for the customer's Pay Now page in demo mode (#/paynow-demo/<link>): Salesforce Payments hosts the real one.
// Its one button pays the link as the customer would, which places the order (demo.js, paylink.demopay).
import { h, mount, j, act, problem, toast } from './ui.js';
import { hashOf } from './routes.js';
import { t } from './i18n.js';

const page = { id: null, link: null, err: null, busy: false };
export function openPayNow(el, id) {
  if (page.id !== id) { Object.assign(page, { id, link: null, err: null, busy: false }); j(`/api/cs/paylink/${id}`).then((l) => { if (page.id === id) { page.link = l; draw(el); } }, (e) => { if (page.id === id) { page.err = problem(e); draw(el); } }); }
  draw(el);
}
function draw(el) {
  const l = page.link, active = l?.status === 'Active';
  const pay = async () => {
    page.busy = true; page.err = null; draw(el);
    try { await act({ op: 'paylink.demopay', linkId: page.id }); page.link = await j(`/api/cs/paylink/${page.id}`); toast(t('paynow.paid')); }
    catch (e) { page.err = problem(e); }
    page.busy = false; draw(el);
  };
  mount(el, h('section', { class: 'card paynow', 'aria-labelledby': 'pn-title' },
    h('h2', { id: 'pn-title' }, t('paynow.title')), h('p', { class: 'muted' }, t('paynow.demoNote')),
    page.err ? h('div', { class: 'err', role: 'alert' }, page.err) : null,
    l ? h('p', { role: 'status' }, active ? t('paynow.waiting', { number: l.number || '' }) : /paid|complet/i.test(l.status) ? t('paynow.paid') : t('paynow.ended', { status: l.status })) : page.err ? null : h('div', { class: 'sk line w40' }),
    h('div', { class: 'row' }, h('button', { class: 'primary', disabled: !active || page.busy, onclick: pay }, t('paynow.pay')), h('a', { href: hashOf.find() }, t('paynow.back')))));
}
