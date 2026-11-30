-- Phase 3: manual (staff-run) lending, branches, roles. Run after phase2.sql.
create type pay_method as enum ('cash','mobile_money','bank','other');

alter table loans
  add column branch_id uuid references branches(id),
  add column channel text not null default 'online' check (channel in ('online','manual')),
  add column created_by uuid references profiles(id),
  add column approved_by uuid references profiles(id),
  add column decision_note text,
  add column note text,
  add column disbursed_by uuid references profiles(id),
  add column disbursed_at timestamptz,
  add column disbursement_method pay_method,
  add column disbursement_ref text;

alter table repayments
  add column method pay_method not null default 'mobile_money',
  add column recorded_by uuid references profiles(id),
  add column branch_id uuid references branches(id),
  add column note text;

-- Staff only see their own branch (super_admin sees all; unassigned online customers are visible to all staff).
create or replace function my_role() returns app_role language sql security definer stable as $$
  select role from profiles where id = auth.uid() $$;
create or replace function my_branch() returns uuid language sql security definer stable as $$
  select branch_id from profiles where id = auth.uid() $$;
create or replace function can_see_branch(b uuid) returns boolean language sql security definer stable as $$
  select is_staff() and (my_role() = 'super_admin' or b is null or b = my_branch()) $$;

drop policy "own loans" on loans;
create policy "own loans" on loans for select using (user_id = auth.uid() or can_see_branch(branch_id));
drop policy "own repayments" on repayments;
create policy "own repayments" on repayments for select using (
  exists (select 1 from loans l where l.id = loan_id and (l.user_id = auth.uid() or can_see_branch(l.branch_id))));
drop policy "own profile" on profiles;
create policy "own profile" on profiles for select using (id = auth.uid() or can_see_branch(branch_id));
-- KYC photos and payments are read by staff through the API only.
drop policy "own kyc" on kyc_submissions;
create policy "own kyc" on kyc_submissions for select using (user_id = auth.uid());
drop policy "own payments" on payments;
create policy "own payments" on payments for select using (
  exists (select 1 from loans l where l.id = loan_id and l.user_id = auth.uid()));

-- Customers may edit only their display name (blocks self-assigning branch, NIN, role, phone).
revoke update on profiles from authenticated, anon;
grant update (full_name) on profiles to authenticated;
