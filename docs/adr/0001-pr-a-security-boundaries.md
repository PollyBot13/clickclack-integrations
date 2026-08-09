# ADR 0001: PR A security boundaries

- Status: accepted for implementation
- Date: 2026-08-09
- Source: ClickClack issue #129 plus the 2026-08-08 security architecture audit

## Context

Issue #129 endorses a separate TypeScript companion that maps one public GitHub
repository to one existing ClickClack channel and gives every pull request one
durable root/thread. The security audit found eight medium-severity boundary
gaps that are merge blockers even though no implementation existed yet.

## Decisions and security-driven deviations

1. **Activation requires channel authority evidence.** ClickClack currently
   scopes bot tokens to a workspace, not a channel. The service keeps a
   capability field and refuses activation until ClickClack exposes a generic
   channel-bound token/allowlist primitive or maintainers explicitly accept and
   document workspace-wide residual authority. Companion mapping checks remain
   defense in depth, not the authorization claim.
2. **PR A removes broader advised scopes.** Runtime scopes are
   `channels:read`, `messages:write`, and `threads:read`. `messages:read` is not
   required by nonce recovery; `threads:write` begins only when PR B adds
   semantic replies. `profile:read` may be added only if the runtime uses
   `/api/me` to re-prove bot identity. Default `bot:write` is prohibited.
3. **Mappings become immutable after root binding.** PR A does not silently
   remap active workrooms. Mapping version, workspace, channel, and root binding
   are stored and checked before every side effect. A later management PR may
   define an explicit operator-approved migration protocol.
   Connection, installation, token-reference, mapping, root-message, and route
   identities are immutable or assignment-once in this slice. Same-bot token
   rotation remains supported by the product contract, but must arrive through
   a later explicit rotation operation rather than an unrestricted row update.
4. **Serialization uses fencing, not lease expiry alone.** ClickClack root
   PATCH is unconditional. A per-PR SQLite lock file is held across each remote
   ambiguity window and is released by the operating system if the process
   dies. Every fence acquisition, remote side effect, and local completion also
   requires that live guard. This deliberately favors safety and a bounded
   per-PR stall over overlapping stale writers.
5. **Provider fields are inert text, not merely sanitized Markdown.** The
   renderer neutralizes mentions, Markdown, bare URLs, C0/C1 controls, every
   code point in Unicode's `Default_Ignorable_Code_Point` property, and size
   abuse. It constructs exactly one GitHub link from an approved origin and
   validated authoritative repository coordinates.
6. **Connection identity is present in every durable key.** Delivery
   uniqueness is `(connection_id, delivery_id)`. Activation additionally
   prevents two connections mapping the same repository into the same
   ClickClack workspace and prevents service-bot identity reuse across
   workspace installations.
7. **Ingress and retries are bounded.** Signature, encoding, action, and body
   limits apply before durable receipt. Accepted receipts retry locally with
   quotas and terminal classes; they do not ask GitHub to redeliver forever.
8. **Hosted egress policy is deferred, not generalized.** The local/VPS need to
   reach private ClickClack origins must never become the hosted policy. Hosted
   setup cannot ship until its separate SSRF/egress controls are implemented.
9. **Observation time is not desired state.** The root shows GitHub's stable
   authoritative `updated_at`, not the local reconciliation time. Otherwise a
   duplicate hint would change the fingerprint and force a meaningless PATCH.
10. **Origin identity uses URL semantics at the storage boundary.** The
    ClickClack origin is canonicalized with the platform URL parser and the
    database rejects any stored spelling that differs from that canonical
    origin. SQL string heuristics are insufficient for default-port aliases,
    trailing-dot hosts, percent-encoded hosts, and surrounding whitespace.
11. **Every durable authority key is immutable.** Primary IDs and the mapping's
    authority mode are included in the immutable identity triggers, including
    before dependent delivery or reconciliation rows exist. State transitions
    remain possible, but authority cannot be silently renamed or widened.
12. **The process lock has no first-use schema race.** A per-PR lock database
    acquires `BEGIN IMMEDIATE` directly, without initialization writes. This
    preserves one clean owner/busy result when separate processes first see the
    same PR simultaneously.

## Consequences

PR A can be developed behind the authority capability gate, but no mapping can
be production-activated and the PR cannot claim production-ready authorization
until decision 1 is resolved. These controls add durable state and negative
tests, but they preserve the thread-first product contract and keep GitHub
read-only.
