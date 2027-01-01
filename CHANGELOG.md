# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2027-01-01

### Added
- Multi-tree platform schema with `tree_id` RLS isolation, Storage scoping, tree switcher, 3-role permissions (`viewer`/`editor`/`owner`), and shareable Copy/WhatsApp/QR invite links (`#22`, `#24`).
- Personal BYOK AI research keys with Supabase Vault encryption (`#25`), Cloud AI Research Engine supporting Claude, OpenAI, and Google Gemini with multi-model cross-checking & merging (`#26`, `#27`), durable background job lifecycle & alerting (`#37`), and AI file upload proposal assistant (`#86`).
- Nightly cross-tree connection finder and mutual-consent linking (`#28`).
- Public landing page with interactive sample tree and 10-language RTL/LTR localization (`#29`), 3-step onboarding wizard & GEDCOM importer (`#23`), unified 5-tab User Settings (`#40`), and full GEDCOM + media/metadata ZIP backup & restore (`#38`).
- GDPR Privacy Policy, Terms of Service, self-service deletion & access logs (`#31`), Cloudflare Turnstile bot protection & resource quotas (`#36`), PWA support, transactional email notifications, and deceased-only memorial pages (`#30`).
- Platform System Admin dashboard, privacy-preserving audit logs, versioned AI research prompt templates, moderation, quota overrides, and GDPR takedown actions (`#33`, `#34`, `#39`).
- Cloudflare Workers with Static Assets runtime (`wrangler.jsonc`, `src/worker.ts`) and staged CI/CD deployment for `develop` and `production` (`#5`).
- Automated multi-tenant RLS & Storage security test suite (`#35`), ESLint flat config, Vitest unit tests, Conventional Commits PR title validation, and automated SemVer tagging & GitHub Releases (`#8`, `#56`).

### Changed
- Adopted Supabase CLI migrations (`supabase/migrations/`) and retired legacy `supabase/schema.sql` and `deploy.yml` (`#1`, `#7`).
- Delegated `develop` DB migrations to the native Supabase GitHub Integration (`#63`) and added manual gated `sync-prod-to-dev.yml` workflow (`#60`).
- Restricted sign-in screen to Google OAuth and Continue as Guest (`#80`).
- Improved bundle and rendering performance via `React.lazy` code splitting, Vite `manualChunks`, Storage caching, and 1k-person benchmark (`#41`).

### Fixed
- Fixed CI Supabase Session Pooler connection handling and non-interactive `supabase db push` (`#7`).
- Fixed post-deploy smoke test URL resolution for `*.workers.dev` deployments (`#5`).

## [0.1.0] - 2026-12-19

### Added
- Initial cloud-backed Family Tree application with React, Vite, TypeScript, and Supabase Auth/Postgres/Storage.
- Isolated `develop` and `production` Supabase environments, Supabase CLI migrations, and synthetic seed data.
- GitHub Actions CI/CD pipelines (`ci.yml`, `deploy-develop.yml`, `deploy-production.yml`) deploying to GitHub Pages (`/dev/` and `/`).
- App version display in the Account Menu footer.
