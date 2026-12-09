# Project Agent Instructions

This file is automatically loaded by Antigravity (and other `AGENTS.md`-compatible coding agents) for every session in this repository.

> This is a **public** repository: never write personal family names, private details of living individuals, secrets/keys, or commercial genealogy site names in any file, issue, commit, or PR.

## Mandatory Guidelines

### Repository Language (English Only)

- All repository content — documentation, code comments, scripts, mockups, commit messages, GitHub Issues, and Pull Requests — **must be written in English**.
- Non-English languages are permitted **only** for application translation/internationalization purposes (such as `src/lib/i18n.ts`, `src/lib/nativeLangs.ts`, localized app pages, or Unicode/script handling for multilingual user data).

@[Issue Tracking](docs/ISSUE-TRACKING.md)

### Skill Selection (`blueprint`)

- When asked to perform a task, use the [`owainlewis/blueprint`](https://github.com/owainlewis/blueprint) skills and select the appropriate skill according to the [Choosing a Skill guide](https://github.com/owainlewis/blueprint/blob/main/guides/choosing-a-skill.md).

### Git Worktree, Branching & Pull Requests

- Unless instructed otherwise, whenever making changes to the repository:
  1. Create a new **git worktree** and a new branch based on the `develop` branch (following the `<prefix>/<issue-number>-<short-slug>` naming convention).
  2. Make and commit your changes in that worktree/branch, push it to the remote, and open a **Pull Request** targeting `develop`.
  3. Provide the **PR link** in your response to the user.

### Keep Application Documentation Up to Date (`docs/`)

- The Markdown files under `docs/` (indexed in `docs/README.md`) are **living documentation** describing the entire application.
- Whenever you add, modify, or remove functionality, architecture, UI views, database schema, deployment pipelines, or contributor processes, you **must** update the corresponding file(s) in `docs/` in the **same branch/PR**:
  - `docs/architecture.md` — tech stack, build plugins, backend modes, directory layout, or privacy/security boundaries
  - `docs/features.md` — user or admin features, domain concepts, scoring/event logic, i18n, export, or product roadmap
  - `docs/pages-and-ui.md` — screens, tabs, modals, URL hash parameters, design system, or responsive rules
  - `docs/database-and-api.md` — `supabase/schema.sql`, migrations, tables, RLS policies, RPCs, triggers, Storage, or `cloudStore.ts`/`store.ts`
  - `docs/deployment-and-cicd.md` — `.github/workflows/`, Cloudflare Workers, env vars, build scripts, or release pipelines
  - `docs/processes-and-workflows.md` — dev setup, npm scripts, branching/PR workflow, mockup process, upload workflow, or documentation rules
  - `docs/README.md` — update the index whenever doc files are added or removed

## Additional Project Context

- Read `docs/README.md` for the full application documentation index.
- Read `CLAUDE.md` for repository iron rules, privacy constraints, and contributor workflow.
- Read `PARTNER-HANDOFF.md` for product context, architecture, data model, and global roadmap.
