# Product & Governance Decisions

This document records the resolved product, legal, and operational governance decisions tracked in [Issue #31](https://github.com/family-tree-ai/family-tree/issues/31) ahead of closed beta and public launch.

---

## 1. Legal Entity Holding the Product

- **Closed Beta (Current):** Operated as a non-commercial open-source project by the repository maintainers (`family-tree-ai`). Terms of Service (`public/terms.html`) and GDPR Privacy Policy (`public/privacy.html`) explicitly disclose closed-beta maintainer operation.
- **Before Commercial / Public Launch (Phase 3 Gate):** Form or designate a formal legal entity to act as Data Controller, update `public/privacy.html` and `public/terms.html` with the registered entity name and postal address, and execute Data Processing Agreements (DPAs) with Supabase and Cloudflare.

## 2. Support Email & Operational Ownership

- **Closed Beta (Current):** Operational ownership sits with the repository maintainers. Privacy, takedown, and support requests are handled via the repository's designated maintainer contact / GitHub security advisories, and executed through the System Admin Console (`#39`) or self-service controls (`#31`).
- **Before Public Launch (Phase 3 Gate):** Provision a dedicated `support@` and `privacy@` mailbox on the production custom domain with SLA triage ownership assigned.

## 3. Public Trees Discovery Policy

- **Default Policy:** Public trees are **direct-link-only by default** (`noindex` for search engines) unless the tree owner explicitly opts into public discovery (future Phase 3 memorial/public-indexing feature, `#6` / `#30`).
- **Living-People Hard Rule:** Regardless of visibility or discovery settings, living individuals' birth dates, places, photos, notes, and documents are **always** stripped server-side in PostgreSQL (`tree_snapshot`) for guests and non-members.

## 4. GitHub Repository Visibility (Public vs. Private)

- **Current Decision:** Keep `family-tree-ai/family-tree` **public** during Phases 1–2.
  - **Rationale:** Unlimited GitHub Actions CI/CD minutes, free GitHub Pages hosting, free branch protection and Environments, and transparent open-source security review.
  - **Mandatory Guardrails:** Automated privacy & secret scanning (`npm run check-privacy` and `scripts/check-dist.mjs`) runs on every PR and build; zero real family names, zero secrets, and zero private `*.local.*` files are ever committed.
- **Re-evaluation Checkpoint:** Revisit before commercial/public launch whether to remain open-source/public or transition to a private repository (which requires a paid GitHub plan and Cloudflare Workers hosting via `#5`).

## 5. Minimum Age Requirement

- **Policy:** Minimum account age is **16 years old** (aligned with GDPR Article 8 default digital consent age), stated in both `public/terms.html`, `public/privacy.html`, and the sign-in screen (`AuthGate.tsx`).
