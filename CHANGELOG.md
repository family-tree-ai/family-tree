# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- ESLint flat config (`npm run lint`) and Vitest unit tests (`npm test`) covering core pure logic in `src/lib/`.
- Automated Conventional Commits PR title validation in CI.
- Automated SemVer Git tagging and GitHub Releases workflow (`.github/workflows/release.yml`) triggered after `Deploy Production` succeeds.
- Release, hotfix, and rollback runbook (`docs/RELEASE.md`) and `npm run release:prepare` helper script.

## [0.1.0] - 2026-12-19

### Added
- Initial cloud-backed Family Tree application with React, Vite, TypeScript, and Supabase Auth/Postgres/Storage.
- Isolated `develop` and `production` Supabase environments, Supabase CLI migrations, and synthetic seed data.
- GitHub Actions CI/CD pipelines (`ci.yml`, `deploy-develop.yml`, `deploy-production.yml`) deploying to GitHub Pages (`/dev/` and `/`).
- App version display in the Account Menu footer.
