# ClickClack Integrations

Companion service for external ClickClack integrations. GitHub pull-request
workrooms are the first provider slice.

> [!IMPORTANT]
> This is a temporary public review repository under `PollyBot13`, not the
> official OpenClaw implementation home. The agreed destination is
> `openclaw/clickclack-integrations`, which has not yet been created. Review and
> discussion are welcome here; merge and production activation remain blocked
> on the official repository and the unresolved channel-authority decision.

The repository contains no credentials or live provider payloads.

## PR A scope

PR A will reconcile verified `pull_request.opened` and
`pull_request.synchronize` hints from explicitly mapped public repositories
into one durable ClickClack root message per PR. GitHub remains authoritative
for PR state; ClickClack remains authoritative for the conversation.

The first implementation slice establishes:

- the Node/TypeScript workspace and provider boundary;
- additive SQLite state with connection-scoped receipts and fenced per-PR
  ownership;
- raw-body webhook verification and bounded minimal envelopes;
- inert provider-field rendering with one locally constructed GitHub link;
- the security deviations recorded in
  [`docs/adr/0001-pr-a-security-boundaries.md`](docs/adr/0001-pr-a-security-boundaries.md).

## Development

Requires Node.js 24 or newer and pnpm 11.

```bash
pnpm install --ignore-scripts
pnpm check
pnpm lint
pnpm fmt:check
pnpm build
```

The service currently uses only Node.js built-ins at runtime. ClickClack SDK
and live GitHub adapters land with the reconciliation slice after their exact
wire contracts are grounded against the target repository head.

A clean frozen install of formatter and linter native bindings remains a
repository-bootstrap gate when the organization repository and its toolchain
policy exist.
