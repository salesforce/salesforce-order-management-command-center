# Host the Salesforce Order Management Service Console on its own

Build the static Service Console in an empty directory:

```sh
node app/tools/shared/static-site.mjs --service app/artifact/service-site
```

Upload the contents of the output directory to your static host. Open the
`service/` page under the deployment address. A deployment at
`https://console.example.com/` opens at `https://console.example.com/service/`.
A deployment at `https://console.example.com/preview/v1/` opens at
`https://console.example.com/preview/v1/service/`.

Set up your Salesforce External Client App for browser sign-in with PKCE
and register the exact Service Console address, including the last slash,
as the OAuth callback URL. Add the deployed origin to the org's CORS
allowlist and enable CORS for OAuth endpoints. The org's public consumer
key and domain can be entered at sign-in or set in
[`om-config.js`](../../app/public/shared/transport/om-config.js) before building.
Salesforce returns to the Service Console, which restores the original
order or customer link after sign-in.

Use your org's Salesforce sign-in monitoring to review provider-side
sign-in outcomes. Configure static-host access logs and analytics to
exclude OAuth callback query strings.

The combined static build still uses the existing callback at the
deployment root. See the [browser sign-in setup](../../README.md) for
the shared External Client App requirements.
