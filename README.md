# hidamari-portal

一般社団法人みんなの保健室ひだまりの業務システム。最初の機能は会計。

- AIへの指示: `CLAUDE.md`
- 会計の仕様とレビュー記録: `docs/kaikei/`

実データ(freeeのCSV、残高、氏名、証憑)とパスワード・APIキーは入れない。

## 画面(apps/web)の開発

Node.js 22.12以上。

```sh
cd apps/web
npm install
cp .env.example .env.local   # VITE_SUPABASE_URL と VITE_SUPABASE_ANON_KEY を設定する
npm run dev                  # http://localhost:5173
npm run typecheck
npm test
npm run build
```

`.env.local` はコミットしない。service_roleキーは画面の設定に入れない。

## Cloudflareで公開するときのビルド設定

| 項目 | 値 |
| --- | --- |
| ルートディレクトリ | `apps/web` |
| ビルドコマンド | `npm run build` |
| 出力先 | `dist` |
| 環境変数(ビルド時) | `VITE_SUPABASE_URL`、`VITE_SUPABASE_ANON_KEY`、`NODE_VERSION`=`22` |

Workersの静的配信を使う場合は、SPA用に `not_found_handling = "single-page-application"` を設定する(現在の画面はURLが1つだけ)。
