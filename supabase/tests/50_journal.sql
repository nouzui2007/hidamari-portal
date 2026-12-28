-- 伝票、消込、締め(すべて架空データ)

-- 明細を組み立てる補助
create function tests.acc(p_code text) returns bigint language sql stable security definer as
$$ select id from accounting.accounts where code = p_code $$;
create table tests.fx (name text primary key, id bigint not null);
grant select, insert, update on tests.fx to authenticated;
create function tests.fx(p_name text) returns bigint language sql stable security definer as
$$ select id from tests.fx where name = p_name $$;

create function tests.line(p_side text, p_code text, p_amount numeric, p_extra jsonb default '{}')
returns jsonb language sql stable security definer as $$
  select jsonb_build_object('side', p_side, 'account_id', tests.acc(p_code), 'amount', p_amount)
    || case when p_code in ('sales', 'supplies', 'misc_income') then '{"business_category":"profit"}'::jsonb
            when p_code in ('accounts_receivable', 'accounts_payable', 'advance_received')
              then jsonb_build_object('partner_id', tests.fx('partner'))
            else '{}'::jsonb end
    || p_extra
$$;
-- 借方と貸方の1行ずつ
create function tests.pair(p_debit text, p_credit text, p_amount numeric, p_extra jsonb default '{}')
returns jsonb language sql stable security definer as $$
  select jsonb_build_array(tests.line('debit', p_debit, p_amount), tests.line('credit', p_credit, p_amount) || p_extra)
$$;
-- 伝票の指定の側の明細ID
create function tests.lid(p_name text, p_side text) returns bigint language sql stable security definer as $$
  select min(id) from accounting.journal_lines where entry_id = tests.fx(p_name) and side = p_side
$$;
create function tests.ver(p_name text) returns integer language sql stable security definer as
$$ select version from accounting.journal_entries where id = tests.fx(p_name) $$;
grant execute on all functions in schema tests to anon, authenticated, service_role;

insert into tests.fx select 'partner', min(id) from accounting.partners;
insert into tests.fx select 'partner2', max(id) from accounting.partners;

-- 登録
select tests.login('accountant'); set role authenticated;
select tests.lives('売掛金の計上', $$insert into tests.fx select 'sale', accounting.create_entry(
  '10000000-0000-0000-0000-000000000001', '2027-04-10', tests.pair('accounts_receivable','sales',1000))$$);
select tests.eq('伝票番号は1から', $$select entry_number from accounting.journal_entries where id = tests.fx('sale')$$, 1);
select tests.throws('同じ一意キーは不可', $$select accounting.create_entry(
  '10000000-0000-0000-0000-000000000001', '2027-04-10', tests.pair('cash','sales',1))$$, '23505');
select tests.throws('一意キーは必須', $$select accounting.create_entry(null, '2027-04-10', tests.pair('cash','sales',1))$$, '22004');
select tests.throws('貸借不一致は不可', $$select accounting.create_entry(gen_random_uuid(), '2027-04-10',
  jsonb_build_array(tests.line('debit','cash',100), tests.line('credit','sales',99)))$$, '23514');
select tests.throws('片側だけは不可', $$select accounting.create_entry(gen_random_uuid(), '2027-04-10',
  jsonb_build_array(tests.line('debit','cash',100)))$$, '23514');
select tests.throws('明細なしは不可: ' || coalesce(x, 'null'),
  format('select accounting.create_entry(gen_random_uuid(), ''2027-04-10'', %L::jsonb)', x), '23514')
from unnest(array['[]', '{}', '[1]', null]) x;
select tests.throws('金額が不正: ' || a, format($$select accounting.create_entry(gen_random_uuid(), '2027-04-10',
  '[{"side":"debit","account_id":%s,"amount":%s},{"side":"credit","account_id":%s,"amount":%s}]'::jsonb)$$,
  tests.acc('cash'), a, tests.acc('bank_1'), a), '23514')
from unnest(array['0', '-1', '1.5', '100.0', '"100"', 'null']) a;
select tests.throws('事業区分は必須', $$select accounting.create_entry(gen_random_uuid(), '2027-04-10',
  tests.pair('cash','sales',1,'{"business_category":"unassigned"}'))$$, '23514');
select tests.throws('事業区分の省略も不可', $$select accounting.create_entry(gen_random_uuid(), '2027-04-10',
  jsonb_build_array(tests.line('debit','cash',1),
    jsonb_build_object('side','credit','account_id',tests.acc('sales'),'amount',1)))$$, '23514');
select tests.throws('債権債務は取引先必須', $$select accounting.create_entry(gen_random_uuid(), '2027-04-10',
  tests.pair('cash','accounts_receivable',1,'{"partner_id":null}'))$$, '23514');
select tests.throws('登録で消込は指定できない', $$select accounting.create_entry(gen_random_uuid(), '2027-04-10',
  tests.pair('cash','accounts_receivable',1,'{"settles":[]}'))$$, '23514');
select tests.throws('年度のない日付は不可', $$select accounting.create_entry(gen_random_uuid(), '2040-04-01',
  tests.pair('cash','bank_1',1))$$, '23514');
select tests.throws('切替確定前は2027-02-28以前を拒否', $$select accounting.create_entry(gen_random_uuid(),
  '2027-02-28', tests.pair('cash','bank_1',1))$$, '23514');
select tests.lives('3月1日は登録できる', $$insert into tests.fx select 'march', accounting.create_entry(
  gen_random_uuid(), '2027-03-01', tests.pair('cash','bank_1',5))$$);
select tests.eq('失敗した登録は番号を使わない',
  $$select entry_number from accounting.journal_entries where id = tests.fx('march')$$, 2);
select tests.throws('直接INSERT不可', $$insert into accounting.journal_entries (fiscal_year_id) values (1)$$);
select tests.throws('直接DELETE不可', 'delete from accounting.journal_lines');

-- 使用済み科目
select tests.lives('架空の科目', $$insert into tests.fx select 'acct', accounting.create_account('架空経費','expense')$$);
select tests.lives('未使用なら区分を変更できる', $$select accounting.update_account(tests.fx('acct'),'架空経費','asset',false,false,false)$$);
select tests.lives('区分を戻す', $$select accounting.update_account(tests.fx('acct'),'架空経費','expense',false,false,false)$$);
select tests.lives('架空の科目を使う', $$select accounting.create_entry(gen_random_uuid(), '2027-03-02',
  jsonb_build_array(jsonb_build_object('side','debit','account_id',tests.fx('acct'),'amount',1,'business_category','common'),
                    tests.line('credit','cash',1)))$$);
select tests.throws('使用済みは区分を変更不可', $$select accounting.update_account(tests.fx('acct'),'架空経費','asset',false,false,false)$$, '23514');
select tests.throws('使用済みは現金預金を変更不可', $$select accounting.update_account(tests.fx('acct'),'架空経費','expense',true,false,false)$$, '23514');
select tests.throws('使用済みは消込対象を変更不可', $$select accounting.update_account(tests.fx('acct'),'架空経費','expense',false,true,false)$$, '23514');
select tests.lives('使用済みでも名称と使用停止は可', $$select accounting.update_account(tests.fx('acct'),'架空経費2','expense',false,false,true)$$);

-- 変更と版番号
select tests.lives('変更', $$select accounting.update_entry(tests.fx('march'), 1, '2027-03-03', tests.pair('cash','bank_1',7))$$);
select tests.eq('版番号が上がる', $$select tests.ver('march')$$, 2);
select tests.throws('古い版は競合', $$select accounting.update_entry(tests.fx('march'), 1, '2027-03-03', tests.pair('cash','bank_1',8))$$, 'PT409');
select tests.throws('古い版の取消も競合', $$select accounting.cancel_entry(tests.fx('march'), 1, '理由')$$, 'PT409');
select tests.throws('変更でも貸借一致', $$select accounting.update_entry(tests.fx('march'), 2, '2027-03-03',
  jsonb_build_array(tests.line('debit','cash',7)))$$, '23514');
select tests.throws('他の伝票の明細IDは不可', $$select accounting.update_entry(tests.fx('march'), 2, '2027-03-03',
  tests.pair('cash','bank_1',7, jsonb_build_object('id', tests.lid('sale','debit'))))$$, '23514');
select tests.throws('取消の理由は必須', $$select accounting.cancel_entry(tests.fx('march'), 2, E' \u3000')$$, '23514');
select tests.lives('取消', $$select accounting.cancel_entry(tests.fx('march'), 2, '架空の理由')$$);
select tests.throws('取消後は変更不可', $$select accounting.update_entry(tests.fx('march'), 3, '2027-03-03', tests.pair('cash','bank_1',7))$$, '23514');
select tests.throws('取消後は訂正不可', $$select accounting.correct_entry(tests.fx('march'), 3, gen_random_uuid(), '2027-03-03', tests.pair('cash','bank_1',7))$$, '23514');

-- 消込 (a) 入出金と同時
select tests.lives('一部入金', $$insert into tests.fx select 'recv1', accounting.register_settlement_entry(
  '10000000-0000-0000-0000-000000000002', '2027-05-10', tests.pair('bank_1','accounts_receivable',400,
  jsonb_build_object('settles', jsonb_build_array(jsonb_build_object('line_id', tests.lid('sale','debit'), 'amount', 400)))))$$);
select tests.eq('元の明細は借方側', $$select count(*) from accounting.settlements
  where original_line_id = tests.lid('sale','debit') and settling_line_id = tests.lid('recv1','credit') and amount = 400$$, 1);
select tests.throws('二重送信', $$select accounting.register_settlement_entry(
  '10000000-0000-0000-0000-000000000002', '2027-05-10', tests.pair('bank_1','accounts_receivable',400,
  jsonb_build_object('settles', jsonb_build_array(jsonb_build_object('line_id', tests.lid('sale','debit'), 'amount', 400)))))$$, '23505');
select tests.throws('同時登録: ' || label, format($$select accounting.register_settlement_entry(gen_random_uuid(), '2027-05-10',
  tests.pair('bank_1','accounts_receivable',%s, jsonb_build_object(%s)))$$, amount, extra), '23514')
from (values
  ('残額を超える', 700, $q$'settles', jsonb_build_array(jsonb_build_object('line_id', tests.lid('sale','debit'), 'amount', 601))$q$),
  ('決済側の明細を超える', 100, $q$'settles', jsonb_build_array(jsonb_build_object('line_id', tests.lid('sale','debit'), 'amount', 101))$q$),
  ('金額が小数', 100, $q$'settles', jsonb_build_array(jsonb_build_object('line_id', tests.lid('sale','debit'), 'amount', 1.5))$q$),
  ('取引先が違う', 100, $q$'partner_id', tests.fx('partner2'), 'settles', jsonb_build_array(jsonb_build_object('line_id', tests.lid('sale','debit'), 'amount', 100))$q$),
  ('消込の指定なし', 100, $q$'note', 'x'$q$)) v(label, amount, extra);
select tests.eq('失敗した同時登録は伝票も残らない', $$select count(*) from accounting.journal_entries where source = 'settlement'$$, 1);

-- 消込済みは変更・取消できない
select tests.throws('消込済みは取消不可', $$select accounting.cancel_entry(tests.fx('sale'), 1, '理由')$$, '23514');
select tests.throws('消込済みは変更不可: ' || label, format($$select accounting.update_entry(tests.fx('sale'), 1, '2027-04-10',
  jsonb_build_array(tests.line('debit','%s',%s, jsonb_build_object('id', tests.lid('sale','debit')) || %s),
    tests.line('credit','sales',%s, jsonb_build_object('id', tests.lid('sale','credit')))))$$, code, amt, extra, amt), '23514')
from (values ('金額','accounts_receivable',999,$q$'{}'::jsonb$q$),
             ('科目','cash',1000,$q$'{}'::jsonb$q$),
             ('取引先','accounts_receivable',1000,$q$jsonb_build_object('partner_id', tests.fx('partner2'))$q$),
             ('貸借','accounts_receivable',1000,$q$'{"side":"credit"}'::jsonb$q$)) v(label, code, amt, extra);
select tests.throws('消込済みの明細は削除不可', $$select accounting.update_entry(tests.fx('sale'), 1, '2027-04-10',
  tests.pair('accounts_receivable','sales',1000))$$, '23514');
select tests.lives('消込済みでも備考と区分は変更できる', $$select accounting.update_entry(tests.fx('sale'), 1, '2027-04-10',
  jsonb_build_array(tests.line('debit','accounts_receivable',1000, jsonb_build_object('id', tests.lid('sale','debit'), 'note','架空の備考')),
    tests.line('credit','sales',1000, jsonb_build_object('id', tests.lid('sale','credit'), 'business_category','common'))))$$);

-- 消込 (b) 既存の明細
select tests.lives('訂正仕訳(元の伝票を参照)', $$insert into tests.fx select 'fix', accounting.correct_entry(tests.fx('sale'),
  tests.ver('sale'), gen_random_uuid(), '2027-05-20', tests.pair('sales','accounts_receivable',600))$$);
select tests.eq('訂正元が残る', $$select count(*) from accounting.journal_entries
  where id = tests.fx('fix') and corrects_entry_id = tests.fx('sale')$$, 1);
select tests.lives('引数の順によらず対応付ける', $$insert into tests.fx select 'st', accounting.link_settlement(
  tests.lid('fix','credit'), tests.lid('sale','debit'), 500)$$);
select tests.eq('向きはそろう', $$select count(*) from accounting.settlements
  where id = tests.fx('st') and original_line_id = tests.lid('sale','debit')$$, 1);
select tests.throws('同じ組の二重送信は不可', $$select accounting.link_settlement(tests.lid('sale','debit'), tests.lid('fix','credit'), 50)$$, '23505');
select tests.throws('同じ側は不可', $$select accounting.link_settlement(tests.lid('recv1','credit'), tests.lid('fix','credit'), 1)$$, '23514');
select tests.throws('科目が違う', $$select accounting.link_settlement(tests.lid('sale','debit'), tests.lid('sale','credit'), 1)$$, '23514');
select tests.throws('消込対象でない科目', $$select accounting.link_settlement(tests.lid('recv1','debit'), tests.lid('march','credit'), 1)$$, '23514');
select tests.throws('金額0は不可', $$select accounting.link_settlement(tests.lid('sale','debit'), tests.lid('fix','credit'), 0)$$, '23514');
select tests.throws('存在しない明細', $$select accounting.link_settlement(tests.lid('sale','debit'), -1, 1)$$, 'P0002');

-- 未収未払一覧(sale 1000 / 5/10に400 / 5/20の訂正600のうち500)
select tests.eq('基準日前は一覧にない', $$select count(*) from accounting.list_open_items('2027-04-09')$$, 0);
select tests.eq('消込日より前は全額', $$select remaining_amount from accounting.list_open_items('2027-05-09')$$, 1000);
select tests.eq('入金後', $$select remaining_amount from accounting.list_open_items('2027-05-19')$$, 600);
select tests.eq('訂正の消込後', $$select sum(case side when 'debit' then remaining_amount else -remaining_amount end)::bigint
  from accounting.list_open_items('2027-05-31')$$, 0);
select tests.eq('残額は借方100と貸方100', $$select count(*) from accounting.list_open_items('2027-05-31') where remaining_amount = 100$$, 2);
select tests.lives('解除', $$select accounting.unlink_settlement(tests.fx('st'))$$);
select tests.eq('解除後は残額が戻る', $$select sum(remaining_amount)::bigint from accounting.list_open_items('2027-05-31')$$, 1200);
select tests.eq('解除は履歴に残る', $$select count(*) from accounting.audit_log
  where table_name = 'accounting.settlements' and action = 'delete' and (old_value ->> 'id')::bigint = tests.fx('st')$$, 1);
select tests.throws('解除済みの解除', $$select accounting.unlink_settlement(tests.fx('st'))$$, 'P0002');
select tests.lives('対応付け直し', $$update tests.fx set id = accounting.link_settlement(
  tests.lid('sale','debit'), tests.lid('fix','credit'), 500) where name = 'st'$$);

-- 締め(5月)
select tests.lives('締めの外の伝票', $$insert into tests.fx select 'early5', accounting.create_entry(
  gen_random_uuid(), '2027-04-15', tests.pair('cash','bank_1',1))$$);
select tests.lives('5月を締める', $$select accounting.close_month('2027-05-15')$$);
select tests.throws('二重の締め', $$select accounting.close_month('2027-05-01')$$, '23505');
select tests.throws('締め月: ' || label, q, '23514') from (values
  ('登録', $$select accounting.create_entry(gen_random_uuid(), '2027-05-31', tests.pair('cash','bank_1',1))$$),
  ('変更', $$select accounting.update_entry(tests.fx('fix'), 1, '2027-05-20', tests.pair('sales','accounts_receivable',600))$$),
  ('締め月へ日付変更', $$select accounting.update_entry(tests.fx('early5'), 1, '2027-05-01', '[]')$$),
  ('締め月から日付変更', $$select accounting.update_entry(tests.fx('fix'), 1, '2027-06-01', '[]')$$),
  ('取消', $$select accounting.cancel_entry(tests.fx('fix'), 1, '理由')$$),
  ('対応付け', $$select accounting.link_settlement(tests.lid('sale','debit'), tests.lid('fix','credit'), 1)$$),
  ('解除', $$select accounting.unlink_settlement(tests.fx('st'))$$)) v(label, q);
select tests.lives('元が締め月でも翌月に消込できる', $$select accounting.register_settlement_entry(gen_random_uuid(), '2027-06-01',
  tests.pair('bank_1','accounts_receivable',100, jsonb_build_object('settles',
    jsonb_build_array(jsonb_build_object('line_id', tests.lid('sale','debit'), 'amount', 100)))))$$);
select tests.lives('締め月の伝票の訂正は当月に登録', $$select accounting.correct_entry(tests.fx('fix'),
  tests.ver('fix'), gen_random_uuid(), '2027-06-02', tests.pair('cash','bank_1',1))$$);
select tests.throws('解除の理由は必須', $$select accounting.reopen_month('2027-05-01', '')$$, '23514');
select tests.throws('締めていない月の解除', $$select accounting.reopen_month('2027-06-01', '理由')$$, 'P0002');
select tests.lives('解除', $$select accounting.reopen_month('2027-05-01', '架空の理由')$$);
select tests.eq('解除の理由が残る', $$select count(*) from accounting.month_closings
  where reopen_reason = '架空の理由' and reopened_by = tests.uid('accountant')$$, 1);
select tests.lives('締め直し', $$select accounting.close_month('2027-05-01')$$);
select tests.lives('締め直しを解除', $$select accounting.reopen_month('2027-05-01', '架空の理由2')$$);

-- 相手側の発生日が変わると消込日が締め月に入る・出る場合は拒否
select tests.login('accountant'); set role authenticated;
select tests.lives('7月の売上', $$insert into tests.fx select 'jul', accounting.create_entry(gen_random_uuid(), '2027-07-10',
  tests.pair('accounts_receivable','sales',50))$$);
select tests.lives('6月の前受', $$insert into tests.fx select 'jun', accounting.create_entry(gen_random_uuid(), '2027-06-10',
  tests.pair('bank_1','accounts_receivable',50))$$);
select tests.lives('消込日は7/10', $$select accounting.link_settlement(tests.lid('jul','debit'), tests.lid('jun','credit'), 50)$$);
select tests.lives('7月を締める', $$select accounting.close_month('2027-07-01')$$);
select tests.lives('消込日が変わらない日付変更は可', $$select accounting.update_entry(tests.fx('jun'), 1, '2027-06-11',
  jsonb_build_array(tests.line('debit','bank_1',50, jsonb_build_object('id', tests.lid('jun','debit'))),
    tests.line('credit','accounts_receivable',50, jsonb_build_object('id', tests.lid('jun','credit')))))$$);
select tests.throws('締めた消込日を動かす日付変更は不可', $$select accounting.update_entry(tests.fx('jun'), 2, '2027-08-01',
  jsonb_build_array(tests.line('debit','bank_1',50, jsonb_build_object('id', tests.lid('jun','debit'))),
    tests.line('credit','accounts_receivable',50, jsonb_build_object('id', tests.lid('jun','credit')))))$$, '23514');
select tests.lives('7月の解除', $$select accounting.reopen_month('2027-07-01', '架空')$$);
reset role;

-- 切替確定後、年度またぎ
update accounting.fiscal_years set switchover_confirmed = true where year = 2026;
select tests.login('accountant'); set role authenticated;
select tests.lives('切替確定後は2月も登録できる', $$insert into tests.fx select 'feb', accounting.create_entry(
  gen_random_uuid(), '2027-02-15', tests.pair('cash','bank_1',3))$$);
select tests.eq('番号は年度ごと', $$select entry_number from accounting.journal_entries where id = tests.fx('feb')$$, 1);
select tests.throws('年度またぎの日付変更は不可', $$select accounting.update_entry(tests.fx('feb'), 1, '2027-03-15', tests.pair('cash','bank_1',3))$$, '23514');
select tests.lives('2月の架空の締め', $$select accounting.close_month('2027-02-01')$$);
reset role;

-- 決算確定
update accounting.fiscal_years set status = 'closed' where year = 2026;
select tests.login('accountant'); set role authenticated;
select tests.throws('決算確定: ' || label, q, '23514') from (values
  ('登録', $$select accounting.create_entry(gen_random_uuid(), '2027-01-15', tests.pair('cash','bank_1',1))$$),
  ('変更', $$select accounting.update_entry(tests.fx('feb'), 1, '2027-02-15', tests.pair('cash','bank_1',3))$$),
  ('取消', $$select accounting.cancel_entry(tests.fx('feb'), 1, '理由')$$)) v(label, q);
select tests.throws('決算確定年度の解除は会計だけでは不可', $$select accounting.reopen_month('2027-02-01', '理由')$$, '23514');
reset role;
insert into accounting.member_roles values (tests.uid('admin'), 'accountant');
select tests.login('admin'); set role authenticated;
select tests.throws('会計かつ管理者でも解除できない', $$select accounting.reopen_month('2027-02-01', '架空の理由')$$, '23514');
reset role;
delete from accounting.member_roles where user_id = tests.uid('admin');
update accounting.fiscal_years set status = 'open' where year = 2026;

-- 移行データ(専用経路の代わりに所有者が直接書く)
update accounting.fiscal_years set switchover_confirmed = false where year = 2026;
update accounting.fiscal_years set status = 'closed' where year = 2025;
begin;
with e as (
  insert into accounting.journal_entries (fiscal_year_id, entry_number, entry_date, source, is_migrated)
  select id, 1, '2025-04-01', 'migration', true from accounting.fiscal_years where year = 2025 returning id)
insert into tests.fx select 'mig', id from e;
insert into accounting.journal_lines (entry_id, line_no, side, account_id, amount, partner_id) values
  (tests.fx('mig'), 1, 'debit', tests.acc('accounts_receivable'), 20, tests.fx('partner')),
  (tests.fx('mig'), 2, 'credit', tests.acc('sales'), 20, null);
with e as (
  insert into accounting.journal_entries (fiscal_year_id, entry_number, entry_date, source, is_migrated)
  select id, 2, '2025-05-01', 'migration', true from accounting.fiscal_years where year = 2025 returning id)
insert into tests.fx select 'mig2', id from e;
insert into accounting.journal_lines (entry_id, line_no, side, account_id, amount, partner_id) values
  (tests.fx('mig2'), 1, 'debit', tests.acc('cash'), 20, null),
  (tests.fx('mig2'), 2, 'credit', tests.acc('accounts_receivable'), 20, tests.fx('partner'));
commit;
select tests.lives('移行経路: 決算確定年度でも消込を登録できる', $$insert into accounting.settlements
  (original_line_id, settling_line_id, amount) values (tests.lid('mig','debit'), tests.lid('mig2','credit'), 5)$$);
update accounting.fiscal_years set status = 'open' where year = 2025;
select tests.login('accountant'); set role authenticated;
select tests.throws('切替確定前の移行データ: ' || label, q, '23514') from (values
  ('変更', $$select accounting.update_entry(tests.fx('mig'), 1, '2025-04-01', tests.pair('accounts_receivable','sales',20))$$),
  ('取消', $$select accounting.cancel_entry(tests.fx('mig'), 1, '理由')$$),
  ('訂正', $$select accounting.correct_entry(tests.fx('mig'), 1, gen_random_uuid(), '2027-06-20', tests.pair('cash','bank_1',1))$$),
  ('対応付け', $$select accounting.link_settlement(tests.lid('mig','debit'), tests.lid('fix','credit'), 1)$$),
  ('解除', $$select accounting.unlink_settlement((select id from accounting.settlements where amount = 5))$$)) v(label, q);
reset role;

-- どの経路でも崩せない整合性(所有者の直接書き込み)
select tests.throws('所有者: 貸借不一致は不可', $q$do $$ begin
  update accounting.journal_lines set amount = amount + 1 where id = tests.lid('feb','debit');
  set constraints all immediate; end $$ $q$, '23514');
select tests.throws('所有者: 通常の伝票は削除不可', $$delete from accounting.journal_entries where id = tests.fx('feb')$$, '23514');
select tests.throws('所有者: 通常の伝票は未区分不可', $$update accounting.journal_lines set business_category = 'unassigned'
  where id = tests.lid('sale','credit')$$, '23514');
select tests.throws('所有者: 消込の上限超過は不可', $$insert into accounting.settlements (original_line_id, settling_line_id, amount)
  values (tests.lid('mig','debit'), tests.lid('jun','credit'), 1)$$, '23514');
select tests.throws('所有者: 消込の変更は不可', 'update accounting.settlements set amount = 1', '23514');
select tests.throws('所有者: 全削除は不可', 'truncate accounting.settlements', '23514');
select tests.throws('所有者: 切替確定後は移行伝票も削除不可', $q$do $$ begin
  update accounting.fiscal_years set switchover_confirmed = true where year = 2026;
  delete from accounting.journal_entries where id = tests.fx('mig'); end $$ $q$, '23514');
select tests.lives('移行経路: 切替確定前は移行データを全消去できる', $q$do $$ begin
  delete from accounting.settlements where original_line_id = tests.lid('mig','debit');
  delete from accounting.journal_lines where entry_id in (tests.fx('mig'), tests.fx('mig2'));
  delete from accounting.journal_entries where is_migrated;
  set constraints all immediate; end $$ $q$);

-- 訂正伝票がある元の伝票
select tests.login('accountant'); set role authenticated;
select tests.lives('元の伝票', $$insert into tests.fx select 'org', accounting.create_entry(
  gen_random_uuid(), '2027-09-01', tests.pair('cash','bank_1',30))$$);
select tests.lives('その訂正', $$insert into tests.fx select 'org_fix', accounting.correct_entry(
  tests.fx('org'), 1, gen_random_uuid(), '2027-09-02', tests.pair('bank_1','cash',30))$$);
select tests.throws('訂正のある伝票は取消不可', $$select accounting.cancel_entry(tests.fx('org'), tests.ver('org'), '理由')$$, '23514');
select tests.throws('訂正のある伝票は変更不可', $$select accounting.update_entry(tests.fx('org'), tests.ver('org'), '2027-09-01',
  tests.pair('cash','bank_1',31))$$, '23514');
reset role;
select tests.throws('所有者: 訂正のある伝票は変更不可', $$update accounting.journal_entries set entry_date = '2027-09-03'
  where id = tests.fx('org')$$, '23514');
select tests.throws('所有者: 訂正のある伝票の明細は変更不可', $$update accounting.journal_lines set note = 'x'
  where entry_id = tests.fx('org')$$, '23514');
select tests.throws('所有者: 訂正のある伝票の明細は削除不可', $$delete from accounting.journal_lines
  where entry_id = tests.fx('org')$$, '23514');
select tests.login('accountant'); set role authenticated;
select tests.lives('訂正を取消す', $$select accounting.cancel_entry(tests.fx('org_fix'), 1, '架空')$$);
select tests.lives('訂正がなくなれば元を取消せる', $$select accounting.cancel_entry(tests.fx('org'), tests.ver('org'), '架空')$$);

-- 使用停止の科目と活動
select tests.lives('架空の科目と活動', $$insert into tests.fx values
  ('off_acct', accounting.create_account('架空停止科目','asset',false,true)),
  ('off_act', accounting.create_activity('架空停止活動'))$$);
reset role;
create function tests.off_lines(p_note text, p_ids boolean) returns jsonb language sql stable security definer as $$
  select jsonb_build_array(
    jsonb_build_object('side','debit','account_id',tests.fx('off_acct'),'amount',40,
      'partner_id',tests.fx('partner'),'activity_id',tests.fx('off_act'),'note',p_note)
      || case when p_ids then jsonb_build_object('id', tests.lid('off','debit')) else '{}' end,
    tests.line('credit','cash',40)
      || case when p_ids then jsonb_build_object('id', tests.lid('off','credit')) else '{}' end)
$$;
grant execute on function tests.off_lines(text, boolean) to authenticated;
select tests.login('accountant'); set role authenticated;
select tests.lives('停止前は使える', $$insert into tests.fx select 'off', accounting.create_entry(
  gen_random_uuid(), '2027-09-05', tests.off_lines('', false))$$);
select tests.lives('停止する', $$select accounting.update_account(tests.fx('off_acct'),'架空停止科目','asset',false,true,true),
  accounting.update_activity(tests.fx('off_act'),'架空停止活動',true)$$);
select tests.throws('停止科目は新規の明細で不可', $$select accounting.create_entry(gen_random_uuid(), '2027-09-06',
  jsonb_build_array(jsonb_build_object('side','debit','account_id',tests.fx('off_acct'),'amount',1,'partner_id',tests.fx('partner')),
    tests.line('credit','cash',1)))$$, '23514');
select tests.throws('停止活動は新規の明細で不可', $$select accounting.create_entry(gen_random_uuid(), '2027-09-06',
  tests.pair('cash','bank_1',1, jsonb_build_object('activity_id', tests.fx('off_act'))))$$, '23514');
select tests.throws('停止科目へ変える明細は不可', $$select accounting.update_entry(tests.fx('off'), 1, '2027-09-05',
  jsonb_build_array(
    (tests.off_lines('', true) -> 0),
    (tests.off_lines('', true) -> 1) || jsonb_build_object('account_id', tests.fx('off_acct'), 'partner_id', tests.fx('partner'))))$$, '23514');
select tests.throws('停止活動へ変える明細は不可', $$select accounting.update_entry(tests.fx('off'), 1, '2027-09-05',
  jsonb_build_array(
    (tests.off_lines('', true) -> 0),
    (tests.off_lines('', true) -> 1) || jsonb_build_object('activity_id', tests.fx('off_act'))))$$, '23514');
select tests.lives('科目・活動を変えない明細は変更できる', $$select accounting.update_entry(tests.fx('off'), 1,
  '2027-09-05', tests.off_lines('架空の備考', true))$$);
select tests.lives('停止科目の債権は消込できる', $$select accounting.register_settlement_entry(gen_random_uuid(), '2027-09-07',
  jsonb_build_array(tests.line('debit','cash',40),
    jsonb_build_object('side','credit','account_id',tests.fx('off_acct'),'amount',40,'partner_id',tests.fx('partner'),
      'settles', jsonb_build_array(jsonb_build_object('line_id', tests.lid('off','debit'), 'amount', 40)))))$$);
select tests.throws('空の settles では停止科目を使えない', $$select accounting.register_settlement_entry(gen_random_uuid(), '2027-09-07',
  jsonb_build_array(tests.line('debit','cash',1),
    jsonb_build_object('side','credit','account_id',tests.fx('off_acct'),'amount',1,'partner_id',tests.fx('partner'),
      'settles', '[]'::jsonb)))$$, '23514');
reset role;

-- 停止科目・活動: 消込の行と訂正の例外
select tests.login('accountant'); set role authenticated;
select tests.lives('別の停止科目と活動', $$insert into tests.fx values
  ('off_acct2', accounting.create_account('架空停止科目2','expense')),
  ('off_act2', accounting.create_activity('架空停止活動2'))$$);
select tests.lives('停止する2', $$select accounting.update_account(tests.fx('off_acct2'),'架空停止科目2','expense',false,false,true),
  accounting.update_activity(tests.fx('off_act2'),'架空停止活動2',true)$$);
select tests.lives('停止前の債権をもう1件(再開して登録)', $$select accounting.update_account(tests.fx('off_acct'),'架空停止科目','asset',false,true,false),
  accounting.update_activity(tests.fx('off_act'),'架空停止活動',false)$$);
select tests.lives('債権', $$insert into tests.fx select 'off2', accounting.create_entry(
  gen_random_uuid(), '2027-09-10', tests.off_lines('', false))$$);
select tests.lives('再び停止', $$select accounting.update_account(tests.fx('off_acct'),'架空停止科目','asset',false,true,true),
  accounting.update_activity(tests.fx('off_act'),'架空停止活動',true)$$);
create function pg_temp.settle(p_line_amount int, p_settle int, p_activity bigint) returns text language sql as $f$
  select format($q$select accounting.register_settlement_entry(gen_random_uuid(), '2027-09-11', jsonb_build_array(
    tests.line('debit','cash',%1$s),
    jsonb_build_object('side','credit','account_id',tests.fx('off_acct'),'amount',%1$s,'partner_id',tests.fx('partner'),
      'activity_id', %3$L::bigint,
      'settles', jsonb_build_array(jsonb_build_object('line_id', tests.lid('off2','debit'), 'amount', %2$s)))))$q$,
    p_line_amount, p_settle, p_activity)
$f$;
select tests.throws('停止科目: 消込が行の金額に満たない', pg_temp.settle(30, 1, null), '23514');
select tests.throws('停止活動: 元の明細と違う活動', pg_temp.settle(10, 10, tests.fx('off_act2')), '23514');
select tests.lives('元の明細と同じ停止活動の消込', pg_temp.settle(10, 10, tests.fx('off_act')));
select tests.throws('訂正: 元にない停止科目は不可', $$select accounting.correct_entry(tests.fx('off2'), 1, gen_random_uuid(), '2027-09-12',
  jsonb_build_array(jsonb_build_object('side','debit','account_id',tests.fx('off_acct2'),'amount',1,'business_category','common'),
    tests.line('credit','cash',1)))$$, '23514');
select tests.throws('訂正: 元にない停止活動は不可', $$select accounting.correct_entry(tests.fx('off2'), 1, gen_random_uuid(), '2027-09-12',
  tests.pair('cash','bank_1',1, jsonb_build_object('activity_id', tests.fx('off_act2'))))$$, '23514');
select tests.throws('訂正: 元より前の日付は不可', $$select accounting.correct_entry(tests.fx('off2'), 1, gen_random_uuid(), '2027-09-09',
  tests.pair('cash','bank_1',1))$$, '23514');
select tests.throws('訂正: 版が違う', $$select accounting.correct_entry(tests.fx('off2'), 2, gen_random_uuid(), '2027-09-10',
  tests.pair('cash','bank_1',1))$$, 'PT409');
select tests.lives('訂正: 元の停止科目と活動は使える(同じ日)', $$insert into tests.fx select 'off2_fix', accounting.correct_entry(
  tests.fx('off2'), 1, '30000000-0000-0000-0000-000000000001', '2027-09-10', jsonb_build_array(
    jsonb_build_object('side','credit','account_id',tests.fx('off_acct'),'amount',5,'partner_id',tests.fx('partner'),'activity_id',tests.fx('off_act')),
    tests.line('debit','cash',5)))$$);
select tests.throws('訂正の二重送信は23505', $$select accounting.correct_entry(tests.fx('off2'), 1,
  '30000000-0000-0000-0000-000000000001', '2027-09-10', tests.pair('cash','bank_1',5))$$, '23505');
select tests.throws('訂正の前の版では登録できない', $$select accounting.correct_entry(tests.fx('off2'), 1, gen_random_uuid(), '2027-09-10',
  tests.pair('cash','bank_1',5))$$, 'PT409');
select tests.throws('訂正の日付を元より前へ変更できない', $$select accounting.update_entry(tests.fx('off2_fix'), 1, '2027-09-09',
  jsonb_build_array(
    jsonb_build_object('id', tests.lid('off2_fix','credit'), 'side','credit','account_id',tests.fx('off_acct'),'amount',5,
      'partner_id',tests.fx('partner'),'activity_id',tests.fx('off_act')),
    tests.line('debit','cash',5, jsonb_build_object('id', tests.lid('off2_fix','debit')))))$$, '23514');
reset role;

-- 訂正の登録・変更・取消で、たどった訂正元すべての版が上がる(A <- B <- C)
select tests.login('accountant'); set role authenticated;
select tests.lives('A', $$insert into tests.fx select 'va', accounting.create_entry(gen_random_uuid(), '2027-09-20',
  tests.pair('cash','bank_1',100))$$);
select tests.lives('B = Aの訂正', $$insert into tests.fx select 'vb', accounting.correct_entry(tests.fx('va'), 1,
  gen_random_uuid(), '2027-09-20', tests.pair('bank_1','cash',100))$$);
select tests.eq('登録で元の版が上がる', $$select tests.ver('va')$$, 2);
select tests.lives('C = Bの訂正', $$insert into tests.fx select 'vc', accounting.correct_entry(tests.fx('vb'), 1,
  gen_random_uuid(), '2027-09-20', tests.pair('cash','bank_1',100))$$);
select tests.eq('訂正の訂正でBが上がる', $$select tests.ver('vb')$$, 2);
select tests.eq('訂正の訂正でAも上がる', $$select tests.ver('va')$$, 3);
select tests.throws('訂正の訂正の前に開いたAは競合', $$select accounting.correct_entry(tests.fx('va'), 2,
  gen_random_uuid(), '2027-09-20', tests.pair('bank_1','cash',100))$$, 'PT409');
select tests.lives('Cの変更', $$select accounting.update_entry(tests.fx('vc'), 1, '2027-09-21', tests.pair('cash','bank_1',90))$$);
select tests.eq('変更でAも上がる', $$select tests.ver('va')$$, 4);
select tests.lives('Cの取消', $$select accounting.cancel_entry(tests.fx('vc'), 2, '架空')$$);
select tests.eq('取消でAも上がる', $$select tests.ver('va')$$, 5);
select tests.eq('取消でBも上がる', $$select tests.ver('vb')$$, 4);
-- 件数が同じでも、訂正が入れ替われば競合する
select tests.lives('Bを取り消して別の訂正を登録', $$select accounting.cancel_entry(tests.fx('vb'), 4, '架空'),
  accounting.correct_entry(tests.fx('va'), 6, gen_random_uuid(), '2027-09-20', tests.pair('bank_1','cash',40))$$);
select tests.throws('入れ替わる前の版は競合', $$select accounting.correct_entry(tests.fx('va'), 5,
  gen_random_uuid(), '2027-09-20', tests.pair('bank_1','cash',100))$$, 'PT409');
reset role;

-- 未区分の伝票の訂正(移行データ)
create function tests.add_unassigned(p_name text, p_year int, p_number int, p_date date) returns void language sql as $$
  with e as (
    insert into accounting.journal_entries (fiscal_year_id, entry_number, entry_date, source, is_migrated)
    select id, p_number, p_date, 'migration', true from accounting.fiscal_years where year = p_year returning id)
  insert into tests.fx select p_name, id from e;
  insert into accounting.journal_lines (entry_id, line_no, side, account_id, amount) values
    (tests.fx(p_name), 1, 'debit', tests.acc('cash'), 60),
    (tests.fx(p_name), 2, 'credit', tests.acc('sales'), 60);
$$;
create function tests.assigned(p_name text) returns jsonb language sql stable security definer as $$
  select jsonb_build_array(
    tests.line('debit','cash',60, jsonb_build_object('id', tests.lid(p_name,'debit'))),
    tests.line('credit','sales',60, jsonb_build_object('id', tests.lid(p_name,'credit'))))
$$;
grant execute on function tests.assigned(text) to authenticated;
select tests.add_unassigned('mig26', 2026, 800, '2027-01-10');
select tests.add_unassigned('mig25', 2025, 800, '2026-01-10');
update accounting.fiscal_years set switchover_confirmed = true where year = 2026;
update accounting.fiscal_years set status = 'closed' where year = 2025;
select tests.login('accountant'); set role authenticated;
select tests.throws('未区分があると訂正できない', $$select accounting.correct_entry(tests.fx('mig26'), 1,
  gen_random_uuid(), '2027-09-22', tests.pair('sales','cash',60))$$, '23514');
select tests.eq('拒否された訂正は版を上げない', $$select tests.ver('mig26')$$, 1);
select tests.lives('区分を付ける', $$select accounting.update_entry(tests.fx('mig26'), 1, '2027-01-10', tests.assigned('mig26'))$$);
select tests.lives('区分を付ければ訂正できる', $$select accounting.correct_entry(tests.fx('mig26'), 2,
  gen_random_uuid(), '2027-09-22', tests.pair('sales','cash',60))$$);
select tests.lives('確定年度の未区分の伝票は訂正できる', $$select accounting.correct_entry(tests.fx('mig25'), 1,
  gen_random_uuid(), '2027-09-22', tests.pair('sales','cash',60))$$);
reset role;
update accounting.fiscal_years set status = 'open' where year = 2025;
select tests.login('accountant'); set role authenticated;
select tests.throws('訂正のある伝票は区分の付与もできない', $$select accounting.update_entry(tests.fx('mig25'),
  tests.ver('mig25'), '2026-01-10', tests.assigned('mig25'))$$, '23514');
reset role;
update accounting.fiscal_years set switchover_confirmed = false where year = 2026;

-- 移行データの追加の条件
select tests.throws('移行データは2027-03-01以降に追加できない', $$insert into accounting.journal_entries
  (fiscal_year_id, entry_number, entry_date, source, is_migrated)
  select id, 900, '2027-03-01', 'migration', true from accounting.fiscal_years where year = 2027$$, '23514');
update accounting.fiscal_years set switchover_confirmed = true where year = 2026;
select tests.throws('切替確定後は移行データを追加できない', $$insert into accounting.journal_entries
  (fiscal_year_id, entry_number, entry_date, source, is_migrated)
  select id, 900, '2027-02-28', 'migration', true from accounting.fiscal_years where year = 2026$$, '23514');
update accounting.fiscal_years set switchover_confirmed = false where year = 2026;

-- 未消込の差引は、科目・取引先ごとの残高と一致する(負債を含む、複数の基準日)
select tests.login('accountant'); set role authenticated;
select tests.lives('未払金の計上', $$insert into tests.fx select 'buy', accounting.create_entry(
  gen_random_uuid(), '2027-04-05', tests.pair('supplies','accounts_payable',900))$$);
select tests.lives('別の取引先の未払金', $$select accounting.create_entry(gen_random_uuid(), '2027-06-15',
  tests.pair('supplies','accounts_payable',70, jsonb_build_object('partner_id', tests.fx('partner2'))))$$);
select tests.lives('未払金の一部支払', $$select accounting.register_settlement_entry(gen_random_uuid(), '2027-07-05',
  jsonb_build_array(tests.line('debit','accounts_payable',350, jsonb_build_object('settles',
      jsonb_build_array(jsonb_build_object('line_id', tests.lid('buy','credit'), 'amount', 350)))),
    tests.line('credit','bank_1',350)))$$);
select tests.lives('前受金(未消込のまま)', $$select accounting.create_entry(gen_random_uuid(), '2027-08-01',
  tests.pair('bank_1','advance_received',120))$$);
reset role;
create function tests.open_mismatch(p_as_of date) returns bigint language sql as $$
  with book as (
    select l.account_id, l.partner_id,
           sum(case l.side when 'debit' then l.amount else -l.amount end) as net
      from accounting.journal_lines l
      join accounting.journal_entries e on e.id = l.entry_id
      join accounting.accounts a on a.id = l.account_id
     where a.is_reconcilable and e.status = 'active' and e.entry_date <= p_as_of
     group by 1, 2
  ), open as (
    select account_id, partner_id,
           sum(case side when 'debit' then remaining_amount else -remaining_amount end) as net
      from accounting.list_open_items(p_as_of) group by 1, 2
  )
  select count(*) from book full join open using (account_id, partner_id)
   where coalesce(book.net, 0) <> coalesce(open.net, 0)
$$;
select tests.login('accountant');
select tests.eq('未消込の差引=残高: ' || d, format('select tests.open_mismatch(%L)', d), 0)
from unnest(array['2025-04-30','2027-04-09','2027-04-30','2027-05-09','2027-05-31','2027-06-30',
                  '2027-07-04','2027-07-05','2027-07-31','2027-09-30','2028-02-29']) d;
select tests.eq('負債の未消込がある', $$select sum(remaining_amount)::bigint from accounting.list_open_items('2027-07-31')
  where account_id = tests.acc('accounts_payable')$$, 620);

-- 分離レベル
begin isolation level repeatable read;
select tests.login('accountant'); set local role authenticated;
do $$ begin
  perform accounting.close_month('2027-09-01');
  raise exception 'not rejected';
exception when feature_not_supported then
  reset role;
  perform tests.record('repeatable readでは書き込めない', true);
end $$;
commit;

-- 全権限状態: 参照と書き込みの可否
create function tests.check_journal_matrix() returns void language plpgsql as $$
declare
  s tests.states;
  t text;
  call text;
  total bigint;
  seen bigint;
  label text;
  writer boolean;
begin
  for s in select * from tests.states order by seq loop
    update public.profiles set is_admin = s.is_admin, active = s.cond <> 'inactive',
      must_change_password = s.cond = 'temp_pw' where id = tests.uid('probe');
    delete from accounting.member_roles where user_id = tests.uid('probe');
    insert into accounting.member_roles select tests.uid('probe'), unnest(s.roles);
    label := format('%s admin=%s %s', s.roles, s.is_admin, s.cond);
    writer := 'accountant' = any (s.roles) and s.cond = 'aal2';
    perform tests.login('probe', case when s.cond = 'aal1' then 'aal1' else 'aal2' end);
    foreach t in array array['journal_entries','journal_lines','settlements','month_closings'] loop
      execute format('select count(*) from accounting.%I', t) into total;
      set local role authenticated;
      execute format('select count(*) from accounting.%I', t) into seen;
      reset role;
      perform tests.record(label || ': ' || t,
        total > 0 and seen = case s.books when 'all' then total else 0 end);
    end loop;
    set local role authenticated;
    if s.books <> 'all' then
      perform tests.throws(label || ': 未収未払一覧は不可', $q$select accounting.list_open_items('2027-12-31')$q$);
    else
      perform tests.lives(label || ': 未収未払一覧', $q$select accounting.list_open_items('2027-12-31')$q$);
    end if;
    if not writer then
      foreach call in array array[
        $q$create_entry(gen_random_uuid(),'2027-09-01','[]')$q$,
        $q$correct_entry(1,1,gen_random_uuid(),'2027-09-01','[]')$q$,
        $q$update_entry(1,1,'2027-09-01','[]')$q$, $q$cancel_entry(1,1,'x')$q$,
        $q$register_settlement_entry(gen_random_uuid(),'2027-09-01','[]')$q$,
        $q$link_settlement(1,2,1)$q$, $q$unlink_settlement(1)$q$,
        $q$close_month('2027-09-01')$q$, $q$reopen_month('2027-09-01','x')$q$]
      loop
        perform tests.throws(label || ': ' || call, 'select accounting.' || call);
      end loop;
    end if;
    reset role;
  end loop;
end $$;
select tests.check_journal_matrix();

-- 後の同時実行テストのため probe の権限を外す
delete from accounting.member_roles where user_id = tests.uid('probe');
update public.profiles set is_admin = false, active = true, must_change_password = false where id = tests.uid('probe');
