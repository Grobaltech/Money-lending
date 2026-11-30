-- Run SECOND, after phase4a.sql has succeeded. Application forms + inspection workflow.
update profiles set role = 'manager' where role = 'admin';
update profiles set role = 'loans_officer' where role = 'officer';

alter table loans add column inspector_id uuid references profiles(id);

-- The full application form captured by the secretary/cashier.
create table loan_forms (
  loan_id uuid primary key references loans(id) on delete cascade,
  form jsonb not null, created_at timestamptz default now()
);
-- The loans officer's inspection report.
create table inspections (
  loan_id uuid primary key references loans(id) on delete cascade,
  officer_id uuid not null references profiles(id),
  contacted_at timestamptz not null, visited_at timestamptz not null, visit_location text not null,
  id_verified boolean not null, residence_verified boolean not null,
  income_verified boolean not null, guarantor_contacted boolean not null,
  estimated_income numeric not null, findings text not null,
  recommendation text not null check (recommendation in ('approve','reject')),
  recommended_amount numeric, created_at timestamptz default now()
);
alter table loan_forms enable row level security;
alter table inspections enable row level security;
-- No policies on purpose: only the API (service key) can read these. Applicants never see inspection notes.

create or replace function is_staff() returns boolean language sql security definer as $$
  select exists (select 1 from profiles where id = auth.uid() and role <> 'customer');
$$;

-- Role rules are enforced in the API, so browsers may only read their own rows.
drop policy "own loans" on loans;
create policy "own loans" on loans for select using (user_id = auth.uid());
drop policy "own repayments" on repayments;
create policy "own repayments" on repayments for select using (
  exists (select 1 from loans l where l.id = loan_id and l.user_id = auth.uid()));
drop policy "own profile" on profiles;
create policy "own profile" on profiles for select using (id = auth.uid());
