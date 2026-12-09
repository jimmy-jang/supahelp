<div align="center">
  <img src="apps/desktop/assets/supahelp-macos.png" width="80" alt="">
  <h1>Supahelp</h1>
  <p><strong>Solve your most complex support tickets with AI agents.</strong></p>
  <p><a href="https://supahelp.app">Website</a> · <a href="https://supahelp.app/download">Download</a> · <a href="#run-from-source">Run from source</a></p>
</div>

Supahelp is an open-source desktop app. Its AI agents investigate a ticket across your helpdesk, billing, logs and code, then hand you the answer. It runs on the Claude or ChatGPT plan you already pay for.

## What it does

- **Auto run.** Click Run on a case and come back to what it found: the cause, what's left to do, and a draft reply. It only reads.
- **Ask.** Paste a ticket and get the answer. Supahelp opens only the tools the question needs.
- **Investigate as a team.** Support, engineering and leads add what they know to one shared case.
- **Approve every change.** A refund or any other write waits for your yes, then Supahelp checks the result.
- **Playbooks.** Save how you solved a problem so the next person can follow it.

## How it works

- **Your AI subscription.** Use Claude or ChatGPT sign-in, or an Anthropic or OpenAI API key.
- **Your tools.** Zendesk, Intercom, Stripe, Datadog, Sentry, GitHub, Linear and more, plus your own MCP servers.
- **Your computer.** Personal chats and cases stay local. Chat transcripts and credentials are encrypted.
- **Free locally.** An account is optional. Team workspaces use the hosted Supahelp service.

## Install

Download for **macOS (Apple silicon)** or **Windows x64** from [supahelp.app/download](https://supahelp.app/download).

- **macOS:** if the first launch is blocked, [approve the app in Privacy & Security](https://support.apple.com/en-us/102445). Install updates manually for now.
- **Windows:** SmartScreen may warn about the unsigned installer. Only use installers from the [official releases](https://github.com/jimmy-jang/supahelp/releases).

## Run from source

Needs **Node.js 24**.

```sh
cd apps/desktop
npm ci
npm start
```

Then open **Settings → Models** and pick Claude or ChatGPT.

Account sign-in, Team, billing and OAuth connections (Gmail, Outlook) need build settings in `apps/desktop/.env.local`. See [build settings](CONTRIBUTING.md#build-settings-for-accounts-and-oauth).

## Contributing

From `apps/desktop`, run `npm run typecheck`, `npm run lint` and `npm test`. No hosted credentials needed. See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities via the [security policy](SECURITY.md).

## License

[Apache-2.0](LICENSE), maintained by UnifyIT Limited. See [NOTICE](NOTICE) and [third-party notices](THIRD_PARTY_NOTICES.md).
