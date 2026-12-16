# Threat Model

Method: STRIDE per trust boundary. **Re-run** the relevant section whenever a feature adds an entry point, data store, third party or privileged operation. Findings referenced as SEC-xx are tracked in [RISK_REGISTER.md](RISK_REGISTER.md).

_Last updated: 2026-12-14 (initial)._

## 1. Assets

| Asset | Sensitivity | Where |
|---|---|---|
| Transactions, budgets, categories, financial summaries | High (personal financial data) | `transactions`, `budgets`, `categories`, aggregate RPCs |
| Split expenses (who owes whom, shares, receipts) | High (shared across users) | `split_*` tables, split RPCs |
| Identity: email, name, phone, location, bio, avatar | High/PII | `auth.users`, `profiles`, `avatars` bucket |
| Social graph | Medium | `friendships`, `friend_requests` |
| Sessions (access/refresh tokens) | Critical | Browser `localStorage` (supabase-js) |
| Service-role key, AWS keys | Critical | Supabase Edge Function secrets only |
| Receipt images | High (transient) | In memory in `scan-receipt`, then AWS Textract |

## 2. Actors

| Actor | Trust |
|---|---|
| Unauthenticated visitor | Untrusted; holds the public anon key |
| Authenticated user | Trusted only for their own data |
| Friend / split participant | Trusted for the split data they participate in, nothing else |
| Malicious authenticated user / compromised account | Hostile; can call any exposed API directly |
| Compromised dependency or third party | Hostile code in the browser or build |
| Owner/admin (dashboard, service role) | Fully trusted; its compromise is catastrophic |

## 3. Entry points and trust boundaries

```
 Browser (React SPA, anon key, user JWT in localStorage)
   │  TB1: internet → Supabase public APIs (everything here is attacker-controllable)
   ├── Auth API (/auth/v1)            sign-up, sign-in, reset, token refresh
   ├── PostgREST (/rest/v1)           tables (RLS) + RPCs (SECURITY DEFINER = privileged)
   │      TB2: RLS / function boundary → postgres-owned data
   ├── Storage (/storage/v1)          avatars bucket (public read)
   └── Edge Functions (/functions/v1)
          delete-user   (JWT → service role)        TB3: user → service-role privilege
          scan-receipt  (JWT → AWS Textract)        TB4: Nexali → third party (AWS)
 Developer machine / GitHub (public repo) / Supabase CLI     TB5: supply chain & deployment
```

## 4. STRIDE analysis

### TB1/TB2 — Data API, RLS and RPCs
| STRIDE | Threat | Current mitigation | Gap |
|---|---|---|---|
| S | Forged identity in request body | Identity from `auth.uid()`; RPCs take no user id | — |
| T | Write rows owned by others / reassign ownership | RLS `WITH CHECK auth.uid() = user_id` | Cross-user `category_id` refs (SEC-04); notification columns (SEC-16) |
| T | Corrupt split records | Writes only via RPCs | **Internal settlement helper callable by anyone (SEC-01)** |
| R | Deny having submitted/accepted a split | Rows timestamped, idempotency keys | No audit log of security events (see §6) |
| I | Read others' financial data (IDOR/BOLA) | RLS on all tables; invoker view | **Split summary helper callable by anyone (SEC-01)**; directory enumeration (SEC-08) |
| D | Resource exhaustion via expensive queries | Pagination, server aggregates | Per-user rate limits on scans, search, friend requests, split submission (SEC-15) |
| E | Call privileged functions | Most definer RPCs check `auth.uid()` | Default EXECUTE grants on every function (SEC-02) |

### Auth
| STRIDE | Threat | Mitigation | Gap |
|---|---|---|---|
| S | Credential stuffing / brute force | Supabase Auth rate limits | Hosted settings unverified (SEC-10); no MFA, no CAPTCHA |
| S | Session theft via XSS | React escaping; no HTML sinks | Tokens in localStorage, no CSP (SEC-09) |
| E | Stolen session performs destructive actions | Typed DELETE + password re-entry verified server-side (SEC-11) | Password change relies on hosted *Secure password change* (SEC-10) |
| I | Account enumeration | Generic auth errors; search needs ≥ 3 chars and is rate limited | Exact-email lookup still confirms an account exists, within the limit (SEC-08) |

### TB3 — delete-user (service role)
| Threat | Mitigation | Gap |
|---|---|---|
| Delete another user's account | Target derived from verified JWT only; RPC is service-role-only | — |
| Cross-origin abuse | CORS allowlist | — |
| Stolen session deletes account | Current password required and checked server-side; 5 attempts/hour | — |

### TB4 — scan-receipt (AWS)
| Threat | Mitigation | Gap |
|---|---|---|
| Cost abuse | Per-user daily quota (atomic) | — |
| Malicious file | Magic-byte JPEG/PNG check, 5 MB cap; nothing stored | — |
| Data disclosure to third party | Image not retained by Nexali; AWS key scoped to one action | Privacy notice (SEC-22) |
| Credential leak | Keys in Supabase secrets only | Rotation procedure (INCIDENT_RESPONSE) |

### Storage
| Threat | Mitigation | Gap |
|---|---|---|
| Overwrite others' avatars | Policies restrict to own `uid` prefix | — |
| Host malicious content / storage abuse | — | SEC-05 |
| Track friends via external avatar URL | — | SEC-06 |

### TB5 — Supply chain and deployment
| Threat | Mitigation | Gap |
|---|---|---|
| Vulnerable or malicious dependency | Lockfile | Known advisories (SEC-03, SEC-13); no SCA in CI (SEC-12) |
| Secret committed to the public repo | `.gitignore`; clean history | No automated secret scanning (SEC-12) |
| Unreviewed change to main | — | Branch protection unknown (SEC-12) |
| Testing damages production | Rolled-back transactions only | No staging/local DB use (SEC-14) |

### TB4 — Native apps (iOS/Android, Capacitor)
| STRIDE | Threat | Mitigation | Gap |
|---|---|---|---|
| I | Session tokens read from WebView storage (XSS, device backup) | Session in Keychain/Keystore; CSP meta tag in the app | Website still uses localStorage (SEC-09) |
| S | Another app intercepts deep links | Only https links on the website's host are routed; no custom scheme | Universal/App Links verification not set up yet (MOB-01) |
| T | App loads remote or injected code | No `server.url`; bundled build only; mixed content blocked; debugging off | — |
| E | Link opens a dangerous scheme from inside the app | Only http(s) to another origin goes to the system browser; everything else ignored | — |

## 5. Abuse cases (to keep as negative tests)

1. User A calls `GET /rest/v1/transactions?user_id=eq.<B>`: must return `[]`.
2. User A inserts a transaction with `user_id = B`: must be rejected.
3. User A updates their transaction to `user_id = B`: must be rejected.
4. User A attaches a transaction to B's personal category: **currently allowed (SEC-04)**.
5. Anyone calls `/rpc/_compute_split_settlements` with a known split id: **currently allowed (SEC-01)**.
6. A non-participant calls `accept_split_expense(split)`: must raise "not a participant".
7. Anonymous call to any user-data RPC: must raise or return nothing.
8. User uploads `avatar.svg` with script, or a 500 MB file: **currently allowed (SEC-05)**.
9. A friend-request flood against a victim: throttled at 20/hour, 100/day per sender (SEC-15).
10. Sign in as B in a tab where A's session expired: no A data may render.
11. A stolen session calls `delete-user` without the password: must be rejected (400/403), and guesses stop after 5 per hour (SEC-11).
12. A user pages through the directory with short or many searches: < 3 chars returns nothing; over 30/min returns 429 (SEC-08).
13. Search text containing PostgREST syntax (`,` `(` `)` `"` `.`) or LIKE wildcards: must match literally and never change the filter (SEC-25).
14. A split payload with thousands of rows or megabytes of text: rejected before any write (SEC-26).
15. A transaction note like `=HYPERLINK(...)` exported to CSV: opens as text, not a formula (SEC-27).
16. A deep link to another host, or to `//evil.example`, opened in the app: ignored (TB4).
17. A `javascript:` or `intent:` link tapped inside the app: never opened (TB4).

## 6. Security event visibility

Supabase retains Auth and API logs for a limited time. The app has no security audit trail of its own (deletions, password changes, failed authorization). Recommendation (phase S7): rely on Supabase Auth logs plus a minimal `security_events` table written only by definer functions for account deletion and privilege-relevant actions, with no financial payloads.
