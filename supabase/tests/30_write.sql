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
select tests.lives('会計: 年度作成', 'select accounting.create_fiscal_year(2027)');
select tests.eq('年度の期末はうるう日', $$select count(*) from accounting.fiscal_years
  where start_date = '2027-03-01' and end_date = '2028-02-29' and status = 'open'$$, 1);
select tests.throws('年度の重複は不可', 'select accounting.create_fiscal_year(2027)', '23505');
select tests.throws('区分の不正は不可', $$select accounting.create_account('y','other')$$, '23514');
select tests.throws('空の名称は不可', $$select accounting.create_activity('  ')$$, '23514');
select tests.throws('存在しない対象の変更', $$select accounting.update_member(-1,'z')$$, 'P0002');
select tests.throws('会計のみ: 権限変更不可', $$select accounting.set_user_permissions(tests.uid('norole'),'{viewer}',false)$$);
select tests.throws('会計のみ: 利用停止不可', $$select accounting.set_user_active(tests.uid('norole'),false)$$);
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
select tests.throws('aal1管理者: 権限変更不可', $$select accounting.set_user_permissions(tests.uid('norole'),'{viewer}',false)$$);
reset role;
select tests.login('admin'); set role authenticated;
select tests.throws('自分の権限は変更不可', $$select accounting.set_user_permissions(tests.uid('admin'),'{accountant}',true)$$);
select tests.throws('自分の利用停止は不可', $$select accounting.set_user_active(tests.uid('admin'),false)$$);
select tests.throws('不正な権限名', $$select accounting.set_user_permissions(tests.uid('norole'),'{owner}',false)$$, '23514');
select tests.throws('権限の指定なし', $$select accounting.set_user_permissions(tests.uid('norole'),null,false)$$, '22004');
select tests.lives('管理者: 権限付与', $$select accounting.set_user_permissions(tests.uid('norole'),'{viewer,submitter,viewer}',false)$$);
select tests.eq('付与された権限は2件', $$select count(*) from accounting.member_roles where user_id = tests.uid('norole')$$, 2);
select tests.lives('管理者: 権限を外す', $$select accounting.set_user_permissions(tests.uid('norole'),'{}',false)$$);
select tests.eq('権限は0件', $$select count(*) from accounting.member_roles where user_id = tests.uid('norole')$$, 0);
select tests.lives('管理者: 利用停止', $$select accounting.set_user_active(tests.uid('viewer'),false)$$);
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
