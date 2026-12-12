# メロ変換 API（バックエンド）

チャットの文章を Gemini API で「メロい」文章に変換し、候補を3つ返す API です。

- 言語：Node.js（JavaScript）
- フレームワーク：Express
- AI：Gemini API（`@google/genai`、モデルは `gemini-3.5-flash` → 混雑時は `gemini-3.8-flash` → `gemini-3.5-flash-lite` の順に自動で切り替え）

## API の使い方

画面も同じサーバーから開けます。既定のポートで起動し、[http://localhost:3000/](http://localhost:3000/) にアクセスしてください。このURLでは画面とAPIが同じオリジンです。

### メロ会話

- `POST /api/chat/turn` に `{ "history": [] }` を送ると、AIの最初の一言と `conversationToken` が返ります。途中の返信では、同じ `conversationToken` と、`assistant` と `user` が交互に並ぶ履歴（2件または4件）を送ります。各発言は `{ "role": "assistant", "text": "..." }` の形式です。
- 相手役は開始時の登録性別で決まり、その会話中は固定されます。共通ルールは [prompts/chat.md](prompts/chat.md)、個別の話題・態度は [女性の相手役](prompts/chat-woman.md)、[男性の相手役](prompts/chat-man.md)、[性別を限定しない相手役](prompts/chat-neutral.md) で調整できます。サーバーを再起動した場合は新しい会話を始めてください。
- `POST /api/chat/score` にAIとユーザーの発言が交互に3件ずつ並ぶ履歴（計6件）を送ると、最終点 `total`、判定モード `mode`、良かった返信の番号と理由、改善対象の返信番号と改善例が返ります。採点失敗時は同じ履歴で再試行できます。
- ユーザーの返信は1件200文字までです。アプリは履歴をページのメモリに保持し、必要な履歴を Gemini に送ります。
- 相手役の指示は [prompts/chat.md](prompts/chat.md)、採点基準は [prompts/score.md](prompts/score.md) にあります。変更は次のリクエストから反映されます。
- ユーザー登録済みなら、ヘッダー `Authorization: Bearer <token>` を付けて採点すると、結果が保存されます（返事に `"saved": true`）。同じ会話をもう一度採点させると、AI を呼ばずに前回の結果を返します。
- 採点時の登録情報から判定モードを決め、検証済みの3項目の合計を基礎点としてサーバーで最終点を計算します。登録済みの記録には採点時の性別とモードが残ります。以前の記録は元の点数のまま「旧方式」と表示されます。

### 対戦

| API | 説明 |
| --- | --- |
| `POST /api/battle/rooms` | 部屋を作る（作った人がホスト）。4けたの `code` が返る |
| `POST /api/battle/rooms/:code/join` | 部屋に入る（最大5人） |
| `POST /api/battle/rooms/:code/start` | ホストが対戦を始める（2人以上）。お題が決まり、60秒の制限時間が始まる |
| `GET /api/battle/rooms/:code` | いまの様子（画面は2秒ごとに聞きに来る）。全員が返信したか、締め切りを過ぎると採点を始める |
| `POST /api/battle/rooms/:code/reply` | `{ "text": "..." }` で返信を送る（1〜200文字、1人1回） |

- どれもユーザー登録が必要です（`Authorization: Bearer <token>`）
- 返信した全員を1回の Gemini 呼び出しでいっしょに採点し、点数の高い順に順位をつけます（1試合で Gemini は1回、同点は同じ順位）。返信しなかった人は順位なしです。返信したのが1人以下なら Gemini を呼びません
- 結果が出るまで、相手の返信は見えません
- 部屋はサーバーのメモリにだけあり、15分で消えます。サーバーを止めても消えます。2人以上が返信した試合の順位だけ `data/battles.json` に保存し、勝ち数・連勝に使います
- お題は `prompts/battle-topics.txt`（1行1つ）、採点基準は `prompts/battle.md` です

### ユーザー登録・記録・ランキング

| API | 説明 |
| --- | --- |
| `POST /api/users` | `{ "name": "たろう", "gender": "male" }` で登録。`{ user, token }` が返る。性別は `male` / `female` / `other` / `none`（回答しない） |
| `GET /api/me` | 自分の情報（`Authorization: Bearer <token>` が必要） |
| `PATCH /api/me` | `{ "name"?, "gender"? }` で変更 |
| `GET /api/me/scores` | 自分の採点結果（新しい順、最大50件） |
| `GET /api/ranking` | 1人1つ、最高点とその採点時の判定モードを上位20人分返す。同点は先にその点を出した人が上。現在の登録性別も返す（「回答しない」は省略） |
| `GET /api/ranking/battle` | 対戦の勝ち数ランキング。1位になった回数の多い順（同じなら試合数が少ない人が上）。勝ち数・試合数・いまの連勝・最高連勝を返す。1位になったことがある人だけ |

- 名前は1〜20文字で、ほかの人と同じ名前は使えません（全角・半角、大文字・小文字の違いは同じとみなします）
- パスワードはありません。登録時の `token` を画面がブラウザに保存して、本人を見分けます。ブラウザのデータを消すと、同じユーザーには戻れません
- 保存先は `backend/data/users.json`・`backend/data/scores.json`・`backend/data/battles.json` です（Git には入りません）。消すと全員の登録と記録が消えます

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

**速くするための仕組み**：1つ目のモデルが8秒たっても返事をしないときは、次のモデルにも同時に頼み、先に返ってきたほうを使います。同時に待つのは2つまでなので、混んでいるときでも1回の変換で Gemini を呼ぶのは多くて2回です（回数の節約）。混雑などで失敗したときも、すぐ次のモデルに切り替えます。サーバーのログに、どのモデルが何秒で返したかが出ます。

### `GET /api/health`

動作確認用。`{ "status": "ok", "models": [...], "thinkingLevel": "low", "prompt": "melo.md" }` のように、今の設定が返ります。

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

## 精度（メロさ）を上げる・比べる

出来を良くする方法は3つあります。`.env` を書き換えて、サーバーを起動し直すと切り替わります。

| 方法 | `.env` の設定 | 速さ |
| --- | --- | --- |
| プロンプトを変える | `GEMINI_PROMPT=melo-v2.md` | 変わらない |
| AI に考えさせる量を増やす | `GEMINI_THINKING_LEVEL=medium`（または `high`） | 遅くなる |
| 上位のモデルを使う | `GEMINI_MODEL=gemini-4-hydrogen,gemini-3.5-flash` | 遅くなることがある |

### 並べて比べる

1つの文を、いくつかの設定で同時に変換して、出来と時間を並べて表示します。

```bash
npm run compare -- 明日ひま？
```

（PowerShell では `npm.cmd run compare -- 明日ひま？`）

```
■ いまの設定（melo.md / gemini-3.5-flash / low）
  2.1秒
  1. ...
■ 新プロンプト（melo-v2.md / gemini-3.5-flash / low）
  2.4秒
  1. ...
```

比べる設定は `scripts/compare.js` の一番上の `SETUPS` を書き換えれば変えられます。
1回試すたびに、設定の数だけ Gemini を呼ぶので、無料枠の回数を使います。

### メロさテスト（20個の文をまとめて試す）

`eval/inputs.txt` にある「テスト用の文」20個を、まとめて変換して表にします。
プロンプトを直したら、毎回これで全部試して点をつけると、良くなったかどうかが分かります。

```bash
npm run eval -- melo.md melo-mine.md
```

（PowerShell では `npm.cmd run eval -- melo.md melo-mine.md`。ファイル名を省くと `.env` の `GEMINI_PROMPT` で試します）

- 結果は `eval/results/` に保存されます（Git には入りません）
  - `日時.csv` … Excel で開いて「点」「メモ」の列を埋める用（キュンとする＝5、ふつう＝3、変・キザすぎ・意味が変わった＝1）
  - `日時.md` … VS Code などで読む用
- 無料枠は「1つのモデルにつき1日20回」などの回数制限があります（日本時間の17時ごろに戻ります）。回数制限（429）になったら、次のモデルで続けます
- `.env` に `EVAL_MODEL=モデル1,モデル2,…` と書くと、テストだけ別のモデルを使います。アプリ本体の回数を減らさずにテストできます
- テスト用の文は `eval/inputs.txt` に「場面: 文」の形で追加できます
- 1回で「文の数 × プロンプトの数」だけ Gemini を呼ぶので、無料枠の回数に注意してください

## プロンプトを編集する（プロンプト担当向け）

**`prompts/melo.md` だけ編集すれば OK です。** プログラムを触る必要はありません。

- `---SYSTEM---` の下：AI の役割やルール
- `---USER---` の下：毎回 AI に渡す依頼文。`{{text}}` に入力文が入ります（消さないでください）
- 保存すると、次のリクエストから反映されます（再起動不要）
- 「候補を3つ JSON で返す」はプログラム側で強制しているので、書かなくても大丈夫です
- `prompts/melo-v2.md` は改善案です（お手本の例・3つの候補の役割・長さのルールなどを追加）。良いところがあれば `melo.md` に取り込んでください
- 新しいファイルを作って試すこともできます（例：`prompts/melo-v3.md` を作って `.env` に `GEMINI_PROMPT=melo-v3.md`）

## インターネットに公開するときの守り

`src/guard.js` で、AI を使う API（変換・診断・対戦のスタート）を守っています。

- **合い言葉**：`.env` に `ACCESS_CODE=〇〇` と書くと、登録に合い言葉が必要になり、登録していない人は AI を使う機能を使えなくなります。空なら今までどおりだれでも使えます
- **使いすぎ防止**：1人が10分間に AI を呼べる回数を `AI_LIMIT_PER_10MIN`（空なら30）までにします。超えると 429 を返します。合い言葉がないときは接続元ごとに数えるので、トンネル経由だと全員が1人分として数えられます。公開するときは合い言葉も設定してください
- 画面は `GET /api/config` で、合い言葉の欄を出すかどうかを決めます

## 設定（`.env`）

| 名前 | 説明 | 例 |
| --- | --- | --- |
| `GEMINI_API_KEY` | Gemini の API キー（必須） | |
| `GEMINI_MODEL` | 使うモデル（カンマ区切りで予備も指定）。空ならおすすめの順番 | `gemini-3.5-flash,gemini-3.8-flash` |
| `GEMINI_THINKING_LEVEL` | AI に考えさせる量（`minimal` / `low` / `medium` / `high`）。空なら `low` | `medium` |
| `EVAL_MODEL` | メロさテスト（`npm run eval`）だけで使うモデル（カンマ区切り）。空なら `GEMINI_MODEL` と同じ | `gemini-3.5-flash-lite,gemini-3.8-flash` |
| `ACCESS_CODE` | 合い言葉。書くと登録に必要になり、未登録の人は AI を使う機能を使えない | `おねつ2026` |
| `AI_LIMIT_PER_10MIN` | 1人が10分間に AI を呼べる回数。空なら30 | `30` |
| `GEMINI_PROMPT` | 使うプロンプト（`prompts` フォルダのファイル名）。空なら `melo.md` | `melo-v2.md` |
| `PORT` | サーバーのポート | `3000` |
| `CORS_ORIGIN` | 呼び出しを許可するフロントの URL（カンマ区切り）。空なら全部許可 | `http://localhost:5173` |

## ファイル構成

```
backend/
├── prompts/melo.md       … プロンプト（プロンプト担当が編集）
├── prompts/melo-v2.md    … プロンプトの改善案
├── src/index.js          … サーバー本体・API の入口・CORS
├── src/gemini.js         … Gemini API を呼ぶ処理
├── src/prompt.js         … プロンプトのファイルを読み込む処理
├── src/chat.js           … メロ会話・採点の API
├── src/users.js          … ユーザー登録・マイページ・ランキングの API
├── src/store.js          … ユーザーと採点結果を data/ に保存する処理
├── scripts/listModels.js … 使えるモデル一覧を表示（npm run models）
├── scripts/compare.js    … 設定ごとの出来と時間を比べる（npm run compare）
├── scripts/evaluate.js   … テスト用の文をまとめて変換して表にする（npm run eval）
├── eval/inputs.txt       … メロさテスト用の文
├── .env.example          … .env のひな形（.env は Git に入れない）
└── package.json
```

## その他のコマンド

| コマンド | 内容 |
| --- | --- |
| `npm run dev` | 開発用に起動（`src/` のファイルを保存すると自動で再起動） |
| `npm start` | 本番用に起動（自動再起動なし） |
| `npm run models` | 使えるモデルの一覧を表示 |
| `npm run compare -- 文章` | いくつかの設定で変換して、出来と時間を比べる |
