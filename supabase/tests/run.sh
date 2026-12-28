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
select public.set_user_admin('$2', false);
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

# 帳簿の同時実行。最初の操作がトランザクションを開いたまま待つ間に、次の操作を流す
accountant=00000000-0000-0000-0000-000000000003
as_accountant() { # $1: 実行するSQL, $2: コミット前に待つ秒数
  cat <<SQL
begin;
select set_config('request.jwt.claims', '{"sub":"$accountant","aal":"aal2"}', true);
set local role authenticated;
$1;
select pg_sleep($2);
commit;
SQL
}
race() { # $1: ラベル, $2: 先の操作, $3: 後の操作, $4: 後の操作の期待 ok|denied
  as_accountant "$2" 2 | sql -o /dev/null &
  local pid=$! got=ok
  sleep 0.7
  as_accountant "$3" 0 | sql -o /dev/null 2>/dev/null || got=denied
  wait "$pid"
  echo "select tests.record('$1', '$got' = '$4');" | sql -o /dev/null
}
check() { echo "select tests.record('$1', ($2));" | sql -o /dev/null; }
entry() { # $1: 一意キー(省略時は自動), $2: 日付, $3: 借方, $4: 貸方
  local key="gen_random_uuid()"
  [ -n "$1" ] && key="'$1'"
  echo "select accounting.create_entry($key, '$2', tests.pair('$3','$4',100))"
}
last_line() { # $1: 発生日, $2: 借方/貸方
  sql -At -c "select l.id from accounting.journal_lines l join accounting.journal_entries e on e.id = l.entry_id
    where e.entry_date = '$1' and l.side = '$2' and l.account_id = tests.acc('accounts_receivable')"
}

for d in "2027-10-01 accounts_receivable sales" "2027-10-02 cash accounts_receivable" "2027-10-03 cash accounts_receivable"; do
  read -r date debit credit <<<"$d"
  as_accountant "$(entry '' "$date" "$debit" "$credit")" 0 | sql -o /dev/null
done
original=$(last_line 2027-10-01 debit)
pay1=$(last_line 2027-10-02 credit)
pay2=$(last_line 2027-10-03 credit)
race '同じ債権の二重消込は後が拒否' "select accounting.link_settlement($original, $pay1, 100)" \
  "select accounting.link_settlement($original, $pay2, 100)" denied
check '消込の合計は明細の金額以下' "select sum(amount) = 100 from accounting.settlements where original_line_id = $original"

key=20000000-0000-0000-0000-000000000001
race '二重送信は後が拒否' "$(entry $key 2027-10-04 cash bank_1)" "$(entry $key 2027-10-04 cash bank_1)" denied
check '二重送信でも伝票は1件' "select count(*) = 1 from accounting.journal_entries where idempotency_key = '$key'"

race '同時の登録は両方通る' "$(entry '' 2027-10-05 cash bank_1)" "$(entry '' 2027-10-05 cash bank_1)" ok
check '伝票番号は重複しない' "select count(distinct entry_number) = 2 from accounting.journal_entries where entry_date = '2027-10-05'"

race '締めの最中の登録は拒否' "select accounting.close_month('2027-11-01')" "$(entry '' 2027-11-10 cash bank_1)" denied
check '締めた月に伝票がない' "select count(*) = 0 from accounting.journal_entries where entry_date = '2027-11-10'"

race '登録の最中の締めは登録の後に通る' "$(entry '' 2027-12-10 cash bank_1)" "select accounting.close_month('2027-12-01')" ok
check '先の登録は残る' "select count(*) = 1 from accounting.journal_entries where entry_date = '2027-12-10'"

acct=$(as_accountant "select 'ID=' || accounting.create_account('架空競合科目','asset')" 0 | sql -At | sed -n 's/^ID=//p')
race '登録の最中の科目区分の変更は拒否' \
  "select accounting.create_entry(gen_random_uuid(), '2027-10-06', jsonb_build_array(
     jsonb_build_object('side','debit','account_id',$acct,'amount',1), tests.line('credit','cash',1)))" \
  "select accounting.update_account($acct, '架空競合科目', 'liability', false, false, false)" denied

# 消込と取消・締めの競合。日付ごとに債権と入金を用意する
setup_pair() { # $1: 債権の日付, $2: 入金の日付。original, pay, sale_id を設定する
  as_accountant "$(entry '' "$1" accounts_receivable sales)" 0 | sql -o /dev/null
  as_accountant "$(entry '' "$2" cash accounts_receivable)" 0 | sql -o /dev/null
  original=$(last_line "$1" debit)
  pay=$(last_line "$2" credit)
  sale_id=$(sql -At -c "select entry_id from accounting.journal_lines where id = $original")
}
linked() { echo "(select count(*) from accounting.settlements where original_line_id = $1)"; }

setup_pair 2028-01-01 2028-01-02
race '消込の最中の取消は拒否' "select accounting.link_settlement($original, $pay, 100)" \
  "select accounting.cancel_entry($sale_id, 1, '架空')" denied
check '消込が残り伝票は有効' "select $(linked $original) = 1 and status = 'active' from accounting.journal_entries where id = $sale_id"

setup_pair 2028-01-03 2028-01-04
race '取消の最中の消込は拒否' "select accounting.cancel_entry($sale_id, 1, '架空')" \
  "select accounting.link_settlement($original, $pay, 100)" denied
check '取消した伝票に消込がない' "select $(linked $original) = 0 and status = 'cancelled' from accounting.journal_entries where id = $sale_id"

setup_pair 2028-01-05 2028-01-06
race '消込の最中の締めは消込の後に通る' "select accounting.link_settlement($original, $pay, 100)" \
  "select accounting.close_month('2028-01-01')" ok
check '締めの前の消込は残る' "select $(linked $original) = 1"

setup_pair 2028-02-01 2028-02-02
race '締めの最中の消込は拒否' "select accounting.close_month('2028-02-01')" \
  "select accounting.link_settlement($original, $pay, 100)" denied
check '締めた月に消込がない' "select $(linked $original) = 0"

# 訂正と取消・訂正の競合
new_original() { # $1: 日付。sale_id を設定する
  as_accountant "$(entry '' "$1" cash bank_1)" 0 | sql -o /dev/null
  sale_id=$(sql -At -c "select id from accounting.journal_entries where entry_date = '$1'")
}
correct() { echo "select accounting.correct_entry($sale_id, 1, 0, gen_random_uuid(), '2027-08-25', tests.pair('bank_1','cash',100))"; }
corrections() { echo "(select count(*) from accounting.journal_entries where corrects_entry_id = $sale_id and status = 'active')"; }

new_original 2027-08-21
race '訂正の最中の取消は拒否' "$(correct)" "select accounting.cancel_entry($sale_id, 1, '架空')" denied
check '元は有効で訂正が1件' "select $(corrections) = 1 and status = 'active' from accounting.journal_entries where id = $sale_id"

new_original 2027-08-22
race '取消の最中の訂正は拒否' "select accounting.cancel_entry($sale_id, 1, '架空')" "$(correct)" denied
check '取消した元に訂正がない' "select $(corrections) = 0 and status = 'cancelled' from accounting.journal_entries where id = $sale_id"

new_original 2027-08-23
race '同時の訂正は後が拒否' "$(correct)" "$(correct)" denied
check '訂正は1件' "select $(corrections) = 1"

sql -At <<'SQL'
select 'NG: ' || label || coalesce(' (' || detail || ')', '') from tests.results where not passed order by id;
select format('合計 %s / 成功 %s / 失敗 %s', count(*), count(*) filter (where passed),
              count(*) filter (where not passed)) from tests.results;
SQL
[ "$(sql -At -c 'select count(*) from tests.results where not passed')" = 0 ]
