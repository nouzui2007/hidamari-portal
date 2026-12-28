-- テスト専用。Supabaseが用意するロールと auth スキーマの最小の代用品。本番には適用しない。
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
-- Supabaseの postgres に合わせ、マイグレーションはスーパーユーザーでないロールで適用する
create role migrator nologin bypassrls;
grant create on database test to migrator;
grant create, usage on schema public to migrator;
grant usage on schema public to anon, authenticated, service_role;

create schema auth;
create table auth.users (id uuid primary key);
create function auth.jwt() returns jsonb language sql stable as
$$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as
$$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role, migrator;
grant references on auth.users to migrator;

-- Supabaseの public スキーマの既定権限を再現する
alter default privileges for role migrator in schema public
  grant all on tables to anon, authenticated, service_role;
alter default privileges for role migrator in schema public
  grant all on functions to anon, authenticated, service_role;
alter default privileges for role migrator in schema public
  grant all on sequences to anon, authenticated, service_role;
