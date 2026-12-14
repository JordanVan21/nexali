# Security Checklist

## A. Per-change review (every PR or task)

**Access control**
- [ ] New or changed tables: RLS enabled; policies `TO authenticated` with ownership in `USING` and `WITH CHECK`
- [ ] Explicit `REVOKE … FROM PUBLIC, anon, authenticated` before any grant (tables and functions)
- [ ] `SECURITY DEFINER` justified; `SET search_path`; `auth.uid()` identity; null rejected; no acting-user parameter
- [ ] Referenced rows (categories, splits, friends) checked for ownership or membership
- [ ] Only intended columns are writable

**Input and data**
- [ ] Length, range and enum constraints in the database for new fields
- [ ] Money as integer cents in logic; 2-decimal bounded columns
- [ ] Uploads: type and size enforced server-side

**Secrets and privacy**
- [ ] No secrets, tokens or service keys in code, tests, docs or logs
- [ ] Nothing new sent to a third party without review
- [ ] No financial payloads or PII in logs or error messages

**Frontend**
- [ ] No `dangerouslySetInnerHTML`/`eval`; URLs from data validated
- [ ] Query keys user-scoped; cache cleared where identity changes

**Dependencies**
- [ ] New package evaluated (maintenance, install scripts, need); lockfile diff reviewed
- [ ] `npm audit --omit=dev` has no new High/Critical

**Verification**
- [ ] Negative/authorization tests added
- [ ] typecheck, lint, tests, build pass
- [ ] Risk register and docs updated

## B. Release / deployment

- [ ] No **Open** Critical/High in [RISK_REGISTER.md](RISK_REGISTER.md) without an approved exception
- [ ] Migrations applied to a **local** database first (`supabase start` + `supabase db reset`); privilege matrix and RLS scripts pass
- [ ] `supabase db lint` reviewed
- [ ] `npm audit --omit=dev --audit-level=high` clean
- [ ] Production bundle scanned: `dist/` contains no `service_role`, `sb_secret_`, `AKIA`, or private keys
- [ ] Edge Function secrets present (names only checked: `supabase secrets list`)
- [ ] `ALLOWED_ORIGINS` set to production origins
- [ ] Security headers present on the deployed URL (CSP, HSTS, frame-ancestors, nosniff, Referrer-Policy, Permissions-Policy)
- [ ] Rollback plan: forward-fix migration prepared; database backup/PITR state known
- [ ] Release notes list security changes and residual risks

## C. Periodic (monthly / quarterly)

- [ ] Monthly: `npm audit`; review Dependabot PRs; check Supabase advisories and the dashboard Security Advisor
- [ ] Quarterly: re-run the privilege matrix on production (read-only); review policies and grants; review Auth settings; rotate long-lived third-party keys (AWS); review the risk register and threat model
- [ ] Owner accounts (GitHub, Supabase, AWS, domain registrar) have MFA enabled
