-- Kopa Phase 1 schema. Run in Supabase SQL editor.
create type app_role as enum ('customer','officer','admin','super_admin');
create type loan_status as enum ('pending','approved','rejected','disbursed','repaid','overdue');

create table branches (id uuid primary key default gen_random_uuid(), name text not null, county text);

create table profiles (
  id uuid primary key references auth.users on delete cascade,
  full_name text, phone text unique, national_id text,  -- NIN from the Ugandan national ID
  role app_role not null default 'customer',
  branch_id uuid references branches(id),
  kyc_verified boolean not null default false,
  created_at timestamptz default now()
);

create table loan_products (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  min_amount numeric not null, max_amount numeric not null,
  fee_pct numeric not null check (fee_pct <= 2.8 * term_days / 30.0),  -- UMRA cap: 2.8% per month (verify current notice)
  term_days int not null,
  active boolean default true
);

create table loans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id),
  product_id uuid not null references loan_products(id),
  principal numeric not null, fee numeric not null, total_due numeric not null,
  due_date date not null,
  status loan_status not null default 'pending',
  created_at timestamptz default now()
);

create table repayments (
  id uuid primary key default gen_random_uuid(),
  loan_id uuid not null references loans(id),
  amount numeric not null, provider_ref text unique,
  paid_at timestamptz default now()
);

create table audit_log (id bigserial primary key, actor uuid, action text, detail jsonb, at timestamptz default now());

create or replace function is_staff() returns boolean language sql security definer as $$
  select exists (select 1 from profiles where id = auth.uid() and role in ('officer','admin','super_admin'));
$$;

create or replace function handle_new_user() returns trigger language plpgsql security definer as $$
begin insert into profiles (id, phone) values (new.id, new.phone); return new; end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();

alter table profiles enable row level security;
alter table loans enable row level security;
alter table repayments enable row level security;
alter table loan_products enable row level security;
alter table audit_log enable row level security;
alter table branches enable row level security;

create policy "own profile" on profiles for select using (id = auth.uid() or is_staff());
create policy "edit own name" on profiles for update using (id = auth.uid()) with check (id = auth.uid() and role = 'customer' and kyc_verified = false);
create policy "own loans" on loans for select using (user_id = auth.uid() or is_staff());
create policy "own repayments" on repayments for select using (
  exists (select 1 from loans l where l.id = loan_id and (l.user_id = auth.uid() or is_staff())));
create policy "read products" on loan_products for select using (active);
create policy "read branches" on branches for select using (true);
-- Inserts to loans/repayments happen only via the server using the service key.

insert into loan_products (name, min_amount, max_amount, fee_pct, term_days)
values ('30-day personal loan', 20000, 1000000, 2.8, 30);
