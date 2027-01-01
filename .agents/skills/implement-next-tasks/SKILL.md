---
name: implement-next-tasks
description: >-
  Project-local workflow skill for family-tree-ai/family-tree that prompts the
  user for how many tasks they agree to implement in parallel, selects the next
  eligible unblocked GitHub Issues by priority, and implements them end to end
  using isolated git worktrees, full ticket lifecycle updates, docs updates,
  verification checks, and Pull Requests targeting develop. Use when the user
  asks to pick up, take, or implement the next task(s) from this project's
  backlog.
---

# Implement Next Tasks (`family-tree-ai/family-tree`)

This is an internal, repository-scoped skill stored under `.agents/skills/` so
it applies only to `family-tree-ai/family-tree`.

Follow every step below in order. All rules in `AGENTS.md`, `CLAUDE.md`,
`docs/ISSUE-TRACKING.md`, and `docs/processes-and-workflows.md` remain
mandatory throughout execution.

---

## Step 1: Ask the User for Parallel Concurrency (Mandatory First Step)

**Before querying, claiming, branching, or modifying any issue or file**, you
MUST ask the user how many tasks (`N`) they agree to implement in parallel.

- Use `ask_question` when available, offering clear choices (with `1` recommended
  as the safest default):
  - `1 task (Recommended)` — sequential, single worktree
  - `2 tasks in parallel`
  - `3 tasks in parallel`
  - `4 tasks in parallel`
  - (The user can also enter any custom positive integer via the UI's Other
    option or in plain text.)
- **Wait for the user's answer.** Do not claim issues, create worktrees, or
  launch subagents until the user confirms `N`.
- If the user answers `0` or cancels, stop immediately without making changes.

> **Environment guard (`CLAUDE.md` Iron Rule 2):** Never run `git` or `gh` if
> the user indicates you are running on the owner's browser-upload-only machine.

---

## Step 2: Discover and Rank Eligible Next Tasks

After the user confirms `N`, inspect open issues and open Pull Requests in
`family-tree-ai/family-tree`:

```bash
gh api "repos/family-tree-ai/family-tree/issues?state=open&per_page=100" --jq '[.[] | select(.pull_request == null) | {number, title, type: .type.name, priority: (.issue_field_values[]? | select(.issue_field_name=="Priority") | .single_select_option.name), labels: [.labels[].name], blocked_by: .issue_dependencies_summary.total_blocked_by, sub_issues_total: .sub_issues_summary.total, created_at}]'
```

```bash
gh pr list --state open --json number,title,headRefName,body
```

### Eligibility Filter

An open issue is eligible **only** if all of the following are true:

1. **Concrete task, not an Epic:** Exclude umbrella Epics (titles starting with
   `Epic:` or issues with `sub_issues_total > 0` — pick their eligible child
   tasks instead).
2. **Not already active, blocked, reviewed, or done:** Exclude issues labeled
   `status:in-progress`, `status:blocked`, `status:in-review`, or `status:done`,
   and exclude any issue already referenced by an open PR (e.g., `Closes #<N>`
   or matching branch `<prefix>/<N>-...`).
3. **Not deferred:** Exclude issues with `[Deferred]` in the title unless the
   user explicitly asks to work on deferred tickets.
4. **Unblocked:** Require `blocked_by == 0`. Also read the candidate's full
   issue body (`gh issue view <NUMBER> --comments`) to verify its
   **Dependencies** section does not list an open blocker that was not yet
   linked via GitHub's native Relationships API.

### Priority Ranking

Sort eligible tasks in the following order:

1. **Priority** (native `Priority` field, falling back to `priority:*` label if
   unset):
   1. `Urgent` / `priority:critical`
   2. `High` / `priority:high`
   3. `Medium` / `priority:medium`
   4. `Low` / `priority:low`
   5. Unset
2. **Explicit backlog readiness:** Issues labeled `status:todo` before unlabeled
   issues at the same priority.
3. **Issue age:** Lower issue number (older issue) first.

### Select Up to `N` Non-Conflicting Tasks

1. Take the top `min(N, eligible_count)` tasks.
2. If `eligible_count == 0`, report why each open issue was excluded (e.g.,
   Epic, `status:in-review`, `status:blocked`, unresolved `blocked_by`, or
   `[Deferred]`) and stop cleanly.
3. When `N > 1`, inspect the selected tasks' scopes before starting:
   - Ensure none of the selected tasks depend on one another.
   - Avoid running two tasks in parallel that heavily rewrite the same core
     files or mutually dependent Supabase migrations. If a conflict is obvious,
     swap the lower-priority conflicting task for the next non-conflicting
     eligible task, or reduce the batch size and explain why.
4. Briefly announce the selected task(s) to the user (`#number`, title,
   priority, and planned branch name) before beginning execution.

---

## Step 3: Execute Selected Tasks

First sync `origin/develop` so every worktree branches cleanly from the latest
integration branch:

```bash
git fetch origin develop
```

### Case A: `N = 1` (Single Task)

Implement the single selected issue directly in an isolated git worktree
branched from `origin/develop`, following **Step 4** below.

### Case B: `N > 1` (Parallel Tasks)

1. Spawn one parallel subagent per selected issue using `invoke_subagent` with:
   - `TypeName: "self"`
   - A distinct `Role` (for example, `"Issue #42 Implementer"`)
   - A `Prompt` containing:
     - The exact issue `#number`, title, and full issue context
     - Its unique branch name `<prefix>/<NUMBER>-<short-slug>` (derived from
       issue type/scope: `feat/`, `fix/`, `chore/`, `docs/`, `ci/`, `perf/`)
     - Its unique sibling worktree path
       `../wt-<NUMBER>-<short-slug>` (each worker MUST use its own isolated
       worktree branched from `origin/develop` so parallel workers never collide
       on files or git state)
     - Instructions to execute **Step 4** completely and return: issue number,
       final status (`In Review` or `Blocked`), branch name, worktree path, PR
       URL, verification results, uploaded `issue-artifacts` links (if any), and
       any blockers or open user questions.
2. Launch all `min(N, selected_count)` subagents in the same turn, then stop
   calling tools to wait for their completion messages (do not poll in a loop).
3. If any subagent pauses for user input (such as mockup approval, missing
   external secret, or scope ambiguity), surface the question clearly to the
   user and resume that subagent via `send_message` once answered.

---

## Step 4: Per-Task Implementation Checklist

Every task — whether implemented directly or by a parallel subagent — MUST
complete all of the following steps:

1. **Read full context:**
   - Read the ticket and all comments: `gh issue view <NUMBER> --comments`.
   - Read relevant living documentation starting from `docs/README.md` and
     `PARTNER-HANDOFF.md`.
2. **Kick off the ticket (`AGENTS.md` / `docs/ISSUE-TRACKING.md`):**
   - Ensure native `type`, native `Priority` (`field_id: 51017700`) + matching
     `priority:*` label, and native Relationships are properly set.
   - Update status label to `status:in-progress` (removing `status:todo` if
     present).
   - Post a kickoff comment with the branch name, worktree path, planned
     approach, and any initial assumptions.
3. **Create an isolated git worktree from `origin/develop`:**
   ```bash
   git worktree add -b <prefix>/<NUMBER>-<short-slug> ../wt-<NUMBER>-<short-slug> origin/develop
   ```
   Perform all edits, installs (if needed), builds, tests, and commits inside
   that worktree.
4. **Enforce project-specific gates:**
   - **Mockup-first UI rule (`CLAUDE.md` & `docs/processes-and-workflows.md`):**
     For any new screen or major visual redesign, create an HTML mockup under
     `docs/mockups/` and obtain explicit user approval before writing
     production UI code. If approval is pending, set `status:blocked`, post the
     mockup link/details in the ticket, and stop to ask the user.
   - **Database migrations:** Never suggest resetting cloud Supabase data or
     making manual production edits. Use versioned backward-compatible
     migrations via `npm run db:migration:new <name>` under
     `supabase/migrations/`.
   - **Public-repo privacy & English-only rules:** Never write real family
     names, living individuals' private details, secrets/keys, or commercial
     genealogy site names in any tracked file, issue, artifact, commit, or PR.
     Keep all repository content in English (except app i18n/localization).
5. **Implement & keep living documentation synchronized:**
   - Implement the issue scope and acceptance criteria cleanly.
   - Update all affected files under `docs/` (`architecture.md`, `features.md`,
     `pages-and-ui.md`, `database-and-api.md`, `deployment-and-cicd.md`,
     `processes-and-workflows.md`, `README.md`) in the same branch/PR.
   - Record significant decisions or scope updates in ticket comments and check
     off completed items in the issue body's **Scope & Tasks** checklist.
   - Upload or update any standalone session artifacts (plans, specs,
     walkthroughs, reports) on the `issue-artifacts` orphan branch under
     `issue-<NUMBER>/` and link them from the ticket.
6. **Run verification gates inside the worktree:**
   - Always run:
     ```bash
     npm run check-privacy
     npm run lint
     npm test
     npm run build
     ```
   - For UI changes: verify in a real browser at both desktop and mobile
     (`720px` breakpoint) widths, including RTL/LTR layouts when relevant.
   - For database/RLS changes: run `npm run db:lint` and `npm run test:rls`
     when a local Supabase instance is available (otherwise note clearly in the
     verification summary what could not run locally).
7. **Commit, push, open PR, and update ticket to `In Review`:**
   - Commit using Conventional Commits referencing the issue (e.g.,
     `feat(scope): concise summary (#<NUMBER>)`).
   - Push the branch (`git push -u origin <branch>`) and open a Pull Request
     targeting `develop` with a Conventional Commit PR title and
     `Closes #<NUMBER>` in the body.
   - Check off completed task checkboxes in the issue body, post a verification
     summary comment linking the PR, and swap `status:in-progress` to
     `status:in-review`.
   - If blocked at any point, swap `status:in-progress` to `status:blocked` and
     comment clearly on what is required to unblock.

---

## Step 5: Consolidated Summary

Once all selected tasks finish (or report blockers), present a concise summary
table to the user:

| Issue | Status | Branch | Pull Request | Verification | Notes / Blockers |
|---|---|---|---|---|---|
| `#<N>` Title | `In Review` / `Blocked` | `<branch>` | PR link | `check-privacy`, `lint`, `test`, `build` (+ browser/DB) | Any caveats or follow-ups |
