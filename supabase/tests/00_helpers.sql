-- テスト用の補助と架空の利用者
create schema tests;
create table tests.results (id serial primary key, label text, passed boolean, detail text);
create table tests.users (name text primary key, id uuid not null);

create function tests.record(p_label text, p_passed boolean, p_detail text default null)
returns void language sql security definer as
$$ insert into tests.results (label, passed, detail) values (p_label, coalesce(p_passed, false), p_detail) $$;

create function tests.uid(p_name text) returns uuid language sql stable as
$$ select id from tests.users where name = p_name $$;

create function tests.login(p_name text, p_aal text default 'aal2') returns void language sql as
$$ select set_config('request.jwt.claims',
     json_build_object('sub', tests.uid(p_name), 'aal', p_aal)::text, false) $$;

-- p_sql が指定のSQLSTATEで拒否されること
create function tests.throws(p_label text, p_sql text, p_state text default '42501')
returns void language plpgsql as $$
begin
  execute p_sql;
  perform tests.record(p_label, false, '拒否されなかった');
exception when others then
  perform tests.record(p_label, sqlstate = p_state, sqlstate || ' ' || sqlerrm);
end $$;

create function tests.lives(p_label text, p_sql text) returns void language plpgsql as $$
begin
  execute p_sql;
  perform tests.record(p_label, true);
exception when others then
  perform tests.record(p_label, false, sqlstate || ' ' || sqlerrm);
end $$;

create function tests.eq(p_label text, p_sql text, p_expected bigint) returns void
language plpgsql as $$
declare v bigint;
begin
  execute p_sql into v;
  perform tests.record(p_label, v = p_expected, format('期待 %s, 実際 %s', p_expected, v));
exception when others then
  perform tests.record(p_label, false, sqlstate || ' ' || sqlerrm);
end $$;

grant usage on schema tests to anon, authenticated, service_role;
grant select on tests.users to anon, authenticated, service_role;
grant execute on all functions in schema tests to anon, authenticated, service_role;

insert into tests.users
select name, ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid
from unnest(array['admin','admin2','accountant','viewer','submitter','inactive',
                  'temp_pw','norole','dual']) with ordinality as t(name, n);
insert into auth.users select id from tests.users;
insert into public.profiles (id, display_name, active, is_admin, must_change_password)
select id, 'テスト' || name, name <> 'inactive', name in ('admin','admin2'), name = 'temp_pw'
from tests.users;
insert into accounting.member_roles (user_id, role)
select tests.uid(u), r from (values
  ('accountant','accountant'), ('viewer','viewer'), ('submitter','submitter'),
  ('inactive','accountant'), ('temp_pw','accountant'),
  ('dual','submitter'), ('dual','accountant')) v(u, r);
