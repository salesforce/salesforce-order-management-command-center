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
// The frame every prototype in the design study shares: which one this is, and the way to the others.
import { h, mount } from '../ui.js';

export const PAGES = [
  ['search-identify.html', 'Search: Identify'], ['search-registry.html', 'Search: Registry'], ['search-inbound.html', 'Search: Inbound'],
  ['customer-brief.html', 'Customer: Brief'], ['customer-river.html', 'Customer: River'], ['customer-horizons.html', 'Customer: Horizons'],
  ['order-waterfall.html', 'Order: Waterfall'], ['order-lens.html', 'Order: Lens'], ['order-grid.html', 'Order: Grid'], ['order-subrows.html', 'Order: Promotion rows'],
];
export function frame() {
  const here = location.pathname.split('/').pop();
  mount(document.querySelector('#study'),
    h('a', { class: 'home', href: './' }, 'OM Service Console design study'),
    h('nav', { 'aria-label': 'Prototypes' }, PAGES.map(([href, label]) => h('a', { href, 'aria-current': href === here ? 'page' : null }, label))),
    h('span', { class: 'sample' }, 'Sample data: an org with 2.4 million customers'));
}
