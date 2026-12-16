# Development guide

How to set up, run, test and deploy Nexali. For what the product is, see the [README](../README.md).

## Tech stack

| Layer | Tools |
|---|---|
| Frontend | React 19, TypeScript, Vite, Tailwind CSS, Radix UI, Lucide icons |
| Data | TanStack React Query, React Router, Recharts |
| Backend | Supabase: Auth, PostgreSQL with row-level security, Storage, RPC functions, Edge Functions (Deno) |
| Testing | Vitest, Testing Library, SQL security suites against a local Supabase |

## Setup

### Prerequisites

- Node.js (current LTS)
- Access to the Supabase project
- For database work and security tests: [Docker Desktop](https://www.docker.com/products/docker-desktop/) (open it once after installing) and the Supabase CLI (`npx supabase` works without a global install)

### First-time setup

```bash
npm ci
cp .env.example .env
```

Fill in `.env` from the Supabase dashboard (**Project Settings → API**):

| Variable | Value |
|---|---|
| `VITE_SUPABASE_URL` | Project URL, e.g. `https://<ref>.supabase.co` (without `/rest/v1`) |
| `VITE_SUPABASE_ANON_KEY` | The **anon** (or publishable) key |

> Never put the `service_role` or secret key in `.env`. Every `VITE_` variable is bundled into the browser.

To run CLI commands against the hosted project, link this folder once per machine (the link is stored in the git-ignored `supabase/.temp/`):

```bash
npx supabase login
npx supabase link --project-ref <ref>    # <ref> is the part of the URL before .supabase.co
```

Then start the dev server:

```bash
npm run dev    # http://localhost:5173
```

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Type-check and build for production into `dist/` |
| `npm run preview` | Serve the production build locally |
| `npm run lint` | Run ESLint |
| `npm test` | Run the unit and component tests once |
| `npm run test:watch` | Run tests in watch mode |
| `npm run test:coverage` | Run tests with a coverage report |

## Project structure

```
src/
  pages/        Route-level screens (Dashboard, Transactions, Budgets, ...)
  components/   Shared UI and feature components
  features/     React Query hooks and feature logic, grouped by domain
  lib/          Supabase data access, financial calculations, utilities
supabase/
  migrations/   Forward-only SQL migrations (schema, RLS, grants, RPCs)
  functions/    Edge Functions: delete-user, scan-receipt
  tests/        SQL security suites (privilege matrix, authorization abuse)
docs/           Specification, design system, audits and security program
```

## Database

All schema changes go through migrations in `supabase/migrations/`. Never edit a migration that has already been applied.

```bash
npx supabase start          # local Supabase in Docker; applies every migration
npx supabase db reset       # rebuild the local database from migrations
npx supabase stop           # shut the local stack down
```

Every table has row-level security, and client privileges are granted explicitly. See [SECURE_SDLC.md](security/SECURE_SDLC.md) §3 for the rules a migration must follow.

**Deploying a migration:** run the security suites locally first (below), then `npx supabase db push`. `db push` changes the live database immediately.

## Edge Functions

| Function | Purpose | Secrets |
|---|---|---|
| `delete-user` | Deletes the signed-in user's account and data after re-checking their password | `ALLOWED_ORIGINS` |
| `scan-receipt` | Extracts receipt data with AWS Textract; images are not stored | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, `ALLOWED_ORIGINS` |

Both require a signed-in user's JWT. Supabase provides `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` automatically.

- **Local:** copy `supabase/.env.example` to `supabase/.env`, then run `npx supabase functions serve`.
- **Deployed:** set secrets with `npx supabase secrets set NAME=value`, then `npx supabase functions deploy <name>`.

## Hosting (Cloudflare Pages)

The web app is a static build (`dist/`) served by Cloudflare Pages; Supabase is the backend.

**One-time setup** (in the Cloudflare dashboard: Workers & Pages → Create → Pages → Connect to Git):

| Setting | Value |
|---|---|
| Framework preset | None (or Vite) |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Environment variables | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (same values as `.env`) |

The build writes `dist/_headers` with the Content-Security-Policy and other security headers ([build/securityHeaders.ts](../build/securityHeaders.ts)); it fails if `VITE_SUPABASE_URL` is missing. With no `404.html`, Pages serves `index.html` for unknown paths, so client-side routes work.

**After the first deploy**, add the site's URL (e.g. `https://nexali.pages.dev` and any custom domain):

1. Supabase → Auth → URL Configuration: set the Site URL and add it to Redirect URLs (sign-up and password-reset emails link there).
2. Edge Function secret: `npx supabase secrets set ALLOWED_ORIGINS=https://your-site` (CORS for `delete-user` and `scan-receipt`).
3. Open the site with the browser console open and check for CSP violations, then scan the headers (e.g. securityheaders.com).

Every branch push gets its own preview URL; production deploys from the production branch you choose.

## Security testing

Security tests run against the local Supabase only, never against production.

```bash
npx supabase start
npx supabase db query --local -f supabase/tests/security/privilege_matrix.sql     # expect "rows": []
npx supabase db query --local -f supabase/tests/security/authorization_abuse.sql  # expect AUTHZ_SUITE PASS
```

`privilege_matrix.sql` is read-only and may also be run with `--linked` after a deploy.

- How changes are made safely: [SECURE_SDLC.md](security/SECURE_SDLC.md)
- Known findings and their status: [RISK_REGISTER.md](security/RISK_REGISTER.md)
- [Threat model](security/THREAT_MODEL.md) and [security requirements](security/SECURITY_REQUIREMENTS.md)

## Other documentation

- [MOBILE.md](MOBILE.md): iOS and Android apps (Capacitor)

- [MASTER_SPEC.md](MASTER_SPEC.md): product specification and implementation order
- [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md): colors, typography, spacing and components
