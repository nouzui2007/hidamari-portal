#!/usr/bin/env bash
# 一時的なPostgreSQLを起動し、スタブ、マイグレーション、テストを順に適用する。
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bin="${PG_BIN:-/usr/lib/postgresql/16/bin}"
dir="$(mktemp -d)"
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }
[ "$(id -u)" = 0 ] && chown postgres "$dir"
cd "$dir"
cleanup() {
  as_pg "$bin/pg_ctl" -D "$dir/data" -m immediate stop >/dev/null 2>&1 || true
  cd /
  rm -rf "$dir"
}
trap cleanup EXIT

as_pg "$bin/initdb" -D "$dir/data" -U postgres -A trust -E UTF8 --locale=C.UTF-8 >/dev/null
as_pg "$bin/pg_ctl" -D "$dir/data" -l "$dir/log" -w \
  -o "-k $dir -c listen_addresses=''" start >/dev/null
as_pg "$bin/createdb" -h "$dir" -U postgres test

sql() { as_pg "$bin/psql" -X -q -v ON_ERROR_STOP=1 -h "$dir" -U postgres -d test "$@"; }

sql < "$here/stub/supabase.sql"
for f in "$here"/../migrations/*.sql; do
  echo "apply $(basename "$f")"
  { echo "set role migrator;"; cat "$f"; } | sql --single-transaction
done
for f in "$here"/[0-9]*.sql; do
  echo "test $(basename "$f")"
  sql -o /dev/null < "$f"
done

# 管理者2人が同時に互いの管理者権限を外しても、1人は残ること
call() {
  cat <<SQL
begin;
select set_config('request.jwt.claims', '{"sub":"$1","aal":"aal2"}', true);
set local role authenticated;
select accounting.set_user_permissions('$2', '{}', false);
select pg_sleep($3);
commit;
SQL
}
a=00000000-0000-0000-0000-000000000001
b=00000000-0000-0000-0000-000000000002
call "$a" "$b" 2 | sql -o /dev/null &
first=$!
sleep 0.7
if call "$b" "$a" 0 | sql -o /dev/null 2>/dev/null; then second=ok; else second=denied; fi
wait "$first"
echo "select tests.record('同時に外し合うと後の操作は拒否', '$second' = 'denied');
select tests.record('管理者が1人残る', (select count(*) = 1 from public.profiles where is_admin));" \
  | sql -o /dev/null

sql -At <<'SQL'
select 'NG: ' || label || coalesce(' (' || detail || ')', '') from tests.results where not passed order by id;
select format('合計 %s / 成功 %s / 失敗 %s', count(*), count(*) filter (where passed),
              count(*) filter (where not passed)) from tests.results;
SQL
[ "$(sql -At -c 'select count(*) from tests.results where not passed')" = 0 ]
