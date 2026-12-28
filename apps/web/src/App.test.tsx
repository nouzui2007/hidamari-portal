import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { fetchAll } from './features/kaikei/api';
import { DISABLED_ACCOUNT_ID, fakeSupabase, json, type Call, type FakeEntry, type FakeOptions } from './test/fakeSupabase';
import { todayInJapan } from './features/kaikei/date';

afterEach(cleanup);

async function login(options: FakeOptions = {}) {
  const fake = fakeSupabase(options);
  const user = userEvent.setup();
  render(<App client={fake.client} />);
  await user.type(await screen.findByLabelText('メールアドレス'), 'test@example.com');
  await user.type(screen.getByLabelText('パスワード'), 'fake-password');
  await user.click(screen.getByRole('button', { name: 'ログイン' }));
  const created = () => fake.calls.filter((c) => c.path === '/rest/v1/rpc/create_entry');
  return { ...fake, authUser: fake.user, user, created };
}

type User = ReturnType<typeof userEvent.setup>;

async function fill(user: User, amount = '1200') {
  await screen.findByRole('heading', { name: '取引の登録' });
  await user.selectOptions(screen.getByLabelText('決済口座'), '現金');
  await user.selectOptions(screen.getByLabelText('科目'), '消耗品費');
  await user.type(screen.getByLabelText('金額(円)'), amount);
  await user.selectOptions(screen.getByLabelText('事業区分'), '非収益事業');
}

const register = (user: User) => user.click(screen.getByRole('button', { name: '登録' }));
const amountValue = () => (screen.getByLabelText('金額(円)') as HTMLInputElement).value;
const isCreate = (c: Call) => c.path === '/rest/v1/rpc/create_entry';
const selected = (label: string) => (screen.getByLabelText(label) as HTMLSelectElement).value;
const buttonDisabled = () => (screen.getByRole('button', { name: '登録' }) as HTMLButtonElement).disabled;

const line = (accountId: number, amount: number, partnerId: number | null, category = 'non_profit', side: 'debit' | 'credit' = 'debit') => ({
  line_no: 1,
  side,
  account_id: accountId,
  amount,
  partner_id: partnerId,
  activity_id: null,
  business_category: category,
  note: '',
});

const entry = (id: number, patch: Partial<FakeEntry>): FakeEntry => ({
  id,
  entry_number: id,
  entry_date: todayInJapan(),
  status: 'active',
  idempotency_key: `other-${id}`,
  journal_lines: [line(9, 1200, null)],
  ...patch,
});

/** 応答の本文を release() まで止める */
function heldResponse(body: unknown) {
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

describe('ログイン後の振り分け', () => {
  it('利用停止', async () => {
    await login({ status: { active: false, must_change_password: false, mfa_required: false } });
    expect(await screen.findByText(/このアカウントは利用できません/)).toBeTruthy();
    expect(screen.queryByText('取引の登録')).toBeNull();
  });

  it('仮パスワードのままは業務画面を出さない', async () => {
    await login({ status: { active: true, must_change_password: true, mfa_required: true } });
    expect(await screen.findByText('パスワード変更が必要。この機能は準備中')).toBeTruthy();
    expect(screen.queryByText('取引の登録')).toBeNull();
  });

  it('会計の権限がなければ登録画面を出さない', async () => {
    await login({ roles: [] });
    expect(await screen.findByText('取引を登録する権限がありません。')).toBeTruthy();
    expect(screen.queryByText('取引の登録')).toBeNull();
  });

  it('TOTPを登録して検証すると登録画面になる', async () => {
    const { user, calls } = await login({ status: { active: true, must_change_password: false, mfa_required: true } });
    await user.click(await screen.findByRole('button', { name: '認証アプリを登録する' }));
    expect(await screen.findByText('FAKESECRET')).toBeTruthy();
    expect(screen.getByRole('img', { name: '二要素認証の登録用QRコード' })).toBeTruthy();
    await user.type(screen.getByLabelText('認証コード(6桁)'), '123456');
    await user.click(screen.getByRole('button', { name: '確認する' }));
    expect(await screen.findByRole('heading', { name: '取引の登録' })).toBeTruthy();
    expect(calls.some((c) => c.path === '/auth/v1/factors/factor-new/verify')).toBe(true);
  });

  it('登録済みの利用者はコードの入力だけ。ログアウトできる', async () => {
    const { user } = await login({
      status: { active: true, must_change_password: false, mfa_required: true },
      factors: [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }],
    });
    expect(await screen.findByLabelText('認証コード(6桁)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '認証アプリを登録する' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'ログアウト' }));
    expect(await screen.findByRole('button', { name: 'ログイン' })).toBeTruthy();
  });
});

describe('取引の登録', () => {
  it('登録すると新しいキーになり、続けて入力できる', async () => {
    const { user, created } = await login();
    await fill(user, '１，２００');
    await user.click(screen.getByRole('button', { name: '登録して続けて入力' }));
    expect(await screen.findByText('登録しました。')).toBeTruthy();
    expect(amountValue()).toBe('');
    expect((screen.getByLabelText('決済口座') as HTMLSelectElement).value).toBe('1');
    expect(created()[0]!.body.p_lines).toMatchObject([
      { side: 'debit', account_id: 9, amount: 1200 },
      { side: 'credit', account_id: 1, amount: 1200 },
    ]);

    await user.selectOptions(screen.getByLabelText('科目'), '消耗品費');
    await user.type(screen.getByLabelText('金額(円)'), '5');
    await user.selectOptions(screen.getByLabelText('事業区分'), '非収益事業');
    await register(user);
    await waitFor(() => expect(created()).toHaveLength(2));
    expect(created()[1]!.body.p_key).not.toBe(created()[0]!.body.p_key);
  });

  it('行を複製・追加・削除できる', async () => {
    const { user } = await login();
    await fill(user, '100');
    await user.click(screen.getByRole('button', { name: '明細1を複製' }));
    expect(screen.getAllByLabelText('金額(円)')).toHaveLength(2);
    expect(screen.getByLabelText('合計').textContent).toBe('合計 200円');
    await user.click(screen.getByRole('button', { name: '行を追加' }));
    await user.click(screen.getByRole('button', { name: '明細3を削除' }));
    await user.click(screen.getByRole('button', { name: '明細2を削除' }));
    expect(screen.getAllByLabelText('金額(円)')).toHaveLength(1);
  });

  it('取引先の前回値は空欄だけに入れる', async () => {
    const { user } = await login({
      handle: (c) =>
        c.path === '/rest/v1/journal_entries' && c.params.has('journal_lines.partner_id')
          ? json([{ id: 1, journal_lines: [{ line_no: 1, account_id: 10, business_category: 'common' }] }])
          : undefined,
    });
    await screen.findByRole('heading', { name: '取引の登録' });
    await user.selectOptions(screen.getByLabelText('事業区分'), '収益事業');
    await user.selectOptions(screen.getByLabelText('取引先'), '架空商店');
    await waitFor(() => expect((screen.getByLabelText('科目') as HTMLSelectElement).value).toBe('10'));
    expect((screen.getByLabelText('事業区分') as HTMLSelectElement).value).toBe('profit');
  });

  it('同じ日付・金額・取引先があれば、確認してから登録する', async () => {
    const { user, created } = await login({
      handle: (c) =>
        c.path === '/rest/v1/journal_entries' && c.params.get('offset') === '0'
          ? json([
              {
                id: 1,
                entry_number: 7,
                idempotency_key: 'other',
                journal_lines: [{ side: 'debit', amount: 1200, partner_id: null }],
              },
            ])
          : undefined,
    });
    await fill(user);
    await register(user);
    expect(await screen.findByText(/伝票番号 7/)).toBeTruthy();
    expect(created()).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: '確認して登録する' }));
    expect(await screen.findByText('登録しました。')).toBeTruthy();
    expect(created()).toHaveLength(1);
  });

  it('DBの日本語のエラーを表示し、再送は同じキーを使う', async () => {
    const { user, created } = await login({
      handle: (c) => (isCreate(c) ? json({ code: '23514', message: '締めた月は変更できません' }, 400) : undefined),
    });
    await fill(user);
    await register(user);
    expect(await screen.findByText('締めた月は変更できません')).toBeTruthy();
    expect(amountValue()).toBe('1200');
    await register(user);
    await waitFor(() => expect(created()).toHaveLength(2));
    expect(created()[1]!.body.p_key).toBe(created()[0]!.body.p_key);
  });

  it('送信中は二重に送信できない', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const fake = await login({
      handle: (c) => {
        if (!isCreate(c)) return undefined;
        // 応答の本文を止めて、送信中の状態を作る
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
    await fill(fake.user);
    await register(fake.user);
    await screen.findByText('送信中…');
    await register(fake.user);
    expect(fake.created()).toHaveLength(1);
    release();
    expect(await screen.findByText('登録しました。')).toBeTruthy();
  });

  /**
   * 1回目は保存されたが応答が届かず、2回目は同じキーで重複になる。
   * 重複確認の一覧(日付で検索)には出ないようにして、create_entry の重複エラーを通す
   */
  async function lostThenDuplicate(savedStatus: FakeEntry['status'] = 'active') {
    const entries: FakeEntry[] = [];
    const fake = await login({
      entries,
      handle: (c) => {
        if (c.path === '/rest/v1/journal_entries' && c.params.has('entry_date')) return json([]);
        if (!isCreate(c)) return undefined;
        if (entries.some((e) => e.idempotency_key === c.body.p_key)) return json({ code: '23505', message: '同じ内容がすでに登録されています' }, 409);
        entries.push(
          entry(3, {
            entry_date: c.body.p_date,
            status: savedStatus,
            idempotency_key: c.body.p_key,
            journal_lines: c.body.p_lines.map((l: object, i: number) => ({ ...l, line_no: i + 1 })),
          }),
        );
        throw new TypeError('Failed to fetch');
      },
    });
    // 別のキーの伝票。キーで絞り込まないと、これを保存内容と取り違える
    entries.push(entry(2, {}));
    await fill(fake.user);
    await register(fake.user);
    expect(await screen.findByText(/登録できたかどうか分かりません/)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('再読み込みやログアウトをした場合は、登録済みかどうかを確認');
    return { ...fake, entries };
  }

  it('同じ内容の再送で重複なら、登録できていたと表示する', async () => {
    const { user, created } = await lostThenDuplicate();
    await register(user);
    expect(await screen.findByText(/前の送信で登録できていました\(伝票番号 3\)/)).toBeTruthy();
    expect(amountValue()).toBe('');
    expect(created()[1]!.body.p_key).toBe(created()[0]!.body.p_key);
  });

  it('直して再送して重複なら、直した内容は保存されていないと表示する', async () => {
    const { user, created } = await lostThenDuplicate();
    await user.clear(screen.getByLabelText('金額(円)'));
    await user.type(screen.getByLabelText('金額(円)'), '1300');
    await register(user);
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('今の入力内容は保存されていません。')).toBeTruthy();
    expect(alert.textContent).toContain('消耗品費 1,200円');
    expect(screen.queryByText(/登録しました|登録できていました/)).toBeNull();
    expect(amountValue()).toBe('1300');
    expect((screen.getByRole('button', { name: '登録' }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole('button', { name: '別の伝票として登録し直す' }));
    await register(user);
    await waitFor(() => expect(created()).toHaveLength(3));
    expect(created()[2]!.body.p_key).not.toBe(created()[0]!.body.p_key);
  });
});

describe('保存内容との食い違い', () => {
  async function lostAndSaved(entries: FakeEntry[] = []) {
    const fake = await login({
      entries,
      handle: (c) => {
        if (!isCreate(c)) return undefined;
        if (entries.some((e) => e.idempotency_key === c.body.p_key))
          return json({ code: '23505', message: '同じ内容がすでに登録されています' }, 409);
        if (entries.length > 0) return undefined;
        entries.push(
          entry(3, {
            entry_date: c.body.p_date,
            idempotency_key: c.body.p_key,
            journal_lines: c.body.p_lines.map((l: object, i: number) => ({ ...l, line_no: i + 1 })),
          }),
        );
        throw new TypeError('Failed to fetch');
      },
    });
    await fill(fake.user);
    await register(fake.user);
    await screen.findByText(/登録できたかどうか分かりません/);
    return fake;
  }

  it('重複確認の一覧に自分のキーの伝票があれば、送り直さずに成功とする', async () => {
    const { user, created } = await lostAndSaved();
    await register(user);
    expect(await screen.findByText(/前の送信で登録できていました\(伝票番号 3\)/)).toBeTruthy();
    expect(screen.queryByText(/同じ日付・金額・取引先/)).toBeNull();
    expect(created()).toHaveLength(1);
  });

  it('保存済みの内容でよいを選ぶと、表示が消えて新しいキーで登録できる', async () => {
    const { user, created } = await lostAndSaved();
    await user.clear(screen.getByLabelText('金額(円)'));
    await user.type(screen.getByLabelText('金額(円)'), '1300');
    await register(user);
    await user.click(await screen.findByRole('button', { name: '保存済みの内容でよい(入力を消す)' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(buttonDisabled()).toBe(false);
    await fill(user, '50');
    await register(user);
    expect(await screen.findByText('登録しました。')).toBeTruthy();
    expect(created()).toHaveLength(2);
    expect(created()[1]!.body.p_key).not.toBe(created()[0]!.body.p_key);
  });

  it('発生日だけを直して再送しても、保存されていないと表示する', async () => {
    const { user, created } = await lostAndSaved();
    fireEvent.change(screen.getByLabelText('発生日'), { target: { value: '2027-04-02' } });
    await register(user);
    expect(await screen.findByText('今の入力内容は保存されていません。')).toBeTruthy();
    expect(screen.queryByText(/登録できていました/)).toBeNull();
    expect(created()).toHaveLength(2);
    expect((screen.getByLabelText('発生日') as HTMLInputElement).value).toBe('2027-04-02');
  });

  it('食い違いの表示は、入力を変えても消えない', async () => {
    const { user } = await lostAndSaved();
    await user.type(screen.getByLabelText('備考'), 'x');
    await register(user);
    expect(await screen.findByText('今の入力内容は保存されていません。')).toBeTruthy();
    await user.type(screen.getByLabelText('備考'), 'y');
    await user.click(screen.getByRole('button', { name: '行を追加' }));
    expect(screen.getByText('今の入力内容は保存されていません。')).toBeTruthy();
    expect(buttonDisabled()).toBe(true);
  });

  it('同じ内容でも保存された伝票が取消済みなら、成功にしない', async () => {
    const entries: FakeEntry[] = [];
    const { user } = await lostAndSaved(entries);
    entries[0]!.status = 'cancelled';
    await register(user);
    expect(await screen.findByText('今の入力内容は保存されていません。')).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('伝票番号 3 として登録されましたが、その伝票は取り消されています。');
    expect(alert.textContent).not.toContain('直す前の内容が');
    expect(alert.textContent).not.toContain('両方が残ります');
    expect(screen.getByRole('button', { name: '登録しない(入力を消す)' })).toBeTruthy();
    expect(screen.queryByText(/登録できていました/)).toBeNull();
  });
});

describe('重複の警告の条件', () => {
  it.each<[string, Partial<FakeEntry>]>([
    ['取消した伝票', { status: 'cancelled' }],
    ['別の日の伝票', { entry_date: '2000-01-01' }],
    ['取引先がある伝票(入力は指定なし)', { journal_lines: [line(9, 1200, 101)] }],
    ['金額が違う伝票', { journal_lines: [line(9, 1201, null)] }],
  ])('%s は警告しない', async (_, patch) => {
    const { user, created } = await login({ entries: [entry(1, patch)] });
    await fill(user);
    await register(user);
    expect(await screen.findByText('登録しました。')).toBeTruthy();
    expect(created()).toHaveLength(1);
  });

  it.each<[string, number, boolean]>([
    ['同じ取引先', 101, true],
    ['別の取引先', 102, false],
  ])('%s の伝票', async (_, partnerId, warns) => {
    const { user, created } = await login({ entries: [entry(1, { journal_lines: [line(9, 1200, partnerId)] })] });
    await fill(user);
    await user.selectOptions(screen.getByLabelText('取引先'), '架空商店');
    await register(user);
    expect(await screen.findByText(warns ? /同じ日付・金額・取引先/ : '登録しました。')).toBeTruthy();
    expect(created()).toHaveLength(warns ? 0 : 1);
  });
});

describe('前回値と収支の切替', () => {
  it('有効で収支が合う、使用停止でない直近の伝票を使う', async () => {
    const used = (id: number, date: string, account: number, patch: Partial<FakeEntry> = {}) =>
      entry(id, { entry_date: date, journal_lines: [line(account, 100, 101, 'common')], ...patch });
    const { user } = await login({
      entries: [
        used(1, '2027-04-01', 9),
        used(2, '2027-05-01', 10), // これが正しい
        used(3, '2027-04-15', 9),
        used(4, '2027-06-01', 9, { status: 'cancelled' }),
        used(5, '2027-06-02', 7),
        used(6, '2027-06-03', DISABLED_ACCOUNT_ID),
        entry(7, { entry_date: '2027-06-04', journal_lines: [line(9, 100, 102, 'profit')] }),
      ],
    });
    await screen.findByRole('heading', { name: '取引の登録' });
    await user.selectOptions(screen.getByLabelText('取引先'), '架空商店');
    await waitFor(() => expect(selected('科目')).toBe('10'));
    expect(selected('事業区分')).toBe('common');
  });

  it('取引先を切り替えた後に届いた前の返事は捨てる', async () => {
    const slow = heldResponse([{ id: 1, journal_lines: [{ line_no: 1, account_id: 10, business_category: 'common' }] }]);
    const { user, calls } = await login({
      handle: (c) => (c.params.get('journal_lines.partner_id') === 'eq.101' ? slow.response : undefined),
    });
    await screen.findByRole('heading', { name: '取引の登録' });
    await user.selectOptions(screen.getByLabelText('取引先'), '架空商店');
    await user.selectOptions(screen.getByLabelText('取引先'), 'テスト太郎');
    await waitFor(() => expect(calls.some((c) => c.params.get('journal_lines.partner_id') === 'eq.102')).toBe(true));
    await act(async () => {
      slow.release();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(selected('科目')).toBe('');
    expect(selected('事業区分')).toBe('');
  });

  it('登録に成功した後で前回値が届いても、次の入力は空のまま', async () => {
    const slow = heldResponse([{ id: 1, journal_lines: [{ line_no: 1, account_id: 10, business_category: 'common' }] }]);
    const { user } = await login({
      handle: (c) => (c.params.has('journal_lines.partner_id') ? slow.response : undefined),
    });
    await fill(user);
    await user.selectOptions(screen.getByLabelText('取引先'), '架空商店');
    await register(user);
    await screen.findByText('登録しました。');
    await act(async () => {
      slow.release();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(selected('科目')).toBe('');
    expect(selected('事業区分')).toBe('');
  });

  const history = (id: number, partnerId: number, account: number, category: string) =>
    entry(id, { journal_lines: [line(account, 100, partnerId, category)] });
  const choosePartner = (user: User, name: string) => user.selectOptions(screen.getByLabelText('取引先'), name);

  it('自動で入れた科目と事業区分は、取引先の切替で置き換わる', async () => {
    const { user } = await login({ entries: [history(1, 101, 10, 'common'), history(2, 102, 9, 'profit')] });
    await screen.findByRole('heading', { name: '取引の登録' });
    await choosePartner(user, '架空商店');
    await waitFor(() => expect(selected('科目')).toBe('10'));
    await choosePartner(user, 'テスト太郎');
    await waitFor(() => expect(selected('科目')).toBe('9'));
    expect(selected('事業区分')).toBe('profit');
    await choosePartner(user, '指定なし');
    expect(selected('科目')).toBe('');
    expect(selected('事業区分')).toBe('');
  });

  it('自動で入った後に手で選び直した値は、取引先を切り替えても残る', async () => {
    const { user } = await login({ entries: [history(1, 101, 10, 'common')] });
    await screen.findByRole('heading', { name: '取引の登録' });
    await choosePartner(user, '架空商店');
    await waitFor(() => expect(selected('科目')).toBe('10'));
    await user.selectOptions(screen.getByLabelText('科目'), '消耗品費');
    await user.selectOptions(screen.getByLabelText('事業区分'), '非収益事業');
    await choosePartner(user, 'テスト太郎');
    expect(selected('科目')).toBe('9');
    expect(selected('事業区分')).toBe('non_profit');
  });

  it('収支を切り替えると科目は選び直しになる', async () => {
    const { user } = await login();
    await fill(user);
    await user.click(screen.getByLabelText('収入'));
    await user.click(screen.getByLabelText('支出'));
    expect(selected('科目')).toBe('');
  });

  it('未決済を画面から送ると、相手が未払金になる', async () => {
    const { user, created } = await login();
    await fill(user);
    await user.selectOptions(screen.getByLabelText('決済口座'), '未決済');
    await register(user);
    expect(await screen.findByText('未決済の場合は取引先を選んでください。')).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('取引先(必須)'), '架空商店');
    await register(user);
    expect(await screen.findByText('登録しました。')).toBeTruthy();
    expect(created()[0]!.body.p_lines).toMatchObject([
      { side: 'debit', account_id: 9, amount: 1200, partner_id: 101, business_category: 'non_profit' },
      { side: 'credit', account_id: 5, amount: 1200, partner_id: 101, business_category: 'non_profit' },
    ]);
  });
});

describe('認証切れ・通信', () => {
  const failures = [
    ['42501', 403, 'この操作の権限がありません。ログインし直してください。'],
    ['PGRST301', 401, 'ログインの有効期限が切れました。ログインし直してください。'],
    ['PGRST303', 401, 'ログインの有効期限が切れました。ログインし直してください。'],
  ] as const;
  // DBの日本語の文言より先にコードを見る
  const fail = (code: string, status: number) => json({ code, message: '架空の日本語の文言' }, status);

  it.each(failures)('登録の %s', async (code, status, message) => {
    const { user } = await login({ handle: (c) => (isCreate(c) ? fail(code, status) : undefined) });
    await fill(user);
    await register(user);
    expect(await screen.findByText(message)).toBeTruthy();
  });

  it.each(failures)('重複確認の %s', async (code, status, message) => {
    const { user, created } = await login({
      handle: (c) => (c.params.has('entry_date') ? fail(code, status) : undefined),
    });
    await fill(user);
    await register(user);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(created()).toHaveLength(0);
  });

  const checkNote = /前の送信が登録されている可能性があります。ログインし直した後/;

  it.each(['重複確認', '登録'] as const)('結果不明の送信の後の%sの認証エラーは、二重登録の注意を添える', async (at) => {
    let sent = 0;
    const { user } = await login({
      handle: (c) => {
        if (isCreate(c)) {
          if (++sent === 1) throw new TypeError('Failed to fetch');
          return fail('42501', 403);
        }
        return at === '重複確認' && sent > 0 && c.params.has('entry_date') ? fail('PGRST301', 401) : undefined;
      },
    });
    await fill(user);
    await register(user);
    await screen.findByText(/登録できたかどうか分かりません/);
    // 2回続けて認証エラーになっても注意は残る
    for (let i = 0; i < 2; i++) {
      await register(user);
      expect(await screen.findByText(/ログインし直してください。$/)).toBeTruthy();
      expect(screen.getByText(checkNote)).toBeTruthy();
    }
  });

  const resendNote = /前の送信が登録されている可能性があります。この画面のまま/;

  it.each<[string, () => Response, string]>([
    ['500', () => json({ message: 'error' }, 500), '重複の確認ができませんでした'],
    ['コード付きの時間切れ', () => json({ code: '57014', message: 'statement timeout' }, 500), '重複の確認ができませんでした'],
  ])('結果不明の送信の後に重複確認が%sでも、注意が残る', async (_, respond, message) => {
    let sent = false;
    const { user } = await login({
      handle: (c) => {
        if (isCreate(c)) {
          sent = true;
          throw new TypeError('Failed to fetch');
        }
        return sent && c.params.has('entry_date') ? respond() : undefined;
      },
    });
    await fill(user);
    await register(user);
    await screen.findByText(/登録できたかどうか分かりません/);
    await register(user);
    expect(await screen.findByText(new RegExp(message))).toBeTruthy();
    expect(screen.getByText(resendNote)).toBeTruthy();
  });

  it('結果不明の送信の後の登録の時間切れ(57014)でも、注意が残る', async () => {
    let sent = 0;
    const { user } = await login({
      handle: (c) => {
        if (!isCreate(c)) return undefined;
        if (++sent === 1) throw new TypeError('Failed to fetch');
        return json({ code: '57014', message: 'statement timeout' }, 500);
      },
    });
    await fill(user);
    await register(user);
    await screen.findByText(/登録できたかどうか分かりません/);
    await register(user);
    expect(await screen.findByText(/エラーコード: 57014/)).toBeTruthy();
    expect(screen.getByText(resendNote)).toBeTruthy();
  });

  it('結果不明の送信の後の入力エラーでも、注意が残る。送信がなければ出ない', async () => {
    const { user } = await login({
      handle: (c) => {
        if (isCreate(c)) throw new TypeError('Failed to fetch');
        return undefined;
      },
    });
    await fill(user);
    await user.clear(screen.getByLabelText('金額(円)'));
    await register(user);
    expect(await screen.findByText(/1行目: 金額は/)).toBeTruthy();
    expect(screen.queryByText(resendNote)).toBeNull();

    await user.type(screen.getByLabelText('金額(円)'), '1200');
    await register(user);
    await screen.findByText(/登録できたかどうか分かりません/);
    // 通信失敗の文言にある注意を、重ねて出さない
    expect(screen.queryByText(resendNote)).toBeNull();
    await user.clear(screen.getByLabelText('金額(円)'));
    await register(user);
    expect(await screen.findByText(/1行目: 金額は/)).toBeTruthy();
    expect(screen.getByText(resendNote)).toBeTruthy();
  });

  it('結果不明の送信が解決した後の認証エラーには、注意を添えない', async () => {
    let sent = 0;
    const { user } = await login({
      handle: (c) => {
        if (!isCreate(c)) return undefined;
        sent++;
        if (sent === 1) throw new TypeError('Failed to fetch');
        return sent === 2 ? json(1) : fail('42501', 403);
      },
    });
    await fill(user);
    await register(user);
    await screen.findByText(/登録できたかどうか分かりません/);
    await register(user);
    await screen.findByText('登録しました。');
    await fill(user);
    await register(user);
    expect(await screen.findByText(/この操作の権限がありません/)).toBeTruthy();
    expect(screen.queryByText(checkNote)).toBeNull();
  });

  it('利用者の状態の確認が認証切れなら、ログインし直しを案内する', async () => {
    await login({ handle: (c) => (c.path === '/rest/v1/rpc/my_status' ? fail('PGRST301', 401) : undefined) });
    expect(await screen.findByText(/ログアウトして、ログインし直してください/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'もう一度確認する' })).toBeNull();
  });

  it('ログアウトに時間がかかる間は、ボタンを無効にして案内する', async () => {
    const { user, client } = await login();
    await screen.findByRole('heading', { name: '取引の登録' });
    let finish!: () => void;
    const signOut = vi
      .spyOn(client.auth, 'signOut')
      .mockReturnValue(new Promise((resolve) => (finish = () => resolve({ error: null }))));
    const button = screen.getByRole('button', { name: 'ログアウト' }) as HTMLButtonElement;
    await user.click(button);
    expect(button.disabled).toBe(true);
    expect(screen.getByText('ログアウト中です。完了するまで画面を閉じないでください')).toBeTruthy();
    await user.click(button);
    expect(signOut).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(button.disabled).toBe(false);
  });

  it('保存内容の確認の権限エラー', async () => {
    const { user } = await login({
      handle: (c) => {
        if (isCreate(c)) return json({ code: '23505', message: '同じ内容がすでに登録されています' }, 409);
        return c.params.has('idempotency_key') ? fail('PGRST303', 401) : undefined;
      },
    });
    await fill(user);
    await register(user);
    expect(await screen.findByText('ログインの有効期限が切れました。ログインし直してください。')).toBeTruthy();
    expect(screen.getByText(checkNote)).toBeTruthy();
  });

  it('一覧の読み込みの認証切れ', async () => {
    await login({ handle: (c) => (c.path === '/rest/v1/accounts' ? fail('PGRST301', 401) : undefined) });
    expect(await screen.findByText('ログインの有効期限が切れました。ログインし直してください。')).toBeTruthy();
  });

  it('DBへの問い合わせはすべて時間切れを指定する', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const { user, calls } = await login({
      handle: (c) => (isCreate(c) ? json({ code: '23505', message: '架空' }, 409) : undefined),
    });
    await fill(user);
    await user.selectOptions(screen.getByLabelText('取引先'), '架空商店');
    await register(user);
    await screen.findByRole('alert');
    const rest = calls.filter((c) => c.path.startsWith('/rest/'));
    expect(rest.some((c) => c.params.has('idempotency_key'))).toBe(true);
    expect(rest.some((c) => c.params.has('journal_lines.partner_id'))).toBe(true);
    expect(rest.filter((c) => !c.signal).map((c) => c.path)).toEqual([]);
    expect(timeout).toHaveBeenCalledWith(30_000);
  });

  it.each<[string, () => Response]>([
    ['サーバーのエラー', () => json({ message: 'error' }, 500)],
    [
      '通信の失敗',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('ログアウトが%sでも、この端末はログアウトする', async (_, respond) => {
    const { user, calls } = await login({ handle: (c) => (c.path === '/auth/v1/logout' ? respond() : undefined) });
    await screen.findByRole('heading', { name: '取引の登録' });
    await user.click(screen.getByRole('button', { name: 'ログアウト' }));
    expect(await screen.findByRole('button', { name: 'ログイン' })).toBeTruthy();
    expect(calls.find((c) => c.path === '/auth/v1/logout')!.params.get('scope')).toBe('local');
  });
});

describe('利用者の切替と二要素認証の再試行', () => {
  it('ログアウトを経ずに利用者が替わったら、状態を確認し直す', async () => {
    let mustChange = false;
    const fake = await login({
      handle: (c) =>
        c.path === '/rest/v1/rpc/my_status'
          ? json([{ active: true, must_change_password: mustChange, mfa_required: false }])
          : undefined,
    });
    await screen.findByRole('heading', { name: '取引の登録' });
    mustChange = true;
    fake.authUser.id = 'user-2';
    await act(async () => {
      await fake.client.auth.signInWithPassword({ email: 'other@example.com', password: 'fake-password' });
    });
    expect(await screen.findByText('パスワード変更が必要。この機能は準備中')).toBeTruthy();
    expect(screen.queryByText('取引の登録')).toBeNull();
  });

  it('登録の応答が届かなくても、押し直すと残った未確認の要素を消して登録できる', async () => {
    const factors: NonNullable<FakeOptions['factors']> = [];
    let lost = false;
    const { user, calls } = await login({
      status: { active: true, must_change_password: false, mfa_required: true },
      factors,
      handle: (c) => {
        if (c.path !== '/auth/v1/factors' || lost) return undefined;
        lost = true;
        factors.push({ id: 'stale', factor_type: 'totp', status: 'unverified' });
        throw new TypeError('Failed to fetch');
      },
    });
    const button = await screen.findByRole('button', { name: '認証アプリを登録する' });
    await user.click(button);
    expect(await screen.findByText(/登録を始められませんでした/)).toBeTruthy();
    await user.click(button);
    expect(await screen.findByText('FAKESECRET')).toBeTruthy();
    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/auth/v1/factors/stale')).toBe(true);
  });
});

describe('二要素認証の登録の直前に確認済みになった場合', () => {
  it('登録し直さず、コードの入力に進む', async () => {
    const factors: NonNullable<FakeOptions['factors']> = [];
    const { user, calls } = await login({
      status: { active: true, must_change_password: false, mfa_required: true },
      factors,
    });
    const button = await screen.findByRole('button', { name: '認証アプリを登録する' });
    // 別の端末やタブで登録が終わった
    factors.push({ id: 'done', factor_type: 'totp', status: 'verified' });
    await user.click(button);
    expect(await screen.findByLabelText('認証コード(6桁)')).toBeTruthy();
    expect(screen.queryByText('FAKESECRET')).toBeNull();
    expect(calls.some((c) => c.path === '/auth/v1/factors' || c.method === 'DELETE')).toBe(false);
  });
});

describe('全件の取得', () => {
  it('サーバーの行数上限が小さくても、空になるまで読む', async () => {
    const all = Array.from({ length: 1234 }, (_, i) => i);
    const rows = await fetchAll((from, to) =>
      Promise.resolve({ data: all.slice(from, Math.min(to + 1, from + 500)), error: null }),
    );
    expect(rows).toEqual(all);
  });
});
