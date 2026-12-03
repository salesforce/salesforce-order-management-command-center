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
import { msg, localized } from './console-i18n.js';

// What the console's range and period buttons are called, and how a panel labels what it shows: from the payload on screen,
// never from the pick (the pick moves at the click, the data only when it arrives).

export const RANGE_LABEL = localized({ today: "@i18n:labels.today", '7d': "@i18n:labels.last7", '30d': "@i18n:labels.last30", '90d': "@i18n:labels.last90", '6m': "@i18n:labels.last6", '1y': "@i18n:labels.last12", all: "@i18n:labels.all_open" });
export const PERIOD_LABEL = localized({ today: "@i18n:labels.today_2", mtd: "@i18n:labels.month_to_date", qtd: "@i18n:labels.quarter_to_date", ytd: "@i18n:labels.year_to_date", '6m': "@i18n:labels.last_6_months", '1y': "@i18n:labels.last_12_months", all: "@i18n:labels.all_time" });
export const WIDER = { today: 'mtd', mtd: 'qtd', qtd: '6m', ytd: '1y', '6m': '1y', '1y': 'all' }; // empty-period notice steps out to the next wider window
export const PRIOR_LABEL = localized({ today: "@i18n:labels.vs_yesterday_to_this_hour", mtd: "@i18n:labels.vs_last_month_same_point", qtd: "@i18n:labels.vs_last_quarter_same_point", ytd: "@i18n:labels.vs_last_year_to_date", '6m': "@i18n:labels.vs_the_prior_6_months", '1y': "@i18n:labels.vs_the_prior_12_months" });
// A panel's label comes from the payload on screen, never from the pick: the pick moves at the click, the data only when it arrives (or never, if the load fails).
export const shownKey = (payload, field, pick, labels) => (payload && Object.hasOwn(labels, payload[field]) ? payload[field] : pick);
// The one-line answer to a failed load: what was asked, and what is still on screen. Lower-cased, as PERIOD_LABEL is capitalised.
export const failNote = (labels, want, shown, loaded) => {
  const name = (k) => (Object.hasOwn(labels, k) ? labels[k].toLowerCase() : null), w = name(want), s = name(shown);
  if (!loaded) return w ? msg("labels.couldn_t_load", { v0: w }) : msg("labels.couldn_t_load_2");
  if (w && s && want !== shown) return msg("labels.couldn_t_load_showing", { v0: w, v1: s });
  return msg("labels.refreshLast", { note: w ? msg("labels.couldn_t_refresh", { v0: w }) : msg("labels.couldn_t_refresh_2") });
};
// The Store and Sales channel filters: the query string a load adds for the pick, and the words for the filters a payload was
// loaded with (its own `scope`, so the words follow the data). Names come from /api/filters; an Id it doesn't list shows as is.
export const scopeQuery = (s) => [['store', s?.store], ['channel', s?.channel]].filter(([, v]) => v).map(([k, v]) => '&' + k + '=' + encodeURIComponent(v)).join('');
export const scopeText = (scope, options) => {
  const name = (list, id) => list?.find((x) => x.id === id)?.name || id;
  return [scope?.store && msg("labels.store", { name: name(options?.stores, scope.store) }), scope?.channel && msg("labels.sales_channel", { v0: name(options?.channels, scope.channel) })].filter(Boolean).join(', ');
};
// The pickers' options: a name the org uses for two stores (or channels) gets the end of each one's Id, so they can be told apart.
export const scopeNames = (list) => {
  const seen = {}; for (const x of list || []) seen[x.name] = (seen[x.name] || 0) + 1;
  return (list || []).map((x) => ({ id: x.id, name: seen[x.name] > 1 ? `${x.name} · ${String(x.id).slice(0, 15).slice(-4)}` : x.name }));
};
