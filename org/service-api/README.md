# OM Service Console API access (the named credential)

Inside Salesforce, OM Service Console's page and its Apex get the app domain's session, which can't call the Connect REST API. Most of it has Apex methods (`SomServiceActions`), but these calls don't:
- Commerce checkout (`/commerce/webstores/{id}/checkouts…`);
- card tokenizing (`payments/token`);
- the REST `priceCart`, the only pricing run that taxes a B2C Commerce cart;
- two reads for Agentforce's lookups (`CONNECT_READS`): the pickup estimate (`…/estimate/bopis`) and a fulfillment order's routing explanation (`GET /commerce/fulfillment/fulfillment-orders/{id}/routing-explanation`).

This folder lets the relay make those calls to this org's own REST API **as the agent**, through a per-user named credential. It's the supported route: Apex can't use the page's session (it's the same limited session), and a page can't send its session to another domain.

## What's here

| Metadata | What it is |
|---|---|
| `externalClientApps/SOM_Service_Self` (and its OAuth settings, global settings, policy) | The OAuth client: scopes `api refresh_token`, PKCE, callback `https://yourdomain.my.salesforce.com/services/authcallback/SOM_Service_Self`, admin pre-authorization, High Assurance, refresh rotation with an eight-hour lifetime |
| `externalCredentials/SOM_Service_Self` | OAuth through the `SOM_Service_Self` Auth Provider, with a **per-user** principal (`Agent`): each agent's own token |
| `namedCredentials/SOM_Service_Self` | `callout:SOM_Service_Self`, this org's My Domain, signed with that credential |

`SOM_Service_Access` (in `org/service-app`) grants the principal and `UserExternalCredential`, where each agent's token is kept.

**Not here: the Auth Provider.** It holds the External Client App's consumer secret, so it's made by hand in Setup. Nobody should commit or paste the secret.

## Set up (ask before each step if the org is shared)

Replace `yourdomain` with your org's My Domain before deploying, and set `contactEmail` in `externalClientApps/SOM_Service_Self.eca-meta.xml` to your own contact email.

1. **External Client App.** From `org/service-api`, check the callback URL before deploying the four client-app folders:
   ```bash
   node ../check-deploy-metadata.mjs force-app/main/default/extlClntAppGlobalOauthSets && \
     sf project deploy start --target-org om-console \
       --source-dir force-app/main/default/externalClientApps \
       --source-dir force-app/main/default/extlClntAppGlobalOauthSets \
       --source-dir force-app/main/default/extlClntAppOauthPolicies \
       --source-dir force-app/main/default/extlClntAppOauthSettings
   ```
2. **Auth Provider (by hand).** In Setup, open **Auth. Providers** and choose **New**:
   - **Provider Type:** Salesforce. **Name and URL Suffix:** `SOM_Service_Self`.
   - **Consumer Key and Secret:** from the External Client App (**OAuth Settings**, **Consumer Key and Secret**).
   - **Authorize Endpoint URL:** `https://yourdomain.my.salesforce.com/services/oauth2/authorize`.
   - **Token Endpoint URL:** `https://yourdomain.my.salesforce.com/services/oauth2/token`.
   - Don't leave these two blank: they then default to `login.salesforce.com`, and Allow Access asks every agent to sign in there. They're the only fields an admin can change without the secret: `AuthorizeUrl` and `TokenUrl` on the `AuthProvider` record are updatable through the API (`sf data update record --sobject AuthProvider …`).
   - **Default Scopes:** `api refresh_token`. Turn on **Use Proof Key for Code Exchange (PKCE) Extension**.
   - Save. Then check that its **Callback URL** is the one the External Client App has.
   - To check it without seeing the secret, query `DeveloperName, ProviderType, DefaultScopes, AuthorizeUrl, TokenUrl, OptionsIsPkceEnabled` on `AuthProvider`, and compare `ConsumerKey` with the app's. Don't retrieve its metadata: `OptionsSendSecretInApis` is on by default, so the retrieve can carry the secret.
3. **External and Named Credential:**
   ```bash
   cd org/service-api
   node ../check-deploy-metadata.mjs force-app/main/default/namedCredentials && \
     sf project deploy start --metadata ExternalCredential:SOM_Service_Self NamedCredential:SOM_Service_Self --target-org om-console
   ```
4. **The relay and the permission set:** deploy `org/service-app` (see its README). In the external client app OAuth policies, assign a permission set to pre-authorize the intended relay users. Permission set IDs are org-specific. Assign `SOM_Service_API_Access` only when a user needs the API and lacks **API Enabled**.
5. **Each agent, once:** in Salesforce, open your settings, then **External Credentials**, and choose **Allow Access** for **OM Service Console API access**. OM Service Console's **Check again** picks it up.
   - If Salesforce asks you to sign in first, sign in as **yourself**. The relay then calls the API as whoever signs in there.
   - A session opened from a token, for example with `sf org open`, gets that sign-in page (seen in a demo org on 2026-10-14). A normal sign-in may go straight to the approval screen.

## Removing it

Deleting the named credential stops the calls: New order, B2C Commerce exchanges, and Agentforce's pickup and routing lookups hand off to the full app again. Remove `externalCredentialPrincipalAccesses` and `UserExternalCredential` from `SOM_Service_Access` first, or that deploy fails.
