# Budget Tracker Instructions

Read `docs/MASTER_SPEC.md` before performing project work.

## Project stack

- React 19
- TypeScript
- Vite
- Tailwind CSS
- Supabase
- TanStack React Query
- React Router
- Recharts

## Required rules

- Preserve the existing project and Supabase architecture.
- Do not rebuild the application from scratch.
- Do not expose secrets or service-role keys.
- Create migrations for database changes.
- Keep the first AI assistant read-only.
- Work on one implementation phase at a time.
- Do not make unrelated changes.
- Run build, lint, and relevant tests after each task.
- Report changed files, migrations, tests, and remaining limitations.
## Security (mandatory for every change)

This app handles personal financial data. Security is part of every task, not a later phase.

- Before working, read `docs/security/SECURE_SDLC.md` and follow its 11-step workflow; scale depth to risk.
- Check `docs/security/RISK_REGISTER.md` for open findings touching the area you change.
- Database rules: RLS on every table; policies `TO authenticated` with ownership in `USING` and `WITH CHECK`; always `REVOKE ALL ... FROM PUBLIC, anon, authenticated` before granting (Supabase default privileges make `REVOKE FROM PUBLIC` insufficient); `SECURITY DEFINER` only with `SET search_path`, `auth.uid()` identity, null rejection, and no acting-user parameter.
- Never weaken an existing control. If a request conflicts with security, explain and propose a secure alternative.
- Never run security or RLS tests that write to production; use the local Supabase (`supabase start`). Read-only catalog checks are allowed.
- Never commit secrets; only `VITE_` public values may reach the frontend.
- A task is done only when the Security Definition of Done in `SECURE_SDLC.md` §5 is met. Report security considerations, tests, verification evidence and residual risks.
- Update the threat model, risk register and requirements docs when a change affects them.
