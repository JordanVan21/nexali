# Secure Development Lifecycle

How security is built into every change in this project. It's aligned with NIST SSDF (PO/PS/PW/RV) and OWASP SAMM, and kept deliberately lightweight: one developer plus AI agents, Agile phases.

## 1. Mandatory workflow for every change

Applies to features, bug fixes, refactors, dependency updates, configuration and migration changes. **Scale the depth to the risk** (a copy change needs a sentence; a new RPC needs the full pass).

1. **Understand** the requested change.
2. **Identify affected components**: tables, RPCs, Edge Functions, UI, dependencies, config.
3. **Security and privacy implications**: what data is touched, by whom, across which trust boundary ([THREAT_MODEL.md](THREAT_MODEL.md)).
4. **Abuse cases**: how would a malicious authenticated user or an anonymous caller misuse it through the raw API?
5. **Requirements**: pick the applicable items from [SECURITY_REQUIREMENTS.md](SECURITY_REQUIREMENTS.md).
6. **Design** for least privilege and deny-by-default.
7. **Implement** using secure coding rules (§3).
8. **Test**: include negative and authorization tests (§4).
9. **Review** your own diff for the checklist items ([SECURITY_CHECKLIST.md](SECURITY_CHECKLIST.md) §A).
10. **Document**: update the threat model, risk register, and the relevant docs.
11. **Report** changes, security considerations, tests, verification evidence and residual risks.

Never weaken an existing control to make a feature easier. If a request conflicts with security, explain the conflict and propose a secure alternative.

## 2. Phase gates

| Phase | Security activities | Exit criteria |
|---|---|---|
| Requirements | Identify sensitive data, misuse cases, security acceptance criteria | Criteria written into the task |
| Specification | Permitted actions per actor; validation and error behavior | Access matrix for new endpoints |
| Design | Trust boundaries, threat-model delta, dependency evaluation | New risks added to the register |
| Implementation | Secure coding rules (§3) | No new lint/type errors |
| Testing | Functional + negative + authorization tests | Tests pass; evidence recorded |
| Review | Checklist §A; privilege matrix for DB changes | No unapproved High/Critical |
| Deployment | Checklist §B; migration validated locally first | Rollback path known |
| Maintenance | Monthly `npm audit`; quarterly review of grants and policies; register review | Register current |

## 3. Secure coding rules (project-specific)

**Database / Supabase**
- Every new table: `ENABLE ROW LEVEL SECURITY`; explicit `REVOKE ALL … FROM PUBLIC, anon, authenticated`, then grant only what the app needs. **`REVOKE … FROM PUBLIC` alone is not enough** (Supabase default privileges grant `anon` and `authenticated` directly; that caused SEC-01).
- Every new function: `REVOKE ALL ON FUNCTION … FROM PUBLIC, anon, authenticated`, then `GRANT EXECUTE … TO authenticated` only if clients must call it. Internal helpers get no client grant.
- `SECURITY DEFINER` only when necessary; always `SET search_path`, schema-qualify references, derive identity from `auth.uid()`, reject null, never accept a user id parameter for whose data to act on.
- Policies: `TO authenticated`, ownership in both `USING` and `WITH CHECK`; validate referenced foreign rows (e.g. `category_id`) for ownership.
- Money: integer cents in logic; `numeric(12,2)`-equivalent constraints in tables; atomic RPCs for multi-row financial writes.
- Constraints for every user-controlled text (length) and enum-like field (CHECK).
- Views: `security_invoker = on`.
- All schema changes via forward-only migrations; never edit applied migrations.

**Edge Functions**
- `verify_jwt = true`; identity from `auth.getUser()`; anon key + user JWT unless the service role is strictly required.
- Validate size, type and shape of input; generic client errors with details logged server-side only (never tokens or financial payloads).
- CORS allowlist via `ALLOWED_ORIGINS`.

**Frontend**
- Treat TypeScript types and form validation as UX, not security.
- No `dangerouslySetInnerHTML`, `eval`, or untrusted URLs in `href`/`src` without validation; redirects only through `getSafeRedirectPath`.
- Query keys include the user id; clear the cache on sign-out or user change.
- Only `VITE_` public values in the bundle; never a secret, service-role key or third-party key.

**Dependencies**
- Before adding a package: maintenance status, downloads, install scripts, license, size, and whether a few lines of code would do. Pin with the lockfile; review the lockfile diff.

## 4. Testing strategy

| Layer | Tooling | What |
|---|---|---|
| Pure logic | Vitest | Validation, money math, redirect safety |
| Migrations (static) | Vitest reading SQL | Grants, RLS enabled, definer shape, search_path |
| Privilege matrix (live) | SQL script against **local** Supabase (`supabase start`) | `has_function_privilege`/`has_table_privilege` for `anon`/`authenticated` match the allowlist |
| RLS / authorization | SQL scripts impersonating two synthetic users (`set local role authenticated` + JWT claims) inside `BEGIN … ROLLBACK`, **local DB only** | Abuse cases in THREAT_MODEL §5 |
| Edge Functions | Unit tests of pure parts; local `supabase functions serve` for HTTP tests | Auth required, input rejection |
| Frontend | Vitest + Testing Library | Cache clearing, error rendering, no sensitive output |
| Bundle | Build + grep `dist/` for secret patterns | No secrets shipped |

Production is never used for security testing. Read-only catalog checks are acceptable when needed for verification.

### Running the database security suite

```bash
npx supabase start                    # applies every migration to a fresh local DB
npx supabase db query --local -f supabase/tests/security/privilege_matrix.sql     # expect "rows": []
npx supabase db query --local -f supabase/tests/security/authorization_abuse.sql  # expect AUTHZ_SUITE PASS n/n
```

- `privilege_matrix.sql` is read-only and may also be run with `--linked` against production after a deploy.
- `authorization_abuse.sql` is **local only**. It refuses to run on a database with real users, and always rolls back.
- If the default local ports are taken by another Supabase project, run from a scratch copy of `supabase/` with a different `project_id` and ports, and pass `--workdir`. Don't change the committed `config.toml` for this.
- When a change legitimately adds a client privilege, update the allowlists in `privilege_matrix.sql` and the static guard `src/features/security/leastPrivilegeMigration.test.ts` in the same change, and add an abuse case.

## 5. Security Definition of Done

A task is complete only when **all** apply:

- [ ] Functional requirements met.
- [ ] Applicable security requirements met; authentication and authorization enforced server-side.
- [ ] Untrusted input validated at the database or server boundary.
- [ ] Sensitive data protected; nothing sensitive logged.
- [ ] Security and negative tests added and passing; build, lint and typecheck pass.
- [ ] Existing controls intact (no grant, policy or check weakened).
- [ ] No unapproved Critical/High vulnerabilities introduced (including dependencies).
- [ ] Docs and risk register updated; residual risks disclosed.
- [ ] Claims of "verified" are backed by an actual check, with evidence noted.
