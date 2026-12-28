// マスタ管理の画面。すべて架空のデータ。偽のDBは行を保持し、追加・変更を読み直せる
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../../App';
import { fakeSupabase, json, type Call, type FakeOptions } from '../../../test/fakeSupabase';
import { todayInJapan } from '../date';

afterEach(cleanup);

type Row = Record<string, any>;

interface Store {
  accounts: Row[];
  activities: Row[];
  grants: Row[];
  partners: Row[];
  fiscal_years: Row[];
  users: Row[];
  nextId: number;
}

function seed(): Store {
  return {
    accounts: [
      { id: 1, code: 'cash', name: '現金', category: 'asset', is_cash: true, is_reconcilable: false, is_disabled: false },
      { id: 2, code: 'bank_1', name: '普通預金(口座1)', category: 'asset', is_cash: true, is_reconcilable: false, is_disabled: false },
      { id: 3, code: 'accounts_receivable', name: '売掛金', category: 'asset', is_cash: false, is_reconcilable: true, is_disabled: false },
      { id: 4, code: 'accounts_payable', name: '未払金', category: 'liability', is_cash: false, is_reconcilable: true, is_disabled: false },
      { id: 5, code: 'net_assets_brought_forward', name: '繰越正味財産', category: 'net_asset', is_cash: false, is_reconcilable: false, is_disabled: false },
      { id: 6, code: 'sales', name: '売上高', category: 'revenue', is_cash: false, is_reconcilable: false, is_disabled: false },
      { id: 9, code: 'supplies', name: '消耗品費', category: 'expense', is_cash: false, is_reconcilable: false, is_disabled: false },
      { id: 10, code: null, name: '架空の費目', category: 'expense', is_cash: false, is_reconcilable: false, is_disabled: false },
      { id: 11, code: null, name: '停止中の費目', category: 'expense', is_cash: false, is_reconcilable: false, is_disabled: true },
      { id: 12, code: null, name: '架空の預金口座', category: 'asset', is_cash: true, is_reconcilable: false, is_disabled: false },
    ],
    activities: [
      { id: 201, name: '架空講座', is_disabled: false },
      { id: 202, name: '旧講座', is_disabled: true },
    ],
    grants: [{ id: 301, name: '架空助成金' }],
    partners: [
      { id: 101, name: '架空商店', kind: 'business', aliases: ['カクウ商店'], member_id: null, profile_id: null },
      { id: 102, name: 'テスト太郎', kind: 'individual', aliases: [], member_id: null, profile_id: null },
      { id: 103, name: '架空花子', kind: 'individual', aliases: ['ハナコ'], member_id: 7, profile_id: 'user-2' },
    ],
    fiscal_years: [
      { id: 401, year: 2024, start_date: '2024-03-01', end_date: '2025-02-28', status: 'closed' },
      { id: 402, year: 2025, start_date: '2025-03-01', end_date: '2026-02-28', status: 'open' },
    ],
    users: [
      { id: 'user-1', display_name: 'テスト会計' },
      { id: 'user-2', display_name: '架空花子' },
    ],
    nextId: 1000,
  };
}

const err = (code: string, message: string, status = 400) => json({ code, message, details: null, hint: null }, status);

/** 偽のDBの読み書き。知らない関数は既定の応答(404)に任せる */
function route(store: Store, call: Call): Response | undefined {
  const name = call.path.replace('/rest/v1/', '');
  const body = call.body ?? {};
  const tables = ['accounts', 'activities', 'grants', 'partners', 'fiscal_years'] as const;

  if (call.method === 'GET' && (tables as readonly string[]).includes(name)) {
    if (call.params.get('offset') !== '0') return json([]);
    let rows = store[name as (typeof tables)[number]].map((r) => ({ ...r }));
    if (call.params.get('is_disabled') === 'eq.false') rows = rows.filter((r) => !r.is_disabled);
    return json(rows);
  }
  if (name === 'rpc/list_user_names') return json(call.params.get('offset') === '0' ? store.users : []);

  const findName = (rows: Row[], value: string, self?: number) =>
    rows.some((r) => r.name === value && r.id !== self);
  const trimmed = (v: string) => v.trim();
  const newId = () => store.nextId++;

  switch (name) {
    case 'rpc/create_account': {
      const n = trimmed(body.p_name);
      if (findName(store.accounts, n)) return err('23505', 'duplicate key value violates unique constraint "accounts_name_key"', 409);
      store.accounts.push({ id: newId(), code: null, name: n, category: body.p_category, is_cash: body.p_is_cash, is_reconcilable: body.p_is_reconcilable, is_disabled: false });
      return json(1);
    }
    case 'rpc/update_account': {
      if (findName(store.accounts, trimmed(body.p_name), body.p_id))
        return err('23505', 'duplicate key value violates unique constraint "accounts_name_key"', 409);
      const a = store.accounts.find((r) => r.id === body.p_id)!;
      Object.assign(a, { name: trimmed(body.p_name), category: body.p_category, is_cash: body.p_is_cash, is_reconcilable: body.p_is_reconcilable, is_disabled: body.p_is_disabled });
      return new Response(null, { status: 204 });
    }
    case 'rpc/create_activity': {
      const n = trimmed(body.p_name);
      if (findName(store.activities, n)) return err('23505', 'duplicate key value violates unique constraint "activities_name_key"', 409);
      store.activities.push({ id: newId(), name: n, is_disabled: false });
      return json(1);
    }
    case 'rpc/update_activity': {
      if (findName(store.activities, trimmed(body.p_name), body.p_id))
        return err('23505', 'duplicate key value violates unique constraint "activities_name_key"', 409);
      const a = store.activities.find((r) => r.id === body.p_id)!;
      Object.assign(a, { name: trimmed(body.p_name), is_disabled: body.p_is_disabled });
      return new Response(null, { status: 204 });
    }
    case 'rpc/create_grant': {
      const n = trimmed(body.p_name);
      if (findName(store.grants, n)) return err('23505', 'duplicate key value violates unique constraint "grants_name_key"', 409);
      store.grants.push({ id: newId(), name: n });
      return json(1);
    }
    case 'rpc/update_grant': {
      if (findName(store.grants, trimmed(body.p_name), body.p_id))
        return err('23505', 'duplicate key value violates unique constraint "grants_name_key"', 409);
      store.grants.find((r) => r.id === body.p_id)!.name = trimmed(body.p_name);
      return new Response(null, { status: 204 });
    }
    case 'rpc/create_partner':
      store.partners.push({
        id: newId(),
        name: trimmed(body.p_name),
        kind: body.p_kind,
        aliases: body.p_aliases,
        member_id: body.p_member_id,
        profile_id: body.p_profile_id,
      });
      return json(1);
    case 'rpc/update_partner': {
      const p = store.partners.find((r) => r.id === body.p_id)!;
      Object.assign(p, { name: trimmed(body.p_name), kind: body.p_kind, aliases: body.p_aliases, member_id: body.p_member_id, profile_id: body.p_profile_id });
      return new Response(null, { status: 204 });
    }
    case 'rpc/create_fiscal_year': {
      const year = body.p_year as number;
      store.fiscal_years.push({ id: newId(), year, start_date: `${year}-03-01`, end_date: `${year + 1}-02-28`, status: 'open' });
      return json(1);
    }
    default:
      return undefined;
  }
}

function setup(extra: Partial<FakeOptions> = {}) {
  const store = seed();
  const fake = fakeSupabase({ ...extra, handle: (call) => extra.handle?.(call) ?? route(store, call) });
  return { ...fake, store };
}

async function signIn(options: Partial<FakeOptions> = {}) {
  const fake = setup(options);
  const user = userEvent.setup();
  render(<App client={fake.client} />);
  await user.type(await screen.findByLabelText('メールアドレス'), 'test@example.com');
  await user.type(screen.getByLabelText('パスワード'), 'fake-password');
  await user.click(screen.getByRole('button', { name: 'ログイン' }));
  await screen.findByRole('heading', { name: '取引の登録' });
  return { ...fake, user };
}

type User = ReturnType<typeof userEvent.setup>;

async function openMasters(user: User) {
  await user.click(screen.getByRole('button', { name: 'マスタ管理' }));
  return screen.findByRole('heading', { name: 'マスタ管理' });
}

async function openSection(user: User, label: string) {
  await openMasters(user);
  await user.click(screen.getByRole('button', { name: label }));
}

/** マスタの表の中だけを見る。取引の登録の選択肢と名前が重なるため */
const table = () => screen.getByRole('table');
const rowOf = (text: string) => within(table()).getByText(text).closest('tr') as HTMLElement;
const calls = (fake: { calls: Call[] }, path: string) => fake.calls.filter((c) => c.path === path);
const bodyOf = (fake: { calls: Call[] }, path: string) => calls(fake, path).at(-1)!.body;

describe('画面の切替', () => {
  it('マスタ管理から取引の登録に戻ると、入力途中の内容が残る', async () => {
    const { user } = await signIn();
    await user.selectOptions(screen.getByLabelText('決済口座'), '現金');
    await user.type(screen.getByLabelText('金額(円)'), '1200');
    await openSection(user, '活動');
    await screen.findByRole('heading', { name: 'マスタ管理' });
    await user.click(screen.getByRole('button', { name: '取引の登録' }));
    expect((screen.getByLabelText('金額(円)') as HTMLInputElement).value).toBe('1200');
    expect((screen.getByLabelText('決済口座') as HTMLSelectElement).value).toBe('1');
  });

  it('活動を追加すると、取引の登録の科目・活動の選択肢に出る', async () => {
    const { user, store } = await signIn();
    await openSection(user, '活動');
    await user.click(await screen.findByRole('button', { name: '活動を追加' }));
    await user.type(screen.getByLabelText('名称'), '  新講座  ');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('活動を追加しました。')).toBeTruthy();
    expect(store.activities.some((a) => a.name === '新講座')).toBe(true);
    expect(rowOf('新講座')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '取引の登録' }));
    expect(within(screen.getByLabelText('活動')).getByRole('option', { name: '新講座' })).toBeTruthy();
  });

  it('無効な活動は取引の登録の選択肢に出ず、マスタには一覧で見える', async () => {
    const { user } = await signIn();
    await openSection(user, '活動');
    expect(await screen.findByText('旧講座')).toBeTruthy();
    expect(rowOf('旧講座').textContent).toContain('使用停止');
    await user.click(screen.getByRole('button', { name: '取引の登録' }));
    expect(within(screen.getByLabelText('活動')).queryByRole('option', { name: '旧講座' })).toBeNull();
  });
});

describe('勘定科目', () => {
  it('初期科目は区分と現金預金・消込対象を変えられず、停止の操作も出ない', async () => {
    const { user, calls: all } = await signIn();
    await openSection(user, '勘定科目');
    await user.click(await screen.findByRole('button', { name: '現金を変更' }));
    expect((screen.getByLabelText('区分') as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText('現金預金') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('消込対象(取引先が必須)') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByLabelText('使用停止')).toBeNull();
    expect(screen.getByText('この科目は使用停止できません。')).toBeTruthy();
    expect(all.length).toBeGreaterThan(0);
  });

  it('初期科目でも、停止できる科目は停止を選べる。区分は変えられないまま', async () => {
    const { user, store, calls: all } = await signIn();
    await openSection(user, '勘定科目');
    await user.click(await screen.findByRole('button', { name: '消耗品費を変更' }));
    expect((screen.getByLabelText('区分') as HTMLSelectElement).disabled).toBe(true);
    await user.click(screen.getByLabelText('使用停止'));
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('勘定科目を変更しました。')).toBeTruthy();
    expect(bodyOf({ calls: all }, '/rest/v1/rpc/update_account')).toMatchObject({
      p_id: 9,
      p_category: 'expense',
      p_is_cash: false,
      p_is_reconcilable: false,
      p_is_disabled: true,
    });
    expect(store.accounts.find((a) => a.id === 9)!.is_disabled).toBe(true);
  });

  it('追加の科目に自分の架空の費目を変えると、停止の操作も出る', async () => {
    const { user, store } = await signIn();
    await openSection(user, '勘定科目');
    await user.click(await screen.findByRole('button', { name: '架空の費目を変更' }));
    expect((screen.getByLabelText('区分') as HTMLSelectElement).disabled).toBe(false);
    await user.click(screen.getByLabelText('使用停止'));
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('勘定科目を変更しました。')).toBeTruthy();
    expect(store.accounts.find((a) => a.id === 10)!.is_disabled).toBe(true);
  });

  it('追加では区分を資産・負債・収益・費用から選び、正味財産は選べない', async () => {
    const fake = await signIn();
    const { user } = fake;
    await openSection(user, '勘定科目');
    await user.click(await screen.findByRole('button', { name: '勘定科目を追加' }));
    const options = within(screen.getByLabelText('区分')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['資産', '負債', '収益', '費用']);

    await user.type(screen.getByLabelText('名称'), '架空の預り金');
    await user.selectOptions(screen.getByLabelText('区分'), '負債');
    // 負債に現金預金の指定はない。消込対象は負債でも選べる
    expect((screen.getByLabelText('現金預金') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('消込対象(取引先が必須)') as HTMLInputElement).disabled).toBe(false);
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('勘定科目を追加しました。')).toBeTruthy();
    expect(bodyOf(fake, '/rest/v1/rpc/create_account')).toEqual({
      p_name: '架空の預り金',
      p_category: 'liability',
      p_is_cash: false,
      p_is_reconcilable: false,
    });
  });

  it('資産で現金預金にすると、消込対象は選べなくなる', async () => {
    const { user } = await signIn();
    await openSection(user, '勘定科目');
    await user.click(await screen.findByRole('button', { name: '勘定科目を追加' }));
    await user.click(screen.getByLabelText('現金預金'));
    expect((screen.getByLabelText('消込対象(取引先が必須)') as HTMLInputElement).disabled).toBe(true);
    await user.click(screen.getByLabelText('現金預金'));
    expect((screen.getByLabelText('消込対象(取引先が必須)') as HTMLInputElement).disabled).toBe(false);
  });

  it('名称が重複すると、同じ名称がすでにあります と出し、変更の入力は残す', async () => {
    const { user } = await signIn();
    await openSection(user, '勘定科目');
    await user.click(await screen.findByRole('button', { name: '勘定科目を追加' }));
    await user.type(screen.getByLabelText('名称'), '消耗品費');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('同じ名称がすでにあります')).toBeTruthy();
    expect((screen.getByLabelText('名称') as HTMLInputElement).value).toBe('消耗品費');
  });
});

describe('会計年度', () => {
  it('未作成なら2024年度から作る', async () => {
    const { user, store, calls: all } = await signIn({ handle: undefined });
    store.fiscal_years.length = 0;
    await openSection(user, '会計年度');
    await user.click(await screen.findByRole('button', { name: '2024年度を作成' }));
    expect(await screen.findByText('2024年度を作成しました。')).toBeTruthy();
    expect(bodyOf({ calls: all }, '/rest/v1/rpc/create_fiscal_year')).toEqual({ p_year: 2024 });
  });

  it('既存の最後の年度の翌年だけを作れる', async () => {
    const { user, calls: all } = await signIn();
    await openSection(user, '会計年度');
    expect(await screen.findByRole('button', { name: '2026年度を作成' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '2026年度を作成' }));
    await screen.findByText('2026年度を作成しました。');
    expect(bodyOf({ calls: all }, '/rest/v1/rpc/create_fiscal_year')).toEqual({ p_year: 2026 });
    expect(screen.getByText('2026年度')).toBeTruthy();
  });

  it('日本時間の翌年度までしか作れない', async () => {
    const latest = Number(todayInJapan().slice(0, 4)) + 1;
    const { user, store } = await signIn();
    store.fiscal_years.length = 0;
    for (let y = 2024; y <= latest; y++)
      store.fiscal_years.push({ id: y, year: y, start_date: `${y}-03-01`, end_date: `${y + 1}-02-28`, status: 'open' });
    await openSection(user, '会計年度');
    expect(await screen.findByText('作成できるのは翌年度までです。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /年度を作成/ })).toBeNull();
  });
});

describe('取引先', () => {
  it('個人は利用者と紐付けて追加でき、別名は複数入れられる', async () => {
    const fake = await signIn();
    const { user } = fake;
    await openSection(user, '取引先');
    await user.click(await screen.findByRole('button', { name: '取引先を追加' }));
    await user.type(screen.getByLabelText('名称'), '架空次郎');
    await user.click(screen.getByRole('radio', { name: '個人' }));
    await user.click(screen.getByRole('button', { name: '別名を追加' }));
    await user.type(screen.getByLabelText('別名1'), 'ジロウ');
    await user.click(screen.getByRole('button', { name: '別名を追加' }));
    await user.type(screen.getByLabelText('別名2'), ' 次郎 ');
    await user.selectOptions(screen.getByLabelText('利用者との紐付け(任意)'), 'テスト会計');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('取引先を追加しました。')).toBeTruthy();
    expect(bodyOf(fake, '/rest/v1/rpc/create_partner')).toEqual({
      p_name: '架空次郎',
      p_kind: 'individual',
      p_aliases: ['ジロウ', '次郎'],
      p_member_id: null,
      p_profile_id: 'user-1',
    });
  });

  it('ほかの取引先に紐付いている利用者は選べない', async () => {
    const { user } = await signIn();
    await openSection(user, '取引先');
    await user.click(await screen.findByRole('button', { name: '取引先を追加' }));
    await user.click(screen.getByRole('radio', { name: '個人' }));
    const select = screen.getByLabelText('利用者との紐付け(任意)');
    expect(within(select).queryByRole('option', { name: '架空花子' })).toBeNull();
    expect(within(select).getByRole('option', { name: 'テスト会計' })).toBeTruthy();
  });

  it('名称・別名で絞り込める', async () => {
    const { user } = await signIn();
    await openSection(user, '取引先');
    await within(table()).findByText('架空商店');
    const filter = screen.getByLabelText('名称・別名で絞り込み');
    await user.type(filter, 'カクウ');
    expect(within(table()).getByText('架空商店')).toBeTruthy();
    expect(within(table()).queryByText('テスト太郎')).toBeNull();
    await user.clear(filter);
    await user.type(filter, 'ハナコ');
    expect(within(table()).getByText('架空花子')).toBeTruthy();
    expect(within(table()).queryByText('架空商店')).toBeNull();
  });

  it('個人の変更で会員の紐付けを消さない', async () => {
    const fake = await signIn();
    const { user } = fake;
    await openSection(user, '取引先');
    await user.click(await screen.findByRole('button', { name: '架空花子を変更' }));
    await user.clear(screen.getByLabelText('名称'));
    await user.type(screen.getByLabelText('名称'), '架空花子(更新)');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('取引先を変更しました。')).toBeTruthy();
    expect(bodyOf(fake, '/rest/v1/rpc/update_partner')).toMatchObject({
      p_id: 103,
      p_name: '架空花子(更新)',
      p_kind: 'individual',
      p_member_id: 7,
      p_profile_id: 'user-2',
    });
  });

  it('個人から事業者に変えるには、紐付けが外れることの確認が要る', async () => {
    const fake = await signIn();
    const { user } = fake;
    await openSection(user, '取引先');
    await user.click(await screen.findByRole('button', { name: '架空花子を変更' }));
    await user.click(screen.getByRole('radio', { name: '事業者' }));
    expect(screen.getByText(/事業者に変えると、利用者「架空花子」と会員との紐付けが外れます。/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('紐付けが外れることを確認してください。')).toBeTruthy();
    expect(calls(fake, '/rest/v1/rpc/update_partner')).toHaveLength(0);

    await user.click(screen.getByRole('checkbox', { name: '紐付けが外れることを確認しました' }));
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('取引先を変更しました。')).toBeTruthy();
    expect(bodyOf(fake, '/rest/v1/rpc/update_partner')).toMatchObject({
      p_kind: 'business',
      p_member_id: null,
      p_profile_id: null,
    });
  });

  it('同じ利用者の二重の紐付けは、紐付け済みの案内を出す', async () => {
    const { user } = await signIn({
      handle: (call) =>
        call.path === '/rest/v1/rpc/create_partner'
          ? err('23505', 'duplicate key value violates unique constraint "partners_profile_id_key"', 409)
          : undefined,
    });
    await openSection(user, '取引先');
    await user.click(await screen.findByRole('button', { name: '取引先を追加' }));
    await user.type(screen.getByLabelText('名称'), '架空三郎');
    await user.click(screen.getByRole('radio', { name: '個人' }));
    await user.selectOptions(screen.getByLabelText('利用者との紐付け(任意)'), 'テスト会計');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('この利用者は、ほかの取引先にすでに紐付いています。')).toBeTruthy();
  });
});

describe('活動・助成金', () => {
  it('活動の名称を変え、使用を止められる。重複は同じ名称の案内', async () => {
    const fake = await signIn();
    const { user } = fake;
    await openSection(user, '活動');
    await user.click(await screen.findByRole('button', { name: '架空講座を変更' }));
    await user.clear(screen.getByLabelText('名称'));
    await user.type(screen.getByLabelText('名称'), '旧講座');
    await user.click(screen.getByLabelText('使用停止'));
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('同じ名称がすでにあります')).toBeTruthy();
    expect(calls(fake, '/rest/v1/rpc/update_activity')).toHaveLength(1);

    await user.clear(screen.getByLabelText('名称'));
    await user.type(screen.getByLabelText('名称'), '新しい講座');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('活動を変更しました。')).toBeTruthy();
    expect(bodyOf(fake, '/rest/v1/rpc/update_activity')).toEqual({ p_id: 201, p_name: '新しい講座', p_is_disabled: true });
    expect(rowOf('新しい講座').textContent).toContain('使用停止');
  });

  it('助成金を追加し、名称を変える', async () => {
    const fake = await signIn();
    const { user } = fake;
    await openSection(user, '助成金');
    await user.click(await screen.findByRole('button', { name: '助成金を追加' }));
    await user.type(screen.getByLabelText('名称'), '架空の新助成金');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('助成金を追加しました。')).toBeTruthy();
    expect(bodyOf(fake, '/rest/v1/rpc/create_grant')).toEqual({ p_name: '架空の新助成金' });

    await user.click(screen.getByRole('button', { name: '架空助成金の名称を変更' }));
    await user.clear(screen.getByLabelText('名称'));
    await user.type(screen.getByLabelText('名称'), '  架空助成金B ');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('助成金の名称を変更しました。')).toBeTruthy();
    expect(bodyOf(fake, '/rest/v1/rpc/update_grant')).toEqual({ p_id: 301, p_name: '架空助成金B' });
  });

  it('名称の空欄は送らない', async () => {
    const fake = await signIn();
    const { user } = fake;
    await openSection(user, '活動');
    await user.click(await screen.findByRole('button', { name: '活動を追加' }));
    await user.type(screen.getByLabelText('名称'), '   ');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('名称を入力してください。')).toBeTruthy();
    expect(calls(fake, '/rest/v1/rpc/create_activity')).toHaveLength(0);
  });
});

describe('送信・エラー', () => {
  it('送信中はもう一度押しても二重に送らない', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { user, ...fake } = await signIn({
      handle: (call) => {
        if (call.path !== '/rest/v1/rpc/create_activity') return undefined;
        return new Response(
          new ReadableStream({
            async start(controller) {
              await held;
              controller.enqueue(new TextEncoder().encode('1'));
              controller.close();
            },
          }),
          { headers: { 'Content-Type': 'application/json' } },
        );
      },
    });
    await openSection(user, '活動');
    await user.click(await screen.findByRole('button', { name: '活動を追加' }));
    await user.type(screen.getByLabelText('名称'), '架空の講座');
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('保存中…');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(calls(fake, '/rest/v1/rpc/create_activity')).toHaveLength(1);
    release();
    expect(await screen.findByText('活動を追加しました。')).toBeTruthy();
  });

  it('権限がないと、案内を出して入力を残す', async () => {
    const { user } = await signIn({
      handle: (call) => (call.path === '/rest/v1/rpc/create_fiscal_year' ? err('42501', 'この操作の権限がありません', 403) : undefined),
    });
    await openSection(user, '会計年度');
    await user.click(await screen.findByRole('button', { name: '2026年度を作成' }));
    expect(await screen.findByText('この操作の権限がありません。ログインし直してください。')).toBeTruthy();
  });

  it('通信に失敗したら、反映されたかを分からないと出し、一覧を読み直す', async () => {
    const { user, ...fake } = await signIn({
      handle: (call) => {
        if (call.path === '/rest/v1/rpc/create_partner') throw new TypeError('Failed to fetch');
        return undefined;
      },
    });
    await openSection(user, '取引先');
    await user.click(await screen.findByRole('button', { name: '取引先を追加' }));
    await user.type(screen.getByLabelText('名称'), '架空四郎');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText(/反映されたかどうか分かりません/)).toBeTruthy();
    await waitFor(() => expect(calls(fake, '/rest/v1/partners').length).toBeGreaterThan(1));
    expect(screen.getByLabelText('名称')).toBeTruthy();
  });

  it('一覧の読み込みに失敗したら、読み直せる', async () => {
    let fail = true;
    const { user } = await signIn({
      handle: (call) => (call.path === '/rest/v1/grants' && fail ? err('42501', 'x', 403) : undefined),
    });
    await openSection(user, '助成金');
    expect(await screen.findByText(/ログインし直してください/)).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'もう一度読み込む' }));
    expect(await screen.findByText('架空助成金')).toBeTruthy();
  });

  it('マスタの問い合わせは、すべて時間切れを指定する', async () => {
    const { user, calls: all } = await signIn();
    await openSection(user, '取引先');
    await within(table()).findByText('架空商店');
    const rest = all.filter((c) => c.path.startsWith('/rest/'));
    expect(rest.length).toBeGreaterThan(0);
    expect(rest.filter((c) => !c.signal).map((c) => c.path)).toEqual([]);
  });
});

/** 応答の本文を release() まで止める。本文は呼ばれた時点の値を使う */
function holdResponse(body: unknown) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const response = new Response(
    new ReadableStream({
      async start(controller) {
        await held;
        controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
        controller.close();
      },
    }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  return { response, release };
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 30));
const entryNav = () => screen.getByRole('button', { name: '取引の登録' }) as HTMLButtonElement;

async function fillEntry(user: User, amount = '1200') {
  await screen.findByRole('heading', { name: '取引の登録' });
  await user.selectOptions(screen.getByLabelText('決済口座'), '現金');
  await user.selectOptions(screen.getByLabelText('科目'), '消耗品費');
  await user.type(screen.getByLabelText('金額(円)'), amount);
  await user.selectOptions(screen.getByLabelText('事業区分'), '非収益事業');
}

describe('選択肢から外れた値', () => {
  it('使用停止になった活動は取引の登録から外れ、外したことを知らせる。送信にも含まれない', async () => {
    const fake = await signIn();
    const { user } = fake;
    await fillEntry(user);
    await user.selectOptions(screen.getByLabelText('活動'), '架空講座');
    await openSection(user, '活動');
    await user.click(await screen.findByRole('button', { name: '架空講座を変更' }));
    await user.click(screen.getByLabelText('使用停止'));
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('活動を変更しました。')).toBeTruthy();

    await user.click(entryNav());
    expect(await screen.findByText(/使えなくなったため外しました: 活動「架空講座」/)).toBeTruthy();
    expect((screen.getByLabelText('活動') as HTMLSelectElement).value).toBe('');
    await user.click(screen.getByRole('button', { name: '登録' }));
    await waitFor(() => expect(calls(fake, '/rest/v1/rpc/create_entry')).toHaveLength(1));
    expect(bodyOf(fake, '/rest/v1/rpc/create_entry').p_lines.every((l: any) => l.activity_id === null)).toBe(true);
  });

  it('使用停止になった科目は取引の登録から外れる', async () => {
    const { user } = await signIn();
    await fillEntry(user);
    await openSection(user, '勘定科目');
    await user.click(await screen.findByRole('button', { name: '消耗品費を変更' }));
    await user.click(screen.getByLabelText('使用停止'));
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('勘定科目を変更しました。')).toBeTruthy();
    await user.click(entryNav());
    expect(await screen.findByText(/科目「消耗品費」/)).toBeTruthy();
    expect((screen.getByLabelText('科目') as HTMLSelectElement).value).toBe('');
  });
});

describe('保存後の読み直し', () => {
  it('保存は成功したが一覧を読み直せないとき、成功の文言の後ろに案内を足す', async () => {
    let failList = false;
    const { user } = await signIn({
      handle: (call) => {
        if (call.path === '/rest/v1/rpc/create_activity') failList = true;
        if (failList && call.method === 'GET' && call.path === '/rest/v1/activities')
          return json({ code: '57014', message: '架空の時間切れ' }, 500);
        return undefined;
      },
    });
    await openSection(user, '活動');
    await user.click(await screen.findByRole('button', { name: '活動を追加' }));
    await user.type(screen.getByLabelText('名称'), '新しい講座');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('活動を追加しました。一覧を読み直せませんでした。')).toBeTruthy();
  });

  it('結果が分からない保存の後も、取引の登録の選択肢を読み直す', async () => {
    const fake = await signIn({
      handle: (call) => {
        if (call.path === '/rest/v1/rpc/create_activity') throw new TypeError('Failed to fetch');
        return undefined;
      },
    });
    const { user } = fake;
    // 取引の登録の選択肢の読み直しは、科目の一覧(使用中だけ)を読む
    const optionReads = () => fake.calls.filter((c) => c.path === '/rest/v1/accounts' && c.params.has('is_disabled')).length;
    await openSection(user, '活動');
    await user.click(await screen.findByRole('button', { name: '活動を追加' }));
    await user.type(screen.getByLabelText('名称'), '届いたかも');
    const before = optionReads();
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText(/反映されたかどうか分かりません/);
    await waitFor(() => expect(optionReads()).toBeGreaterThan(before));
  });

  it('保存中は取引の登録にも種類の切替にも移れず、結果も残る', async () => {
    let release!: () => void;
    const { user, ...fake } = await signIn({
      handle: (call) => {
        if (call.path !== '/rest/v1/rpc/create_activity') return undefined;
        const held = holdResponse(1);
        release = held.release;
        return held.response;
      },
    });
    await openSection(user, '活動');
    await user.click(await screen.findByRole('button', { name: '活動を追加' }));
    await user.type(screen.getByLabelText('名称'), '架空の講座');
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('保存中…');
    expect(entryNav().disabled).toBe(true);
    expect((screen.getByRole('button', { name: '勘定科目' }) as HTMLButtonElement).disabled).toBe(true);
    release();
    expect(await screen.findByText('活動を追加しました。')).toBeTruthy();
    expect(entryNav().disabled).toBe(false);
    expect(calls(fake, '/rest/v1/rpc/create_activity')).toHaveLength(1);
  });
});

describe('古い一覧による上書き', () => {
  it('開いたあとにほかで変更されていたら保存せず、開き直すよう案内する', async () => {
    const { user, ...fake } = await signIn();
    await openSection(user, '取引先');
    await user.click(await screen.findByRole('button', { name: '架空商店を変更' }));
    // 開いている間にほかの利用者が名称を変えた
    fake.store.partners[0]!.name = '外部で変更';
    await user.clear(screen.getByLabelText('名称'));
    await user.type(screen.getByLabelText('名称'), '手元の名称');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('ほかで変更されています。開き直してください。')).toBeTruthy();
    expect(calls(fake, '/rest/v1/rpc/update_partner')).toHaveLength(0);
    expect(fake.store.partners[0]!.name).toBe('外部で変更');
  });

  it('「変更」を押した時点の最新の行を初期値にする', async () => {
    const { user, store } = await signIn();
    await openSection(user, '取引先');
    await within(table()).findByText('架空商店');
    store.partners[0]!.aliases = ['新しい別名'];
    await user.click(screen.getByRole('button', { name: '架空商店を変更' }));
    await screen.findByRole('heading', { name: '取引先の変更' });
    expect((screen.getByLabelText('別名1') as HTMLInputElement).value).toBe('新しい別名');
  });
});

describe('年度と結果不明', () => {
  it('年度の重複は、すでに作成されている旨を出し、一覧を読み直す', async () => {
    const fake = await signIn({
      handle: (call) =>
        call.path === '/rest/v1/rpc/create_fiscal_year'
          ? json({ code: '23505', message: 'duplicate key value violates unique constraint "fiscal_years_year_key"' }, 409)
          : undefined,
    });
    const { user } = fake;
    await openSection(user, '会計年度');
    await user.click(await screen.findByRole('button', { name: '2026年度を作成' }));
    expect(await screen.findByText('その年度はすでに作成されています')).toBeTruthy();
    expect(fake.calls.filter((c) => c.path === '/rest/v1/fiscal_years').length).toBeGreaterThan(1);
  });
});

describe('区分の切り替えと入力の保持', () => {
  it('区分を切り替えて戻すと、選んだ現金預金・消込対象が戻る', async () => {
    const fake = await signIn();
    const { user } = fake;
    await openSection(user, '勘定科目');
    await user.click(await screen.findByRole('button', { name: '勘定科目を追加' }));
    await user.type(screen.getByLabelText('名称'), '架空の口座');
    await user.click(screen.getByLabelText('現金預金'));
    await user.selectOptions(screen.getByLabelText('区分'), '負債');
    expect((screen.getByLabelText('現金預金') as HTMLInputElement).checked).toBe(false);
    await user.selectOptions(screen.getByLabelText('区分'), '資産');
    expect((screen.getByLabelText('現金預金') as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('勘定科目を追加しました。')).toBeTruthy();
    expect(bodyOf(fake, '/rest/v1/rpc/create_account')).toMatchObject({ p_category: 'asset', p_is_cash: true });
  });
});

describe('変更で保たれる項目', () => {
  it('取引先の名称を変えても別名を消さない', async () => {
    const fake = await signIn();
    const { user } = fake;
    await openSection(user, '取引先');
    await user.click(await screen.findByRole('button', { name: '架空商店を変更' }));
    await user.clear(screen.getByLabelText('名称'));
    await user.type(screen.getByLabelText('名称'), '架空商店B');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('取引先を変更しました。')).toBeTruthy();
    expect(bodyOf(fake, '/rest/v1/rpc/update_partner')).toMatchObject({ p_name: '架空商店B', p_aliases: ['カクウ商店'] });
  });

  it('科目の名称を変えても、現金預金・消込対象・使用停止を消さない', async () => {
    const fake = await signIn();
    const { user } = fake;
    await openSection(user, '勘定科目');
    await user.click(await screen.findByRole('button', { name: '普通預金(口座1)を変更' }));
    await user.clear(screen.getByLabelText('名称'));
    await user.type(screen.getByLabelText('名称'), '普通預金(口座1)B');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('勘定科目を変更しました。')).toBeTruthy();
    expect(bodyOf(fake, '/rest/v1/rpc/update_account')).toMatchObject({
      p_id: 2,
      p_is_cash: true,
      p_is_reconcilable: false,
      p_is_disabled: false,
    });

    await user.click(await screen.findByRole('button', { name: '停止中の費目を変更' }));
    await user.clear(screen.getByLabelText('名称'));
    await user.type(screen.getByLabelText('名称'), '停止中の費目B');
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('勘定科目を変更しました。');
    expect(bodyOf(fake, '/rest/v1/rpc/update_account')).toMatchObject({ p_id: 11, p_is_disabled: true });
  });

  it('停止中の活動の名称を変えても停止は残る', async () => {
    const fake = await signIn();
    const { user } = fake;
    await openSection(user, '活動');
    await user.click(await screen.findByRole('button', { name: '旧講座を変更' }));
    await user.clear(screen.getByLabelText('名称'));
    await user.type(screen.getByLabelText('名称'), '旧講座B');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('活動を変更しました。')).toBeTruthy();
    expect(bodyOf(fake, '/rest/v1/rpc/update_activity')).toEqual({ p_id: 202, p_name: '旧講座B', p_is_disabled: true });
  });
});

describe('結果不明の取引の再送', () => {
  it('結果不明のあとでマスタ管理に行き、戻って再送しても同じ一意キーを使う', async () => {
    let first = true;
    const fake = await signIn({
      handle: (call) => {
        if (call.path === '/rest/v1/rpc/create_entry' && first) {
          first = false;
          throw new TypeError('Failed to fetch');
        }
        return undefined;
      },
    });
    const { user } = fake;
    await fillEntry(user);
    await user.click(screen.getByRole('button', { name: '登録' }));
    await screen.findByText(/登録できたかどうか分かりません/);
    await openSection(user, '取引先');
    await screen.findByRole('heading', { name: 'マスタ管理' });
    await user.click(entryNav());
    await user.click(screen.getByRole('button', { name: '登録' }));
    await waitFor(() => expect(calls(fake, '/rest/v1/rpc/create_entry')).toHaveLength(2));
    const keys = calls(fake, '/rest/v1/rpc/create_entry').map((c) => c.body.p_key);
    expect(keys[1]).toBe(keys[0]);
  });
});

describe('選択肢の再取得', () => {
  it('読み直しに失敗したら、再取得のボタンで取り直せる', async () => {
    let failAccounts = false;
    const { user } = await signIn({
      handle: (call) =>
        failAccounts && call.method === 'GET' && call.path === '/rest/v1/accounts' && call.params.has('is_disabled')
          ? json({ code: '57014', message: '架空の時間切れ' }, 500)
          : undefined,
    });
    await fillEntry(user);
    await openSection(user, '活動');
    failAccounts = true;
    await user.click(await screen.findByRole('button', { name: '活動を追加' }));
    await user.type(screen.getByLabelText('名称'), '別の講座');
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('活動を追加しました。');
    expect(await screen.findByText('取引の登録の選択肢を更新できませんでした。')).toBeTruthy();
    failAccounts = false;
    await user.click(screen.getByRole('button', { name: '選択肢を再取得' }));
    await waitFor(() => expect(screen.queryByText('取引の登録の選択肢を更新できませんでした。')).toBeNull());
    expect((screen.getByLabelText('決済口座') as HTMLSelectElement).value).toBe('1');
  });

  it('遅れて届いた古い読み直しの応答は、新しい応答を上書きしない', async () => {
    let holdNext = false;
    let release: (() => void) | undefined;
    const { user, store } = await signIn({
      handle: (call) => {
        if (holdNext && call.method === 'GET' && call.path === '/rest/v1/accounts' && call.params.has('is_disabled')) {
          holdNext = false;
          const held = holdResponse(store.accounts.filter((a) => !a.is_disabled));
          release = held.release;
          return held.response;
        }
        return undefined;
      },
    });
    holdNext = true;
    await openSection(user, '勘定科目');
    await user.click(await screen.findByRole('button', { name: '勘定科目を追加' }));
    await user.type(screen.getByLabelText('名称'), 'Aの科目');
    await user.selectOptions(screen.getByLabelText('区分'), '費用');
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('Aの科目');
    await user.click(screen.getByRole('button', { name: '勘定科目を追加' }));
    await user.type(screen.getByLabelText('名称'), 'Bの科目');
    await user.selectOptions(screen.getByLabelText('区分'), '費用');
    await user.click(screen.getByRole('button', { name: '保存' }));
    await within(table()).findByText('Bの科目');
    release!();
    await pause();
    await user.click(entryNav());
    const options = within(screen.getByLabelText('科目')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toContain('Bの科目');
  });
});

describe('外れた値の案内と、保存の解除(2回目)', () => {
  /** 取引の登録の中身を埋める。決済口座は引数で選ぶ */
  async function fillWith(user: User, payment: string, amount = '1200') {
    await screen.findByRole('heading', { name: '取引の登録' });
    await user.selectOptions(screen.getByLabelText('決済口座'), payment);
    await user.selectOptions(screen.getByLabelText('科目'), '消耗品費');
    await user.type(screen.getByLabelText('金額(円)'), amount);
    await user.selectOptions(screen.getByLabelText('事業区分'), '非収益事業');
  }

  const sameDayEntry = () => ({
    id: 1,
    entry_number: 1,
    entry_date: todayInJapan(),
    status: 'active' as const,
    idempotency_key: 'other-1',
    journal_lines: [
      { line_no: 1, side: 'debit' as const, account_id: 9, amount: 1200, partner_id: null, activity_id: null, business_category: 'non_profit', note: '' },
    ],
  });

  it('外れた決済口座の重複の確認は消え、確認して登録でも外す前の内容は送られない', async () => {
    const fake = await signIn({ entries: [sameDayEntry()] });
    const { user } = fake;
    await fillWith(user, '架空の預金口座');
    await user.click(screen.getByRole('button', { name: '登録' }));
    expect(await screen.findByRole('button', { name: '確認して登録する' })).toBeTruthy();

    await openSection(user, '勘定科目');
    await user.click(await screen.findByRole('button', { name: '架空の預金口座を変更' }));
    await user.click(screen.getByLabelText('使用停止'));
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('勘定科目を変更しました。');

    await user.click(entryNav());
    expect(await screen.findByText(/決済口座「架空の預金口座」/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '確認して登録する' })).toBeNull();
    expect(screen.queryByText(/同じ日付・金額・取引先/)).toBeNull();
    expect((screen.getByLabelText('決済口座') as HTMLSelectElement).value).toBe('');

    // 決済口座を選び直し、金額を変えて登録する。外した口座の行は送られない
    await user.selectOptions(screen.getByLabelText('決済口座'), '現金');
    await user.clear(screen.getByLabelText('金額(円)'));
    await user.type(screen.getByLabelText('金額(円)'), '1300');
    await user.click(screen.getByRole('button', { name: '登録' }));
    await waitFor(() => expect(calls(fake, '/rest/v1/rpc/create_entry')).toHaveLength(1));
    const lines = bodyOf(fake, '/rest/v1/rpc/create_entry').p_lines as { account_id: number }[];
    expect(lines.some((l) => l.account_id === 12)).toBe(false);
  });

  it('取引先が外れたら、取引先を空にして知らせる', async () => {
    const fake = await signIn();
    const { user, store } = fake;
    await screen.findByRole('heading', { name: '取引の登録' });
    await user.selectOptions(screen.getByLabelText('取引先'), '架空商店');
    store.partners = store.partners.filter((p) => p.id !== 101);
    await openSection(user, '活動');
    await user.click(await screen.findByRole('button', { name: '活動を追加' }));
    await user.type(screen.getByLabelText('名称'), '別の講座');
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('活動を追加しました。');
    await user.click(entryNav());
    expect(await screen.findByText(/取引先「架空商店」/)).toBeTruthy();
    expect((screen.getByLabelText('取引先') as HTMLSelectElement).value).toBe('');
  });

  it('使える値は外さず、知らせもしない', async () => {
    const { user } = await signIn();
    await fillWith(user, '現金');
    await user.selectOptions(screen.getByLabelText('活動'), '架空講座');
    await user.selectOptions(screen.getByLabelText('取引先'), 'テスト太郎');
    await openSection(user, '活動');
    await user.click(await screen.findByRole('button', { name: '活動を追加' }));
    await user.type(screen.getByLabelText('名称'), '別の講座');
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('活動を追加しました。');
    await user.click(entryNav());
    await screen.findByRole('heading', { name: '取引の登録' });
    expect((screen.getByLabelText('決済口座') as HTMLSelectElement).value).toBe('1');
    expect((screen.getByLabelText('科目') as HTMLSelectElement).value).toBe('9');
    expect((screen.getByLabelText('活動') as HTMLSelectElement).value).toBe('201');
    expect((screen.getByLabelText('取引先') as HTMLSelectElement).value).toBe('102');
    expect(screen.queryByText(/外しました/)).toBeNull();
  });

  it('外した案内は、別の値を外すたびに積み上がる', async () => {
    const { user } = await signIn();
    await fillWith(user, '架空の預金口座');
    await openSection(user, '勘定科目');
    await user.click(await screen.findByRole('button', { name: '架空の預金口座を変更' }));
    await user.click(screen.getByLabelText('使用停止'));
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('勘定科目を変更しました。');
    await user.click(await screen.findByRole('button', { name: '消耗品費を変更' }));
    await user.click(screen.getByLabelText('使用停止'));
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('勘定科目を変更しました。');
    await user.click(entryNav());
    expect(await screen.findByText(/決済口座「架空の預金口座」/)).toBeTruthy();
    expect(screen.getByText(/科目「消耗品費」/)).toBeTruthy();
  });

  it('登録に成功したら、外した案内は消える', async () => {
    const { user } = await signIn();
    await fillWith(user, '現金');
    await user.selectOptions(screen.getByLabelText('活動'), '架空講座');
    await openSection(user, '活動');
    await user.click(await screen.findByRole('button', { name: '架空講座を変更' }));
    await user.click(screen.getByLabelText('使用停止'));
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('活動を変更しました。');
    await user.click(entryNav());
    expect(await screen.findByText(/活動「架空講座」/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '登録' }));
    expect(await screen.findByText('登録しました。')).toBeTruthy();
    expect(screen.queryByText(/外しました/)).toBeNull();
  });

  it('保存直前の取り直しが失敗したら、保存せず、切替の無効化も解除される', async () => {
    let failFetch = false;
    const fake = await signIn({
      handle: (call) =>
        failFetch && call.method === 'GET' && call.path === '/rest/v1/accounts' && !call.params.has('is_disabled')
          ? json({ code: '57014', message: '架空の時間切れ' }, 500)
          : undefined,
    });
    const { user } = fake;
    await openSection(user, '勘定科目');
    await user.click(await screen.findByRole('button', { name: '架空の費目を変更' }));
    failFetch = true;
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('最新の内容を取得できませんでした。保存していません。')).toBeTruthy();
    expect(calls(fake, '/rest/v1/rpc/update_account')).toHaveLength(0);
    expect(entryNav().disabled).toBe(false);
    expect((screen.getByRole('button', { name: '活動' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('保存でエラーが返った後も、切替の無効化は解除される', async () => {
    const { user } = await signIn({
      handle: (call) =>
        call.path === '/rest/v1/rpc/create_activity' ? json({ code: '23514', message: '活動の名称が不正です' }, 400) : undefined,
    });
    await openSection(user, '活動');
    await user.click(await screen.findByRole('button', { name: '活動を追加' }));
    await user.type(screen.getByLabelText('名称'), '架空の名称');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('活動の名称が不正です')).toBeTruthy();
    expect(entryNav().disabled).toBe(false);
    expect((screen.getByRole('button', { name: '勘定科目' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('結果が分からない取引先の追加と、古い表示(3回目)', () => {
  it('追加が反映されていたら、入力を閉じて同じ名称の取引先があると知らせ、送り直さない', async () => {
    // 保存は偽のDBに届いて登録されたが、応答だけが届かなかった
    const holder: { store?: Row } = {};
    const fake = await signIn({
      handle: (call) => {
        if (call.path !== '/rest/v1/rpc/create_partner') return undefined;
        holder.store!.partners.push({ id: 555, name: call.body.p_name, kind: 'business', aliases: [], member_id: null, profile_id: null });
        throw new TypeError('Failed to fetch');
      },
    });
    holder.store = fake.store as unknown as Row;
    const { user } = fake;
    await openSection(user, '取引先');
    await user.click(await screen.findByRole('button', { name: '取引先を追加' }));
    await user.type(screen.getByLabelText('名称'), '架空四郎');
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(
      await screen.findByText('同じ名称の取引先がすでに登録されています。前の保存は反映されていたため、入力を閉じました。'),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '取引先の追加' })).toBeNull();
    expect(calls(fake, '/rest/v1/rpc/create_partner')).toHaveLength(1);
  });

  it('一覧が取り直せないあいだは保存せず、取り直せてから保存する', async () => {
    let failCreate = true;
    let failPartners = false;
    const { user, ...fake } = await signIn({
      handle: (call) => {
        if (call.path === '/rest/v1/rpc/create_partner' && failCreate) throw new TypeError('Failed to fetch');
        if (call.method === 'GET' && call.path === '/rest/v1/partners' && failPartners)
          return json({ code: '57014', message: '架空の時間切れ' }, 500);
        return undefined;
      },
    });
    await openSection(user, '取引先');
    await user.click(await screen.findByRole('button', { name: '取引先を追加' }));
    await user.type(screen.getByLabelText('名称'), '架空五郎');
    failPartners = true;
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText(/反映されたかどうか分かりません/);
    // 一覧が読めないので、再取得の案内を出す
    expect(screen.getByRole('button', { name: '一覧を再取得' })).toBeTruthy();
    expect(calls(fake, '/rest/v1/rpc/create_partner')).toHaveLength(1);

    // 取り直せないあいだは、次の保存もしない
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('一覧を取り直せませんでした。保存していません。')).toBeTruthy();
    expect(calls(fake, '/rest/v1/rpc/create_partner')).toHaveLength(1);
    expect(screen.getByLabelText('名称')).toBeTruthy();

    // 取り直せたら、同じ名称がなければ保存する
    failPartners = false;
    failCreate = false;
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('取引先を追加しました。')).toBeTruthy();
    expect(calls(fake, '/rest/v1/rpc/create_partner')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: '一覧を再取得' })).toBeNull();
  });

  it('同じ名称の取引先が見つかれば、取り直せてからの保存も送らない', async () => {
    let failCreate = true;
    let failPartners = false;
    const fake = await signIn({
      handle: (call) => {
        if (call.path === '/rest/v1/rpc/create_partner' && failCreate) throw new TypeError('Failed to fetch');
        if (call.method === 'GET' && call.path === '/rest/v1/partners' && failPartners)
          return json({ code: '57014', message: '架空の時間切れ' }, 500);
        return undefined;
      },
    });
    const { user } = fake;
    await openSection(user, '取引先');
    await user.click(await screen.findByRole('button', { name: '取引先を追加' }));
    await user.type(screen.getByLabelText('名称'), '架空六郎');
    failPartners = true;
    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText(/反映されたかどうか分かりません/);
    // 一覧が読めないあいだに、ほかで同じ名称が登録された
    fake.store.partners.push({ id: 556, name: '架空六郎', kind: 'business', aliases: [], member_id: null, profile_id: null });
    failPartners = false;
    failCreate = false;
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText(/同じ名称の取引先がすでに登録されています/)).toBeTruthy();
    expect(calls(fake, '/rest/v1/rpc/create_partner')).toHaveLength(1);
  });

  it('ほかで変更されていた保存の後も、取引先の選択肢を読み直す', async () => {
    const { user, ...fake } = await signIn();
    const optionReads = () => fake.calls.filter((c) => c.path === '/rest/v1/accounts' && c.params.has('is_disabled')).length;
    await openSection(user, '勘定科目');
    await user.click(await screen.findByRole('button', { name: '架空の費目を変更' }));
    fake.store.accounts.find((a) => a.id === 10)!.name = '外で変えた名前';
    await user.clear(screen.getByLabelText('名称'));
    await user.type(screen.getByLabelText('名称'), '手元の名前');
    const before = optionReads();
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('ほかで変更されています。開き直してください。')).toBeTruthy();
    await waitFor(() => expect(optionReads()).toBeGreaterThan(before));
  });
});
