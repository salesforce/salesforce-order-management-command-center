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
// Waiting for OM Service Console's asks of the store (service/ship-checkout.js askLater: Edit's ship-to checkouts, its arrivals and
// "Reprice in store") by what they're doing instead of by the clock. Tests shorten the page's SHIP_WAIT (fast()), count the
// calls still out through hooks.j (counted()), and wait until the open panel has nothing left to do (idle()). Only a test
// about the wait itself runs at the page's own SHIP_WAIT (slow()).
import { shipWait } from "../../public/service-center/ship-checkout.js";

// How long a change waits before the store is asked, in tests.
export const FAST = 5;
export const fast = () => shipWait(FAST);
// `run` at the page's own SHIP_WAIT, then FAST again.
export async function slow(run) {
  shipWait();
  try { return await run(); } finally { fast(); }
}

let out = 0;
// hooks.j counting its calls still out, for idle().
export const counted = (j) => async (...args) => {
  out++;
  try { return await j(...args); } finally { out--; }
};
export const calls = () => out;

const tick = () => new Promise((r) => setTimeout(r, 1));
// Resolves once `ok()` holds, looked at after every timer tick; fails after `within` ms, saying `what`.
export async function until(ok, what = 'the condition', within = 10000) {
  for (const end = Date.now() + within; !ok();) {
    if (Date.now() > end) throw new Error(`still waiting for ${what}`);
    await tick();
  }
}
// Resolves once no call is out through hooks.j and nothing is `busy()`, two looks in a row: a call answered can start the
// next one only after a tick.
async function calm(busy) {
  let n = 0;
  await until(() => { n = !out && !busy() ? n + 1 : 0; return n >= 2; }, 'the store’s answers');
}
// Every call out through hooks.j answered, whatever is still waiting to be asked.
export const answered = () => calm(() => false);
// The panel `p` has nothing left to do: no ask waiting to go (askTimer) or going (asking), no cart being deleted (dropping),
// and no call out.
export const idle = (p) => calm(() => p?.askTimer || p?.asking || p?.dropping?.size);
