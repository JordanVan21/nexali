# Incident Response

Small-team procedure. The owner is the incident lead unless delegated.

## 1. Severity

| Level | Examples | Target response |
|---|---|---|
| SEV-1 | Leaked service-role or AWS key; confirmed cross-user data access; data destruction | Contain within hours |
| SEV-2 | Exploitable vulnerability without evidence of abuse; leaked anon key with abuse | Within 1 day |
| SEV-3 | Hardening gap, dependency advisory | Normal phase planning |

## 2. Steps

1. **Detect and triage.** Sources: vulnerability report (see `SECURITY.md`), GitHub secret-scanning alert, Supabase logs, AWS billing alert, user report. Record the time, reporter and initial facts in a private note.
2. **Contain** (quickest effective action first):
   - Exposed function or endpoint: forward migration revoking EXECUTE or dropping the policy; or disable the Edge Function (`supabase functions delete <name>` / redeploy a stub).
   - Leaked credential: rotate it immediately (§3).
   - Compromised user account: force sign-out by revoking sessions in the Supabase dashboard; reset the password.
3. **Assess scope.** Supabase API, Auth and Edge Function logs (retention is limited, so export early), AWS CloudTrail for Textract key use, and database queries for unexpected rows (read-only).
4. **Eradicate.** Fix the root cause in code or migration, add a regression test, and update the risk register.
5. **Recover.** Restore data from backup or PITR if needed (confirm the plan's retention first), redeploy, and verify with the checklist.
6. **Notify.** Inform affected users if their personal or financial data was exposed; consider legal obligations for the users' jurisdictions.
7. **Post-incident review** within one week: timeline, root cause, what detected it, and what changes to the SDLC. Add the outcome to `RISK_REGISTER.md`.

## 3. Credential rotation

| Credential | Where used | Rotate how |
|---|---|---|
| Supabase service-role / secret key | Edge Functions (`SUPABASE_SERVICE_ROLE_KEY`, injected) | Dashboard → API keys: roll the secret key; redeploy functions; verify `delete-user` |
| Supabase anon/publishable key | Frontend `.env` / hosting env | Roll in dashboard; update hosting env; rebuild |
| JWT signing secret | Auth | Dashboard; invalidates all sessions |
| AWS access key (`supabase-textract`) | `scan-receipt` secrets | IAM: create a new key → `supabase secrets set` → verify a scan → deactivate and delete the old key |
| Database password | CLI / direct connections | Dashboard → Database settings |
| GitHub tokens | Developer machine | GitHub settings; revoke |

A secret that was ever committed to a public repository is compromised even if it was later removed: rotate it, don't just delete it.

## 4. Preparedness

- Keep this document and the owner contact current.
- Enable GitHub secret scanning with push protection, and an AWS billing alarm for the Textract account.
- Know the Supabase plan's backup and PITR retention before an incident happens.
