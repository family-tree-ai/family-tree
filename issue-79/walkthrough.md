# Issue #79 Walkthrough — Botanical Workspace (Proposal E) UI Facelift

**Approved Design Direction:** Proposal E — *Botanical Workspace* (Google Workspace Material 3 floating pane layout paired with the Modern Botanical color palette, Desktop + Mobile, Light + Dark, LTR + RTL).

## Summary of Changes

1. **Botanical Workspace Design Tokens & Explicit Theme Support (`src/styles.css`, `src/material.css`, `src/lib/theme.ts`, `src/lib/theme.test.ts`):**
   - Replaced the previous warm-cream color block with Proposal E's **Botanical Workspace** palette across Light and Dark modes (WCAG AA+ text contrast):
     - **Light:** `#EEF2E8` sage-linen backdrop, `#FAF8F3` airy warm linen canvas pane, `#FFFFFF` cards/inspector/modals, `#E4EBDD` pill search & soft surfaces, `#2D5A27` deep botanical primary (`#DCEBD3` tonal pills), `#B88412` honey gold chain & Today banner, `#3B76B0` / `#DFECF9` male & `#C45C82` / `#FCE6EE` female accents.
     - **Dark:** `#0D110C` obsidian-forest backdrop, `#131812` forest-night canvas pane, `#1B2119` pine-slate cards/inspector/modals, `#232B21` pill search & soft surfaces, `#9AD489` luminous mint-sage primary (`#243B21` tonal pills), `#EFC567` honey gold chain, `#85BAE8` / `#1A2D3F` male & `#E899B5` / `#3D1E2A` female accents.
   - Added `Plus Jakarta Sans` alongside `Roboto` and `Noto Sans Hebrew` in `index.html`, updated `public/manifest.webmanifest` theme colors, and introduced `src/lib/theme.ts` (`Auto` / `Light` / `Dark`) accessible in the Account Menu across all 10 languages.
2. **Workspace Layout, Top Bar, Pill Search, Nav Rail & Filter Chips (`src/App.tsx`, `src/components/MobileChrome.tsx`, `src/material.css`):**
   - Top bar and slim desktop navigation rail sit seamlessly on the botanical backdrop (`#EEF2E8` / `#0D110C`) framing floating `20px`-rounded main and side panes.
   - Borderless pill search bar with focus-within botanical highlight, pill-shaped filter chips, and `TodayStrip` positioned cleanly inside the main floating pane.
3. **Family Tree Cards & Person Detail Panel / Sheet (`src/components/PersonSheet.tsx`, `src/material.css`):**
   - Redesigned person cards (`14px` radius, botanical male/female start accent stripes, soft pastel-tinted circular avatars, honey-gold relationship chain rings, botanical green focus/selection rings, and clean dot-free canvas).
   - Removed duplicate `Edit` and `Center in tree` actions in `PersonSheet.tsx` (zero FABs, zero duplicate actions).
4. **Secondary Views & Dark Mode Parity (`src/styles.css`, `src/material.css`, `src/styles/ai-upload.css`, `src/components/LandingPage.tsx`):**
   - Replaced remaining hardcoded light-only colors in `MapView` popups/tiles, `ConnectionsView`, `MemorialPage`, `AdminPage` severity pills, `SettingsModal`, `OnboardingWizard`, `AuthGate`, `LandingPage`, and `AiFileUploadView` with theme-aware tokens.
5. **Living Documentation & Approved Mockup (`docs/pages-and-ui.md`, `docs/mockups/design-facelift-mockups.html`):**
   - Checked in the approved interactive Proposal E mockup under `docs/mockups/design-facelift-mockups.html` and documented all refreshed Botanical Workspace tokens and theme switching in `docs/pages-and-ui.md`.

## Verification Results

- `npm run check-privacy` — Passed (200 files scanned, 0 issues)
- `npm run lint` — Passed (0 errors)
- `npm test` — Passed (26 test files, 95 tests including 5 new tests in `src/lib/theme.test.ts`)
- `npm run build` — Passed (TypeScript + Worker TypeScript + Vite production build + `check-dist` 30 files, 0 leaks)
- **Real Browser Audit (Headless Chrome CDP against local Vite server with fictional Rivera/Lindqvist sample tree):**
  - Desktop Light (1440×900, LTR): verified floating `20px` panes, `#EEF2E8` backdrop, `#FAF8F3` canvas, `#FFFFFF` cards & side panel, 0 FABs, 0 duplicate Edit buttons, 0 horizontal overflow, 0 console errors.
  - Desktop Dark (1440×900, LTR): verified `#0D110C` backdrop, `#131812` canvas, `#1B2119` side panel & cards, `<meta name="theme-color" content="#0d110c">`, secondary tabs (`Map`, `Connect`, `Upload & AI`, `Findings to review`) with 0 overflow and 0 console errors.
  - Desktop RTL (1440×900, Hebrew): verified `dir="rtl"` mirroring across nav rail, search bar, filter chips, card start accent stripes, and docked side panel.
  - Mobile Light & Dark (390×844, `<= 720px` breakpoint): verified compact pill search top bar, peeking bottom sheet, bottom navigation bar, 0 FABs, 0 horizontal overflow, 0 console errors.

## Real-Browser Verification Screenshots (Fictional Sample Tree)

- [Desktop Light (1440×900 · LTR)](verify-desktop-light.png)
- [Desktop Dark (1440×900 · LTR)](verify-desktop-dark.png)
- [Desktop RTL Hebrew (1440×900 · Light)](verify-desktop-rtl.png)
- [Mobile Light (390×844)](verify-mobile-light.png)
- [Mobile Dark (390×844)](verify-mobile-dark.png)
