# Application Documentation

Welcome to the technical and product documentation for **My Family Tree** (`family-tree-ai/family-tree`).

This directory is the canonical reference for how the application is architected, what it does, how it is built and deployed, and how contributors (both human and AI agents) work on it.

## Documentation Index

| Document | Scope |
|---|---|
| [Architecture](architecture.md) | Tech stack, system overview, dual-backend design (`supabase` vs `local`), privacy & security model, and repository layout |
| [Features](features.md) | Complete inventory of current application features, domain concepts, scoring/event logic, and the global product roadmap |
| [Pages & UI](pages-and-ui.md) | Views, navigation, URL hash deep-linking, person panels, modals, Material 3 warm classic design system, and responsive behavior |
| [Database & API](database-and-api.md) | Supabase Postgres tables, Row Level Security (RLS) policies, SQL RPC functions, triggers, Storage bucket, and data access layer |
| [Deployment & CI/CD](deployment-and-cicd.md) | Build pipeline, automated privacy checks, environment variables, current GitHub Pages deployment, and target Cloudflare Workers / CI/CD architecture |
| [Release & Rollback Runbook](RELEASE.md) | Semantic Versioning, Conventional Commits, `develop` → `production` release lifecycle, hotfix flow, and rollback procedures |
| [Processes & Workflows](processes-and-workflows.md) | Local development, git worktree & PR workflow, issue tracking lifecycle, mockup-first design process, owner upload workflow, and documentation maintenance |
| [Issue Tracking](ISSUE-TRACKING.md) | Mandatory GitHub Issue tracking rules, issue types, labels, status lifecycle, and `gh` CLI commands |
| [Product & Governance Decisions](product-decisions.md) | Legal entity, support ownership, public-tree discovery policy, repository visibility, and minimum age (16+) decisions |
| [OAuth & Sign-In Runbook](oauth-setup.md) | Google OAuth external consent screen verification, Apple Sign-In provisioning & 6-month key rotation runbook, and Email Magic Link setup |
| [Transactional Email Runbook](email-setup.md) | Custom domain DNS authentication (SPF/DKIM/DMARC), Resend setup, Supabase Auth Custom SMTP for magic links, research & connection notification emails, and support mailbox routing |
| [ADR 0001: Background Worker Runtime](adr/0001-background-worker-runtime.md) | Architecture Decision Record for durable AI research job queue, retries, timeouts, stuck-job recovery, and operator alerting |

## Related Documents in Repository Root

- [`README.md`](../README.md) — Quick start and GEDCOM import overview
- [`CHANGELOG.md`](../CHANGELOG.md) — Versioned release history (Keep a Changelog + SemVer)
- [`SETUP.md`](../SETUP.md) — Step-by-step Google OAuth and Supabase setup guide
- [`PARTNER-HANDOFF.md`](../PARTNER-HANDOFF.md) — Collaborator onboarding and product roadmap decisions
- [`AGENTS.md`](../AGENTS.md) / [`CLAUDE.md`](../CLAUDE.md) — AI agent rules, iron rules, and maintenance requirements
- [`docs/mockups/`](mockups/) — Static HTML design mockups for UI screens and product features

## Keeping Documentation Up to Date

Documentation in this folder is living documentation. Whenever code, schema, UI views, deployment pipelines, or contributor processes change, the corresponding file(s) in `docs/` must be updated in the same Pull Request. See [Processes & Workflows — Documentation Maintenance](processes-and-workflows.md#documentation-maintenance).
