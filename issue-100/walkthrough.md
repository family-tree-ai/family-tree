# Issue #100 Walkthrough — Accept Google AI Studio Gemini `AQ.` Authorization Keys

## Summary

Google AI Studio (`https://aistudio.google.com/api-keys`) transitioned from legacy `AIza...` keys to newer Authorization keys starting with `AQ.`. This fix updates BYOK key validation, masking, Edge Function authentication, tests, and documentation to support both `AQ.` and legacy `AIza` Gemini keys.

## Changes Made

1. **Frontend validation & metadata (`src/lib/aiKeys.ts`)**
   - Updated `validateApiKeyFormat('gemini', ...)` to accept keys starting with `AQ.` or `AIza` (with error message: `Google Gemini keys start with AQ. or AIza.`).
   - Updated `maskApiKey(...)` to recognize `AQ.` and mask as `AQ.…<last4>` alongside `AIza…<last4>`.
   - Updated Google Gemini provider metadata (`consoleUrl` to `https://aistudio.google.com/api-keys`, `keyPrefix` to `AQ.`, and `placeholder` to `AQ.… / AIza…`).
2. **Supabase Postgres migration (`supabase/migrations/20270101085803_gemini_aq_api_keys.sql`)**
   - Updated `public.mask_api_key(text)` to recognize and mask the `AQ.` prefix.
   - Updated `public.validate_user_api_key(text)` (`SECURITY DEFINER`) to accept both `AQ.` and `AIza` prefixes for `gemini` while preserving explicit `REVOKE`/`GRANT` permissions and `search_path`.
3. **Supabase Edge Functions (`supabase/functions/analyze-upload/index.ts`, `supabase/functions/research-worker/index.ts`)**
   - Switched Gemini REST API requests to pass the API key via the recommended `x-goog-api-key` HTTP header rather than a URL query parameter.
4. **Tests & Documentation**
   - Expanded `src/lib/aiKeys.test.ts` to test `AQ.` and `AIza` validation, masking, invalid-prefix rejection, and updated console URL.
   - Expanded `scripts/test-rls.mjs` (section 8) to verify `upsert_user_api_key` and `validate_user_api_key` for both `AQ.` and `AIza` synthetic Gemini keys in CI.
   - Updated `docs/database-and-api.md` with the new migration entry.

## Verification

| Check | Command | Result |
|---|---|---|
| Lint | `npm run lint` | Passed (0 errors) |
| Unit tests | `npm test` | Passed (26 files, 95 tests) |
| Privacy & secret scan | `npm run check-privacy` | Passed (201 files, 0 issues) |
| Typecheck + Build + Dist privacy scan | `npm run build` | Passed (30 dist files, 0 issues) |
