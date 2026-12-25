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
// Keep this allowlist in sync with SomServiceActions.TRACKING_URL. The same policy
// applies when displaying an existing shipment and when entering a link for a new one.
export const TRACKING_URL = /^(?=[\x21-\x7e]{1,240}$)https:\/\/(?:(?:www\.)?(?:ups|fedex|usps)\.com|tools\.usps\.com)(?:[/?#][^\s<>"\\]*)?$/i;
export const isTrackingLink = (value) => typeof value === 'string' && TRACKING_URL.test(value);
