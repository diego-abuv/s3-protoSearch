# AGENTS.md — Working standards for agents

These are the standards every agent (and human) follows when working on
s3-protoSearch. They exist so changes arrive ready to review: small,
verified, and easy to test locally before anything is merged.

## Workflow

1. Work on a dedicated branch, never directly on `dev` or `main`.
2. Do not publish commits, open a pull request, or merge without the
   maintainer's explicit approval for that step.
3. The maintainer reviews and tests locally (WSL/VS Code) before approving
   publication, PR, and merge. Leave the branch in a state that can be
   pulled and tested as-is.
4. Keep changes scoped to what was asked. Non-blocking findings are
   reported, not silently fixed in the same branch; they get their own
   branch/PR when the maintainer decides to address them.

## Commits

- One commit per responsibility. Do not mix unrelated changes.
- Messages in English, Conventional Commits format:
  `feat(scope): ...`, `fix(scope): ...`, `chore: ...`, `docs: ...`.
- The message describes what the commit actually contains, in enough
  detail that the history reads well on its own.
- No references to third-party reviews, reviewers, or tools in commit
  messages.

## Pull requests

- Title and description cover the **full diff** between the source and
  target branches, not only the most recent commits.
- Write simply and completely: what changed, why, how it was verified,
  and any manual steps required at deploy time (migrations, permissions,
  environment variables, one-off commands).
- State test results honestly, including anything that could not be
  verified in the agent's environment (for example, a Docker build).

## Verification before committing

Run all of these and make sure they pass before any commit:

```bash
npm ci
npm test
npm run lint
npm run test:coverage
```

- This project has no type-check or build script; tests and lint are the
  gate. If a type-check/build step is added later, it joins this list.
- When `Dockerfile` or a compose file changes, also verify the image
  builds and the container starts healthy, or state clearly in the PR
  that this still needs local verification.
- New behavior needs a test. A bug fix needs a test that fails without
  the fix.
- Test coverage must stay at **90% or above** (statements, branches,
  functions and lines), enforced by the thresholds in `vitest.config.js`.
  Coverage is the safety net against surprise breakage: what gets
  committed must already be validated automatically, before the
  maintainer's local run. If a metric is below 90%, its threshold sits
  at the current level and only moves up as coverage improves; never
  lower a threshold to make a commit pass.

## Dependencies and security

- Always use patched, non-vulnerable dependency versions. Check
  `npm audit` when adding or updating dependencies.
- Development-only audit alerts that cannot reach the production image
  (`npm ci --omit=dev`) may be deferred, but the decision and the reason
  must be stated in the PR description.
- This repository is public. Never commit real secrets, tokens, internal
  hostnames, or notes describing unpatched vulnerabilities. Example
  config files use obvious placeholders (for example `TROQUE-...` /
  `CHANGE-ME-...`), never values that look real.
- Security-sensitive changes (auth, sessions, downloads, rate limits,
  input validation) must keep or improve the existing protections and
  be covered by tests.

## Code and docs

- Follow the existing code style; run Prettier/ESLint conventions already
  configured in the repo instead of introducing new ones.
- Every feature updates `SCOPE.md` and/or `README.md` in the same work,
  so the documents always reflect the current state of the project. A
  feature without its documentation update is incomplete.
- `SCOPE.md` is the project specification: what the system is, what is
  implemented, and what is planned. Describe the implemented state as it
  is on the current branch, without branch names or transient status.
- Prefer clear, user-facing error messages in the UI; log the technical
  detail server-side instead of exposing raw errors to the browser.
