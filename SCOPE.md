# SCOPE.md — Project specification

s3-protoSearch is an internal web application for locating call
recordings and documents by protocol number and date. It searches an
AWS S3 bucket first and falls back to corporate network folders
(SharePoint shares) when the file is not in S3 or S3 fails. It runs
only on the company internal network, behind Caddy with internal TLS,
and is not exposed to the internet.

Working rules live in `AGENTS.md`. Setup, configuration and the API
reference live in `README.md`. This document is the specification:
what the system is, what is implemented, and what is planned.

## Users

| Role | Who | What they do |
|------|-----|--------------|
| `user` | Legal, Fraud and Audit teams | Search by date and protocol, download recordings/documents |
| `admin` | System administrator | Manage users, review the audit log, export audit data |
| API key | Internal automations (n8n, RocketChat) | Search and download through the API |

## Implemented

| Area | What exists today |
|------|-------------------|
| Search | Unified S3 → local search by date and protocol term, with a minimum term length, SSE progress streaming, search cancellation, concurrent-search deduplication and per-phase timeouts |
| S3 | Listing by date prefix (configurable root prefixes, subfolders allowed), Redis cache per prefix with silent fallback, downloads proxied through `/download-s3` (signed URLs are not used) |
| Local | Streaming directory reads over network shares, resilient fallback when S3 fails or misses |
| Downloads | S3 and local downloads with strict key/path validation, symlink resolution, rate limiting and audit logging of successes, denials and errors |
| Auth | JWT access token (15 min) plus rotating refresh token in an httpOnly cookie, strong password policy, `user`/`admin` roles, registration open only to create the first admin |
| Admin | User CRUD with block/unblock, force logout and password reset; session revocation on password or role change; audit log with filters and CSV export; usage statistics |
| Audit | Sensitive actions recorded in SQLite with 90-day retention |
| Security | Rate limits on login, registration, refresh, search, downloads and API key attempts; CSP and security headers; API docs disabled in production; HTTPS only in Docker deployment |
| Runtime | Docker with Node 22, Caddy reverse proxy with internal TLS, Redis cache, non-root container with healthcheck and compose hardening |
| Quality | Automated tests with coverage thresholds of at least 90% on every metric, deterministic test environment independent of the local `.env` |

## Architecture decisions

- **Monolith, plain JavaScript.** One Express application serves the API
  and the static front-end. No framework migration is planned for now;
  the current stack is maintained and hardened as is.
- **SQLite for users, sessions and audit.** Small, single-instance
  internal system; the database file is written atomically.
- **S3 first, local as fallback.** The bucket is the primary source;
  network shares cover older or migrated recordings.
- **Redis is optional.** It only caches S3 listings; without it the
  search still works, just slower.
- **Internal network only.** TLS comes from Caddy's internal CA; there
  is no public exposure and no public registration.

## Planned / desired

- Periodic base-image updates and version pinning as part of routine
  maintenance.
- A future framework migration (front-end and back-end together) is a
  debate for later, weighed against effort and return; it is not
  scheduled.

## Out of scope

- Public internet exposure or public user registration.
- Editing, uploading or deleting recordings: the system only finds and
  downloads them.
- Multi-instance/high-availability deployment: it is a single internal
  instance by design.
