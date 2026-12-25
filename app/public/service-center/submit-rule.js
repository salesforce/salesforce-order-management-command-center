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
// OM Service Console's one rule for a change it sends, on the order page's panels and a record page's actions alike (order.js,
// record-actions.js, through panel-kit.js's runPreview and runSubmit): a preview is kept with the inputs it was made for,
// it counts only while the inputs still match, and Submit sends only what it showed, after the person's tick, with nothing
// else in flight. The write gate (om-actions.js) checks the submit again. Pure: the tests run it in Node.

export const keyOf = (b) => JSON.stringify(b);
// The preview still shows these inputs. The caller also asks that nothing is missing.
export const isFresh = (x, b) => !!x?.preview && x.preview.key === keyOf(b);
// Submit may go: the preview is fresh, ticked, and nothing is in flight. The caller adds its own checks (missing, a block).
export const canSubmit = (x, b) => isFresh(x, b) && !!x.confirm && !x.busy;
// The submit for a preview: the same inputs, the operation's submit, and confirm: true, which the write gate requires.
export const submitOf = (b) => ({ ...b, op: b.op.replace(/\.preview$/, '.submit'), confirm: true });
