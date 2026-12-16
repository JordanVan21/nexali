# Security Audit — Initial Assessment

**Date:** 2026-12-14
**Scope:** whole repository (42 commits, `0213bb9` → current), live Supabase project (read-only catalog queries plus non-destructive HTTP probes with the public anon key), Edge Functions, dependencies.
**Method:** manual review against OWASP Top 10 (2021), OWASP API Security Top 10 (2023), and ASVS 4.0.3 Level 2 where applicable; STRIDE threat model in [THREAT_MODEL.md](THREAT_MODEL.md).

> **Disclosure note:** the GitHub repository is **public**. This file and [RISK_REGISTER.md](RISK_REGISTER.md) describe open, exploitable findings. Do not push them until SEC-01 is remediated, or push a redacted version.

Evidence labels used below:

- **VERIFIED**: confirmed against the live system or with a reproducible check.
- **CODE**: confirmed by reading source or migrations, not exercised live.
- **UNVERIFIED**: cannot be assessed with the available access; needs owner verification.

---

## 1. Architecture summary

| Layer | Technology | Notes |
|---|---|---|
| Client | React 19 SPA, Vite 7, TanStack Query, React Router 7 (declarative/SPA mode) | Only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are bundled |
| API | Supabase PostgREST (exposed schema default `api`; the app uses `public` via profile header), RPCs | 18 tables, 1 view, 30 functions in `public` |
| Auth | Supabase Auth (email/password) | Session stored by supabase-js in `localStorage` |
| Server logic | Postgres `SECURITY DEFINER` RPCs; Edge Functions `delete-user` (service role) and `scan-receipt` (AWS Textract) | |
| Storage | `avatars` bucket (public) | |
| Third parties | AWS Textract (receipt images), GitHub (public repo) | |
| Hosting/CI | **None defined in repo** | No headers config, no CI workflows |

## 2. Historical review

- **Secrets in history: none found (VERIFIED).** A full-history scan for JWTs, `sb_secret_`, `sb_publishable_`, AWS keys, Anthropic/Stripe/GitHub tokens, Postgres URLs with credentials and PEM private keys found 0 hits. `.env` was never committed and is gitignored. The only "password" literals are test fixtures (`hunter22`, `password123`). **No rotation is required due to repository history.**
- **Historical Critical, remediated:** until `20260913000000_secure_delete_user_rpc.sql`, `delete_user_everything(p_user_id)` was `SECURITY DEFINER` and callable by any authenticated user for **any** user id, so any account's data could be wiped (see `docs/BACKEND_AUDIT_REPORT.md` §14). Now **VERIFIED** fixed live: `anon` and `authenticated` have no EXECUTE; it is callable only by the service role. Whether it was abused during the exposure window cannot be assessed (UNVERIFIED; log retention).
- **Documentation drift:** migration comments and `BACKEND_AUDIT_REPORT.md` §44 state that the split helper functions are "never granted to authenticated" and the split tables have "no direct grant to authenticated". The live database contradicts both (SEC-01, SEC-02). The cause is Supabase's default privileges, which `REVOKE ... FROM PUBLIC` does not undo.

## 3. Existing security controls (inventory)

| Control | Status |
|---|---|
| RLS enabled on all 18 `public` tables | VERIFIED |
| Owner-scoped policies (`auth.uid() = user_id`) with `WITH CHECK` on INSERT/UPDATE for transactions, budgets, categories, profiles, notification prefs; ownership cannot be reassigned | VERIFIED |
| `v_tx_search` view uses `security_invoker=on` (does not bypass RLS) | VERIFIED |
| `SECURITY DEFINER` functions pin `search_path` (all except `is_valid_tz`, which is not definer) | VERIFIED |
| Client-facing RPCs derive identity from `auth.uid()`, reject null, accept no caller-supplied user id | CODE; anon rejection VERIFIED for `list_friends` and `search_nexali_users` |
| `delete_user_everything` restricted to service role | VERIFIED |
| Edge Functions: `verify_jwt = true`, identity from JWT, CORS allowlist, generic error messages | CODE + VERIFIED (401 without auth, CORS preflight) |
| Service-role key and AWS keys only in Supabase secrets; never in frontend | VERIFIED (only `VITE_` anon vars in `.env`; no secret patterns in source) |
| Safe post-login redirect (`getSafeRedirectPath`) | CODE |
| No `dangerouslySetInnerHTML`, `eval`, or direct `innerHTML`; React escaping | CODE |
| No browser storage use by app code | CODE |
| Query cache keyed by `userId` and cleared on sign-out | CODE |
| Split submission idempotency, integer-cent math, reconciliation checks | CODE + VERIFIED (§44/§46 live tests) |
| `amount > 0` on transactions and budgets; enumerated profile preferences | VERIFIED |
| Receipt scan: magic-byte validation, 5 MB cap, per-user daily quota | CODE + VERIFIED |

## 4. Findings

Severity follows likelihood × impact for a financial-data app. Each finding's full record (root cause, remediation, standard, verification, status) is in [RISK_REGISTER.md](RISK_REGISTER.md).

### SEC-01 — Internal SECURITY DEFINER split helpers callable by anyone (High, VERIFIED)
`_compute_split_settlements(uuid)` and `_split_expense_summary(uuid)` are `SECURITY DEFINER` with **no caller check**, and `anon` plus `authenticated` hold EXECUTE through Supabase default privileges. Evidence: `has_function_privilege('anon', …)` returns true for both; `POST /rest/v1/rpc/_split_expense_summary` with only the public anon key returns **HTTP 200**.
- `_compute_split_settlements` **inserts** `split_settlements` rows every call, so anyone holding a split id (every participant does) can duplicate or corrupt that split's who-owes-whom records. This breaks integrity (OWASP API5 Broken Function Level Authorization, API1 BOLA).
- `_split_expense_summary` returns any split's participant ids and amounts to an unauthenticated caller who knows the id (excessive data exposure; ids are random v4 UUIDs, which lowers likelihood for outsiders).
- `_can_view_split*` helpers are also anon-callable. They only return booleans, which is a low-value oracle.

### SEC-02 — Default privileges grant anon/authenticated everything (Medium, VERIFIED)
Every `public` table grants `anon` and `authenticated` all of SELECT, INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER and REFERENCES. Every function grants EXECUTE to `anon` except those explicitly revoked. RLS currently blocks row access, but:
- `TRUNCATE` is not subject to RLS. It is not reachable through PostgREST today, but it's one SQL-execution path away.
- The app does not need `anon` table access at all.
- New objects silently inherit these grants, which is how SEC-01 happened.

This violates least privilege and deny-by-default (ASVS V4.1.3, V1.4).

### SEC-03 — Vulnerable client router (High per advisory, partial applicability; CODE)
`react-router-dom` 7.6.3 has 17 advisories. Most are SSR/framework-mode only (not applicable), but some apply to an SPA: open-redirect bypasses in `<Link>`/`useNavigate`, and ReDoS in `matchPath`. `getSafeRedirectPath` mitigates the app's own redirect. The fix is a same-major upgrade to ≥ 7.18.5. Per release policy, High dependency advisories block release until resolved or explicitly excepted.

### SEC-04 — Financial records can reference other users' categories (Medium, CODE)
`transactions.category_id` and `budgets.category_id` have FKs to `categories` but no ownership check. RLS `WITH CHECK` only verifies `user_id`. A user can attach their records to another user's personal category, probe which category ids exist (sequential integers), and create cross-account references that change behavior when the owner deletes the category (`ON DELETE SET NULL`). The type (income/expense) also comes from a category the user cannot see. Integrity and IDOR (OWASP A01).

### SEC-05 — Public avatar bucket without size or type limits (Medium, VERIFIED)
`avatars` is public with `file_size_limit = null` and `allowed_mime_types = null`. A user can upload arbitrary content, including HTML or SVG, to a public URL under their own prefix (content hosting and phishing on the storage domain) and consume unbounded storage (API4 Unrestricted Resource Consumption).

### SEC-06 — Unbounded user-controlled text and free-form avatar URL (Medium, VERIFIED)
No length limits on `profiles.full_name`, `phone`, `location`, `avatar_url`, `transactions.note`/`merchant`, or `categories.name`. `full_name` and `avatar_url` are shown to **other** users (friend search, friends list, split notifications). An arbitrary `avatar_url` lets a user embed a tracking image that leaks friends' IP addresses, and very long names enable UI spoofing or abuse (ASVS V5.1.3/V5.1.4).

### SEC-07 — Monetary columns accept sub-cent and unbounded values (**withdrawn: false positive**)
> **Correction (2026-12-14, during S3):** `transactions.amount` and `budgets.amount` are `numeric(10,2)`. Postgres stores whole cents and rejects values above 99,999,999.99 (SQLSTATE 22003). The original check read `data_type` without `numeric_precision`/`numeric_scale`. Lesson for future audits: confirm type modifiers before reporting a constraint gap. The original text is kept below for the record.

`transactions.amount` and `budgets.amount` are `numeric` without a scale or upper bound. `0.001` and astronomically large values are accepted, which breaks the "integer cents" assumptions in reporting and split code (split code already assumes ≤ 99,999,999.99). Integrity (ASVS V5.1.4).

### SEC-08 — User directory enumeration and account-existence oracle (Medium, CODE)
Any authenticated user can call `search_nexali_users` with 2-character substrings to list every user's id, name and avatar (20 per call, no rate limit). An exact-email query reveals whether an email has an account. Privacy (API3/API6; ASVS V2.2/V8.3).

### SEC-09 — No browser security headers or CSP; tokens in localStorage (Medium, CODE)
No hosting configuration exists in the repo, so no CSP, HSTS, `frame-ancestors`/X-Frame-Options, `nosniff`, Referrer-Policy or Permissions-Policy is guaranteed. supabase-js keeps the session in `localStorage`, so any future XSS (including through a compromised dependency) becomes account takeover. Defense in depth (OWASP A05; ASVS V14.4).

### SEC-10 — Hosted Auth configuration unverified; weak local defaults (Medium, UNVERIFIED)
Hosted Auth settings live in the dashboard and cannot be read from here. The local `config.toml` has `minimum_password_length = 6`, `enable_confirmations = false`, `secure_password_change = false`, and MFA disabled. The app enforces 8 characters **client-side only**. Owner must verify: server-side minimum length, leaked-password protection, email confirmation, secure password change, redirect-URL allowlist, rate limits and CAPTCHA (ASVS V2.1, V2.2).

### SEC-11 — No reauthentication for sensitive operations (Medium, CODE)
Account deletion (typed "DELETE" only) and password change do not require recent credentials. A stolen session can delete the account or change its password (ASVS V3.7.1).

### SEC-12 — No automated security checks, CI, or known branch protection; public repo (Medium, VERIFIED)
No `.github/` workflows: no SAST, SCA, secret scanning or test gate. Branch protection is unknown (UNVERIFIED). NIST SSDF PW.7/PW.8, RV.1.

### SEC-13 — Vulnerable development tooling (Medium, CODE)
`npm audit` reports 26 advisories (1 critical, 16 high), almost all build/dev-time: Vite 7.0.2 dev-server file read and Windows `fs.deny` bypasses (relevant: development happens on Windows), `cross-spawn`, `rollup`, `postcss`, `glob` and others. Fixes are available without `--force`.

### SEC-14 — No staging environment; verification runs against production (Medium, VERIFIED)
There is one Supabase project. Backend verification (§44, §46) ran inside rolled-back transactions on **production**. These runs were non-destructive, but this conflicts with "no testing against production" and risks accidental commits. Docker is installed, so `supabase start` (local) or a separate staging project is available.

### SEC-15 — Missing rate limits on social/financial RPCs (Low, CODE)
`send_friend_request` (notification spam), `search_nexali_users` and `submit_split_expense` have no per-user throttling. Only receipt scanning is limited.

### SEC-16 — Notifications fully editable by their owner (Low, VERIFIED)
The UPDATE policy allows changing every column of one's own notifications (`action_href`, `type`, `description`, linked ids). The impact is self-only (React blocks `javascript:` URLs), but only `read_at`/`dismissed_at` should be writable (least privilege, mass assignment, API3).

### SEC-17 — Users can delete their own profile row (Low, VERIFIED)
A `profiles` DELETE policy exists. Deleting the row breaks the app for that user, and account deletion already goes through the Edge Function. Unnecessary capability.

### SEC-18 — Policies apply to role `public` rather than `authenticated` (Low, VERIFIED)
All table policies target `{public}` (which includes `anon`) and rely on `auth.uid()` being null. This is correct today, but scoping `TO authenticated` is defense in depth.

### SEC-19 — No app-wide auth-state handling (Low, CODE)
The cache is cleared on explicit sign-out only. Session expiry or a sign-out in another tab leaves the prior user's cached data in memory (keys are user-scoped, so it is not shown to another account).

### SEC-20 — `is_valid_tz` has a mutable search_path (Low, VERIFIED)
Supabase linter class `function_search_path_mutable`. The function is not `SECURITY DEFINER`, so impact is minimal.

### SEC-21 — Error objects logged to the browser console (Informational, CODE)
`console.error` prints raw auth and data errors (`authErrors.ts`, `user.ts`, `useTransactions.ts`, `budgets.ts`). There are no tokens, but the output may include emails or internal messages.

### SEC-22 — Receipt images processed by AWS (Informational)
Receipt images (which can contain partial card numbers and locations) are sent to AWS Textract and not stored. This should be disclosed in a privacy notice. AWS credentials are scoped to `textract:AnalyzeExpense`.

### SEC-23 — Public repo exposes internal details (Informational, VERIFIED)
`docs/BACKEND_AUDIT_REPORT.md` contains real test-account UUIDs and display names and detailed internal architecture. There are no secrets.

### SEC-24 — Global categories readable without login (Informational, VERIFIED)
24 global category rows are readable by `anon`. They are non-sensitive; closed by SEC-02 if anon table access is removed.

## 5. Not assessable with current access

- Hosted Auth settings (SEC-10)
- GitHub branch protection and repo settings
- Hosting/TLS/DNS (no deployment defined)
- Supabase backups and PITR plan
- Dashboard account MFA
- Auth and API logs for historical abuse

## 6. Positive notes

Core row ownership is enforced at the database layer and holds up against direct API access. The highest-risk historical issue (SEC history, `delete_user_everything`) was found and fixed. There are no secrets in a public history, and the frontend avoids the common XSS sinks. The open issues are mostly least-privilege gaps around the edges, not a broken core model.

## 7. Follow-up review (2026-12-15)

**Scope:** full re-review after S1–S5: injection (SQL, PostgREST filters, HTML, CSV), authorization of every client-callable function, RLS on every table, storage policies, exposure of user personal data, input limits, Edge Functions, auth flows, dependencies, and full git history for secrets. Live checks were read-only against production, or ran on the local Supabase.

### SEC-25 — PostgREST filter injection in transaction search (Medium, VERIFIED)
`transactions.ts` built `.or("merchant.ilike.%<text>%,note.ilike.%<text>%")` escaping only commas. On the local stack, a crafted search (`x",merchant.neq.zzz,note.eq."`) changed the filter and returned every one of the caller's rows, `x,y(z)` returned a parse error, and `%`/`_` acted as wildcards. Other users' rows were never returned (explicit `user_id` filter plus RLS). Fixed by quoting and LIKE-escaping user text (`src/lib/postgrestFilter.ts`); the same local check now returns only literal matches (8/8). `categories.ts` now validates the session user id as a UUID before using it in a filter.

### SEC-26 — Unbounded Split Expenses text and payload size (Medium, CODE)
`split_receipts.merchant` and `split_receipt_items.description` had no length limit, and `submit_split_expense` accepted any number of participants, receipts and items. That text is shown to the other participants. Fixed in `20261215000100`: length CHECKs, and payload limits in the throttled wrapper (≤ 256 KB, ≤ 20 participants, ≤ 20 receipts, ≤ 200 items and ≤ 20 adjustments per receipt). The frontend shortens scanned text to the same limits.

### SEC-27 — CSV export formula injection (Low, CODE)
Merchant, note and category cells beginning with `=`, `+`, `-`, `@`, tab or CR were exported as-is and run as formulas by spreadsheet apps (receipt scanning can fill the merchant from an image). Fixed by prefixing such cells with `'`.

### SEC-28 — `reports_summary` month count unbounded (Low, CODE)
Any positive `p_months_count` was accepted; the app uses 1–12. Capped at 60.

### SEC-29 — Moderate advisories in development tooling (Low, VERIFIED)
`@vitest/mocker` and `semver` (dev/build only, nothing in `dist/`). Fixed: Vitest 4.1.12 and `npm audit fix`; `npm audit` reports 0 vulnerabilities.

### Reviewed and found sound
- **SQL injection:** no client-reachable dynamic SQL; the only `EXECUTE format()` uses `%I` on catalog identifiers inside a migration.
- **Function authorization:** all 20 client-callable functions take identity from `auth.uid()`; none accepts an acting-user id. ID-taking functions check recipient or participant ownership.
- **RLS:** every table owner-scoped or split-participant-scoped; `profiles` (phone, location, bio) readable by its owner only. Other users' name, avatar and email are reachable only through definer RPCs (email: accepted friends, or an exact-email search).
- **Mass assignment:** no privileged columns on user-updatable tables; profile fields length- and enum-checked.
- **Storage:** avatar listing, upload, update and delete limited to the caller's own folder.
- **Frontend:** no HTML sinks; notification links set server-side only and rendered via `<Link>`; sign-in redirect restricted to same-site paths.
- **Edge Functions:** JWT required, CORS allowlist, generic errors, size and magic-byte checks and a server-side quota on scanning, password re-entry on deletion.
- **Secrets:** no keys, tokens or `.env` files in any commit on any branch.
