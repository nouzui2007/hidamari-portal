-- 書き込みの許可と拒否
select tests.login('accountant'); set role authenticated;
select tests.throws('直接INSERT不可', $$insert into accounting.accounts (name, category) values ('x','asset')$$);
select tests.throws('直接UPDATE不可', $$update public.profiles set is_admin = true$$);
select tests.throws('直接DELETE不可', $$delete from accounting.member_roles$$);
select tests.lives('会計: 科目追加', $$select accounting.create_account('テスト科目','expense')$$);
select tests.lives('会計: 科目変更', $$select accounting.update_account(id,'テスト科目2','expense',false,false,true)
  from accounting.accounts where name = 'テスト科目'$$);
select tests.lives('会計: 会員追加', $$select accounting.create_member('架空 会員')$$);
select tests.lives('会計: 会員変更', $$select accounting.update_member(id,'架空 会員2') from accounting.members$$);
select tests.lives('会計: 事業者の取引先', $$select accounting.create_partner('架空商店','business',array['かくう'])$$);
select tests.lives('会計: 個人の取引先', $$select accounting.create_partner('架空 個人','individual','{}',
  (select id from accounting.members limit 1), tests.uid('submitter'))$$);
select tests.lives('会計: 取引先変更', $$select accounting.update_partner(id,'架空商店2','business','{}',null,null)
  from accounting.partners where kind = 'business'$$);
select tests.lives('会計: 活動追加', $$select accounting.create_activity('架空講座')$$);
select tests.lives('会計: 停止する活動', $$select accounting.update_activity(accounting.create_activity('旧講座'),'旧講座',true)$$);
select tests.lives('会計: 助成金追加と変更', $$select accounting.update_grant(accounting.create_grant('架空助成'),'架空助成2')$$);
-- 最初の1件も範囲外は拒否(上限は日本時間の今年+1)
select tests.throws('最初の年度: 2023は不可', 'select accounting.create_fiscal_year(2023)', '23514');
select tests.throws('最初の年度: 今年+2は不可', format('select accounting.create_fiscal_year(%s)',
  extract(year from now() at time zone 'Asia/Tokyo')::int + 2), '23514');
select tests.throws('年度の指定なしは不可', 'select accounting.create_fiscal_year(null)', '23514');
select tests.lives('会計: 年度作成', 'select accounting.create_fiscal_year(2027)');
select tests.eq('年度の期末はうるう日', $$select count(*) from accounting.fiscal_years
  where start_date = '2027-03-01' and end_date = '2028-02-29' and status = 'open'$$, 1);
select tests.throws('年度の重複は不可', 'select accounting.create_fiscal_year(2027)', '23505');
select tests.throws('区分の不正は不可', $$select accounting.create_account('y','other')$$, '23514');
select tests.throws('空の名称は不可', $$select accounting.create_activity('  ')$$, '23514');
select tests.throws('存在しない対象の変更', $$select accounting.update_member(-1,'z')$$, 'P0002');
select tests.throws('会計のみ: 権限変更不可', $$select accounting.set_user_roles(tests.uid('norole'),'{viewer}')$$);
select tests.throws('会計のみ: 管理者フラグ不可', $$select public.set_user_admin(tests.uid('norole'),true)$$);
select tests.throws('会計のみ: 利用停止不可', $$select public.set_user_active(tests.uid('norole'),false)$$);
select tests.throws('監査ログの直接追加不可', $$insert into accounting.audit_log (action, table_name) values ('x','y')$$);
select tests.throws('監査ログの削除不可', 'delete from accounting.audit_log');
select tests.eq('変更前後と操作者が残る', $$select count(*) from accounting.audit_log
  where table_name = 'accounting.accounts' and action = 'update' and actor_id = tests.uid('accountant')
    and old_value ->> 'name' = 'テスト科目' and new_value ->> 'name' = 'テスト科目2'$$, 1);
reset role;

select tests.login('submitter', 'aal1'); set role authenticated;
select tests.eq('提出者: 停止科目は出ない', $$select count(*) from accounting.list_account_names() where name = 'テスト科目2'$$, 0);
select tests.eq('提出者: 停止活動は出ない', 'select count(*) from accounting.list_activity_names()', 1);
select tests.eq('提出者: 事業者の取引先だけ', 'select count(*) from accounting.list_business_partner_names()', 1);
select tests.eq('提出者: 取引先テーブルは0件', 'select count(*) from accounting.partners', 0);
select tests.eq('提出者: 会員名簿は0件', 'select count(*) from accounting.members', 0);
reset role;

-- 科目の保護
select tests.login('accountant'); set role authenticated;
select tests.lives('code科目: 名称は変更できる', $$select accounting.update_account(id,'普通預金(架空)',category,is_cash,is_reconcilable,is_disabled)
  from accounting.accounts where code = 'bank_1'$$);
select tests.throws('code科目: 区分は変更不可', $$select accounting.update_account(id,name,'liability',false,is_reconcilable,is_disabled)
  from accounting.accounts where code = 'bank_1'$$, '23514');
select tests.throws('code科目: 現金預金は変更不可', $$select accounting.update_account(id,name,category,false,is_reconcilable,is_disabled)
  from accounting.accounts where code = 'bank_1'$$, '23514');
select tests.throws('code科目: 消込対象は変更不可', $$select accounting.update_account(id,name,category,is_cash,true,is_disabled)
  from accounting.accounts where code = 'bank_1'$$, '23514');
select tests.throws('code科目: 使用停止不可', $$select accounting.update_account(id,name,category,is_cash,is_reconcilable,true)
  from accounting.accounts where code = 'bank_1'$$, '23514');
select tests.throws('code科目: nullでも変更不可', $$select accounting.update_account(id,name,category,is_cash,is_reconcilable,null)
  from accounting.accounts where code = 'bank_1'$$, '23514');
select tests.throws('使用停止不可: ' || c, format($$select accounting.update_account(id,name,category,is_cash,is_reconcilable,true)
  from accounting.accounts where code = %L$$, c), '23514')
from unnest(array['cash','bank_1','bank_2','accounts_receivable','other_receivable',
                  'accounts_payable','net_assets_brought_forward']) c;
select tests.lives('ほかのcode科目: 使用停止と再開', format($$select accounting.update_account(id,name,category,is_cash,is_reconcilable,%L)
  from accounting.accounts where code = 'vehicle'$$, d)) from unnest(array[true, false]) d;
select tests.eq('再開後は有効', $$select count(*) from accounting.accounts where code = 'vehicle' and not is_disabled$$, 1);
select tests.throws('ほかのcode科目: 区分は変更不可', $$select accounting.update_account(id,name,'asset',is_cash,is_reconcilable,is_disabled)
  from accounting.accounts where code = 'vehicle'$$, '23514');
select tests.throws('ほかのcode科目: 消込対象は変更不可', $$select accounting.update_account(id,name,category,is_cash,true,is_disabled)
  from accounting.accounts where code = 'prepaid_expense'$$, '23514');
select tests.eq('初期科目はすべてcodeを持つ', 'select count(*) from accounting.accounts where code is not null', 46);
select tests.eq('追加した科目はcodeなし', $$select count(*) from accounting.accounts where name = 'テスト科目2' and code is null$$, 1);

-- 取引先の紐付け
select tests.throws('事業者に会員は紐付け不可', $$select accounting.create_partner('架空X','business','{}',
  (select id from accounting.members limit 1))$$, '23514');
select tests.throws('事業者に利用者は紐付け不可', $$select accounting.create_partner('架空X','business','{}',null,tests.uid('viewer'))$$, '23514');
select tests.throws('同じ会員は1件まで', $$select accounting.create_partner('架空X','individual','{}',
  (select id from accounting.members limit 1))$$, '23505');
select tests.throws('同じ利用者は1件まで', $$select accounting.create_partner('架空X','individual','{}',null,tests.uid('submitter'))$$, '23505');
select tests.lives('紐付けなしの個人は複数可', $$select accounting.create_partner(n,'individual') from unnest(array['架空Y','架空Z']) n$$);

-- 年度の連続(2027は作成済み)
select tests.throws('離れた後の年度は不可', 'select accounting.create_fiscal_year(2029)', '23514');
select tests.throws('離れた前の年度は不可', 'select accounting.create_fiscal_year(2025)', '23514');
select tests.lives('前の年度', 'select accounting.create_fiscal_year(2026)');
select tests.lives('さらに前の年度', 'select accounting.create_fiscal_year(2025)');
select tests.lives('翌年度まで続けて作れる', format('select accounting.create_fiscal_year(%s)', y))
  from generate_series(2028, extract(year from now() at time zone 'Asia/Tokyo')::int + 1) y;
select tests.throws('上限の次は不可', format('select accounting.create_fiscal_year(%s)',
  extract(year from now() at time zone 'Asia/Tokyo')::int + 2), '23514');
reset role;

-- 決算確定した年度の前には作れない(確定の関数はまだないので所有者が直接設定する)
update accounting.fiscal_years set status = 'closed' where year = 2025;
select tests.login('accountant'); set role authenticated;
select tests.throws('確定年度の前は不可', 'select accounting.create_fiscal_year(2024)', '23514');
reset role;
update accounting.fiscal_years set status = 'open' where year = 2025;
select tests.login('accountant'); set role authenticated;
select tests.lives('未確定なら前の年度を作れる', 'select accounting.create_fiscal_year(2024)');
reset role;

-- 科目の組み合わせ
select tests.login('accountant'); set role authenticated;
select tests.throws('現金預金かつ消込対象は不可', $$select accounting.create_account('架空口座','asset',true,true)$$, '23514');
select tests.throws('変更で現金預金かつ消込対象は不可', $$select accounting.update_account(id,name,'asset',true,true,false)
  from accounting.accounts where name = 'テスト科目2'$$, '23514');
select tests.throws('正味財産の科目は追加不可', $$select accounting.create_account('架空基金','net_asset')$$, '23514');
select tests.throws('正味財産への変更は不可', $$select accounting.update_account(id,name,'net_asset',false,false,false)
  from accounting.accounts where name = 'テスト科目2'$$, '23514');

-- 名称の前後の空白、タブ、改行
select tests.lives('作成時に前後を除く', q) from unnest(array[
  $$select accounting.create_account(E'\u3000 整形科目\t\r\n','expense')$$,
  $$select accounting.create_activity(E'\u3000 整形活動\t\r\n')$$,
  $$select accounting.create_grant(E'\u3000 整形助成\t\r\n')$$,
  $$select accounting.create_member(E'\u3000 整形会員\t\r\n')$$,
  $$select accounting.create_partner(E'\u3000 整形先\t\r\n','business',array[E'\u3000別名A ',null,'',E' \u3000\t','別名B'])$$]) q;
select tests.eq('整形された名称', $$select count(*) from (
  select name from accounting.accounts union all select name from accounting.activities
  union all select name from accounting.grants union all select name from accounting.members
  union all select name from accounting.partners) x
  where name in ('整形科目','整形活動','整形助成','整形会員','整形先')$$, 5);
select tests.eq('別名のNULLと空を除く', $$select count(*) from accounting.partners
  where name = '整形先' and aliases = array['別名A','別名B']$$, 1);
select tests.lives('変更時も整形する', q) from unnest(array[
  $$select accounting.update_account(id,E'整形科目2\u3000',category,false,false,false) from accounting.accounts where name='整形科目'$$,
  $$select accounting.update_activity(id,E'整形活動2\u3000',false) from accounting.activities where name='整形活動'$$,
  $$select accounting.update_grant(id,E'整形助成2\u3000') from accounting.grants where name='整形助成'$$,
  $$select accounting.update_member(id,E'整形会員2\u3000') from accounting.members where name='整形会員'$$,
  $$select accounting.update_partner(id,E'整形先2\u3000','business',null,null,null) from accounting.partners where name='整形先'$$]) q;
select tests.eq('変更後も整形された名称', $$select count(*) from (
  select name from accounting.accounts union all select name from accounting.activities
  union all select name from accounting.grants union all select name from accounting.members
  union all select name from accounting.partners) x
  where name in ('整形科目2','整形活動2','整形助成2','整形会員2','整形先2')$$, 5);
select tests.eq('別名の指定なしは空配列', $$select count(*) from accounting.partners where name='整形先2' and aliases='{}'$$, 1);
select tests.throws('全角空白だけの名称は不可', $$select accounting.create_member(E'\u3000\t')$$, '23514');

-- 同名
select tests.throws('空白違いの同名科目は不可', $$select accounting.create_account(E'現金\u3000','asset')$$, '23505');
select tests.throws('活動の同名は不可', $$select accounting.create_activity('整形活動2 ')$$, '23505');
select tests.throws('助成金の同名は不可', $$select accounting.create_grant(E'\u3000整形助成2')$$, '23505');
reset role;

-- テーブルの制約(関数を通さない書き込み)
select tests.throws('check: ' || t, format('update %s set %I = E''x\u3000''', t, c), '23514')
from (values ('public.profiles','display_name'), ('accounting.accounts','name'),
  ('accounting.members','name'), ('accounting.partners','name'),
  ('accounting.activities','name'), ('accounting.grants','name')) v(t, c);

-- 会計以外はマスタを書けない
do $$
declare
  who record;
  call text;
begin
  for who in select * from (values ('viewer','aal2'), ('submitter','aal1'), ('admin','aal2'),
      ('accountant','aal1'), ('inactive','aal2'), ('temp_pw','aal2'), ('norole','aal2')) v(name, aal)
  loop
    perform tests.login(who.name, who.aal);
    set local role authenticated;
    foreach call in array array[
      $q$create_account('n','asset')$q$,
      $q$update_account(1,'n','asset',false,false,false)$q$,
      $q$create_partner('n','business')$q$,
      $q$update_partner(1,'n','business','{}',null,null)$q$,
      $q$create_activity('n')$q$, $q$update_activity(1,'n',false)$q$,
      $q$create_grant('n')$q$, $q$update_grant(1,'n')$q$,
      $q$create_member('n')$q$, $q$update_member(1,'n')$q$,
      $q$create_fiscal_year(2030)$q$]
    loop
      perform tests.throws(who.name || '/' || who.aal || ': ' || call || ' 不可',
                           'select accounting.' || call);
    end loop;
    reset role;
  end loop;
end $$;

-- 利用者管理
select tests.login('admin', 'aal1'); set role authenticated;
select tests.throws('aal1管理者: 権限変更不可', $$select accounting.set_user_roles(tests.uid('norole'),'{viewer}')$$);
reset role;
select tests.login('admin'); set role authenticated;
select tests.throws('自分の権限は変更不可', $$select accounting.set_user_roles(tests.uid('admin'),'{accountant}')$$);
select tests.throws('自分の管理者フラグは変更不可', $$select public.set_user_admin(tests.uid('admin'),false)$$);
select tests.throws('自分の利用停止は不可', $$select public.set_user_active(tests.uid('admin'),false)$$);
select tests.throws('不正な権限名', $$select accounting.set_user_roles(tests.uid('norole'),'{owner}')$$, '23514');
select tests.throws('権限の指定なし', $$select accounting.set_user_roles(tests.uid('norole'),null)$$, '22004');
select tests.throws('存在しない利用者の権限', $$select accounting.set_user_roles(gen_random_uuid(),'{viewer}')$$, 'P0002');
select tests.throws('存在しない利用者の管理者フラグ', $$select public.set_user_admin(gen_random_uuid(),true)$$, 'P0002');
select tests.lives('管理者: 管理者フラグを付ける', $$select public.set_user_admin(tests.uid('norole'),true)$$);
select tests.eq('管理者は3人', 'select count(*) from public.profiles where is_admin', 3);
select tests.lives('管理者: 管理者フラグを外す', $$select public.set_user_admin(tests.uid('norole'),false)$$);
select tests.lives('管理者: 権限付与', $$select accounting.set_user_roles(tests.uid('norole'),'{viewer,submitter,viewer}')$$);
select tests.eq('付与された権限は2件', $$select count(*) from accounting.member_roles where user_id = tests.uid('norole')$$, 2);
select tests.lives('管理者: 権限を外す', $$select accounting.set_user_roles(tests.uid('norole'),'{}')$$);
select tests.eq('権限は0件', $$select count(*) from accounting.member_roles where user_id = tests.uid('norole')$$, 0);
select tests.lives('管理者: 利用停止', $$select public.set_user_active(tests.uid('viewer'),false)$$);
reset role;
select tests.login('viewer'); set role authenticated;
select tests.eq('停止後は参照できない', 'select count(*) from accounting.accounts', 0);
reset role;
select tests.eq('停止と権限削除が履歴に残る', $$select count(*) from accounting.audit_log
  where actor_id = tests.uid('admin') and
    ((table_name = 'public.profiles' and new_value ->> 'active' = 'false')
     or (table_name = 'accounting.member_roles' and action = 'delete'))$$, 3);

-- 所有者でも操作履歴は変更できない
select tests.throws('所有者: 履歴UPDATE不可', $$update accounting.audit_log set action = 'x'$$);
select tests.throws('所有者: 履歴DELETE不可', 'delete from accounting.audit_log');
select tests.throws('所有者: 履歴TRUNCATE不可', 'truncate accounting.audit_log');
set role service_role;
select tests.throws('service_role: profiles更新不可', 'update public.profiles set active = true');
select tests.throws('service_role: 履歴参照不可', 'select * from accounting.audit_log');
reset role;

-- 同時実行テスト(run.sh)の前提: 管理者は admin と admin2 の2人
select tests.eq('管理者は2人', 'select count(*) from public.profiles where is_admin', 2);
