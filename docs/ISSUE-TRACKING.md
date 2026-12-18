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
   - **Option B — Open a new GitHub Issue:** Propose a concise title, Issue Type (`Task`, `Feature`, or `Bug`), Priority (`Urgent`/`High`/`Medium`/`Low`), Relationships (`Blocked by` / parent Epic, if any), labels, milestone, and brief acceptance criteria, and offer to create it right away.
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

### B. Priority (Required — Native Issue Field + `priority:*` Label)
Every new GitHub Issue MUST have a **Priority** set immediately upon creation (never leave it unset). Keep both the **native GitHub Issue Field `Priority`** (`field_id: 51017700`) and the **mutually exclusive `priority:*` label** synchronized:

| Native `Priority` Field | Repository Label | When to Use |
|---|---|---|
| **`Urgent`** | `priority:critical` | Foundational blocker, production outage, security flaw, or root dependency blocking multiple downstream tickets |
| **`High`** | `priority:high` | Core milestone deliverable, near-term blocker, or essential Beta/launch requirement |
| **`Medium`** | `priority:medium` | Standard planned milestone work, enhancements, or operator tooling without urgent blocking impact |
| **`Low`** | `priority:low` | Later-phase work (e.g., Phase 3), nice-to-have improvements, or explicitly `[Deferred]` tickets |

> When changing an issue's priority, always remove the previous `priority:*` label before applying the new one, and update the native `Priority` field (and any Project-level `Priority` field if present) to match.

### C. Native GitHub Relationships — Blockers & Sub-issues (Required)
Writing `#number` in the issue body alone is **not sufficient** — every new issue (and any scope/dependency update) MUST also populate GitHub's native **Relationships** so blockers and Epic progress are immediately visible in GitHub's UI:

- **Blocked by / Blocking:** If the new issue depends on another open issue (or blocks another issue), link it via the native Issue Dependencies API (`POST /repos/family-tree-ai/family-tree/issues/<BLOCKED_NUMBER>/dependencies/blocked_by` with the blocker's integer database `id`).
- **Parent / Sub-issues:** If the new issue belongs to an Epic (such as `#9` or `#32`), link it as a native sub-issue of that Epic (`POST /repos/family-tree-ai/family-tree/issues/<EPIC_NUMBER>/sub_issues` with the child issue's integer database `id`).

### D. Labels & Milestone
- Apply relevant topic labels (e.g., `infra`, `ci-cd`, `database`, `cloudflare`, `release`, `documentation`, `bug`, `enhancement`), plus one `status:*` label and one `priority:*` label.
- Assign the active **Milestone** when the task belongs to a tracked release or initiative (e.g., `Cloud Deployment & CI/CD`, `Global Product — My Family Tree`).

### E. Required Issue Sections
Every issue body should clearly state:
- **Context** — why the change is needed
- **Scope & Tasks** — actionable Markdown checklist (`- [ ] ...`)
- **Dependencies** — blocking or related issues (`#number`), if any (must also be linked in GitHub's native **Relationships** — see Section 2C)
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

## 5. Managing the Entire Session & Artifacts in the Ticket

The GitHub Issue is the **single source of truth for the entire working session** — not just an opening and closing checkbox. AI coding agents MUST run and record the full session lifecycle inside the ticket so humans and future agents can pick up complete context directly from GitHub.

### A. Full-Session Lifecycle in the Ticket

1. **Session Kickoff:** Immediately upon starting work, set status to `In Progress` and post a kickoff comment stating the branch/worktree name, the planned approach, and any initial assumptions or open questions.
2. **Decisions & Scope Updates:** Whenever a technical decision, trade-off, user clarification, or scope change occurs during the session, record it as a comment on the ticket and update the issue body's **Scope & Tasks** checklist to match.
3. **Progress Checkpoints & Blockers:** Check off completed checklist items in the issue body as work progresses. Post concise checkpoint comments after major milestones, when switching focus, or immediately if blocked (setting status to `Blocked` and explaining what is needed to unblock).
4. **Verification & Review Handoff:** Before opening/updating a PR and moving to `In Review`, post a verification summary (build/test results, browser checks, known caveats) and link the PR (`Closes #<number>`). Ensure all completed checklist items and artifacts reflect the final state before closing (`Done`).

### B. Independent Artifact Files (`issue-artifacts` Orphan Branch)

Whenever a session produces standalone artifacts — such as implementation plans, technical specs, design docs, walkthroughs, audit reports, verification logs, or diagrams — the agent MUST upload each artifact as an **independent file** linked from the ticket rather than leaving it only in local scratch space or burying long documents inside chat.

- **Dedicated orphan branch:** Store ticket artifacts on the `issue-artifacts` orphan branch (kept completely separate from `main` and `develop` so application git history stays clean).
- **File path convention:** `issue-<NUMBER>/<artifact-filename>` (e.g., `issue-42/implementation-plan.md`, `issue-42/walkthrough.md`, `issue-42/test-report.md`).
- **Linking in the ticket:** Maintain an **Artifacts** section in the issue body (or a dedicated Artifacts index comment) with direct GitHub links to every uploaded file:
  `https://github.com/family-tree-ai/family-tree/blob/issue-artifacts/issue-<NUMBER>/<filename>`
  along with a one-line description of each file.
- **Keep artifacts updated (Mandatory):** Whenever an artifact changes during the session (for example, a plan is revised after feedback, a walkthrough is updated after fixes, or new test results arrive), the agent MUST **update the corresponding file in `issue-artifacts` in place** (commit and push to `issue-artifacts`) and update the ticket's Artifacts list if filenames or descriptions changed. Never leave stale artifacts linked to a ticket.
- **Public-repo privacy rules apply:** `issue-artifacts` is a **public branch**. Every uploaded file and ticket comment MUST comply with Section 3 (English-only, zero real family names, zero secrets, zero commercial genealogy site names). Never upload `*.local.*` or private family files.

---

## 6. Linking Changes to Issues (Branches, Commits, PRs)

| Stage | Convention |
|---|---|
| **Branch name** | `<prefix>/<issue-number>-<short-slug>` — e.g. `feat/6-bot-content`, `fix/12-oauth-redirect`, `chore/2-restore-gitignore` |
| **Commits** | Conventional Commits referencing the issue — e.g. `chore(repo): restore .gitignore and .env.example (#2)` |
| **Pull Request** | Target `develop` (or `production` for releases/hotfixes). Include `Closes #<number>` if the PR finishes the issue, or `Refs #<number>` for partial work. |
| **Progress updates** | Check off completed task items in the issue body and leave a short comment when scope changes, blockers appear, or partial milestones ship. |
| **Closing** | Close an issue only after acceptance criteria are verified and the PR is merged (prefer automatic closure via `Closes #<number>`). |

---

## 7. Quick `gh` & `git` CLI Reference for Agents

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

### Set Priority (native `Priority` Issue Field + `priority:*` label)
Native org Issue Field `Priority` has `field_id: 51017700` and accepts `"Urgent"`, `"High"`, `"Medium"`, or `"Low"`:
```bash
# 1. Set the native Priority issue field
echo '{"issue_field_values":[{"field_id":51017700,"value":"High"}]}' \
  | gh api -X PATCH repos/family-tree-ai/family-tree/issues/<NUMBER> --input -

# 2. Apply the matching priority:* label (remove any previous priority:* label when changing)
gh issue edit <NUMBER> --add-label "priority:high"
```

### Link native GitHub Relationships (`Blocked by` & Epic `Sub-issues`)
The GitHub REST API for dependencies and sub-issues takes the target issue's integer database `id` (not the issue `#number`):
```bash
# 1. Look up the integer database ID of the blocking issue (or child issue)
BLOCKER_ID=$(gh api repos/family-tree-ai/family-tree/issues/<BLOCKER_NUMBER> --jq '.id')

# 2. Link "<NUMBER> is blocked by <BLOCKER_NUMBER>"
echo "{\"issue_id\":$BLOCKER_ID}" \
  | gh api -X POST repos/family-tree-ai/family-tree/issues/<NUMBER>/dependencies/blocked_by --input -

# 3. Link a child issue as a native Sub-issue of a parent Epic (e.g., #9 or #32)
CHILD_ID=$(gh api repos/family-tree-ai/family-tree/issues/<CHILD_NUMBER> --jq '.id')
echo "{\"sub_issue_id\":$CHILD_ID}" \
  | gh api -X POST repos/family-tree-ai/family-tree/issues/<EPIC_NUMBER>/sub_issues --input -
```

### Verify issue types, priorities, and dependency counts across open issues
```bash
gh api repos/family-tree-ai/family-tree/issues --jq '.[] | {number, title, type: .type.name, priority: (.issue_field_values[]? | select(.issue_field_name=="Priority") | .single_select_option.name), blocked_by: .issue_dependencies_summary.total_blocked_by, blocking: .issue_dependencies_summary.total_blocking}'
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

### Upload or update an independent artifact in `issue-artifacts`
Use a temporary git worktree so your active code branch is untouched:

```bash
# 1. Fetch issue-artifacts if it already exists on origin
git fetch origin issue-artifacts 2>/dev/null || true

# 2. Create a temporary worktree for issue-artifacts (or initialize the orphan branch on first use)
if git rev-parse --verify origin/issue-artifacts >/dev/null 2>&1; then
  git worktree add /tmp/wt-artifacts -B issue-artifacts origin/issue-artifacts
else
  git worktree add --orphan -b issue-artifacts /tmp/wt-artifacts
fi

# 3. Copy or overwrite the artifact file(s) under issue-<NUMBER>/
mkdir -p /tmp/wt-artifacts/issue-<NUMBER>
cp path/to/implementation-plan.md /tmp/wt-artifacts/issue-<NUMBER>/implementation-plan.md

# 4. Commit and push the updated artifact(s), then clean up the temporary worktree
git -C /tmp/wt-artifacts add issue-<NUMBER>/
git -C /tmp/wt-artifacts commit -m "artifacts(#<NUMBER>): add/update implementation-plan.md"
git -C /tmp/wt-artifacts push -u origin issue-artifacts
git worktree remove /tmp/wt-artifacts
```

Then link (or update the link in) the issue body or an Artifacts comment:
`https://github.com/family-tree-ai/family-tree/blob/issue-artifacts/issue-<NUMBER>/implementation-plan.md`
