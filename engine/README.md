# Zeitflow engine

Rust workspace for the workflow engine. Milestone 1a shipped `zf-core`. Milestone 1b adds the store, engine, worker, and a dark Next.js enqueue/callback path. Unflagged workflows still run synchronously in `pages/api/workflow/[id]/execute.ts`.

The pure TypeScript the API uses lives in `lib/workflow-engine.ts`. `zf-core` is checked against that file by the parity harness.

## Layout

| Path | What it is |
| --- | --- |
| `crates/zf-core` | Library. No I/O. Types are exported to `bindings/` with ts-rs. |
| `crates/zf-parity` | Reads a fixture directory and prints replay JSON. Used by the harness. |
| `crates/zf-store` | sqlx repositories for workflows, executions, jobs, and steps. |
| `crates/zf-connector-api` | `Connector` trait. Secrets are passed in. No UI types. |
| `crates/zf-engine` | Step-by-step executor. Persists each step, retries safe steps, pauses for review. Native connector registry and 1c kill switch. |
| `crates/zf-connector-node` | HMAC callback into Next.js for node types that are not native yet. |
| `crates/zf-connector-http` | Native `http_request` executor. Matches `lib/integrations/executors/http-request.ts`. |
| `crates/zf-connector-ai` | Native `ai` executor. OpenRouter chat completions, matching `lib/openrouter.ts`. |
| `crates/zf-worker` | Claims jobs with `SKIP LOCKED`, runs the engine, reaps stale locks. |
| `fixtures/handwritten` | Synthetic workflows committed for CI. No user data. |
| `fixtures/exported` | Gitignored output of the read-only DB dump. Do not commit. |
| `bindings/` | Generated TypeScript. `cargo test` rewrites it; CI fails if the diff is dirty. |

Conventions follow [rust-solid-starter](https://github.com/benzend/rust-solid-starter): Rust 1.99 (pinned in `engine/rust-toolchain.toml`), edition 2024, `unsafe_code` forbidden, `thiserror`, `tracing`, and CI for fmt, clippy `-D warnings`, tests, and cargo-deny. The toolchain file stays in this directory so the Vercel Next.js build does not try to install Rust.

## Commands

From `engine/`:

```bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo sqlx prepare --check --workspace -- --all-targets
cargo run -p zf-parity -- fixtures/handwritten
# Worker uses the direct URL. Drizzle owns migrations; do not run sqlx migrate.
DATABASE_URL_UNPOOLED=postgres://... ZF_INTERNAL_SECRET=... cargo run -p zf-worker
```

`entry`, `condition`, and `review` run natively. Milestone 1c also runs `http_request` and `ai` natively in `zf-worker`. Every other node type is posted to `/api/internal/execute-node`. Condition and HTTP substitution follow `lib/integrations/executor.ts` (missing placeholders stay). AI prompts follow the execute.ts substituter in `zf-core`.

Set `ZF_NATIVE_CONNECTORS=0` to send `http_request` and `ai` back through the Node callback without changing application code. `entry`, `condition`, and `review` stay native. Workflows still default to `engine = 'node'`.

From the repo root:

```bash
pnpm parity
pnpm export-fixtures
```

`pnpm parity` runs every handwritten fixture through `lib/workflow-engine.ts` and through `zf-parity`, and fails if validation, execution order, collected variables, or substituted configs differ.

## Worker runtime env

`zf-worker` needs these in addition to the database URL:

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL_UNPOOLED` | yes (or `DATABASE_URL`) | Direct Postgres URL. Drizzle owns migrations. |
| `ZF_INTERNAL_SECRET` | yes | HMAC secret for `/api/internal/execute-node`. |
| `ZF_CALLBACK_URL` | no | Defaults to `http://localhost:3000/api/internal/execute-node`. |
| `ZF_NATIVE_CONNECTORS` | no | Default on. Set `0` / `false` to route `http_request` and `ai` through the Node callback. |
| `ENCRYPTION_KEY` | when configs are encrypted | 64-char hex key. Native HTTP decrypts `authValue` the same way `decryptConfigSecrets` does. |
| `OPENROUTER_API_KEY` | for native `ai` | Same key the Next.js app uses. A missing key fails the AI step with `OPENROUTER_API_KEY is not set`; the worker still starts. |
| `OPENROUTER_BASE_URL` | no | Defaults to `https://openrouter.ai/api/v1`. Tests point this at a local mock. |
| `ZF_HTTP_TIMEOUT_SECS` | no | Native HTTP client timeout. Default `300`. |
| `ZF_AI_TIMEOUT_SECS` | no | Native OpenRouter client timeout. Default `300`. |
| `ZF_WORKER_ID`, `ZF_POLL_MS`, `ZF_LOCK_TIMEOUT_SECS`, `ZF_REAP_MS`, `ZF_HEARTBEAT_SECS` | no | Worker identity and lock timing. |

Native HTTP matches Node: method, URL (query string included), JSON headers, body on POST/PUT/PATCH, bearer/basic/API-key auth, JSON response parsing, and 4xx/5xx still succeed with `status: "error"`. Node's HTTP executor does not apply SSRF checks; the native connector does not add any.

## Fixture export

`scripts/export-workflow-fixtures.ts` is read-only. It sets the Postgres session to `READ ONLY`, starts `BEGIN READ ONLY`, and only sends `SELECT`. Use a Neon read-only role anyway.

```bash
DATABASE_URL='postgres://readonly:...@host/db' pnpm export-fixtures -- --limit 5
```

The dump can still contain prompts and form payloads. It is gitignored. Secret-shaped values are replaced with `***`.

## Substitution: one implementation, two in TypeScript today

`zf-core` follows `substituteVariables` in `execute.ts` (AI prompts), not `lib/integrations/executor.ts` (integration configs). The parity script fails if these disagreements move.

| Case | execute.ts (canonical) | executor.ts |
| --- | --- | --- |
| Missing `{{name}}` | Replaced with `""` | Placeholder kept |
| `{{ name }}` (spaces inside the braces) | Left unchanged. The name is trimmed for lookup, but the regex looks for `{{name}}` | Trimmed and replaced |
| Nested value is `null` | Replaced with `""` | Placeholder kept |
| `{{a}} {{b}}` when `a` is the text `{{b}}` | `b` is replaced in the inserted text too (`X X`) | Single pass (`{{b}} X`) |
| Value contains `$&`, `$'`, `` $` ``, `$$` | Expanded like `String.prototype.replace` | Left as written (function replacer) |
| Variables contain both an own key `"a.b"` and a nested `a.b` | Walks the path (`nested`) | Own key wins (`direct`) |

Shared behavior, which both sides and `zf-core` implement: `{{node.field}}` paths, `JSON.stringify` for objects and arrays (canonical array-index keys first, then the rest in insertion order), `String()` for numbers and booleans, no second scan of a value that does not itself contain a placeholder that was already in the original template.

`next build` typechecks the root `tsconfig`, which excludes `engine/` and `scripts/export-workflow-fixtures.ts`. Those files are tooling, not part of the Next.js program. The export script imports `pg`, which has no declarations in this app.

`collectAvailableVariables` is only in the execute.ts path. Integration executors receive that bag and then run their own substituter. Notable shaper quirks the harness locks in:

- Email `messageId` is always `""`. `status` is `sent` or `failed`. The provider id is dropped.
- AI exposes `response` as `output`.
- A node type other than entry, ai, scheduler, email, slack, sms, telegram, condition, or review spreads its recorded output as-is (`http_request`, and the rest).
- Entry variables are copied from `inputData` only for `api`, `form`, and `webhook`. Falsy values (`0`, `false`, `""`) are kept.
- Labels become variable names with `labelToVariableName` (`Send Email!!!` → `send_email`).
- Ancestors are a BFS in connection order. The same snake_case label later in that walk overwrites the earlier one.
- A selected entry does not wait for the other roots. A merge runs when any executable predecessor finishes. In-degree counts distinct executable predecessors, but each edge decrements once, so two edges between the same nodes throw `negative in-degree`.
- A condition follows every edge when `output.path` is missing or empty. When `path` is set, every edge needs `sourceHandle` of `true` or `false`.

## Not reproduced

JavaScript `in` also sees prototype properties (`toString`, `constructor`). `zf-core` resolves JSON own properties, array indexes, and array `length` only. Templates do not use prototype names; the harness does not require those strings to match.

Numbers are IEEE-754, same as a JS `number`. Integers outside `±2^53` are formatted from the f64 JS would already be holding.
