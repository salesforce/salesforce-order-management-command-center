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
import { htmlMsg, englishText } from './console-i18n.js';

// The dashboard's panels as the agent sees them: each panel registers its title, source object and rows (panel()), and
// agentPanelFacts() turns the asked panel, or the whole tab, into the few lines a question carries. Only panels marked for the
// agent are read, and their Id columns are left out.
import { esc } from './console-kit.js';

// Pass AGENT as panel()'s last argument to share the panel's rows with the agent. Review the csv columns first: only
// counts, amounts and product, location, carrier or category names; never a customer name, email, phone or address.
export const AGENT = true;
export const csvStore = {};
export const askStore = {};
const DOWNLOAD_ICON = '<svg class="dl-ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg>';
// Strip complete markup without retrying a regex at every unmatched opening bracket.
function titleText(value) {
  const text = String(value), parts = [];
  let start = 0, open = -1;
  for (let i = 0; i < text.length; i++) {
    if (open < 0 && text[i] === '<') open = i;
    else if (open >= 0 && text[i] === '>') {
      parts.push(text.slice(start, open)); start = i + 1; open = -1;
    }
  }
  parts.push(text.slice(start));
  return parts.join('');
}
export function panel(id, title, src, body, csv, cls = '', agent = false) {
  if (csv) csvStore[id] = csv; else delete csvStore[id];
  askStore[id] = { panel: englishText(titleText(title)), object: englishText(src), agent: agent === true };
  return `<section class="zone ${cls}"><h2>${title} <span class="src">${esc(src)}</span><span class="right"><button class="linkbtn" data-ask="${id}" title="${htmlMsg("panels.ask_the_agent_about_this_panel")}">${htmlMsg("panels.ask")}</button>${csv ? `<button class="linkbtn" data-csv="${id}" title="${htmlMsg("panels.download_this_panel_as_csv")}">${DOWNLOAD_ICON}<span class="dl-t">CSV</span></button>` : ''}</span></h2><div class="dbody" id="${id}">${body}</div></section>`;
}
export const agentRows = (id) => (askStore[id]?.agent === true && csvStore[id]?.rows?.length ? csvStore[id] : null);
// The asked panel's first rows as "col value" pairs; with none asked, one line per panel on the tab, top rows first.
export function agentPanelFacts(ids, askedId) {
  const facts = [];
  if (askedId) {
    const c = agentRows(askedId);
    if (c) c.rows.slice(0, 8).forEach((r) => facts.push(`${askStore[askedId].panel}: ${c.cols.map((k, i) => `${k} ${r[i] ?? '—'}`).join(', ')}`));
    return facts;
  }
  for (const id of ids) {
    const c = agentRows(id);
    if (!c) continue;
    // Id columns would eat the line, and rates arrive unrounded.
    const keep = c.cols.map((k, i) => (/_id$/.test(k) ? -1 : i)).filter((i) => i >= 0), cell = (v) => (typeof v === 'number' && !Number.isInteger(v) ? +v.toPrecision(3) : v);
    const cols = keep.map((i) => c.cols[i]);
    facts.push(`${askStore[id].panel}${cols.length > 2 ? ` (${cols.join(' ')})` : ''}: ${c.rows.slice(0, 6).map((r) => keep.map((i) => cell(r[i])).filter((v) => v != null && v !== '').join(' ')).join(' | ')}`);
  }
  return facts;
}
