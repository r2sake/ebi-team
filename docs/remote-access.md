# リモートアクセス運用ガイド

> ebi-team の UI を、手元の PC 以外（スマホ・外出先など）から安全に操作するための設定と経路の張り方をまとめます。
> 経路（トンネル / VPN / リバースプロキシ）の具体例は**特定プロバイダに依存しません**。ここに挙げる Tailscale / Cloudflare Tunnel / 汎用リバースプロキシは、いずれも「一例」として同格に扱います。

---

## 0. まず読む — このUIは「シェルそのもの」です

ebi-team の UI は、各エージェントの PTY（擬似端末）にブラウザから直結しています。
`input` メッセージは対象エージェントのシェルに**生バイトをそのまま書き込みます**。`spawn` / `kill` も同様に無制限です。

> **つまり「このポートに到達できる ＝ あなたの PC 上で任意コマンドを実行できる（実質 RCE）」** ということです。

このため、リモート公開は「Web アプリを公開する」のではなく「**自分のシェルを公開する**」感覚で扱ってください。以下の多層防御（内→外）を前提に設計しています。どの 1 層が抜けても即 RCE にならないことを狙っています。

```
[内層] アプリ層認証（EBI_ACCESS_TOKEN による token→cookie / Origin 照合 / readonly）
   ↓
[中層] 経路側の認証（例: Cloudflare Access の SSO/OTP、Tailscale のデバイス認証）
   ↓
[外層] 経路そのもの（例: アウトバウンドトンネル、私設 VPN、TLS 終端リバースプロキシ）
```

- **内層（アプリ層）** は本リポジトリのコードで提供します（§2）。
- **中層・外層（経路）** は利用者が選んで構築します（§4）。ここは特定プロバイダに縛りません。

**推奨は「内層＋中層の二重認証」です。** アプリ層トークンだけ、または経路認証だけ、の単層運用は避けてください。

---

## 1. セキュリティモデル

### 1.1 既定は「loopback 限定・認証なし」

- 既定の bind は `127.0.0.1`（loopback）です。この状態では**手元の PC からしか到達できない**ため、アプリ層認証は不要（OFF）で従来どおり動きます。
- `EBI_ACCESS_TOKEN` を設定した瞬間に、アプリ層認証が **有効（ON）** になります。未設定なら OFF のまま（＝ローカル専用の従来挙動に完全互換）。

### 1.2 認証 ON 時の防御（フェイルクローズ）

認証 ON 時は「判定不能・欠落・不一致はすべて拒否」（open にフォールバックしない）を原則にしています。

| 防御 | 挙動 |
| --- | --- |
| **トークン検証** | 共有トークン `EBI_ACCESS_TOKEN` を **タイミング安全比較**（`crypto.timingSafeEqual`）で照合。長さ不一致も定数時間で false |
| **token → cookie 昇格** | 初回に URL クエリ `?token=` を検証し、一致すれば `HttpOnly` cookie（`ebi_session`）を発行。以後は cookie で認証（URL にトークンを残さない） |
| **WS ハンドシェイク認証** | WebSocket は `upgrade` の段階で Origin 照合＋cookie/`?token` 認証を行い、未認証は **101 を返さず socket を破棄**（`input` 到達前に遮断） |
| **Origin 照合** | WS upgrade と状態変更系で `Origin` を許可リスト照合。悪性 Web ページからの DNS rebinding / CSRF 的接続を拒否 |
| **起動ガード** | 非 loopback bind（例 `EBI_HOST=0.0.0.0`）かつトークン未設定なら **プロセス起動を拒否**（`process.exit(1)`）。「うっかり無認証公開」を構造的に潰す |
| **制御API の明示ガード** | ローカル専用の制御API（`/control/*`）は、非 loopback からのアクセスにはトークンを必須化（loopback からは従来どおり免除。master 仲介の MCP を壊さないため） |

### 1.3 cookie の仕様

- cookie 名は `ebi_session`、載るのは**トークン本体ではなく opaque な session id**（サーバ側 in-memory ストア）。
- 属性は `HttpOnly; SameSite=Strict; Path=/`。**HTTPS 経由と判定できたときのみ `Secure` を付与**します。
- HTTPS の判定は `X-Forwarded-Proto: https`（TLS 終端プロキシ／トンネルが付ける）または TLS ソケットで行います。
  - → **重要**: 経路側で TLS 終端する場合は、`X-Forwarded-Proto: https` を ebi-team へ渡すように設定してください。これが無いと `Secure` が付かず、ブラウザによっては cookie 保存が不安定になります。
- session は **in-memory・プロセス再起動で失効**します（再起動後は再度 `?token` からやり直し）。これは仕様です（永続化しないことで漏洩面を減らす）。

---

## 2. 設定リファレンス（環境変数）

| 環境変数 | 既定値 | 説明 |
| --- | --- | --- |
| `EBI_ACCESS_TOKEN` | （未設定 = 認証 OFF） | アプリ層認証の共有トークン。**設定すると認証が有効化**され、token→cookie 昇格・WS 認証・Origin 照合・制御API ガードがすべて起動する。十分に長いランダム文字列を推奨（例: `openssl rand -hex 32`） |
| `EBI_ALLOWED_ORIGINS` | （未設定 = 自ホスト＋loopback のみ許可） | 許可 Origin のカンマ区切り（例 `https://ebi.example.com,https://foo.dev`）。**リモート公開のドメインをここに列挙**する。自ホスト（Host ヘッダ一致）と loopback は列挙不要で常に許可 |
| `EBI_HOST` | `127.0.0.1` | bind ホスト。リモート経路にフォワードさせる場合の典型は loopback のまま（トンネル/プロキシが localhost へ繋ぐ）。LAN 直公開したい場合のみ `0.0.0.0` にするが、その場合 `EBI_ACCESS_TOKEN` 必須（未設定なら起動拒否） |
| `EBI_PORT` | `8787` | HTTP / WebSocket の待受ポート（同一ポート同居） |
| `EBI_READONLY` | （未設定 = 無効） | **閲覧専用モード**。真値（`1` / `true` / `yes` / `on`・大文字小文字問わず）で有効。有効時は書込み系をサーバ側で強制拒否する（§2.1）。それ以外の値・未設定は無効 |
| `EBI_VIEWER_ROOTS` | `$HOME/workspace` | md/txt ビューアが開けるルート（`:` 区切り）。リモート閲覧用途では、公開したいドキュメントの範囲に絞ると安全 |
| `EBI_VIEWER_MAX_BYTES` | `1MB` | ビューアが読み込む最大サイズ |

### 2.1 閲覧専用モード（`EBI_READONLY`）の詳細

`EBI_READONLY` を有効にすると、**サーバ側で**書込み系を強制拒否します。UI の出し分けはあくまで補助で、拒否の本体はサーバ強制です（改造クライアントや直接 WS 接続も塞ぎます）。

- **WS メッセージ**: `input` / `spawn` / `kill` / `setMode` を拒否し、`notice`（「閲覧専用モードのため拒否」）を返します。表示系（`subscribe` / registry / scrollback / `summarize` / usage / viewer）は通ります。
- **制御API（`/control/*`）**: 状態変更系 `spawn` / `kill` / `setMode` / `inject` / `reverse-inject` / `send` を **403** で拒否。表示系（`agents` / `scrollback` / `subscribe` / `usage` / `open-viewer`）は許可。
- **loopback からの接続も一貫して拒否**します。手元の master 仲介 MCP からの書込みも通しません（＝「凍結」した閲覧配信）。つまりローカルで有効化すると master も書込みできなくなる点に注意。外出先スマホを閲覧専用にしたいときに使うフラグです。
- クライアントは接続直後の `capabilities.readonly=true` を受けて composer・spawn UI 等の書込み UI を disable します（補助表示）。
- 起動ログにも `readonly（閲覧専用）: 有効/無効` が出ます。

### 2.2 代表的な組み合わせ

**A. ローカル専用（既定・何も設定しない）**
```bash
npm run build && npm start
# 127.0.0.1:8787。認証 OFF。手元の PC からのみ到達可能。
```

**B. リモート経路の背後に置く（推奨・token 認証 ON ＋ loopback bind）**
```bash
EBI_ACCESS_TOKEN="$(openssl rand -hex 32)" \
EBI_ALLOWED_ORIGINS="https://ebi.example.com" \
npm start
# bind は 127.0.0.1 のまま。トンネル/プロキシが localhost:8787 へフォワードする。
# 経路側（Access / VPN 等）と合わせて二重認証にするのが本命。
```

**C. LAN 直公開（非推奨・使うなら token 必須）**
```bash
EBI_HOST=0.0.0.0 EBI_ACCESS_TOKEN="$(openssl rand -hex 32)" npm start
# token 未設定だと起動拒否される。信頼できる LAN のみ・肩越し盗み見に注意。
```

---

## 3. 経路の張り方

### 3.1 経路に求められる必要要件（一般論・プロバイダ非依存）

どの経路を選ぶ場合でも、ebi-team を安全にリモート公開するには次を満たしてください。

1. **TLS（HTTPS/WSS）を推奨**。ブラウザ↔経路の区間は暗号化する。TLS 終端する場合は `X-Forwarded-Proto: https` を ebi-team へ渡す（cookie の `Secure` 付与条件・§1.3）。
2. **WebSocket（`Upgrade`/`Connection` ヘッダ）を透過**できること。ebi-team は HTTP と WS を同一ポートで扱い、UI の主経路は WS。WS を通せない経路は使えない。
3. **localhost（`http://127.0.0.1:8787`）へフォワード**する構成にする。ebi-team 側は bind を loopback のままにでき、露出面を経路に集約できる。
4. **経路側でも認証をかける**（中層）。SSO/OTP、デバイス認証、Basic 認証など。アプリ層トークン（内層）と合わせて二重にする。
5. **Origin を ebi-team に許可させる**。公開ドメインを `EBI_ALLOWED_ORIGINS` に列挙する（§2）。

> 以下の 3 例は**同格の選択肢**です。手順は骨子のみで、**コピペで完動することは保証しません**。各プロバイダの公式ドキュメントを正としてください。バージョンや仕様変更で細部は変わります。

### 3.2 例 (a) — Tailscale（私設 VPN / ゼロ設定志向）

PC とスマホを同一 tailnet に入れ、tailnet 内アドレスで到達する方式。ポート開放・独自ドメイン不要。

骨子:
1. PC とスマホの双方に Tailscale を入れ、**同一アカウント**でログインする。
2. PC 側で ebi-team を起動（token ON 推奨。bind は loopback でも、tailnet に見せるなら `tailscale serve` 等で localhost:8787 を tailnet に橋渡しする）。
3. `tailscale serve`（TLS＋MagicDNS 名で HTTPS 提供）を使うと WSS で到達でき、`X-Forwarded-Proto` も適切に付く。
4. ACL で「このスマホ → この PC の該当ポートのみ」に絞る。
5. スマホのブラウザで MagicDNS 名の HTTPS URL を開く。

- 中層認証 = **Tailscale のデバイス認証＋ACL**。tailnet に入れた端末は到達できるので、退役端末を必ず外す。
- 公式: Tailscale の「serve / funnel」「ACL」ドキュメントを参照。

### 3.3 例 (b) — Cloudflare Tunnel + Access（外出先・独自ドメイン向け）

`cloudflared` が PC から Cloudflare へ**アウトバウンド**トンネルを張る（ポート開放不要）。手前で **Cloudflare Access** による SSO/OTP を強制できる。

骨子:
1. `cloudflared` をインストールし、Cloudflare アカウント＋独自ドメインに紐付ける。
2. トンネル設定で ingress を ebi-team に向ける（例: `service: http://localhost:8787`、WebSocket 有効）。
3. Access アプリケーションを作成し、対象ホスト名にポリシー（許可メール / Google・GitHub SSO / One-time PIN 等）を設定する。
4. ebi-team は `EBI_ACCESS_TOKEN` を設定（内層）、`EBI_ALLOWED_ORIGINS` に公開ドメインを列挙。
5. スマホで公開 URL を開く → Access 認証 → ebi-team 到達。

- 中層認証 = **Cloudflare Access（SSO/OTP）**。アプリ層トークンと合わせ最も堅い二重認証。
- Cloudflare は TLS 終端し `X-Forwarded-Proto: https` を付けるため、cookie の `Secure` が適切に付く。
- 公式: Cloudflare の「Tunnel（cloudflared）」「Zero Trust / Access」ドキュメントを参照。

### 3.4 例 (c) — 汎用リバースプロキシ（nginx / Caddy 等・自前 TLS）

自宅サーバや VPS に nginx / Caddy を置き、TLS 終端＋認証を自前で足す方式。上級者向け（ポート開放・証明書・DDNS 運用が要る）。

骨子（要点のみ）:
1. TLS 証明書を用意（Caddy は自動、nginx は Let's Encrypt 等）。
2. リバースプロキシで `https://<domain>` → `http://127.0.0.1:8787` を転送。
   - **WebSocket を透過**する（nginx なら `proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`）。
   - **`X-Forwarded-Proto https` を付与**する（cookie の `Secure` 条件・§1.3）。
3. プロキシ側で Basic 認証 / mTLS などを併用（中層）。
4. ebi-team 側は `EBI_ACCESS_TOKEN` ＋ `EBI_ALLOWED_ORIGINS`（内層）。

- 中層認証 = **プロキシの Basic 認証 / mTLS 等**。自前で構築する分、設定ミスが即露出につながるので慎重に。
- 公式: nginx の `proxy_pass` / WebSocket プロキシ、Caddy の reverse_proxy ドキュメントを参照。

---

## 4. スマホからの初回アクセス手順

1. リモート経路の URL に **初回だけ** トークンを付けて開く:
   `https://<公開ドメイン>/?token=<EBI_ACCESS_TOKEN>`
2. サーバがトークンを検証し、一致すれば `HttpOnly` cookie（`ebi_session`）を発行します。以後の HTTP / WS はこの cookie で認証されます。
3. クライアントは URL から `token` を除去します（履歴・リファラに残さないため）。**2 回目以降は token 無しの URL をブックマーク**して開けます。
4. cookie はプロセス再起動で失効するので、サーバを再起動したら再度 `?token=...` から入り直します。

### 4.1 cookie が無いとき（パスコード入力画面）

URL に `?token=` を付けずに開いた場合や、cookie が失効している場合は、**フルスクリーンのトークン入力画面**が出ます（`?token=` 直開きのフォールバック）。実挙動は次のとおりです。

- 起動時にクライアントが `GET /auth/status` を問い合わせ、`{ enabled, authenticated }` を得ます。認証 OFF（`enabled=false`）または認証済みなら入力画面は出ず素通りします。
- 認証が必要かつ未確立のときだけ入力画面を表示します。入力したトークンは `GET /auth/status?token=...` で送られ、サーバが検証して一致すれば `HttpOnly` cookie を発行、応答の `authenticated=true` で成功を検知して通常 UI へ進みます（専用の追加 API はありません）。
- **誤トークン**は「トークンが正しくありません」と表示し、総当り抑制の簡易ディレイ（試行回数に応じて最大 3 秒）を挟んで再入力を促します。
- **セッション失効**（サーバ再起動で in-memory session が消えたとき）は、WS 切断を検知して「セッションが切れました。トークンを再入力してください。」と再度入力画面を出します。`/auth/status` 自体が不通ならサーバ停止と区別して自動再接続します。

> スマホ入力に配慮し、入力欄は自動大文字化・自動補正・スペルチェックを切り、貼り付け（パスワードマネージャ）を許可しています。

**注意（初回 URL の扱い）:**
- `?token=...` 付き URL は**共有 PC・共有チャットに貼らない**（トークンが履歴に残る）。QR やパスワードマネージャで自分の端末にだけ渡す。
- トークンは第三者に知られた時点で**あなたのシェルへのアクセス権**になります。漏れたと思ったら env のトークンを変えてサーバを再起動（既存 session も失効します）。

---

## 5. やってはいけないこと

- ❌ **認証なしで `EBI_HOST=0.0.0.0` 公開**。`EBI_ACCESS_TOKEN` 未設定の非 loopback bind は**起動ガードが拒否**します（`process.exit(1)`）。ガードを外すパッチを当てて公開しない。
- ❌ **トークンを README・issue・PR・コミット・チャットログに書く**。トークン ＝ シェルアクセス権。リポジトリや公開の場に絶対に残さない（env / シークレットマネージャで渡す）。
- ❌ **経路認証を省いてアプリ層トークンだけで公開**、またはその逆。単層は避け、内層＋中層の二重にする。
- ❌ **`?token=...` 付き URL を共有 PC で開く / 人に配る**。初回 URL は自分の端末にだけ、cookie 昇格後はブックマークで無トークン運用にする。
- ❌ **認証アドオン無しの素の一時トンネルで晒す**。素の公開 URL は無認証 RCE がそのまま世界に露出します。デモでも必ず手前に認証を挟む。

---

## 6. 公開前チェックリスト

- [ ] `EBI_ACCESS_TOKEN` を十分長いランダム値で設定した（env / シークレット経由。コードやログに残していない）。
- [ ] `EBI_ALLOWED_ORIGINS` に公開ドメインを列挙した。
- [ ] 経路側の認証（SSO/OTP / デバイス認証 / Basic 認証）を有効にした（中層）。
- [ ] TLS 終端し、`X-Forwarded-Proto: https` を ebi-team へ渡している。
- [ ] WebSocket が経路を透過して WSS で確立することを実機で確認した。
- [ ] （閲覧専用で配るなら）`EBI_READONLY` を有効にした（書込み系がサーバ側で拒否されることを確認）。
- [ ] 未認証アクセス・誤トークン・別 Origin がいずれも拒否されることを確認した。
- [ ] 初回トークン URL を共有の場に残していない。

---

> 本ガイドは W1/W2 の実装（アプリ層認証コア・起動ガード・閲覧専用モード A6・認証フロント B6・モバイル UI）に基づき、実コード（`src/server/auth.ts` / `index.ts` / `control.ts` / `src/client/authGate.ts` / `main.ts` / `src/shared/protocol.ts`）に突き合わせて記述しています。
