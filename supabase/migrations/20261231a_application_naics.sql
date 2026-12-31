-- The industry's NAICS code, found from the industry words on the Application
-- screen (src/lib/naics.ts) and tapped by the rep. Nobody is asked for a code.
-- ADDITIVE ONLY: two nullable columns; the table's existing RLS covers them.
alter table public.mca_applications
  add column if not exists naics_code text,
  add column if not exists naics_title text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'mca_applications_naics_code_chk') then
    alter table public.mca_applications add constraint mca_applications_naics_code_chk
      check (naics_code is null or naics_code ~ '^[0-9]{6}$');
  end if;
end $$;
comment on column public.mca_applications.naics_code is '2022 NAICS code a rep picked from the industry words. NULL = not picked, never "none".';
