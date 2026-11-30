# Kopa (Uganda) - Phase 1, untested scaffold
Stack: Vue 3 + Tailwind PWA (Cloudflare Pages), Hono API (Cloudflare Workers), Supabase (DB/auth).

## Local
1. Supabase: create project, run supabase/schema.sql, enable Phone auth + SMS provider.
2. api: copy .dev.vars.example to .dev.vars, `npm i && npm run dev` (port 8787)
3. web: copy .env.example to .env, add icon-192.png / icon-512.png to web/public, `npm i && npm run dev`
4. Set kyc_verified = true on a test profile to try applying.

## Deploy: GitHub -> Cloudflare (built by Cloudflare, no CI files)
Push this repo to GitHub, then in the Cloudflare dashboard:

**API (Workers Builds)** - Workers & Pages > Create > Import a repository
- Project name: kopa-api (must match `name` in api/wrangler.toml)
- Root directory: `api` | Build command: (blank) | Deploy command: `npx wrangler deploy`
- Settings > Variables and Secrets: add secrets SUPABASE_URL and SUPABASE_SERVICE_KEY
- Note the *.workers.dev URL.

**Web (Pages Git integration)** - Workers & Pages > Create > Pages > Connect to Git
- Project name: kopa-web | Production branch: main
- Root directory: `web` | Build command: `npm run build` | Output directory: `dist`
- Environment variables: VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, VITE_API_URL (the Worker URL), NODE_VERSION=20

Then set WEB_ORIGIN in api/wrangler.toml to the Pages URL and push; both redeploy on every push to main.
Add a WAF rate-limit rule on /api/* (Security > WAF). Secrets live only in Cloudflare; .env files are git-ignored.
Use test data until you hold a UMRA licence.

## Phase 2 setup (KYC, MTN MoMo, SMS, notifications)
1. Supabase SQL editor: run supabase/phase2.sql (after schema.sql).
2. Make yourself staff: `update profiles set role = 'admin' where phone = '<your phone>';`
3. Cloudflare Worker secrets: SUPABASE_URL, SUPABASE_SERVICE_KEY, AT_API_KEY, MTN_COL_USER/KEY/SUB, MTN_DIS_USER/KEY/SUB.
   Set API_URL in api/wrangler.toml to the Worker's public URL (MTN calls back to it).
4. MTN: create a MoMo developer account, subscribe to Collections and Disbursements, create API users in the sandbox.
5. Africa's Talking: create an app; use username `sandbox` while testing.
Flow: customer submits NIN + photos -> staff approves in the Staff queue -> customer applies ->
staff "Approve & pay out" -> MTN transfer -> customer repays via the Repay button (MoMo prompt on their phone).
Airtel Money, NIRA automated NIN checks, and email are not built yet.

## Phase 3b: application form + role workflow (replaces the Phase 3 officer/admin roles)
1. Supabase: run supabase/phase4a.sql, wait for it to succeed, then run supabase/phase4b.sql (two separate runs).
   Old `admin` users become `manager`; old `officer` users become `loans_officer`.
2. Roles: super_admin, director, manager, loans_officer, cashier, secretary. Super admin adds staff with
   POST /api/staff/team {phone, fullName, role, branchId} and branches with POST /api/staff/branches.
3. Keep MANUAL_ONLY = "true" (api/wrangler.toml) and VITE_MANUAL_MODE=true (web).

Workflow (every step is audit-logged and the applicant gets SMS updates):
1. Secretary or cashier fills the application form (applicant, next of kin, guarantor, loan amount, purpose, collateral).
   Returning customers are matched by phone/NIN; under-18s are refused.
2. Manager assigns a loans officer (or a loans officer takes an unassigned application).
3. Loans officer contacts and inspects the applicant, then files the inspection report with a recommendation.
4. Manager reviews the form + report and approves (optionally a lower amount) or rejects. Whoever captured or
   inspected an application can never approve it, and overriding a "reject" recommendation needs a written reason.
5. Cashier or manager hands over the money and records the payout; the due date starts that day.
6. Cashier or manager records repayments. A daily job marks late loans overdue.

Who can do what: secretary = capture, see own applications | cashier = capture, payouts, repayments |
loans officer = take, inspect, report (own cases only) | manager = assign, approve, payouts, repayments, reports |
director = read-only across all branches + reports | super admin = everything.

## Phase 5: team management, documents, print
1. Supabase: run supabase/phase5.sql BEFORE deploying this version (it adds `profiles.active`; the API rejects staff without it).
2. Super admin sees a **Team** tab: add/rename branches, add staff, change role/branch, switch access off (also blocks login).
   You cannot change your own account, and the last active super admin is protected.
3. Documents: any staff who can touch an application can attach JPG/PNG/WebP/PDF files (max 5 MB, 15 per application)
   until it is approved. Files sit in a private bucket and are shown through 5-minute links. A photo of the National ID
   is required before a manager can approve. Uploaders and managers can remove files.
4. **Print** in the application view prints the form + inspection report with signature lines.
