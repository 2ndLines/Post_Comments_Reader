# Shared contract fixtures

Example requests and responses for `/v3` routes, captured from the real in-process BFF. Server, web and iOS tests use these files instead of hand-written payloads.

| Item                       | Where                                                                                                             |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Generator                  | `apps/server/tests/contract-fixtures/generator.ts` (local dev assembly, fixed clock, tone TTS)                    |
| Regenerate                 | `pnpm --filter @pcr/server fixtures:gen`                                                                          |
| Drift check                | `pnpm --filter @pcr/server fixtures:check`, and `apps/server/tests/contract-fixtures.test.ts` in the server suite |
| Schema and semantics check | `packages/contracts/tests/fixtures.test.ts`                                                                       |

## File format

Each file holds one scenario: `route_id` (from the route registry), `scenario`, `request` (method, concrete path, body; never headers) and `response` (`status`, `content_type`, then `body` for JSON or `events` for `text/event-stream`).

## Placeholders

Values that change on every run (account ids, support codes, access tokens, signing keys, trace ids, task ids) are replaced with readable placeholders such as `usr_fixture_account_01`. Each file lists the placeholders it uses in `placeholders`. A placeholder is schema-valid but is not a working credential, so a test must not use it to authenticate or to verify a signature. In `auth_email_code_verify.new-account.json`, the request's `code` is also a placeholder.

## Rules

- Do not edit these files by hand. Change the server or the generator and regenerate; both checks fail on hand edits.
- Never add credentials, request headers or real user content.
- A new scenario goes in the generator; `fixtures.test.ts` lists the expected file names, so update it as well.
