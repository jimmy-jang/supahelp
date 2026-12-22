<div align="center">
  <img src="apps/desktop/assets/supahelp-macos.png" width="80" alt="">
  <h1>Supahelp</h1>
  <p><strong>Solve your most complex support tickets with AI agents.</strong></p>
  <p><a href="https://supahelp.app">Website</a> · <a href="https://supahelp.app/download">Download</a> · <a href="#run-from-source">Run from source</a></p>
</div>

Supahelp is an open-source desktop app. Its AI agents check your helpdesk, billing, logs and code, then write what they find into one case your whole team can open. It runs on the Claude or ChatGPT plan you already pay for.

![Supahelp app with example case #412: a chat finds a duplicate $149 charge and drafts a refund that waits for approval](docs/images/app-case-412-full.png)
<p align="center"><em>Example case: a customer charged twice traced to a Stripe webhook retry, with the refund waiting for approval.</em></p>

## The problem

Today, one hard ticket takes a support person, engineers and five tabs with three different contexts in three different places.

## Our goal

Anyone on the team can open a request and carry on, without anyone writing it up for them.

## What it does

- **Autopilot.** Click Run on a case and come back to what it found: the cause, what's left to do, and a draft reply. It only reads.
- **Ask.** Paste a ticket and get the answer. Supahelp opens only the tools the question needs.
- **Investigate as a team.** Support, engineering and leads add what they know to one shared case.
- **Approve every change.** A refund or any other write waits for your yes, then Supahelp checks the result.
- **Playbooks.** Save how you solved a problem so the next person can follow it.

<p align="center"><img src="docs/images/app-case-412-findings-actions.png" width="480" alt="Case #412 findings and actions: one finding confirmed, one ruled out, and a refund waiting for approval"></p>
<p align="center"><em>Example case: the shared case file keeps findings, ruled-out causes and pending actions in one place.</em></p>

## How it works

- **Your AI subscription.** Use Claude or ChatGPT sign-in, or an Anthropic or OpenAI API key.
- **Your tools.** Zendesk, Intercom, Stripe, Datadog, Sentry, GitHub, Linear and more, plus your own MCP servers.
- **Your computer.** Personal chats and cases stay local. Chat transcripts and credentials are encrypted.
- **Pricing.** Free when you build and run it from source. The official installer includes a 30-day free trial, then Individual is US$9 a month. Team workspaces use the hosted Supahelp service: US$149 a month for 5 seats, then US$29 a seat.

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
