# ワリカジ

夫婦ふたりの家事時間を start / end で記録し、精算期間ごとに割合を円グラフで見るアプリ。

- 画面: 静的ファイル（GitHub Pages）。ホーム画面に追加して使う
- データ: Supabase（RSSリーダーと同じプロジェクト。テーブルは `kaji_` で始まる）
- ログイン: メールに届く数字のコード。登録された2人だけ

## はじめの設定

1. `supabase/migrations/0001_warikaji.sql` を実行する（テーブル・権限・関数）
2. Supabase の **SQL Editor** で、使う2人のメールアドレスを登録する（アドレスはリポジトリに書かない）

   ```sql
   insert into private.kaji_allowed (email, slot) values
     ('わたしのアドレス', 'a'),   -- 赤
     ('夫のアドレス', 'b');       -- 青
   ```

3. **Authentication → Emails → SMTP Settings** で送信元（Gmail のアプリパスワード）を設定する
   - Host `smtp.gmail.com` / Port `465` / Username = Gmail アドレス / Password = アプリパスワード
4. **Authentication → Emails → Templates** の「Magic Link」と「Confirm signup」の本文に `{{ .Token }}` を入れる（ログインコードとして届く）
5. **Authentication → URL Configuration** の Redirect URLs に公開 URL を追加する

## ファイル

| ファイル | 中身 |
|---|---|
| `index.html` / `style.css` / `app.js` | 画面 |
| `config.js` | Supabase の URL と公開用キー |
| `supabase/migrations/` | データベースの定義 |

## 通知とメール（②）

- Edge Function `kaji`（`supabase/functions/kaji`）。secrets: `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `SMTP_USER` / `SMTP_PASS` / `CRON_SECRET`
- 毎朝8時（日本時間）に pg_cron `kaji-daily` が精算日を確認してメールする

## Siri・ショートカット（③）

アプリのプロフィール →「キーを発行する」で、1人1つのショートカット用キーを作る。

`POST https://xhlaqedydttpnhnydlrx.supabase.co/functions/v1/kaji`
ヘッダ `x-kaji-key: <キー>`、本文 JSON `{"action":"sc","op":"start"}`

| op | すること |
|---|---|
| `status` | 今の状態 |
| `start` | 計測を始める |
| `end` | 計測を止める（返事に家事タグの一覧 `tags`） |
| `save` | `tags_text`（改行区切り）のタグで保存し、相手に通知 |

返事の `message` を「結果を表示」すると Siri が読み上げる。
