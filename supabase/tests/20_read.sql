-- 参照の許可と拒否
set role anon;
select tests.throws('anon: profiles参照不可', 'select * from public.profiles');
select tests.throws('anon: 科目参照不可', 'select * from accounting.accounts');
select tests.throws('anon: 名称関数不可', 'select * from accounting.list_account_names()');
reset role;

-- 会計・閲覧
select tests.login('accountant'); set role authenticated;
select tests.eq('会計: 科目を参照', 'select count(*) from accounting.accounts', 46);
select tests.eq('会計: profilesは自分の行だけ', 'select count(*) from public.profiles', 1);
select tests.eq('会計: 全員の表示名', 'select count(*) from accounting.list_user_names()', 9);
select tests.eq('会計: 操作履歴は科目の46件(利用者と権限は除く)', 'select count(*) from accounting.audit_log', 46);
select tests.eq('会計: 自分の権限だけ', 'select count(*) from accounting.member_roles', 1);
reset role;
select tests.login('viewer'); set role authenticated;
select tests.eq('閲覧: 科目を参照', 'select count(*) from accounting.accounts', 46);
select tests.eq('閲覧: 全員の表示名', 'select count(*) from accounting.list_user_names()', 9);
select tests.eq('閲覧: 操作履歴は科目の46件', 'select count(*) from accounting.audit_log', 46);
reset role;

-- 提出者(aal1でよい)
select tests.login('submitter', 'aal1'); set role authenticated;
select tests.eq('提出者: 科目テーブルは0件', 'select count(*) from accounting.accounts', 0);
select tests.eq('提出者: 操作履歴は0件', 'select count(*) from accounting.audit_log', 0);
select tests.eq('提出者: 科目の名称', 'select count(*) from accounting.list_account_names()', 46);
select tests.eq('提出者: profilesは自分だけ', 'select count(*) from public.profiles', 1);
select tests.throws('提出者: 全員の表示名は不可', 'select * from accounting.list_user_names()');
reset role;

-- 管理者(会計権限なし)
select tests.login('admin'); set role authenticated;
select tests.eq('管理者: 全profiles', 'select count(*) from public.profiles', 9);
select tests.eq('管理者: 全member_roles', 'select count(*) from accounting.member_roles', 7);
select tests.eq('管理者のみ: 科目は0件', 'select count(*) from accounting.accounts', 0);
select tests.eq('管理者のみ: マスタの履歴は0件', $$select count(*) from accounting.audit_log
  where table_name not in ('public.profiles','accounting.member_roles')$$, 0);
select tests.eq('管理者のみ: 利用者と権限の履歴は参照', 'select count(*) from accounting.audit_log', 16);
select tests.throws('管理者のみ: 名称関数は不可', 'select * from accounting.list_account_names()');
reset role;

-- aal1の管理者・会計・閲覧は自分のprofilesだけ
select tests.login('accountant', 'aal1'); set role authenticated;
select tests.eq('aal1会計: 自分のprofiles', 'select count(*) from public.profiles', 1);
select tests.eq('aal1会計: 科目0件', 'select count(*) from accounting.accounts', 0);
select tests.eq('aal1会計: 権限表0件', 'select count(*) from accounting.member_roles', 0);
select tests.throws('aal1会計: 名称関数不可', 'select * from accounting.list_account_names()');
reset role;
select tests.login('viewer', 'aal1'); set role authenticated;
select tests.eq('aal1閲覧: 科目0件', 'select count(*) from accounting.accounts', 0);
reset role;
select tests.login('admin', 'aal1'); set role authenticated;
select tests.eq('aal1管理者: profilesは自分だけ', 'select count(*) from public.profiles', 1);
reset role;
select tests.login('dual', 'aal1'); set role authenticated;
select tests.throws('aal1の提出者兼会計: 不可', 'select * from accounting.list_account_names()');
reset role;

-- 利用停止、仮パスワード、権限なし
select tests.login('inactive'); set role authenticated;
select tests.eq('停止中: 自分のprofilesも不可', 'select count(*) from public.profiles', 0);
select tests.eq('停止中: 科目0件', 'select count(*) from accounting.accounts', 0);
select tests.throws('停止中: 名称関数不可', 'select * from accounting.list_account_names()');
reset role;
select tests.login('temp_pw'); set role authenticated;
select tests.eq('仮パスワード: 自分のprofilesは可', 'select count(*) from public.profiles', 1);
select tests.eq('仮パスワード: 科目0件', 'select count(*) from accounting.accounts', 0);
select tests.throws('仮パスワード: 名称関数不可', 'select * from accounting.list_account_names()');
reset role;
select tests.login('norole'); set role authenticated;
select tests.eq('権限なし: 科目0件', 'select count(*) from accounting.accounts', 0);
select tests.throws('権限なし: 名称関数不可', 'select * from accounting.list_account_names()');
reset role;
