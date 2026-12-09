# Contributing

Thanks for helping. Please read [AGENTS.md](AGENTS.md) first: it is the single source for architecture and verification
rules (human and AI contributors alike), including the folder map.

## Set up and check your change

Use Node 24. From `apps/desktop`:

```sh
npm ci
npm run typecheck
npm run lint        # `npm run lint:fix` formats
npm test
```

CI runs these checks on macOS, Linux and Windows. The Windows offline test run is
informational while POSIX-specific fixtures are being migrated. Add a meaningful
test for new logic under `tests/unit/<feature>/`.

## Build settings for accounts and OAuth

To test account sign-in, Team, billing, or registered OAuth apps, create `apps/desktop/.env.local` with the public client configuration for your build. The [release workflow](.github/workflows/desktop.yml) lists the supported build settings. Restart the development app or rebuild the package after changes. Hosted account, sync, and billing behavior depend on the configured API. Private credentials belong on the server. Source builds check for updates only when built with an HTTPS `SUPAHELP_UPDATE_FEED` configured.

**Gmail.** Enable the Gmail API in Google Cloud and create a **Desktop** OAuth client. Set `SUPAHELP_GMAIL_CLIENT_ID` and `SUPAHELP_GMAIL_DESKTOP_CLIENT_SECRET` for the build. Use that client's installed-app secret and add your test mailbox to the consent screen. Gmail uses a PKCE loopback at `http://127.0.0.1:49154/callback`.

Gmail uses the restricted `gmail.readonly` scope to search threads and read recent messages. The desktop app calls Gmail directly and sends the content needed for the user's request to their selected AI provider. Before distributing a Gmail-enabled build publicly, complete Google's restricted-scope verification and security requirements for this transfer, including reviewing the model providers' data-use terms and updating the public privacy disclosure. [Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Google Workspace API data policy](https://developers.google.com/workspace/gmail/api/policy)

**Outlook.** Register a Microsoft Entra app for work or school accounts in any organization and personal Microsoft accounts. Add `http://localhost:49154/callback` on the **Mobile and desktop applications** platform, and set `SUPAHELP_OUTLOOK_CLIENT_ID` to its application ID in the build environment or the Desktop workflow repository variables. Use delegated Microsoft Graph permissions `User.Read`, `Mail.Read`, and `Mail.Send`, plus `Mail.Read.Shared` and `Mail.Send.Shared` for Microsoft 365 shared mailbox access. The desktop requests `offline_access` for refresh and uses PKCE without a client secret. Shared mailbox users need mailbox access and **Send As** to send from the team address. [Microsoft Entra desktop registration](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration)

## Ground rules

- Keep changes small and focused. Open an issue first for anything large or that changes how the product looks or behaves.
- Preserve the process boundaries (main / preload / renderer) and the lint rules that enforce them.
- Never add server keys, tokens, real customer data or private URLs. Test fixtures must be synthetic.
- Never automate real provider (Claude/ChatGPT) subscription login or inference in tests. Harnesses set
  `SUPAHELP_DISABLE_SUBSCRIPTIONS=1`.
- Personal data must stay local unless the user explicitly shares it; do not add client-side switches that unlock paid or
  team features. The hosted server is authoritative for access.
- UI changes follow [DESIGN.md](DESIGN.md).

## Licensing of contributions

This project is licensed under Apache-2.0. By submitting a contribution you agree it is licensed under the same terms
(Apache-2.0 section 5), and you confirm you have the right to submit it. Sign off your commits (`git commit -s`) to say so.
