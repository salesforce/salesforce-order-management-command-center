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
// A sample-org checkout with the Summit camp kit and a ship-to, ready for a Pay Now link (shared by the paylink tests).
import { createDemo } from "../../public/service-center/demo.js";

export const AVERY = 'DACC00000000001', STORE = 'D0ZE00000000001';
export const base = { storeId: STORE, accountId: AVERY };
export async function ready() {
  const demo = createDemo({ latency: false }), act = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  const hit = (await demo.route(`/api/cs/products?q=kit&store=${STORE}&account=${AVERY}`)).list.find((x) => x.name === 'Summit camp kit');
  const { cartId } = await act({ op: 'cart.build', ...base, lines: [{ productId: hit.productId, quantity: 1 }] });
  const co = await act({ op: 'checkout.start', ...base, cartId });
  await act({ op: 'checkout.update', ...base, checkoutId: co.checkoutId, address: { name: 'Avery Chen', street: '1408 Barton Springs Rd', city: 'Austin', state: 'TX', postalCode: '78704', country: 'US' } });
  const total = (await demo.route(`/api/cs/cart/${cartId}`)).cart.GrandTotalAmount;
  return { demo, act, cartId, checkoutId: co.checkoutId, total };
}
