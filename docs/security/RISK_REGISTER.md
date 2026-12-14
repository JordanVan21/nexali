# Risk Register

Living document. Update the status whenever a finding is remediated, and record the verification evidence. Details for each finding are in [SECURITY_AUDIT.md](SECURITY_AUDIT.md).

**Status values:** Open · In progress · Remediated (unverified) · Verified · Accepted (with documented approval)

**Release rule:** any **Open** Critical or High finding blocks a production release unless an approved exception is recorded in §Exceptions.

| ID | Title | Sev | Likelihood | Root cause | Remediation | Standard | Verification required | Phase | Status |
|---|---|---|---|---|---|---|---|---|---|
| HIST-01 | `delete_user_everything` callable for any user id | Critical | — | `SECURITY DEFINER` + caller-supplied id + default grants | Service-role-only, guard (2026-09-13) | API1/API5 | `has_function_privilege` false for anon/auth | — | **Verified** 2026-12-14 |
| SEC-01 | Internal split helpers callable by anon/auth | High | Medium (needs split id) | Default EXECUTE grants; no caller check | `REVOKE EXECUTE … FROM PUBLIC, anon, authenticated` on `_compute_split_settlements`, `_split_expense_summary`, `_can_view_split*` (policies still work: policy functions run as the querying role, so keep EXECUTE for `authenticated` on `_can_view_*` only); add catalog privilege test | API5, API1, ASVS V4.1.3 | Privilege-matrix check; anon/auth RPC call returns 404/permission error | S1 | **Verified** 2026-12-14: deployed `20261214000200`; prod privilege matrix 0 violations (was 273); anon probes of `_split_expense_summary`, `_compute_split_settlements`, `dashboard_summary`, tables return 42501; local abuse suite 33/33 |
| SEC-02 | Over-broad default privileges | Medium | Low | Supabase default privileges; `REVOKE FROM PUBLIC` only | Revoke all table privileges from `anon`; revoke TRUNCATE/TRIGGER/REFERENCES from `authenticated`; revoke function EXECUTE from `anon` (except intended); `ALTER DEFAULT PRIVILEGES` so new objects start closed; migration template | ASVS V1.4, V4.1.3 | Privilege-matrix check | S1 | **Verified** 2026-12-14: deployed `20261214000200`; prod privilege matrix 0 violations (was 273); anon probes of `_split_expense_summary`, `_compute_split_settlements`, `dashboard_summary`, tables return 42501; local abuse suite 33/33 |
| SEC-03 | react-router-dom 7.6.3 advisories | High (partial applicability) | Low–Medium | Outdated dependency | Upgrade to ≥ 7.18.5 (same major); run full tests | A06 | `npm audit` clean for runtime deps | S2 | **Verified** 2026-12-14: react-router-dom 7.18.7; `npm audit` shows no react-router advisories; full test suite passes |
| SEC-04 | Cross-user `category_id` references | Medium | Medium | FK without ownership check | Policy/trigger: category must be global or owned by `auth.uid()` on transactions and budgets INSERT/UPDATE; backfill check | A01, API1 | Negative test: insert with another user's category fails | S3 | Open |
| SEC-05 | Avatar bucket: no size/type limit | Medium | Medium | Bucket defaults | `file_size_limit` 2 MB; `allowed_mime_types` jpeg/png/webp; path `uid/…` | API4, ASVS V12.1 | Upload of SVG/HTML/oversize rejected | S3 | Open |
| SEC-06 | Unbounded text; arbitrary `avatar_url` | Medium | Medium | No constraints | Length CHECKs; `avatar_url` must be null or own storage path | ASVS V5.1 | Constraint tests | S3 | Open |
| SEC-07 | Money accepts sub-cent/unbounded values | Medium | Medium | `numeric` without scale | `CHECK (amount = round(amount, 2) AND amount <= 99999999.99)` after data check | ASVS V5.1.4 | Constraint tests; existing data validated first | S3 | Open |
| SEC-08 | User enumeration via search | Medium | High | Broad search design | ≥ 3 chars, per-user rate limit, optional discoverability setting; keep exact-email only | API3, API6 | Tests on query rules + limit | S4 | Open |
| SEC-09 | No CSP/security headers | Medium | Low (no XSS known) | No hosting config | Hosting headers file with CSP (self + Supabase origins), HSTS, frame-ancestors none, nosniff, Referrer-Policy, Permissions-Policy | A05, ASVS V14.4 | Header scan on deployed URL | S5 | Open (blocked on host choice) |
| SEC-10 | Hosted Auth settings unverified | Medium | Unknown | Dashboard-only config | Owner verifies and records: min length ≥ 8 (ideally 12), leaked-password protection, confirmations on, secure password change on, redirect allowlist, CAPTCHA | ASVS V2.1, V2.2 | Screenshot or notes in this register | S4 | Open (owner action) |
| SEC-11 | No reauthentication for sensitive ops | Medium | Low | Not implemented | Require password re-entry (or reauth nonce) before delete-account and password change; enforce server-side in `delete-user` | ASVS V3.7.1 | Tests: stale session rejected | S4 | Open |
| SEC-12 | No CI security automation | Medium | — | No pipeline | GitHub Actions: typecheck, lint, tests, build, `npm audit --omit=dev --audit-level=high`, gitleaks, CodeQL; Dependabot; branch protection; enable GitHub secret scanning and push protection | SSDF PW.7, RV.1 | Pipeline green; protection rules visible | S6 | Open |
| SEC-13 | Dev tooling advisories (Vite dev server etc.) | Medium | Low | Outdated dev deps | `npm audit fix` (no `--force`); Vite ≥ 7.3.7 | A06 | `npm audit` clean or documented | S2 | **Verified** 2026-12-14: vite 7.3.8 + `npm audit fix`; 26 advisories (1 critical, 16 high) → 3 moderate, build-time only (glob/minimatch via eslint, sucrase via tailwindcss; none in `dist/`). Residual: clears with a Tailwind/ESLint major upgrade. Lockfile reviewed: registry-only, integrity present, no new install scripts |
| SEC-14 | No staging; tests run against prod | Medium | — | Single project | Use `supabase start` locally for SQL/RLS tests; optional staging project | SSDF PO.5 | Test scripts target local DB | S1 | In progress: local test harness in `supabase/tests/security/`; all S1 verification ran locally |
| SEC-15 | No rate limits on social/split RPCs | Low | Medium | Not implemented | Generic per-user counter (reuse quota pattern) | API4 | Limit tests | S4 | Open |
| SEC-16 | Notifications fully editable | Low | Low | Broad UPDATE policy | Column-level UPDATE grant (`read_at`, `dismissed_at`) or RPC | API3 | Negative test | S3 | **Verified** 2026-12-14 in S1 (column-level UPDATE on read_at, dismissed_at) |
| SEC-17 | Profile row deletable by user | Low | Low | Unneeded policy | Drop DELETE policy | Least privilege | Negative test | S3 | Mitigated in S1, deployed (no DELETE grant; policy removal still S3) |
| SEC-18 | Policies target `public` role | Low | Low | Defaults | Recreate policies `TO authenticated` | Defense in depth | Policy catalog check | S3 | Open |
| SEC-19 | No app-wide auth-state cache handling | Low | Low | Not implemented | Global `onAuthStateChange`: clear cache on SIGNED_OUT/user change | ASVS V3.3 | Unit test | S5 | Open |
| SEC-20 | `is_valid_tz` mutable search_path | Low | Low | Missing `SET search_path` | Add `SET search_path = ''` | Supabase lint | `supabase db lint` | S3 | Open |
| SEC-21 | Raw errors in console | Info | — | Debug logging | Log sanitized messages only; strip in production | ASVS V7.1 | Review | S5 | Open |
| SEC-22 | Receipt images to AWS | Info | — | Design | Privacy notice | Privacy by Design | Doc exists | S7 | Open |
| SEC-23 | Public repo internal details | Info | — | Public repo | Redact real test UUIDs/names; consider making the repo private | — | Review | S7 | Open |
| SEC-24 | Global categories readable by anon | Info | — | Policy + grants | Closed by SEC-02 | — | — | S1 | **Verified** 2026-12-14 (anon table access denied in prod) |

## Exceptions

None recorded. Format: ID · reason · compensating controls · approver · expiry date.
