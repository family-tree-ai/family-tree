# GitHub Issue Tracking Guidelines

Every meaningful change in this repository — code, database migrations, infrastructure, CI/CD workflows, or documentation — must be tracked via a **GitHub Issue** in `family-tree-ai/family-tree`.

These instructions apply to both human contributors and AI coding agents.

---

## 1. Core Rule: No Untracked Changes

Before making edits (or immediately when untracked work is requested), verify that the work is linked to a GitHub Issue.

### What an AI Agent MUST Do When No Issue Is Mentioned

If a user asks to implement, fix, configure, or change something **without referencing a GitHub Issue**:

1. **Check open issues** (`gh issue list --state open --limit 30`) to see if a matching or related issue already exists.
2. **Offer the user a clear choice before proceeding** (or before committing/finalizing if the user asked to draft immediately):
   - **Option A — Associate with an existing issue:** Suggest the 1–3 closest open issues (with `#number`, title, and current status) and ask which one to link.
   - **Option B — Open a new GitHub Issue:** Propose a concise title, Issue Type (`Task`, `Feature`, or `Bug`), labels, milestone, and brief acceptance criteria, and offer to create it right away.
3. **Wait for the user's choice** (or proceed only if the user explicitly says to skip tracking for a throwaway/exploratory change).

> **Exceptions (no issue required):** Pure questions, read-only code exploration, planning discussions that do not modify the repo, or cases where the user explicitly opts out.

---

## 2. Creating & Categorizing Issues Properly

Every new GitHub Issue must include:

### A. Native GitHub Issue Type (Required)
Always set the repository/organization **Issue Type** (`type` field) — do not leave it unset:

| Issue Type | When to Use |
|---|---|
| **`Task`** | Specific implementation, refactoring, infrastructure, CI/CD, database migration, docs, or maintenance work |
| **`Feature`** | New user-facing or bot-facing product capability, or a high-level parent/Epic initiative |
| **`Bug`** | Unexpected behavior, defect, security gap, or regression |

### B. Labels & Milestone
- Apply relevant labels (e.g., `infra`, `ci-cd`, `database`, `cloudflare`, `release`, `documentation`, `bug`, `enhancement`).
- Assign the active **Milestone** when the task belongs to a tracked release or initiative (e.g., `Cloud Deployment & CI/CD`).

### C. Required Issue Sections
Every issue body should clearly state:
- **Context** — why the change is needed
- **Scope & Tasks** — actionable Markdown checklist (`- [ ] ...`)
- **Dependencies** — blocking or related issues (`#number`), if any
- **Acceptance Criteria** — concrete, verifiable definition of "done"

---

## 3. Privacy & Security Guardrails (Public Repo)

Because this repository and its GitHub Issues are **public**:
- **Never** include real family member names or personal details of living individuals in issue titles, descriptions, comments, commits, or PRs.
- **Never** paste secrets, database passwords, Supabase `service_role` keys, OAuth client secrets, or personal API keys.
- **Never** reference commercial genealogy websites by name (use generic terms such as "GEDCOM" or "genealogy software").

---

## 4. Status Updates & Progress Tracking (Agent Responsibility)

The AI agent MUST keep each issue's **status** up to date in real time as work moves forward — never leave an active or completed issue stale.

### Status Lifecycle

| Status | When the Agent Must Set It | Required GitHub Actions |
|---|---|---|
| **Todo / Backlog** | Issue is newly created and not yet started | Leave open; set Project Status to `Todo` (if on a Project board) or apply `status:todo` label |
| **In Progress** | Immediately when starting active work on the issue | Set Project Status to `In Progress` (or swap label to `status:in-progress`); optionally assign self / leave a short "Starting work" comment |
| **Blocked** | Work cannot proceed due to a missing secret, external decision, failing dependency, or user input | Set Project Status to `Blocked` (or swap label to `status:blocked`) and comment clearly stating the blocker and what is needed to unblock |
| **In Review** | Implementation is complete and a Pull Request is open awaiting review/approval | Set Project Status to `In Review` (or swap label to `status:in-review`), check off completed task checkboxes, and link the PR (`Closes #<number>`) |
| **Done** | Acceptance criteria are verified and the PR is merged (or direct non-code task is fully completed) | Set Project Status to `Done` (or swap label to `status:done`), check off all task checkboxes, and close the issue (automatically via `Closes #<number>` or via `gh issue close`) |

> **Where status lives:**
> - If the issue belongs to a **GitHub Project board**, always update its **Project `Status` field** (`Todo` → `In Progress` → `Blocked` / `In Review` → `Done`).
> - If no Project board is attached (or in addition to it), keep mutually exclusive `status:*` labels (`status:todo`, `status:in-progress`, `status:blocked`, `status:in-review`, `status:done`) and the issue's `open`/`closed` state synchronized — always remove the previous `status:*` label when setting a new one.

---

## 5. Linking Changes to Issues (Branches, Commits, PRs)

| Stage | Convention |
|---|---|
| **Branch name** | `<prefix>/<issue-number>-<short-slug>` — e.g. `feat/6-bot-content`, `fix/12-oauth-redirect`, `chore/2-restore-gitignore` |
| **Commits** | Conventional Commits referencing the issue — e.g. `chore(repo): restore .gitignore and .env.example (#2)` |
| **Pull Request** | Target `develop` (or `production` for releases/hotfixes). Include `Closes #<number>` if the PR finishes the issue, or `Refs #<number>` for partial work. |
| **Progress updates** | Check off completed task items in the issue body and leave a short comment when scope changes, blockers appear, or partial milestones ship. |
| **Closing** | Close an issue only after acceptance criteria are verified and the PR is merged (prefer automatic closure via `Closes #<number>`). |

---

## 6. Quick `gh` CLI Reference for Agents

### List open issues
```bash
gh issue list --state open --limit 30
```

### Create an issue
```bash
gh issue create \
  --title "Short imperative title" \
  --label "infra" \
  --milestone "Cloud Deployment & CI/CD" \
  --body-file -
```

### Set the native GitHub Issue Type (`Task` | `Feature` | `Bug`)
```bash
gh api -X PATCH repos/family-tree-ai/family-tree/issues/<NUMBER> -f type="Task"
```

### Verify issue types across open issues
```bash
gh api repos/family-tree-ai/family-tree/issues --jq '.[] | {number, title, type: .type.name}'
```

### Add a progress comment to an existing issue
```bash
gh issue comment <NUMBER> --body "Implemented X in branch feat/<NUMBER>-...; remaining: Y."
```

### Update issue status via labels (remove old status, apply new status)
```bash
gh issue edit <NUMBER> --remove-label "status:todo" --add-label "status:in-progress"
```

### Update issue status on a GitHub Project board
```bash
gh project item-edit \
  --project-id <PROJECT_ID> \
  --id <ITEM_ID> \
  --field-id <STATUS_FIELD_ID> \
  --single-select-option-id <OPTION_ID>
```

### Close an issue as Done (when not auto-closed by a merged PR)
```bash
gh issue edit <NUMBER> --remove-label "status:in-review" --add-label "status:done"
gh issue close <NUMBER> --reason completed --comment "Completed and verified."
```
