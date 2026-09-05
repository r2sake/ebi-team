# 「Antigravity CLI」の実態調査（2026-09-05）

ブランチ: `ebi/ebiteam-antigravity-cli-research`（worktree・push なし）
先行調査: `docs/research/gemini-imagegen-2026-09-05.md`（同日、`5cffa39`）— 本書はその §3 を CLI 側から掘り下げ、**結論を一部更新**する。
制約遵守: コード変更なし・課金なし・新規ログインなし・Chrome 拡張不使用（WebSearch / WebFetch とローカル `ls` のみ）。

---

## 0. 結論

**ebi-team の画像生成バックエンドとして採用可: 条件付き可（ただし推奨しない）**

| 経路 | 可否 | 根拠の強さ |
|---|---|---|
| A. **API キーモード**（`modelProvider: "gemini"` + `GEMINI_API_KEY`）で `agy -p` を駆動 | **条件付き可** | 公式 docs + changelog（強）。ただし **従量課金**が発生し、**内蔵 `generate_image` が API キーモードで働くかは未確認（不明）** |
| B. **個人 Gmail で Antigravity にサインイン**して `agy -p` を駆動 | **条件付き可だが非推奨** | headless/CI は公式が文書化（強）だが、**ToS の第三者アクセス禁止条項と紙一重**。**新規ログイン禁止**の今回の制約にも抵触 |
| C. **ボスの Workspace 垢（Code Assist Standard）で使う** | **不可（確定）** | Antigravity は個人 Google 垢向け。Business は **Gemini Enterprise Standard/Plus ライセンス + 課金 + `aiplatform.googleapis.com`** が必要で、GCA Standard は対象外（強） |

要点は 3 つ。

1. **Antigravity CLI は実在する Google 公式プロダクトで、Gemini CLI の後継（＝リネーム＋作り直し）**。IDE ではなくターミナル TUI。コマンド名は `agy`。
2. **ebi-team 組み込みの技術要件はすべて満たす**（headless `-p`、`stream-json` 双方向、MCP クライアント、モデル選択、設定ファイル）。配線難易度は codex エビとほぼ同等。
3. **詰まるのは金と規約とアカウント**。ボスの Workspace/GCA Standard では入口が無く、個人垢経路は ToS グレー、API キー経路は Gemini API の従量課金に落ちる。
   → **先行調査の推奨（画像生成担当は Codex Plus）は覆らない。** ただし「Antigravity CLI は IDE だから論外」という先行調査の前提は**誤りだったので訂正**する（IDE とは別の公式 CLI が存在し、公式に headless/CI 利用が想定されている）。

---

## 1. 実在性・公式性・Gemini CLI との関係

- **公式サイト**: https://antigravity.google/product/antigravity-cli/ 、docs: https://antigravity.google/docs/cli/overview/
- **GitHub**: https://github.com/google-antigravity/antigravity-cli （org `google-antigravity` = Google。README は上記公式 docs/サイトを一次情報として指す。ライセンス・言語表記はページ上に無し＝**バイナリ配布のリポジトリ**で、issue トラッカとして機能）
- **npm / brew パッケージは存在しない**。配布は公式インストーラのみ:
  - macOS/Linux: `curl -fsSL https://antigravity.google/cli/install.sh | bash` → `~/.local/bin/agy`
  - Windows: `irm https://antigravity.google/cli/install.ps1 | iex` → `C:\Users\<user>\AppData\Local\agy\bin`
  - 実体は GCS 上の tarball（先行調査で `1.1.26-5550154686791680/darwin-x64/cli_mac_x64.tar.gz` を確認済み）
- **バージョン**: docs 表記 **v1.1.25**、changelog の最新も **1.1.25（2026-09-03）**。自動更新マニフェストは 1.1.26 を配っている（先行調査で実測）。
- **Gemini CLI との関係 = 置き換え（リタイア）**。
  > "Google has retired Gemini CLI and replaced it with Antigravity CLI" / Gemini CLI ユーザーは **2026-06-18** までに移行（google-gemini/gemini-cli Discussion #27274）
  docs（cli/overview）原文:
  > "If you are transitioning from Gemini CLI, the onboarding process supports a one-time import to automatically migrate your existing Gemini CLI extensions, skills, and settings."
- IDE（Antigravity 2.0）と CLI は **同じ agent harness / 同じ設定**を共有し、会話を相互にインポートできる。
  > "Shared agent harness" / "Shared settings sync"

> **先行調査の訂正**: 「Antigravity は IDE」は不正確。IDE・CLI・IDE 拡張の三面で、**CLI は独立した公式プロダクト**。

---

## 2. ログイン方式と利用枠

docs/cli/install より 3 方式。

| 方式 | 実装 | ボスの環境で使えるか |
|---|---|---|
| **Google Sign-In（既定）** | "the CLI attempts to access your operating system's native secure keyring"（Apple Keychain / Linux Secret Service / Windows Credential Manager）。トークンが無ければ**ブラウザ起動**。SSH 環境では認可 URL を印字してコード貼り付け | **×**。Antigravity は**個人 Google 垢限定**（§5）。ボスの活性垢は Workspace `yoshitaka.ota@nexlim.co.jp`（`~/.gemini/google_accounts.json`）。**新規ログインは今回の禁止事項** |
| **Gemini API キー** | > "Run Antigravity CLI with your own Gemini API key instead of a signed-in Google account."<br>`~/.gemini/antigravity-cli/settings.json` に `modelProvider: "gemini"` を設定し、`export GEMINI_API_KEY="..."`。エンドポイント差し替えは `GOOGLE_GEMINI_BASE_URL`。<br>changelog: **1.1.13 で追加**、**1.1.25 で `GEMINI_API_KEY` ユーザーにも Gemini 3.8 Flash 開放** | **○（要課金）**。AI Studio / Vertex の従量枠。**サブスクやログイン枠は使わない** |
| **Enterprise / ADC** | > "Antigravity CLI supports authentication using Google Cloud Application Default Credentials (ADC)" — `AGY_ADC_AUTH=true`。1.1.10 で Workforce Identity Federation 対応 | **×（現契約では）**。Business サインインは **Gemini Enterprise Standard or Plus ライセンス** + Cloud Billing 有効 + `aiplatform.googleapis.com` 有効化が前提。**Code Assist Standard への言及は無い** |

**利用枠（プラン）**: docs/plans より、個人はサインイン垢のプランで決まる。

| プラン | クォータ原文 |
|---|---|
| 素の個人垢（AI Pro/Ultra なし） | "Meaningful quota, refreshed weekly" |
| Google AI Pro | "High, generous quota, refreshed every five hours" + AI クレジットで超過購入可 |
| Google AI Ultra | "The highest, most generous quota, refreshed every five hours" |
| Teams | "under Google Cloud terms through the Gemini Enterprise Agent Platform" |

全プラン共通で "Gemini models including Gemini 3.1 Pro, Gemini 3.8 Flash" が使える（＝**ボスの言う「Flash 3.8」は無料個人垢でも触れる**。ただし Antigravity にサインインできれば、の話）。

> **⚠ API キーの落とし穴（公式トラブルシューティング）**: "The CLI reads the credential only from `GEMINI_API_KEY` in the environment" / `modelProvider` が `gemini` なのにキーが環境に無いと **CLI が起動しない**。
> なお GitHub issue #78（2026-05-21 起票、**open のまま**）で Google の rodydavis が 2026-06-29 に "Gemini API Key is not supported currently." と回答しているが、**これは 1.1.13 より前の情報で陳腐化している**。changelog と現行 docs が優先。

---

## 3. 画像生成

- **内蔵ツール名は `generate_image`**。changelog **1.1.12 に "generate_image" ツールのクラッシュ修正**が入っており、**CLI にも実装されていることが確定**（IDE 専用ではない）。
- モデルは **Nano Banana 2**。docs/models 原文:
  > "Nano Banana 2: Used by the generative image tool when the Agent wants to produce a UI mockup, needs images to populate a web page or application, generate system or architecture diagrams, or other generative image tasks."
  ユーザーが選ぶモデルではなく **Agent が必要時に自動で呼ぶ内蔵ツール**（"not customizable"）。
- **ファイル保存**: 生成画像はディスクに落ちる（コミュニティ報告のファイル名規則 `gen_<timestamp>_<uuid8>.jpg` / `edit_` 系）。**公式 docs に保存先の明記は見つからなかった（弱い根拠）**。
- **プラン条件**: docs/models・docs/plans に「画像生成がどのプランで使えるか」の明記は**無い**。先行調査の読み（Individual 無料でも週次クォータ内で使える）を覆す情報も出なかった。
- **❗未解決（採否を左右する）**: **API キーモード（`modelProvider: gemini`）で `generate_image` が配られるかは一次情報で確認できなかった。**
  内部で Antigravity のサービス側が Nano Banana 2 を呼んでいるなら、API キーモードでは無効化される可能性がある。
  実測するには API キー発行＋課金が要るので、今回は踏み込んでいない。

---

## 4. ebi-team 組み込みの成立条件（技術面）

**技術的にはすべて満たす。**

| 要件 | 可否 | 根拠 |
|---|---|---|
| ターミナル TUI（PTY 注入で駆動可能） | **○** | "the lightweight Terminal User Interface (TUI) surface of Antigravity"。ただし PTY 注入より下の headless を使うべき |
| **ヘッドレス／非対話（`-p` 相当）** | **○** | docs/cli/headless: "Pass a prompt with `-p` (or its aliases `--print` and `--prompt`) to run once and exit" |
| 構造化出力 | **○** | `--output-format text\|json\|stream-json`（stream-json は NDJSON イベント）。changelog 1.1.8 で追加 |
| **多ターンを 1 プロセスで流す**（エビの会話形と同型） | **○** | `--input-format stream-json` — "to maintain a single, continuous conversation process"。入力は `{"event":"user","message":{"content":"..."}}` |
| 権限（対話確認の回避） | **○** | headless では "tools that would normally ask for confirmation are handled by policy"。全許可は `--dangerously-skip-permissions`（"approves all tool calls, including file writes and command execution"） |
| CI 前提の設計か | **○** | docs に CI 統合例（JSON の `status` を見て `"SUCCESS"` 以外なら job を落とす）が公式に載っている |
| **MCP クライアント対応**（`reply_to_master` 経路） | **○** | グローバル `~/.gemini/config/mcp_config.json` / ワークスペース `.agents/mcp_config.json`。`mcpServers` オブジェクトに `command`（stdio）か `serverUrl`（Streamable HTTP / SSE）。**`url` / `httpUrl` などのレガシー項目は非対応**。CLI サブコマンド `agy mcp add/remove/list/enable/disable`（1.1.16） |
| 設定ファイル | **○** | `~/.gemini/antigravity-cli/settings.json`（+ `keybindings.json`）。モデルプロバイダ・ツール権限・サンドボックス・ワークスペース外アクセス等 |
| モデル選択（Flash 3.8 等） | **○** | セッション用 `--model` フラグ、`agy models` サブコマンド、`/model`。全プランで Gemini 3.8 Flash / 3.1 Pro |

**配線の見積り**: `--input-format stream-json` + `--output-format stream-json` + MCP で `ebi-control` を刺す形は、既存の codex/gemini エビとほぼ同じ骨格。**新規実装は1日仕事レベル**で、技術は障害にならない。

---

## 5. ToS（自動化・サードパーティ駆動）

**利用規約本文**（https://antigravity.google/terms）:

> "Using third party software, tools, or services to access the Service (e.g. using OpenClaw with Antigravity OAuth) is a breach of this Agreement."

**FAQ**（https://antigravity.google/docs/faq/）:

> **Q. Why can't I use third party software (e.g. Claude Code, OpenClaw, OpenCode) with my Antigravity login?**
> A. "Using third party software, tools, or services to access Antigravity is a violation of our Terms of Service, and severely degrades the experience for legitimate product users. **Such actions may be grounds for suspension or termination of your account.** If you would like to use a third party coding agent with Gemini, we recommend using a Vertex or AI Studio API key."

> "Google Antigravity is currently available for **personal Google accounts** in approved geographies. Please try using an @gmail.com email address if having challenges with Workspace Google accounts."

**API キー経由の規約**（terms 本文）:
> "If you are accessing the Service through ... with a Gemini Enterprise Agent Platform API Key, then you are subject to the terms of use accepted or signed by your administrator applicable to such service ... and the terms below do not apply to you."

**解釈（重要・先行調査からの更新）**:

- 禁じられているのは **「third party software で Antigravity の *ログイン/OAuth* を使うこと」**。名指しの例はどちらも `Claude Code` / `OpenClaw` に **Antigravity OAuth を食わせる**形。
- 一方、**公式クライアント `agy` 自身を headless で回すことは Google が docs で CI 用途として推奨している**。ebi-team が `agy -p` を spawn するのは後者に近く、**先行調査が言い切った「明確な ToS 違反」ほど黒ではない**（グレー）。
- ただし **ebi-team は `agy` を「エビ」として常時ドライブする**ので、「legitimate product users の体験を著しく損なう」という禁止の趣旨側に寄る使い方でもある。**アカウント停止のリスクをゼロにはできない**。
- **API キーモードなら Antigravity ログインを一切使わない**ので、この条項の射程外。Google 自身の推奨（"we recommend using a Vertex or AI Studio API key"）とも一致し、**規約上いちばんクリーン**。
- 自動化そのものを禁じる条項は、terms / FAQ ともに**見つからなかった**。

---

## 6. ローカルの導入状況（このマシン）

**Antigravity CLI（`agy`）はインストールされていない。**

```
command -v agy                     → not found
~/.local/bin/                      → uv / uvx / env のみ（agy なし）
~/.gemini/antigravity-cli/         → 存在しない（＝CLI の設定ディレクトリ未作成）
~/.gemini/config/                  → 存在しない（＝CLI の MCP 設定なし）
```

紛らわしい残骸が 2 つある。**どちらも旧 IDE のもので、今回の CLI とは別物**:

1. `~/.zshrc:18` → `export PATH="/Users/yoimaro/.antigravity/antigravity/bin:$PATH"`
   その中の `agy` / `antigravity` は **`/Applications/Antigravity.app/.../bin/antigravity` への壊れたシンボリックリンク**（IDE は削除済み、`.app` は存在しない）。
   → `agy` と打っても "not found"。**PATH 行は掃除してよい**（今回は触っていない）。
2. `~/.gemini/antigravity/`（brain / conversations / annotations / mcp_config.json）と `~/.gemini/antigravity-browser-profile/` — **旧 IDE のデータ**。
   `~/.gemini/antigravity/mcp_config.json` は指示どおり**開いていない**。先行調査どおり**平文の GCP サービスアカウント秘密鍵が残っている疑い**があり、ローテーションか削除の判断が要る（別件）。

その他: `@google/gemini-cli@0.58.0` は npm global に残っており、`~/.gemini/settings.json` は `"selectedType": "oauth-personal"`、活性垢は Workspace の `yoshitaka.ota@nexlim.co.jp`。macOS Keychain に `Antigravity` サービスの項目は無い（＝CLI のサインイン痕跡なし）。

---

## 7. 判定と次アクション

**採用可否: 条件付き可。ただし現時点では採用しない方が良い。**

理由を強い順に:

1. **ボスの現アカウントでは入口が無い**（Workspace/GCA Standard は対象外。Business 経路は Gemini Enterprise ライセンス＋課金）。— 強い根拠
2. **個人 Gmail でサインインする経路は ToS グレー + 新規ログイン禁止の制約に抵触**。— 強い根拠
3. **API キーモードは規約クリーンだが従量課金**で、しかも **`generate_image` が API キーモードで働くか未確認**。ここが働かないなら、わざわざ `agy` を挟む意味は無く、先行調査の「AI Studio キー + nanobanana 拡張（1K 画像 $0.067）」の方が単純で安い。— 中程度
4. 技術面（headless / stream-json / MCP / 設定）は**まったく障害にならない**。詰まるのは常にアカウントと金と規約。— 強い根拠

**推奨は変わらず「画像生成担当は Codex（ChatGPT Plus）」**（先行調査 §5）。

判断が要るなら、ボスに聞くべきは次の 2 つだけ:

- **(a)** 個人 Gmail で Antigravity にサインインして `agy` を ebi-team から回すことを、停止リスク込みで許容するか（許容するなら技術的には即つながる）。
- **(b)** 従量課金を許容するなら、`GEMINI_API_KEY` モードで `agy -p` を 1 回だけ叩き、`generate_image` が配られるかを実測する（ここが本調査で唯一残った不明点。数十円で決着する）。

---

## 参考（一次情報）

- Antigravity CLI Overview: https://antigravity.google/docs/cli/overview/
- Install & Auth（インストーラ URL・API キーモード・keyring/SSH）: https://antigravity.google/docs/cli/install/
- Headless（`-p` / `--output-format` / `--input-format` / CI 例）: https://antigravity.google/docs/cli/headless/
- MCP（`~/.gemini/config/mcp_config.json` / `.agents/mcp_config.json`）: https://antigravity.google/docs/cli/mcp/
- Settings（`~/.gemini/antigravity-cli/settings.json`）: https://antigravity.google/docs/cli/settings/
- CLI Reference（v1.1.25）: https://antigravity.google/docs/cli/reference/
- Changelog（1.1.12 generate_image / 1.1.13 GEMINI_API_KEY / 1.1.16 mcp サブコマンド / 1.1.25 = 2026-09-03）: https://antigravity.google/changelog?tab=cli
- Models（Gemini 3.8 Flash / Nano Banana 2）: https://antigravity.google/docs/models/
- Plans: https://antigravity.google/docs/plans/
- FAQ（ToS / 個人アカウント限定 / API キー推奨）: https://antigravity.google/docs/faq/
- Terms（third party software 条項）: https://antigravity.google/terms
- Enterprise（Business サインイン / ADC `AGY_ADC_AUTH=true`）: https://antigravity.google/docs/enterprise/
- GitHub リポジトリ: https://github.com/google-antigravity/antigravity-cli
- GitHub issue #78（API キー "not supported"、2026-06-29・**陳腐化**）: https://github.com/google-antigravity/antigravity-cli/issues/78
- Gemini CLI → Antigravity CLI 移行アナウンス: https://github.com/google-gemini/gemini-cli/discussions/27274
- 先行調査: `docs/research/gemini-imagegen-2026-09-05.md`
