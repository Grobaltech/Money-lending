-- Phase 5: staff accounts can be switched off; documents attached to applications.
alter table profiles add column active boolean not null default true;

create table loan_documents (
  id uuid primary key default gen_random_uuid(),
  loan_id uuid not null references loans(id) on delete cascade,
  kind text not null check (kind in ('national_id','selfie','guarantor_id','proof_of_residence','proof_of_income','collateral','other')),
  path text not null unique, filename text not null, mime text not null,
  uploaded_by uuid not null references profiles(id), created_at timestamptz default now()
);
alter table loan_documents enable row level security;
-- No policies: only the API reads/writes this table.

-- Private bucket, 5 MB per file, images and PDFs only. Uploads use short-lived signed URLs issued by the API.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('loan-docs', 'loan-docs', false, 5242880, array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do nothing;
