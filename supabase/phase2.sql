-- Phase 2: KYC, payments, notifications. Run after schema.sql.
create type kyc_status as enum ('pending','approved','rejected');
create type pay_dir as enum ('collect','disburse');
create type pay_status as enum ('pending','successful','failed');

create table kyc_submissions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id),
  nin text not null, full_name text not null,
  id_path text not null, selfie_path text not null,
  status kyc_status not null default 'pending',
  reviewed_by uuid, reviewed_at timestamptz, created_at timestamptz default now()
);
create table payments (
  id uuid primary key default gen_random_uuid(),
  loan_id uuid not null references loans(id),
  direction pay_dir not null, amount numeric not null, phone text not null,
  provider text not null default 'mtn',
  provider_ref uuid unique not null,
  status pay_status not null default 'pending',
  provider_txn text, created_at timestamptz default now()
);
create table notifications (
  id bigserial primary key, user_id uuid not null references profiles(id),
  title text not null, body text, created_at timestamptz default now()
);
create unique index one_nin_per_account on profiles(national_id) where national_id is not null;

alter table kyc_submissions enable row level security;
alter table payments enable row level security;
alter table notifications enable row level security;
create policy "own kyc" on kyc_submissions for select using (user_id = auth.uid() or is_staff());
create policy "own payments" on payments for select using (
  exists (select 1 from loans l where l.id = loan_id and (l.user_id = auth.uid() or is_staff())));
create policy "own notifications" on notifications for select using (user_id = auth.uid());
-- All writes to these tables go through the API with the service key.

alter publication supabase_realtime add table notifications;

-- Private bucket for ID photos; users can only touch their own folder. Staff view via signed URLs from the API.
insert into storage.buckets (id, name, public) values ('kyc', 'kyc', false) on conflict do nothing;
create policy "kyc upload own" on storage.objects for insert to authenticated
  with check (bucket_id = 'kyc' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "kyc read own" on storage.objects for select to authenticated
  using (bucket_id = 'kyc' and (storage.foldername(name))[1] = auth.uid()::text);
