import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from './App';
import { fetchAll } from './features/kaikei/api';
import { fakeSupabase, json, type Call, type FakeOptions } from './test/fakeSupabase';

afterEach(cleanup);

async function login(options: FakeOptions = {}) {
  const fake = fakeSupabase(options);
  const user = userEvent.setup();
  render(<App client={fake.client} />);
  await user.type(await screen.findByLabelText('メールアドレス'), 'test@example.com');
  await user.type(screen.getByLabelText('パスワード'), 'fake-password');
  await user.click(screen.getByRole('button', { name: 'ログイン' }));
  const created = () => fake.calls.filter((c) => c.path === '/rest/v1/rpc/create_entry');
  return { ...fake, user, created };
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

  /** 1回目は応答が届かず、2回目は同じキーで重複になる。保存されているのは1回目の内容 */
  async function lostThenDuplicate() {
    let sent: any;
    const fake = await login({
      handle: (c) => {
        if (isCreate(c)) {
          if (!sent) {
            sent = c.body;
            throw new TypeError('Failed to fetch');
          }
          return json({ code: '23505', message: '同じ内容がすでに登録されています' }, 409);
        }
        if (c.path === '/rest/v1/journal_entries' && c.params.has('idempotency_key'))
          return json([
            {
              id: 1,
              entry_number: 3,
              entry_date: sent.p_date,
              status: 'active',
              journal_lines: sent.p_lines.map((l: object, i: number) => ({ ...l, line_no: i + 1 })),
            },
          ]);
        return undefined;
      },
    });
    await fill(fake.user);
    await register(fake.user);
    expect(await screen.findByText(/登録できたかどうか分かりません/)).toBeTruthy();
    return fake;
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

describe('全件の取得', () => {
  it('サーバーの行数上限が小さくても、空になるまで読む', async () => {
    const all = Array.from({ length: 1234 }, (_, i) => i);
    const rows = await fetchAll((from, to) =>
      Promise.resolve({ data: all.slice(from, Math.min(to + 1, from + 500)), error: null }),
    );
    expect(rows).toEqual(all);
  });
});
