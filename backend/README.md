# メロ変換 API（バックエンド）

チャットの文章を Gemini API で「メロい」文章に変換し、候補を3つ返す API です。

- 言語：Node.js（JavaScript）
- フレームワーク：Express
- AI：Gemini API（`@google/genai`、モデルは `gemini-3.5-flash` → 混雑時は `gemini-3.8-flash` → `gemini-3.5-flash-lite` の順に自動で切り替え）

## API の使い方

画面も同じサーバーから開けます。既定のポートで起動し、[http://localhost:3000/](http://localhost:3000/) にアクセスしてください。このURLでは画面とAPIが同じオリジンです。

### メロ会話

- `POST /api/chat/turn` に `{ "history": [] }` を送ると、AIの最初の一言が `{ "reply": "..." }` で返ります。途中の返信では `assistant` と `user` が交互に並ぶ履歴（2件または4件）を送ります。各発言は `{ "role": "assistant", "text": "..." }` の形式です。
- `POST /api/chat/score` にAIとユーザーの発言が交互に3件ずつ並ぶ履歴（計6件）を送ると、合計点・内訳・良かった返信の番号と理由・改善対象の返信番号と改善例が返ります。採点失敗時は同じ履歴で再試行できます。
- ユーザーの返信は1件200文字までです。アプリは履歴をページのメモリに保持し、必要な履歴を Gemini に送ります。
- 相手役の指示は [prompts/chat.md](prompts/chat.md)、採点基準は [prompts/score.md](prompts/score.md) にあります。変更は次のリクエストから反映されます。

### `POST /api/convert`

リクエスト：

```json
{ "text": "明日ひま？" }
```

レスポンス（成功時 `200`）：

```json
{ "candidates": ["...", "...", "..."] }
```

エラー時は `{ "error": "メッセージ" }` が返ります。

| ステータス | 意味 |
| --- | --- |
| 400 | `text` が空・文字列でない・500文字を超えている、または JSON が壊れている |
| 502 | Gemini の呼び出しに失敗した（APIキーの間違い、全部のモデルが混雑など） |

変換には数秒かかります（ふだんは2〜8秒、最大で約20秒）。フロントでは「変換中…」の表示を出してください。

**速くするための仕組み**：1つ目のモデルが4秒たっても返事をしないときは、次のモデルにも同時に頼み、先に返ってきたほうを使います。混雑などで失敗したときも、すぐ次のモデルに切り替えます。サーバーのログに、どのモデルが何秒で返したかが出ます。

### `GET /api/health`

動作確認用。`{ "status": "ok", "models": ["gemini-3.5-flash", ...] }` が返ります。

### フロントから呼ぶ例

```js
const res = await fetch("http://localhost:3000/api/convert", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ text: "明日ひま？" }),
});
const data = await res.json();
if (res.ok) {
  console.log(data.candidates); // ["...", "...", "..."]
} else {
  console.error(data.error);
}
```

## ローカルで起動する手順

Node.js 22 以上が必要です（`node -v` で確認）。

> **Windows の PowerShell で `npm` がエラーになるとき**
> 「このシステムではスクリプトの実行が無効になっているため…」と出たら、`npm` の代わりに `npm.cmd` と打ってください（例：`npm.cmd install`、`npm.cmd run dev`）。

1. `backend` フォルダに移動する

   ```bash
   cd backend
   ```

2. ライブラリをインストールする（最初の1回だけ）

   ```bash
   npm install
   ```

3. `.env` を作る

   ```bash
   cp .env.example .env
   ```

   `.env` を開いて、`GEMINI_API_KEY=` の後ろに API キーを貼り付けます。
   キーは [Google AI Studio](https://aistudio.google.com/apikey) で作れます。
   **`.env` は Git に含まれない設定になっています。キーをチャットや GitHub に貼らないでください。**

4. サーバーを起動する

   ```bash
   npm run dev
   ```

   `メロ変換 API 起動: http://localhost:3000` と出れば成功です。
   ファイルを保存すると自動で再起動します。止めるときは `Ctrl + C`。

## 動作確認

サーバーを起動したまま、別のターミナルで実行します。

```bash
curl http://localhost:3000/api/health
```

```bash
curl -X POST http://localhost:3000/api/convert -H "Content-Type: application/json" -d '{"text":"明日ひま？"}'
```

候補が3つ入った JSON が返ってくれば OK です。

### うまくいかないとき

- `502` が返る → サーバーを起動したターミナルにエラーの詳細が出ます。
  - `API key not valid` → `.env` のキーを確認
  - `high demand`（503）や `Rate limit`（429）→ Google 側の混雑や、無料枠の回数制限です。少し待つか、`GEMINI_MODEL` の予備モデルを増やしてください
  - モデルが見つからない系のエラー → 次の「モデルを変える」を参照
- `fetch` で CORS エラーが出る → `.env` の `CORS_ORIGIN` にフロントの URL（例：`http://localhost:5173`）を書くか、空にする

## モデルを変える

自分の API キーで使えるモデルの一覧を表示できます。

```bash
npm run models
```

使いたいモデル名を `.env` の `GEMINI_MODEL=` に書いて、サーバーを起動し直してください。
カンマ区切りで複数書くと、前のモデルが混雑（503）や回数制限（429）で失敗したときに、次のモデルを自動で試します。

```
GEMINI_MODEL=gemini-3.5-flash,gemini-3.8-flash,gemini-3.5-flash-lite
```

## プロンプトを編集する（プロンプト担当向け）

**`prompts/melo.md` だけ編集すれば OK です。** プログラムを触る必要はありません。

- `---SYSTEM---` の下：AI の役割やルール
- `---USER---` の下：毎回 AI に渡す依頼文。`{{text}}` に入力文が入ります（消さないでください）
- 保存すると、次のリクエストから反映されます（再起動不要）
- 「候補を3つ JSON で返す」はプログラム側で強制しているので、書かなくても大丈夫です

## 設定（`.env`）

| 名前 | 説明 | 例 |
| --- | --- | --- |
| `GEMINI_API_KEY` | Gemini の API キー（必須） | |
| `GEMINI_MODEL` | 使うモデル（カンマ区切りで予備も指定）。空ならおすすめの順番 | `gemini-3.5-flash,gemini-3.8-flash` |
| `PORT` | サーバーのポート | `3000` |
| `CORS_ORIGIN` | 呼び出しを許可するフロントの URL（カンマ区切り）。空なら全部許可 | `http://localhost:5173` |

## ファイル構成

```
backend/
├── prompts/melo.md       … プロンプト（プロンプト担当が編集）
├── src/index.js          … サーバー本体・API の入口・CORS
├── src/gemini.js         … Gemini API を呼ぶ処理
├── src/prompt.js         … prompts/melo.md を読み込む処理
├── scripts/listModels.js … 使えるモデル一覧を表示（npm run models）
├── .env.example          … .env のひな形（.env は Git に入れない）
└── package.json
```

## その他のコマンド

| コマンド | 内容 |
| --- | --- |
| `npm run dev` | 開発用に起動（`src/` のファイルを保存すると自動で再起動） |
| `npm start` | 本番用に起動（自動再起動なし） |
| `npm run models` | 使えるモデルの一覧を表示 |
