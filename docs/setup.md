# 本番の設定手順

本番への適用は、利用者の了承を得てから行う。パスワード・APIキーはリポジトリや文書に書かない。
`supabase/config.toml` は主にローカル用のため、本番は次を管理画面で設定し、反映を確認する。

## 手順
1. **DBのメジャーバージョン確認**: SQL Editorで `select version();` を実行する。テストは PostgreSQL 16 で行っている。違う場合は同じ版でテストし直し(`PG_BIN=... supabase/tests/run.sh`)、`supabase/config.toml` の `[db] major_version` を本番に合わせる。
2. **マイグレーション適用**: `supabase link` のあと `supabase db push --dry-run` で対象を確認し、`supabase db push` する。
3. **公開スキーマ**: APIの公開スキーマ(Exposed schemas)に `accounting` を追加する。`private` は追加しない。
4. **自己登録を無効**: Authの「Allow new users to sign up」をオフ。匿名ログインもオフ。メールのログイン(Email provider)はオンのままにする。
5. **二要素認証**: AuthのMulti-Factorで TOTP の登録(enroll)と検証(verify)を有効にする。
6. **最初の管理者**(導入時に1回だけ):
   1. Authentication > Users でユーザーを追加する。パスワードは本人が決める。
   2. SQL Editorで、そのユーザーのIDを使って profiles を作る。パスワード変更の機能はまだないため `must_change_password` は false にする(true だと業務機能を使えない)。
      ```sql
      insert into public.profiles (id, display_name, is_admin, must_change_password)
      values ('<ユーザーID>', '<表示名>', true, false);
      ```
   3. 副の管理者も同じ方法で作る(管理者用の機能ができるまで)。
7. **会計の権限を付ける**: 自分の権限は変えられないため、もう一方の管理者が行う。順序は次のとおり。
   1. 正・副の管理者の profiles を作る(手順6)。
   2. 付ける側の管理者がログインし、下の「実JWTでの aal1 / aal2 確認」の1〜3でTOTPを登録・検証して aal2 のトークンを得る。
   3. そのトークンで相手の権限を付ける(ヘッダー `apikey`、`Authorization: Bearer <aal2のトークン>`、`Content-Profile: accounting`)。
      `POST $URL/rest/v1/rpc/set_user_roles`
      ```json
      {"p_user_id":"<相手のユーザーID>","p_roles":["accountant"]}
      ```
      `p_roles` は指定した内容に置き換わる。
   4. 権限を付けられた利用者もTOTPを登録し、aal2で確認する。

## 確認項目
- [ ] `select version();` の結果とテストした版が合っている
- [ ] 公開スキーマに `accounting` があり、`private` がない
- [ ] 未ログインでの自己登録が拒否される
- [ ] TOTPの登録と検証ができる
- [ ] 最初の管理者の profiles がある
- [ ] 下の実JWTでの aal1 / aal2 確認が期待どおり

## 実JWTでの aal1 / aal2 確認
テストはスタブのJWTで行っているため、本番で一度確認する。`URL` はプロジェクトのURL、`ANON` は anon(publishable)キー。
`ANON`、パスワード、トークンは環境変数に `read -rs` などで入れ、履歴やファイルに残さない。

1. パスワードでログインする(返る `access_token` は aal1)。
   `POST $URL/auth/v1/token?grant_type=password`(ヘッダー `apikey`、本文 `email`・`password`)
2. aal1のトークンで確認する(ヘッダー `apikey` と `Authorization: Bearer <トークン>`)。
   - `POST $URL/rest/v1/rpc/my_status` → `mfa_required` が true
   - `GET $URL/rest/v1/profiles?select=id` → 自分の1件だけ
3. TOTPを登録して検証する。
   - `POST $URL/auth/v1/factors`(本文 `{"factor_type":"totp"}`)。返る秘密鍵を認証アプリに登録する
   - `POST $URL/auth/v1/factors/<factor_id>/challenge`
   - `POST $URL/auth/v1/factors/<factor_id>/verify`(本文 `challenge_id`・`code`)→ aal2の `access_token`
4. aal2のトークンで確認する。
   - `GET $URL/rest/v1/profiles?select=id` → 管理者は全員分
   - 会計の権限がある利用者は、ヘッダー `Accept-Profile: accounting` を付けた `GET $URL/rest/v1/accounts?select=code` が46件(aal1では0件)
