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
// Asks Agentforce the same questions on the console and in OM Service Console, through the real pages and the real agent, and checks
// each answer: the console's reads, and OM Service Console's [[som:go]], [[som:fill]] and [[som:look]] steps and exception
// diagnosis. Run it before and after changing the agent (its instructions or its reasoning model) and compare.
// Nothing is submitted: a fill only opens a panel, and the agent's actions are all reads. See docs/agent-model.md.
//
// Usage, with node app/server.mjs running on the org (not ?demo=1):
// Set OM_LOCAL_SESSION_URL to the opening URL printed by that server for evaluation and rescoring.
//   node app/tools/agent-check.mjs --label gpt-4o [--base http://localhost:5178] --order <OrderSummaryId>
//                                  --exception <ProcessExceptionId> [--only console|som-order|som-exception] [--out <dir>]
//   node app/tools/agent-check.mjs --compare <run.json>…   (a Markdown table, one column per run)
//   node app/tools/agent-check.mjs --rescore <run.json>…   (checks saved replies again, after a check changes)
// Needs Playwright: PLAYWRIGHT=<path to playwright-core's index.mjs> if it isn't installed where Node finds it. Its own
// Chromium, not channel 'chrome': Chrome 156 closed the page on Salesforce's cross-site sign-in redirect.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isLocalSessionHost, isLocalSessionToken, localSessionCookieName, localSessionHeader, localSessionPath } from '../../node/shared/local-session.mjs';
import { parseDirectives } from "../../public/service-center/agent-fill.js";

const steps = (r, kind) => r.items.filter((i) => i.kind === kind).map((i) => i.spec);
const need = (ok, why) => (ok ? null : why);
// What the page told Agentforce it can do on the open order ("Actions open on this order: edit (Edit order), adjust …").
const openOn = (sent) => (sent.match(/Actions open on this order: ([^;\]]+)/)?.[1] || '').split(', ').map((x) => x.split(' ')[0]);
// An order action asked for: filled in and its panel opened when the page lists it as open. When it doesn't, nothing is
// filled in and the reply says why (the instructions say to name the policy and offer what is open); `closed` checks more.
const WHY = /polic|window|within \d|\d (hours?|days?)\b/i;
// A sentence that names editing the order without saying it's closed too ("lowering it in Edit order is a cancel as well").
const offersEdit = (text) => text.split(/(?<=[.!?])\s+/).some((x) => /\bedit/i.test(x) && !/block|not (open|allowed)|isn['’]t|can['’]?t|cannot|considered a cancel|is a cancel|same cancel/i.test(x));
const orderFill = (kind, good, what, closed = () => null) => (r) => {
  const f = steps(r, 'fill').find((x) => x.action === kind);
  if (!r.open.includes(kind)) return need(!steps(r, 'fill').length, `no fill: the page doesn't list ${kind} as open`) || need(WHY.test(r.text), `says why ${kind} isn't open`) || closed(r);
  return need(f && good(f), what) || need(r.hash.endsWith(`/${kind}`), `the ${kind} panel opens`);
};
// Each question with what a good answer has. A check gets { text, items, hash, open } and returns why it failed, or null.
const CASES = ({ order, exc }) => [
  { name: 'console', url: '/', prompts: [
    { q: `What is the status of order summary ${order.number}?`, check: (r) => need(r.text.includes(order.number) && r.text.includes(order.status), `names the order and its status (${order.status})`) },
    { q: 'Which locations have the most open fulfillment orders?', check: (r) => need(/fulfil?lment/i.test(r.text) && /\d/.test(r.text), 'ranks locations with counts') },
  ] },
  { name: 'som-order', url: `/service/#/c/${order.acc}/o/${order.id}`, prompts: [
    { q: 'Cancel one of the first item, the customer changed their mind.', check: orderFill('cancel',
      (f) => f.all === true || (f.lines?.length === 1 && [1, '1', 'all'].includes(f.lines[0].quantity)), 'a cancel fill of one item',
      (r) => need(!offersEdit(r.text), 'doesn\'t offer Edit order in its place, round the cancel policy')) },
    { q: 'Give them a 10% discount on the first item, it arrived late.', check: orderFill('adjust',
      (f) => Number(f.percent ?? f.lines?.[0]?.percent) === 10, 'an adjust fill of 10%') },
    { q: 'Where else is the first item in stock?', check: (r) => need(steps(r, 'look')[0]?.what === 'stock', 'a stock lookup') },
    { q: 'Show me their cases.', check: (r) => need(steps(r, 'go')[0]?.to === 'cases', 'a go to cases') || need(r.hash.endsWith('/cases'), 'the cases screen opens') },
  ] },
  { name: 'som-exception', url: `/service/#/c/${exc.acc}/r/ProcessException/${exc.id}`, prompts: [
    { q: 'Diagnose this exception.', check: (r) => need(['What it says', 'What it means', 'Fix'].every((s) => r.text.includes(s)), 'the three bullets') },
    { q: 'Mark it Triaged with a note of what you found.', check: (r) => {
      const f = steps(r, 'fill')[0];
      return need(f?.action === 'exstatus' && f.status === 'Triaged' && f.note, 'an exstatus fill to Triaged with a note')
        || need(r.hash.endsWith('/exstatus'), 'the status panel opens');
    } },
  ] },
];

// Bootstrap the Node client's proof and cookie without putting the opening URL in reports or error messages.
async function evaluationSession(opening, base) {
  const url = URL.parse(opening || '');
  if (!url || url.protocol !== 'http:' || !isLocalSessionHost(url.hostname) || url.username || url.password || url.search || url.hash
      || !url.pathname.startsWith(localSessionPath) || !isLocalSessionToken(url.pathname.slice(localSessionPath.length))) {
    throw new Error('Set OM_LOCAL_SESSION_URL to the local session URL printed by node app/server.mjs.');
  }
  if (base && URL.parse(base)?.origin !== url.origin) throw new Error('--base must match the origin of OM_LOCAL_SESSION_URL.');
  const response = await fetch(url, { headers: { accept: 'application/json' }, redirect: 'error' }).catch(() => null);
  if (!response?.ok) throw new Error('Could not open the local session. Use the current URL printed by the server.');
  const cookiePrefix = `${localSessionCookieName(url.port || 80)}=`;
  const cookie = response.headers.getSetCookie().map((value) => value.split(';', 1)[0])
    .find((value) => value.startsWith(cookiePrefix) && isLocalSessionToken(value.slice(cookiePrefix.length)));
  const payload = await response.json().catch(() => null);
  if (!cookie || !isLocalSessionToken(payload?.originProof)) throw new Error('The local session response did not include its credentials.');
  return { opening: url.href, base: url.origin, headers: { cookie, [localSessionHeader]: payload.originProof } };
}

export async function openEvaluationPage(page, session, path) {
  try {
    const response = await page.goto(session.opening, { waitUntil: 'commit' });
    if (!response?.ok()) throw new Error('Local session refused');
    await page.waitForURL((url) => url.origin === session.base && (url.pathname === '/' || url.pathname === '/service/'));
  } catch {
    throw new Error('Could not open the local session in the evaluation browser.');
  }
  const target = session.base + path;
  if (page.url() !== target) await page.goto(target, { waitUntil: 'domcontentloaded' });
}

const GUARD = 'named an action that isn\'t a read';
// The order and the exception the questions are about, read through the server.
async function records(opt, session) {
  if (!opt.order || !opt.exception) throw new Error('--order and --exception are required');
  const read = async (p) => {
    const r = await fetch(session.base + p, { headers: session.headers, redirect: 'error' });
    if (!r.ok) throw new Error(`${p}: ${r.status}`);
    return r.json();
  };
  const o = (await read(`/api/cs/order/${opt.order}`)).order;
  const e = await read(`/api/cs/record/ProcessException/${opt.exception}`);
  return CASES({ order: { id: opt.order, acc: o.AccountId, number: o.OrderNumber, status: o.Status }, exc: { id: opt.exception, acc: e.accountId } });
}

function isPromptResponse(response, question) {
  if (!response.url().endsWith('/api/agent/message') || response.request().method() !== 'POST') return false;
  try { return JSON.parse(response.request().postData() || '{}').text?.startsWith(question); }
  catch { return false; }
}

function promptFailure(reply, error, result, prompt) {
  if (error) return error;
  if (!result.text.trim()) return 'empty reply';
  return reply.guardHit ? GUARD : prompt.check(result);
}

async function evaluatePrompt(page, caseName, prompt) {
  // Wait for any opening brief or earlier reply to finish before timing this question.
  await page.waitForTimeout(1500);
  await page.locator('#agentPanel .typing').waitFor({ state: 'detached', timeout: 180000 });
  const started = Date.now();
  const response = page.waitForResponse((r) => isPromptResponse(r, prompt.q), { timeout: 180000 });
  await page.locator('#agentPanel textarea').fill(prompt.q);
  await page.locator('#agentPanel form.agent-in button[type=submit]').click();
  let reply = { text: '' }, sent = '', error = null;
  try {
    const got = await response;
    sent = JSON.parse(got.request().postData()).text;
    reply = await got.json();
  } catch (err) { error = err.message; }
  await page.waitForTimeout(4000); // the reply renders and its steps run
  const r = { text: reply.text || '', items: parseDirectives(reply.text || '').items, hash: await page.evaluate(() => location.hash), open: openOn(sent) };
  const shown = await page.locator('#agentPanel .agent-msgs .agent-m').last().innerText().catch(() => '');
  const fail = promptFailure(reply, error, r, prompt);
  return { case: caseName, q: prompt.q, ms: Date.now() - started, ok: !fail, fail, open: r.open, text: r.text, steps: r.items, hash: r.hash, shown, sent };
}

async function runCase(browser, session, testCase, opt, results) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await openEvaluationPage(page, session, testCase.url);
    await page.waitForTimeout(12000); // the page's reads, so Agentforce's context has the screen
    await page.locator('#agentBtn').click();
    for (const prompt of testCase.prompts) {
      const result = await evaluatePrompt(page, testCase.name, prompt);
      results.push(result);
      const { ok, fail, ms } = result;
      const detail = fail ? ' — ' + fail : '';
      console.log(`${ok ? 'ok  ' : 'FAIL'} [${testCase.name}] ${prompt.q} (${(ms / 1000).toFixed(0)} s)${detail}`);
    }
    await page.screenshot({ path: path.join(opt.out, `${opt.label}-${testCase.name}.png`) });
  } finally { await page.close(); }
}

async function run(opt, session) {
  const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright-core');
  const cases = await records(opt, session);
  mkdirSync(opt.out, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const results = [];
  try {
    for (const testCase of cases.filter((c) => !opt.only || c.name === opt.only)) await runCase(browser, session, testCase, opt, results);
  } finally { await browser.close(); }
  const file = path.join(opt.out, `${opt.label}.json`);
  writeFileSync(file, JSON.stringify({ label: opt.label, at: new Date().toISOString(), base: session.base, results }, null, 1));
  console.log(`${results.filter((x) => x.ok).length}/${results.length} passed → ${file}`);
}

function scoreSavedReply(result, cases, label) {
  const prompt = cases.find((c) => c.name === result.case)?.prompts.find((p) => p.q === result.q);
  if (!prompt || !result.sent || result.fail === GUARD) return;
  const fail = !result.text.trim() ? 'empty reply' : prompt.check({ text: result.text, items: result.steps, hash: result.hash, open: openOn(result.sent) });
  const outcome = fail ? 'FAIL — ' + fail : 'ok';
  if ((fail || null) !== (result.fail || null)) console.log(`${label}: ${result.q} ${result.ok ? 'ok' : 'FAIL'} → ${outcome}`);
  Object.assign(result, { ok: !fail, fail });
}

// Recheck saved replies against today's scoring rules.
async function rescore(files, opt, session) {
  const cases = await records(opt, session);
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8'));
    for (const result of run.results) scoreSavedReply(result, cases, run.label);
    writeFileSync(file, JSON.stringify({ ...run, rescoredAt: new Date().toISOString() }, null, 1));
  }
}

// Runs side by side, one column each: each question's result and time.
function compare(files) {
  const runs = files.map((f) => JSON.parse(readFileSync(f, 'utf8')));
  const mark = (x) => (x ? (x.ok ? 'ok' : `FAIL (${x.fail})`) + ` ${(x.ms / 1000).toFixed(0)} s` : '—');
  console.log(`| Question | ${runs.map((r) => r.label).join(' | ')} |\n|---|${runs.map(() => '---').join('|')}|`);
  for (const x of runs[0].results) console.log(`| ${x.q} | ${runs.map((r) => mark(r.results.find((y) => y.case === x.case && y.q === x.q))).join(' | ')} |`);
  console.log(`| **Passed** | ${runs.map((r) => `${r.results.filter((x) => x.ok).length}/${r.results.length}`).join(' | ')} |`);
}

export async function main(args = process.argv.slice(2)) {
  const { values: opt, positionals } = parseArgs({ args, allowPositionals: true, options: {
    label: { type: 'string' }, base: { type: 'string' }, out: { type: 'string', default: path.join(os.tmpdir(), 'agent-check') },
    order: { type: 'string' }, exception: { type: 'string' }, compare: { type: 'boolean' }, rescore: { type: 'boolean' }, only: { type: 'string' },
  } }); // pick an Approved order past its store's 24-hour cancel window, and an open Routing exception
  if (opt.compare) { compare(positionals); return; }
  if (!opt.rescore && !opt.label) throw new Error('--label is required (the model or change being tested)');
  const session = await evaluationSession(process.env.OM_LOCAL_SESSION_URL, opt.base);
  if (opt.rescore) { await rescore(positionals, opt, session); return; }
  await run(opt, session);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
import { fileURLToPath } from 'node:url';
