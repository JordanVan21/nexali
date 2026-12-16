# Security Requirements

Baseline: OWASP ASVS 4.0.3 Level 2 where applicable to a Supabase-backed SPA. IDs are referenced from tasks and reviews. "Status" reflects the 2026-12-14 audit.

| ID | Requirement | ASVS / ref | Status |
|---|---|---|---|
| **Access control** | | | |
| AC-1 | Every table holding user data has RLS enabled with owner-scoped policies for each permitted operation | V4.1.1, V4.2.1 | Met |
| AC-2 | Ownership cannot be set or changed to another user on insert or update | V4.2.1 | Met |
| AC-3 | Foreign references in user-owned rows (e.g. `category_id`) must be owned by the user or global | V4.2.1 | **Not met (SEC-04)** |
| AC-4 | Deny by default: `anon` and `authenticated` get only explicitly needed table privileges and function EXECUTE | V4.1.3, V1.4.4 | **Not met (SEC-01/02)** |
| AC-5 | `SECURITY DEFINER` functions pin `search_path`, use `auth.uid()`, reject null, accept no acting-user id | V4.1.3 | Met for client RPCs; **internal helpers not (SEC-01)** |
| AC-6 | Views do not bypass RLS (`security_invoker`) | V4.1.1 | Met |
| AC-7 | Users can only modify the fields they are meant to (no mass assignment) | V4.2.1 | **Partially (SEC-16)** |
| **Authentication and session** | | | |
| AU-1 | Server-enforced password minimum ≥ 8 (target 12) and breached-password check | V2.1.1, V2.1.7 | **Unverified (SEC-10)** |
| AU-2 | Email ownership verified before full access | V2.5 | Unverified |
| AU-3 | Brute-force and credential-stuffing throttling | V2.2.1 | Supabase default; unverified |
| AU-4 | Reauthentication for account deletion and password change | V3.7.1 | Implemented for deletion (password re-entry, server-side); password change via emailed link + *Secure password change* (SEC-10). Verified locally; **function not yet deployed** |
| AU-5 | Generic auth error messages (no enumeration) | V2.2 | Met in UI; search oracle bounded by rate limit and 3-char minimum (SEC-08, verified 2026-12-15) |
| AU-6 | Sign-out revokes the session and clears cached data | V3.3.1 | Met: explicit sign-out, plus app-wide handling of expiry, other-tab sign-out and user change (SEC-19) |
| AU-7 | MFA available for users (recommended) | V2.8 | Not offered |
| **Input and data** | | | |
| DV-1 | All user-controlled text has length limits at the database | V5.1.3 | **Not met (SEC-06)** |
| DV-2 | Money stored with exactly 2 decimals and bounded | V5.1.4 | Met (`numeric(10,2)`; SEC-07 withdrawn) |
| DV-3 | File uploads restricted by type and size server-side | V12.1.1, V12.2.1 | Met for scans; **not for avatars (SEC-05)** |
| DV-4 | No raw HTML rendering of user data | V5.3.3 | Met |
| DV-5 | Redirect targets validated | V5.1.5 | Met (`getSafeRedirectPath`) |
| **API and resources** | | | |
| AP-1 | Per-user rate limits on costly or spammable operations | API4 | Implemented: scans, search, friend requests, split submission, reauth attempts (SEC-15, verified 2026-12-15) |
| AP-2 | Responses return only the fields the caller needs | API3 | Mostly met; **SEC-01, SEC-08** |
| AP-3 | Errors to clients are generic; details server-side | V7.4.1 | Met for Edge Functions |
| **Secrets and config** | | | |
| SC-1 | No secrets in source, history or bundle | V14.3, V6.4 | Met (verified) |
| SC-2 | Service and third-party credentials least-privilege and rotatable | V6.4.2 | Met (AWS scoped); rotation documented |
| SC-3 | Security headers and CSP in production | V14.4 | **Not met (SEC-09)** |
| **Supply chain and process** | | | |
| SP-1 | No known High/Critical runtime dependency vulnerabilities at release | V14.2.1 | **Not met (SEC-03)** |
| SP-2 | Automated SCA, secret scanning and tests on every change | SSDF PW.7 | **Not met (SEC-12)** |
| SP-3 | Security testing against non-production only | SSDF PO.5 | **Not met (SEC-14)** |
| **Privacy** | | | |
| PR-1 | Collect and log only the minimum personal and financial data | V8.3 | Met (no financial payloads logged) |
| PR-2 | Third-party processing disclosed (AWS Textract) | V8.3.4 | Not yet (SEC-22) |
| PR-3 | Account deletion removes all user data | V8.3.2 | Met (`delete_user_everything` + cascades) |
