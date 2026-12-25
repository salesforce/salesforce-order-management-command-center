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
import { LightningElement, api } from 'lwc';
import { frameUrl, frameHeight } from './frame';

// Order Console on an Order Summary record page: frames OM Service Console's Multi-Framework app, opened at this order, with Agentforce
// inside it. The app domain lets the org's Lightning pages frame it; Lightning lets the frame load through the SOM_Console_App
// trusted URL (org/console-app), which allows the app domain both apps share.
export default class OrderConsole extends LightningElement {
  @api recordId;
  @api serviceUrl;
  @api height;
  top = 0;
  viewport = 0;

  get src() {
    return frameUrl(this.serviceUrl, this.recordId);
  }

  get frameStyle() {
    return `height: ${frameHeight(this.height, this.top, this.viewport || window.innerHeight)}px`;
  }

  onResize = () => this.measure();

  connectedCallback() {
    window.addEventListener('resize', this.onResize);
  }

  disconnectedCallback() {
    window.removeEventListener('resize', this.onResize);
  }

  renderedCallback() {
    this.measure();
  }

  // Where the frame starts in the window. Set only when it changed, so a render doesn't start another.
  measure() {
    const f = this.template.querySelector('iframe');
    if (!f) return;
    const top = Math.round(f.getBoundingClientRect().top), viewport = window.innerHeight;
    if (top !== this.top) this.top = top;
    if (viewport !== this.viewport) this.viewport = viewport;
  }
}
