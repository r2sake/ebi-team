# Codex を「開発エビ」として使うための検討（2026-09-17）

> **これは検討用ドキュメントであり、実装は一切行っていない。** 8787 で稼働中のサーバ・`ebi-team.config.json`・launchd には手を触れていない。
> 発端: ボス方針 2026-09-17「Claude の週間トークンが実質 17% 減った（50% 増量 → 25% 増量）ので、Opus エビと Codex/Astra エビを使った開発体制を考えたい。Codex を画像専用ではなく**開発も中心的に**担わせる形。ebi-team の改修が要るか検討」。

調査環境: `codex-cli 0.153.4` / `claude 2.1.258` / Darwin 25.4.0 / ChatGPT Plus（`plan_type: "plus"` を rollout ログで実測）。
本書の「実測」は本日ローカルで実際にコマンドを叩いて確認したもの（付録 A に再現手順）。**モデル課金を伴う spawn は 1 回も行っていない**（`codex debug prompt-input` は API 呼び出しを伴わない）。

---

## 0. 結論（先に）

| 問い | 答え |
|---|---|
| 改修ゼロで codex を開発エビにできるか | **できる。ただし「調査・読解・docs 書き」まで。** 実装役に回すと (1) 完了報告が確実でない (2) 進捗が見えない (3) CLAUDE.md・skills が届かない、の 3 点で Opus と等価にならない |
| 一番効く小改修は何か | **`~/.codex/AGENTS.md` の設置**と**`-c project_doc_fallback_filenames=["CLAUDE.md"]`**（両方コード変更ゼロ・実測で効くことを確認済み）。これで「日本語ポリシー」と「対象リポの CLAUDE.md」が codex エビに届く |
| 中改修で一番効くのは何か | **rollout ログ（`~/.codex/sessions/**/rollout-*.jsonl`）の tail による usage 可視化。** ここには claude の statusLine とほぼ同じ情報（context 窓・今回の入力トークン・5h枠/週枠の使用率・plan_type・上限到達フラグ）が**すでに書かれている**。「Codex は token を返さない」は 0.153.4 では**もう正しくない** |
| 完了報告の確実化は PR #22 で足りるか | **足りない。** PR #22（final-report relay）のマーカーは `imagegen_result` **のみ**（`src/server/finalReport.ts:43-49`）。engineer の報告様式には 1 件も当たらない。engineer 用マーカーを足すのが最小の中改修 |
| 推奨の段取り | **Phase 1（今週・改修ゼロ）調査/docs 役として試験運用 → Phase 2（小改修）AGENTS.md と役割定義 → Phase 3（中改修）報告マーカー＋usage 取り込み → Phase 4 実装役へ拡大**。本番 deploy と 8790 切替は当面 codex に渡さない |

---

## 1. 現状

### 1.1 役割（role）定義の在り処

| 層 | 場所 | 内容 |
|---|---|---|
| 組込み | `src/server/roles.ts:113-126` | `engineer` のみ（`backend: "claude"` / `defaultModel: "claude-opus-5"` / `permissionMode: "bypassPermissions"` / `mcpRole: "engineer"`） |
| 組込みプロンプト | `src/server/roles.ts:100-106` | 「使い捨てセッション」「完了したら必ず `reply_to_master`」「破壊的操作・git push はしない」＋画像依頼 YAML 節（`:86-93`） |
| カスタム | `ebi-team.config.json` の top-level `roles` → `registerCustomRoles()`（`src/server/roles.ts:270`） | 稼働中は **writer / reviewer / imagegen** の 3 つ |
| 定義できる項目 | `EbiRole`（`src/server/roles.ts:46-79`） | `label` / `emoji` / `appendSystemPrompt` / `mcpRole`（`engineer` 固定）/ `permissionMode` / `defaultModel` / `backend` / `ackWatchMs` |

稼働中 `ebi-team.config.json` の役割（2026-09-17 時点）:

| role | backend | model | permissionMode | 備考 |
|---|---|---|---|---|
| `engineer`（組込み） | claude | claude-opus-5 | bypassPermissions | 実装役。master の主力 |
| `writer` | claude | opus | bypassPermissions | 記事執筆。minaebi の `article-write` **skill 前提** |
| `reviewer` | claude | sonnet | bypassPermissions | 記事の独立検査 |
| `imagegen` | **codex** | gpt-6-astra | acceptEdits | `ackWatchMs: 45000`。唯一の実運用 codex エビ |

`ebi-team.config.example.json` には **`engineer-codex`（実装2nd・`backend: codex`）** の雛形が既にあるが、稼働 config には入っていない。

**役割定義に書けないもの**（今回の検討で効いてくる制約）:

- **追加起動引数（args）が役割ごとに書けない。** 非 claude の追加引数はサーバ全体の env `EBI_CODEX_ARGS` だけ（`src/server/index.ts:193-197`）。現在そこには `-c model_reasoning_effort=medium` が入っている（`.env`）。つまり engineer-codex 用に `--search` を足すと **imagegen エビにも同じ引数が付く**。
- **config の `backends.<id>` は `command` / `defaultModel` の 2 項目だけ**（`src/server/config.ts:216`）。

### 1.2 codex backend の実装範囲

実装は `src/server/backends/codex.ts`（219 行）＋ 性質データ `src/server/backends/profiles.ts:111-130` ＋ TOML 方言射影 `src/server/backends/mcpSpec.ts`。起動形は `docs/backends/codex.md` §2 が SoT。

| 機能 | codex | 実装箇所 / 根拠 |
|---|---|---|
| spawn（PTY 起動） | ○ | `codex --no-alt-screen -s <sandbox> -a never …`（`codex.ts:115-138`） |
| worktree 起動 | ○ | repo root と worktree の**両方**を `-c projects={…trust_level="trusted"}` で信頼宣言（`codex.ts:129`） |
| 役割プロンプト注入 | ○（ready 後 PTY 注入） | `--append-system-prompt` 相当が無いため `initialInjectText()`（`codex.ts:167-170`）＋ `readyWarmupMs` 20 秒（`codex.ts:180`） |
| master→エビ 配送 | ○（PTY 注入のみ） | `supportsChannelInject: false`（`codex.ts:149`）。notification（channel）経路は Claude harness 固有で使えない |
| エビ→master（`reply_to_master`） | ○ | `-c mcp_servers.ebi-control.*` に焼く。engineer ティアのツールは `reply_to_master` / `list_ebi` / `read_scrollback`（`src/mcp/control-server.ts:9,249`） |
| kill | ○（プロセスグループ） | `killProcessGroup: true`（`profiles.ts:111-`）。後始末確認は `pgrep -x codex` = 0 |
| scrollback | ○ | PTY 出力のリングバッファ。backend 非依存（`agent.ts:544-`） |
| preflight | ○ | `~/.codex/auth.json` の存在＋`codex login status`（`profiles.ts:118-128`） |
| ACK 静かな故障の検知＋作り直し | ○ | `CODEX_ACK_FAILURE_PATTERNS`（`profiles.ts:47-85`）→ `watchAckFailure` / `handleAckFailure`（`index.ts:1282,1300`） |
| **cost / context の報告** | **×** | `reportsUsage: false`（`profiles.ts:111-`）。UI は「—（未対応）」表示。供給源が statusLine 前提（`usageStore.ts:19-36`）だから |
| **context 枯渇ガード** | **×** | `contextGuard` は `targetId: "master"` 固定（`contextGuard.ts:59`）。そもそも動的エビは対象外（claude エビも同じ） |
| **最終報告の自動転送** | **△（imagegen 限定）** | `FINAL_REPORT_MARKERS` は `imagegen_result` の 1 件だけ（`finalReport.ts:43-49`） |
| **notification 注入** | **×** | 上記のとおり PTY 注入へ自動フォールバック |
| 承認ダイアログ | 出させない設計 | `-a never` ＋ `default_tools_approval_mode="approve"`。`startupGates: null` |

### 1.3 codex で「動かない／報告されない」もの（改修判断の土台）

| 項目 | 現状 | 本当に無理か（今回の実測） |
|---|---|---|
| cost（USD） | 報告されない | **サブスク枠なので USD 自体が存在しない。** 代わりに「5h枠 / 週枠の使用率 %」が rollout ログに出る（§2.4） |
| context 使用率 | 報告されない | **取れる。** rollout ログの `token_count.info.model_context_window` と `last_token_usage`（§2.4）。ebi-team 側に取り込む配線が無いだけ |
| 週間上限の検知 | 手動（画面を見る） | **取れる。** 同ログの `rate_limits.secondary`（`window_minutes: 10080`）と `rate_limit_reached_type` |
| CLAUDE.md | 読まれない | **`-c project_doc_fallback_filenames=["CLAUDE.md"]` で読ませられる**（実測・§2.1） |
| `~/.claude/CLAUDE.md`（全体ポリシー） | 読まれない | `~/.codex/AGENTS.md` を置けば全 codex セッションに載る（実測・§2.1） |
| `.claude/skills` | 読まれない | `.codex/skills/<name>` → `.claude/skills/<name>` の **symlink で載る**（実測・§2.2） |
| Web 検索 | 既定オフ | `--search` か `-c tools.web_search=true` で入る（`codex --help`）。claude の WebSearch/WebFetch は既定で使えるので**ここは非対称** |
| notification 経路 | 使えない | Claude harness 固有。PTY 注入で代替済み（実害は「busy 中は入力欄に積まれる」だけ） |
| Chrome / Playwright 等の MCP | 未配線 | codex 自体は `-c mcp_servers.*` で任意の MCP を持てる。ebi-team は ebi-control しか焼いていない（§2.5） |

---

## 2. codex を開発 engineer にするための差分

### 2.1 指示の受け渡し（CLAUDE.md 相当）— **改修ゼロで解決できる**

codex は AGENTS.md 系のプロジェクトドキュメントを読む。今日ローカルで実測した結果:

| 置き場所 | 読まれるか | 実測 |
|---|---|---|
| `<repo>/AGENTS.md` | ○ | temp repo の `REPO_MARKER_XYZ` がプロンプトに載った |
| `$CODEX_HOME/AGENTS.md`（＝`~/.codex/AGENTS.md`） | ○ | `HOME_MARKER_ABC` が載った。**全 codex セッション共通のポリシー置き場になる** |
| `<repo>/CLAUDE.md`（既定） | **×** | minaebi で実行 → CLAUDE.md の語が 1 件も載らない |
| `<repo>/CLAUDE.md`（`-c project_doc_fallback_filenames=["CLAUDE.md"]`） | **○** | minaebi の CLAUDE.md 全文（5,355 文字）が `# AGENTS.md instructions for /…/minaebi` として user メッセージに載った |
| `<repo>/AGENTS.override.md` | ○（上書き用） | バイナリ内に文字列あり。未検証 |

したがって:

- **ボスの日本語ポリシー（`~/.claude/CLAUDE.md` の Language Policy / Output Format Policy）は `~/.codex/AGENTS.md` に写す**のが正攻法。これはリポジトリ改修ではなくホーム設定。
- **minaebi / guild-rpg の CLAUDE.md は `project_doc_fallback_filenames` で読ませる。** 現状これを渡す口は `EBI_CODEX_ARGS`（サーバ全体）しか無い。imagegen エビにも同じ引数が付くが、imagegen の cwd は tmp か対象リポなので**害は「余計な文脈を数 KB 読む」だけ**。厳密にやるなら役割ごとの `args`（§4 の小改修 S-3）。
- 注意: `project_doc_max_bytes`（既定 32KB 相当）があるので、巨大な CLAUDE.md は途中で切られる。guild-rpg 系の長い CLAUDE.md を渡すときは要確認。
- 注意: codex 0.153.4 の既定プロンプトには **multi-agent（`spawn_agent` / `followup_task`）** の節が入っている。ebi-team の「1 タスク 1 使い捨てエビ」運用とぶつかるので、役割プロンプトで「サブエージェントを spawn しない」と明示するのが安全（既定でも「明示要求が無い限り spawn するな」と書かれてはいる）。

### 2.2 skills — **symlink で解決できる**

実測（temp repo・`codex debug prompt-input`）:

| skills 置き場 | 読まれるか |
|---|---|
| `$CODEX_HOME/skills/<name>/SKILL.md` | ○ |
| `<repo>/.codex/skills/<name>/SKILL.md` | ○ |
| `<repo>/.claude/skills/<name>/SKILL.md` | **×** |
| `<repo>/.codex/skills/<name>` → `../../.claude/skills/<name>` の **symlink** | **○** |

- minaebi の `article-write` / `fable-plan` 等（`.claude/skills` 配下 4 件）を codex writer に使わせたいなら、minaebi 側に `.codex/skills/*` の symlink を張るだけでよい。**ebi-team のコード改修は不要**（minaebi リポ側の 1 コミット）。
- ただし SKILL.md の本文は claude 前提の語彙（Agent ツールで subagent を起動する等）で書かれている。writer の工程 11-12 は「Agent(Task) で reviewer subagent を起動」と書いてあり、codex にそのまま渡すと解釈がぶれる。**skills を共有するなら、その前提部分を backend 非依存に直すか、codex writer では reviewer を master 経由で回す**。
- 逆に「開発 engineer」用途では skills 依存はほぼ無い（`engineer` 役割プロンプトは skills を要求していない）。**Phase 1 で skills を気にする必要は無い。**

### 2.3 MCP（`reply_to_master`）— **既に動いている**

`spawn_ebi(role=…, backend="codex")` で起動すれば、`-c mcp_servers.ebi-control.*` が起動引数に焼かれ、`reply_to_master` / `list_ebi` / `read_scrollback` が codex セッションに入る（imagegen エビが毎日これで報告している）。**ここは新規実装不要。**

残る既知の弱点は 2 つで、どちらも codex 固有:

1. **起動直後のツール未登録**（対策済み: `readyWarmupMs` 20 秒 ＋ ACK 静かな故障検知で 1 回だけ作り直し）。
2. **ツールを呼ばずに TUI に報告を書いて終わる**（対策は imagegen だけ = §2.5）。

### 2.4 承認 / サンドボックス / worktree

`permissionMode` → codex `-s` の写像は `codexSandboxFor()`（`codex.ts:65-80`）。`-a` は常に `never`。

| 役割案 | permissionMode | codex 実引数 | できること |
|---|---|---|---|
| `researcher-codex`（調査） | `plan` or 未指定 | `-s read-only -a never` | 読解のみ。**Phase 1 の推奨** |
| `engineer-codex`（実装） | `acceptEdits` | `-s workspace-write -a never` | worktree 内の書き込み。ネットワークは既定で遮断（`sandbox_workspace_write.network_access` で開けられる・**実機未検証**） |
| （非推奨） | `bypassPermissions` | `-s danger-full-access` | サンドボックス無効。claude engineer と同じ権限 |

- **推奨は `acceptEdits`（= workspace-write）。** claude engineer が `bypassPermissions` なのは歴史的経緯であって、codex 側で同じ権限を配る理由は無い。
- ただし workspace-write はネットワークも既定で塞ぐ想定のため、**`npm ci` / `npm install` が必要なタスクは失敗しうる（実機未検証。Phase 1 で確かめること）**。依存取得が要るタスクは (a) 事前に master 側で入れておく (b) `-c sandbox_workspace_write.network_access=true` を足す (c) claude engineer に回す、のいずれか。**(c) が当面の推奨。**
- worktree 運用は backend 非依存で既に動く（`index.ts:1228-1260`）。codex には repo root と worktree の両方が trusted として渡る。`git worktree` の後始末も既存経路。
- **`~/.codex/config.toml` は既に存在する**（`projects` の trust 2 件 ＋ `tui.model_availability_nux`）。`docs/backends/codex.md` §5-4 の「config.toml は作らない」は**現状と食い違っている**（codex 自身が書く）。運用ルールとしては「**ebi-team が config.toml を書かない**」に読み替えるべき。

### 2.5 完了報告の確実化 — **ここが最大の技術的ギャップ**

現状の逆方向通知は 3 段（`docs/ops/codex-final-report-relay.md`）:

| 段 | 何をするか | engineer-codex で効くか |
|---|---|---|
| [A] `reply_to_master` | エビが明示的に報告 | **効く。ただし codex は呼び忘れる実績がある**（imagegen で 3/3 再現） |
| [B] idle 自動通知 | 「待機に入りました」だけ | **効かない。** 本番 `npm start` は `EBI_IDLE_NOTIFY=off`（`package.json`） |
| [C] final-report relay（PR #22） | ターン末の出力から報告ブロックを本文ごと転送 | **効かない。** マーカーが `imagegen_result` のみ（`finalReport.ts:43-49`） |

つまり **「PR #22 の自動転送があるから engineer-codex でも報告は落ちない」は誤り**。engineer が `reply_to_master` を呼ばずに終えると、現状は master から見て「起動して静かにしているだけ」になり、タスクが 1 件消える（これは `docs/backends/codex.md` が engineer 昇格を見送った最大の理由でもある）。

**最小の中改修（M-1）**: engineer 用の報告様式を 1 つ決めて `FINAL_REPORT_MARKERS` に足す。例:

```
ebi_report: v1
task_id: <id>
summary: …
changes: …
next: …
```

錠前は既存と同じ 2 段（① 行頭に `ebi_report: v1` **だけ** ② ブロック内に行頭 `task_id: <値>`）。役割プロンプトには**検知語（「利用できません」等）を書かない**制約がそのまま効く（`profiles.ts:47-73` / `test/codexAckRespawn.test.ts`）。

代替案（M-1'）: `<worktree>/.ebi-report.md` を watch する（設計書 R3）。PTY 依存が消えるが watcher の新規実装が要る。**まず M-1、落ちるようなら M-1'。**

### 2.6 cost / context の可視化 — **「Codex は token を返さない」はもう古い**

`~/.codex/sessions/<YYYY>/<MM>/<DD>/rollout-*.jsonl` に、**ターンごと**に次が書かれている（本日実測・値は 2026-09-15 のセッション）:

```json
{"type":"token_count",
 "info":{"total_token_usage":{"input_tokens":19386,"cached_input_tokens":11904,"output_tokens":53,"total_tokens":19439},
         "last_token_usage":{"input_tokens":19386,"...":"..."},
         "model_context_window":258400},
 "rate_limits":{"limit_id":"codex",
   "primary":{"used_percent":49.0,"window_minutes":300,"resets_at":1789471645},
   "secondary":{"used_percent":25.0,"window_minutes":10080,"resets_at":1789805344},
   "credits":{"has_credits":false,"balance":"0"},
   "plan_type":"plus","rate_limit_reached_type":null}}
```

claude の statusLine JSON（`usageStore.ts:19-36`）との対応:

| claude statusLine | codex rollout | 備考 |
|---|---|---|
| `context_window.context_window_size` | `info.model_context_window` | そのまま |
| `context_window.used_percentage` | `last_token_usage.input_tokens / model_context_window` | 計算で出す |
| `cost.total_cost_usd` | **無い** | サブスクなので概念が無い。`—` のままで正しい |
| `rate_limits.five_hour` | `rate_limits.primary`（`window_minutes: 300`） | そのまま |
| `rate_limits.seven_day` | `rate_limits.secondary`（`window_minutes: 10080`） | そのまま。**週間予算の見張りはここ** |
| （無い） | `plan_type` / `rate_limit_reached_type` / `credits` | claude 側に無い情報 |

エビとの紐付けは、rollout 先頭行 `session_meta.cwd`（実測で確認）が **worktree の絶対パス**と一致するので機械的に決まる（spawn 時刻以降で cwd 一致の最新ファイルを採る）。

**中改修（M-2）**: rollout の tail → `POST /control/usage` へ変換して流す小さなウォッチャ。既存の `usageStore` / ダッシュボード / `usageHistory` にそのまま載り、`reportsUsage: false` を codex だけ true に変えられる。
**中改修（M-3・M-2 の派生）**: `rate_limits.secondary.used_percent` と `rate_limit_reached_type` を見て、閾値超えで master へ notice（「今週の Codex 枠が 85%」「上限到達＝以後の codex spawn を止める」）。**「上限文言を見たら止まる」の自動化**はここが本命で、PTY 文言のスクレイプ（`You've hit your usage limit` / `Usage limit reached` — バイナリ内に実在）より堅い。PTY 文言は `fatalPatterns` に足す形で保険として併用できる（小改修）。

### 2.7 目視系（Chrome / Playwright）

- **codex は任意の MCP を持てる**（`-c mcp_servers.<name>.*`、`codex mcp` サブコマンド）。技術的には chrome-devtools MCP を codex エビに持たせられる。
- **ただし ebi-team は ebi-control しか焼いていない**（`index.ts:206-231`）。追加するには (a) `EBI_CODEX_ARGS` に生 `-c` を書く（全 codex エビに波及）(b) 役割ごとの args を実装する（小改修 S-3）のどちらか。
- Playwright / puppeteer を**シェルから**叩く経路は `-s workspace-write` でも動くが、**ブラウザのダウンロードや外部通信はサンドボックスのネット遮断に当たる**。目視確認タスクは当面 claude engineer に残すのが素直。
- スクリーンショットを「ボスに見せる」経路（`chat_image` / `open_viewer`）は master の権限なので、codex エビは画像を**作って path を返すだけ**でよい（imagegen と同じ形）。

### 2.8 8790 切替・本番 deploy の権限線引き

**推奨: 渡さない。** 理由は 3 つ。

1. codex の失敗は**静か**（報告を書かずに終わる型が実在）。deploy の途中で黙られると、状態が中途半端なまま誰も気づかない。
2. `-s danger-full-access` を配らないと deploy は回らない場合が多く、それは「codex に無制限のシェルを渡す」に等しい。せっかくのサンドボックス設計が消える。
3. 8790 目視環境は過去に pty 巻き込みで落ちた事故があり（setsid 起動で回避中）、プロセス制御の作法を知らないエビに触らせる面が大きい。

線引き案: **codex = worktree 内で完結する変更まで。`git commit` は可（ボス裁定次第）、`git push` / 本番 deploy / 8790 操作 / launchd / D1 操作は claude engineer か master 経由。**

---

## 3. 振り分け方針（案）

### 3.1 タスク種別ごと

| タスク種別 | 担当 | 理由 |
|---|---|---|
| 調査・読解（コードの所在、仕様の確認、ログの読み） | **codex（read-only）** | 失敗しても実害が無く、報告が落ちても再実行が安い。Phase 1 の主戦場 |
| docs 書き（設計メモ・運用手順・調査レポート） | **codex** | 成果物がファイルとして残るので、報告が落ちてもファイルで拾える |
| 定型実装（テスト追加、型付け、リファクタ、機械的な横展開） | **codex（workspace-write）** | 受け入れ基準が明確。差分で検証できる |
| バグ修正（原因究明を含む） | codex → claude で二段 | codex に調査させ、裁定と実装を claude に渡すのが安全 |
| 設計・アーキテクチャ判断 | **claude(Opus)** | 裁定を伴う。ボスの意図の解釈が要る |
| 複雑な競合解消・大規模リファクタ | **claude(Opus)** | 静かな失敗の損失が大きい |
| 本番反映・deploy・D1 操作 | **claude(Opus) / master** | §2.8 |
| 記事執筆（writer） | claude（当面） | skills 前提 ＋ Web 裏取り（codex は `--search` が要る） |
| 画像生成（imagegen） | **codex** | 現状どおり |

### 3.2 週間トークン予算の見方

- **Claude 側**: 週間枠が 1.50x → 1.25x（実質 −16.7%）。消費の主役は Opus engineer（1 タスクが長い）と master(Fable)。**master の負荷は変えない前提**なので、削るなら engineer 側。
- **Codex 側**: `plan_type: "plus"`、枠は **5h（primary）と週次（secondary・10080 分）の 2 本立て**。2026-09-15 の実測スナップショットで primary 49% / secondary 25%（＝画像生成中心の使い方でこの水準。開発を載せれば当然跳ねる）。**Codex 週次枠は imagegen と共有**である点に注意（画像ジョブが重い週は開発に回せる分が減る）。
- **並列上限 3 本の内訳（案）**:

| 段階 | 内訳 | Claude 週間の吸収率（目安） |
|---|---|---|
| Phase 1（試験） | Opus 3 本のうち **0〜1 本**を codex（調査/docs のみ） | 5〜10% |
| Phase 3（報告と usage が見えたら） | Opus 2 ＋ codex 1（定型実装まで） | 20〜30% |
| Phase 4（成績次第） | Opus 1〜2 ＋ codex 1〜2 | 30〜40% |

- **−17% を丸ごと吸収するには Phase 3 以上が要る。** ただし「吸収率」は本質的にタスクの質で決まるので、**Phase 2 までの間に「codex に回して成立したタスク／破綻したタスク」を数える**（下の観測指標）ほうが、比率を先に決めるより意味がある。
- 観測指標（M-2 が入れば自動で取れる）: 週次枠の使用率推移 / codex エビの平均 context 使用率 / `reply_to_master` を自力で呼んだ率 / ACK 静かな故障の発火回数 / claude 側 `seven_day.used_percentage`（`usageHistory.ts` に既に蓄積されている）。

---

## 4. 改修の要否と規模

### 4.1 改修ゼロで今すぐできること

| # | やること | 何ができるようになるか |
|---|---|---|
| Z-1 | `spawn_ebi({role:"engineer", backend:"codex", cwd, useWorktree:true})` を master に叩かせる | codex エビが worktree で起動し、`reply_to_master` で報告できる（imagegen と同じ経路） |
| Z-2 | `EBI_CODEX_MODEL` / `-m` でモデル指定 | `gpt-6-astra` 等を選べる（claude 語彙は通らない） |
| Z-3 | `read_scrollback` で進捗確認 | 報告が来なくても master が拾える（トークンは食う） |

**制約**: 役割プロンプトは組込み `engineer`（claude 前提の文面）がそのまま入る。CLAUDE.md・skills は届かない。usage は「—」。報告は落ちうる。

### 4.2 小改修（設定と md だけ・コード変更なし）

| # | やること | 工数 | 効果 |
|---|---|---|---|
| S-1 | `~/.codex/AGENTS.md` を新設（日本語ポリシー＋「エビチームの使い捨てセッションとしての作法」＋「サブエージェントを spawn しない」＋「破壊的操作・push しない」） | 30 分 | 全 codex エビ（imagegen 含む）に共通ポリシーが乗る |
| S-2 | `.env` の `EBI_CODEX_ARGS` に `-c project_doc_fallback_filenames=["CLAUDE.md"]` を追加 | 10 分＋サーバ再起動 | 対象リポの CLAUDE.md が codex エビに届く（**実測済み**） |
| S-3 | `ebi-team.config.json` に `engineer-codex` / `researcher-codex` 役割を追加（`backend: codex` / `permissionMode: acceptEdits` or `plan` / 報告様式を明記した `appendSystemPrompt`） | 1 時間 | 振り分けが `role` 指定だけでできる |
| S-4 | master の `appendSystemPrompt` に振り分け規則を 3〜4 行追記（「調査/docs は role=researcher-codex、実装は engineer、判断は自分がボスに確認」） | 30 分 | master が自発的に codex を使う |
| S-5 | minaebi 等に `.codex/skills/<name>` symlink（必要になったら） | 15 分 | codex から claude skills が読める（**実測済み**） |

**S-1〜S-4 は ebi-team のコードに 1 行も触らない**（config と md のみ）。サーバ再起動は S-2 のみ必要。

### 4.3 中改修（コード）

| # | やること | 変更箇所 | 工数 | 効果 |
|---|---|---|---|---|
| M-1 | engineer 用の最終報告マーカー（`ebi_report: v1`）を `FINAL_REPORT_MARKERS` に追加 | `finalReport.ts:43-49` ＋ `test/finalReport.test.ts` ＋ 役割プロンプト | **0.5 日** | 報告の呼び忘れをサーバが拾う（**engineer-codex の必須条件**） |
| M-2 | rollout ログ tail → `/control/usage` へ変換するウォッチャ、`CODEX_TRAITS.reportsUsage` を true 化 | 新規 `src/server/codexUsage.ts` ＋ `profiles.ts` ＋ `backendBadge.ts` ＋ テスト | **1.5〜2 日** | codex エビの context / 枠使用率がダッシュボードに出る |
| M-3 | 週次枠の閾値通知＋上限到達で spawn を止めるガード | M-2 の上に `contextGuard` 類似の純関数 ＋ `index.ts` の spawn 前チェック | **1 日** | 「上限文言を見たら止まる」の自動化。停滞の早期検知 |
| M-4 | 役割ごとの追加 args（`EbiRole.args`） | `roles.ts`（normalize）＋ `index.ts:193-197` | **0.5 日** | `--search` や追加 MCP を役割単位で配れる（imagegen に波及しない） |
| M-5 | `preflight.verifiedVersion` を 0.153.4 へ更新、`docs/backends/codex.md` の 0.146.0 前提を見直し | `profiles.ts:127` ＋ docs | **0.5 日** | 起動のたびに出るバージョン警告を消す。**起動フラグが 0.153.4 でも有効かの実機確認を含む**（`trust_level` / `default_tools_approval_mode` / `features.apps` の各キーはバイナリ内に実在することまでは確認済み） |

### 4.4 推奨の段取り

```
Phase 1（今週・改修ゼロ）
  └ Z-1 で researcher 相当（read-only）の codex エビに調査・docs タスクを 5〜10 件流す
     判定: 報告が自力で届いた率 / 調査の質 / ACK 静かな故障の回数
       ↓ 合格（報告率 8 割超・調査が使える）
Phase 2（小改修・半日）
  └ S-1〜S-4（＋必要なら S-5）。役割として固定し、master に振り分け規則を教える
       ↓ 2 週間運用して数字を見る
Phase 3（中改修・3〜4 日）
  └ M-1（報告マーカー）→ M-2（usage）→ M-3（枠ガード）の順。M-1 が入るまで実装役には出さない
       ↓ 「静かな故障が観測ゼロ」ではなく「静かな故障が起きても報告が落ちない」ことを確認
Phase 4（拡大）
  └ engineer-codex を定型実装へ。M-4 / M-5 は必要になった時点で
```

**Phase 1 を飛ばして実装役に出さないこと。** `docs/backends/codex.md` の「昇格しない」判断（e2e 13/15、失敗が静か）は 2026-09-05 時点のもので、CLI は 0.146.0 → 0.153.4 に上がっている。**まず今の CLI で成績を取り直すのが先**（`npm run e2e:codex` は稼働サーバ非依存・専用ポートで回せる）。

---

## 5. リスク

| # | リスク | 具体 | 緩和策 |
|---|---|---|---|
| R-1 | **静かな失敗** | 報告を書かずに終わる（imagegen で 3/3 再現）／ACK で「ツールが使えません」（e2e で 4/10 発火） | M-1（報告マーカー）＋ 既存の ACK 検知・作り直し。fatal 通知は「振り直せ」ではなく「見ろ」と読む（二重実行注意） |
| R-2 | **品質差** | テストを書かない・写経で済ませる・日本語コミット規約を守らない | S-1/S-3 のプロンプトで明文化。**受け入れ条件を master 側のタスク文に必ず書く**（「テストを足す」「`npm run test:unit` が通ること」）。PR は claude reviewer に検査させる |
| R-3 | **秘密情報** | codex の PTY は親 env をそのまま継承する（`CODEX_TRAITS.envDenyList` は **空**・`profiles.ts:111-`）。ebi-team の `.env` には `EBI_AUTH_TOKEN` が入っている。対象リポの `.dev.vars` / `prd.env` / `.env.local` も worktree 内にあれば読める | (a) `envDenyList` に秘密系キーを足す（小さなコード変更）(b) 役割プロンプトで「`.env*` / `.dev.vars` / `*.key` を読まない・出力しない」を明示 (c) `-s workspace-write` の既定ネット遮断を維持（外部送信の口を塞ぐ）。**`danger-full-access` を配らないこと自体が最大の防御** |
| R-4 | **二重課金 / 枠の食い合い** | 開発 codex が週次枠を食うと imagegen が止まる（過去に「Codex 上限に当たると imagegen が止まる・モデル変更で回避不可」の実績） | M-3 の閾値通知。画像ジョブが重い週は codex 開発を止める運用判断。優先度は imagegen > 開発（画像は代替手段が無い） |
| R-5 | **上限到達時の停滞** | 上限に当たった codex エビは黙って止まる。master からは busy にも idle にも見えうる | M-3（`rate_limit_reached_type`）＋ `fatalPatterns` に `You've hit your usage limit` / `Usage limit reached` を追加（小改修） |
| R-6 | **master の指示文が claude 前提** | 現 master プロンプトは「engineer は Opus・1タスク使い捨て」「Agent(Task) で subagent」等 claude 語彙。codex に同じ文面を流すと解釈がぶれる | S-4 で振り分け規則を追記。codex 用タスク文は「skills を使え」「subagent を起こせ」と書かない |
| R-7 | **規約グレー** | OpenAI は「programmatic な Codex CLI ワークフローには API キーを使え」と明記（`docs/backends/codex.md` §9.1）。PTY で対話 CLI を自動化する現行運用はグレーの手前だが、`codex exec --json` のような明示的 headless 化は**より明確に programmatic 側**へ寄る | 現行の PTY 運用を維持する（M-1/M-2 はどちらも PTY を変えない）。`codex exec` への移行はボス裁定事項 |
| R-8 | **CLI バージョンドリフト** | 検証済みは 0.146.0、実機は 0.153.4。`-c` のキー体系や TUI 文言が変わると起動形・ACK 検知・報告抽出（ANSI 除去）が壊れる | M-5。`check_for_update_on_startup=false` で勝手に上がらないようにはしてあるが、npm 側の更新は別。**更新したら `npm run e2e:codex` を回す**運用に |
| R-9 | **サブエージェントの暴走** | codex 0.153.4 は multi-agent 前提のプロンプトを持つ。エビがさらにエビを起こすと並列上限 3 本の管理が崩れる | S-1/S-3 のプロンプトで禁止。必要なら `-c orchestrator.*` / features で無効化（未調査） |

---

## 6. 裁定表（ボスに聞くこと）

| # | 問い | 選択肢 | 推奨 |
|---|---|---|---|
| Q-1 | codex 開発エビの導入ペース | (a) Phase 1（調査/docs のみ・改修ゼロ）から (b) いきなり実装役 (c) 見送り | **(a)**。M-1 が無い状態で実装役に出すとタスクが静かに消える |
| Q-2 | codex エビの権限 | (a) `plan`（read-only）から (b) `acceptEdits`（workspace-write） (c) `bypassPermissions`（claude と同じ） | **(a) → 合格後 (b)**。(c) は配らない |
| Q-3 | 日本語ポリシーの渡し方 | (a) `~/.codex/AGENTS.md` を作る (b) 役割プロンプトに毎回書く (c) 両方 | **(c)**。(a) が本体、(b) はタスク固有の作法だけ |
| Q-4 | 対象リポの CLAUDE.md | (a) `EBI_CODEX_ARGS` に fallback 設定（全 codex エビに波及） (b) 役割ごとの args を実装してから（M-4） (c) 各リポに AGENTS.md を別途書く | **(a)**。波及先は imagegen だけで実害が小さい |
| Q-5 | 完了報告マーカー（M-1） | (a) 実装する (b) `read_scrollback` 運用で我慢する (c) `.ebi-report.md` watch（M-1'）にする | **(a)**。0.5 日で「タスクが消える」型の故障が塞がる |
| Q-6 | usage 可視化（M-2/M-3） | (a) Phase 3 で実装 (b) 当面 `codex` の TUI を目視 (c) 実装しない | **(a)**。週間予算を語るなら数字が要る。ただし Phase 1/2 の判断には不要 |
| Q-7 | 本番 deploy / 8790 切替 / git push | (a) codex に渡さない (b) commit までは許す (c) push まで許す | **(a)（commit は要相談）**。§2.8 |
| Q-8 | codex CLI のバージョン更新方針 | (a) 固定して e2e 合格後に上げる (b) 都度最新 | **(a)**。既に 0.146.0 → 0.153.4 のドリフトがある |

---

## 付録 A. 今回の実測（再現手順）

いずれも**モデル呼び出しを伴わない**（`codex debug prompt-input` はプロンプト組み立てのみ）。

```bash
# 1) 既定では CLAUDE.md は読まれない（0 件）
cd ~/workspace/GitHub/r2sake/minaebi
codex debug prompt-input "hi" | grep -c "みなエビ"     # → 0

# 2) fallback を指定すると CLAUDE.md 全文が載る
codex debug prompt-input "hi" -c 'project_doc_fallback_filenames=["CLAUDE.md"]' \
  | python3 -c 'import json,sys;[print(c["text"][:200]) for m in json.load(sys.stdin) for c in m.get("content",[]) if "AGENTS.md instructions" in c.get("text","")]'
# → "# AGENTS.md instructions for /Users/…/minaebi" ＋ CLAUDE.md 本文（5,355 文字）

# 3) AGENTS.md の階層（home + repo の両方が載る）
mkdir -p /tmp/ch /tmp/repo && cd /tmp/repo && git init -q
echo 'REPO_MARKER_XYZ' > AGENTS.md; echo 'HOME_MARKER_ABC' > /tmp/ch/AGENTS.md
cp ~/.codex/auth.json /tmp/ch/
CODEX_HOME=/tmp/ch codex debug prompt-input "hi" | grep -o "REPO_MARKER_XYZ\|HOME_MARKER_ABC"
# → 両方

# 4) skills の探索範囲（.claude/skills は読まれない・symlink すれば読まれる）
#    $CODEX_HOME/skills/* … ○ / <repo>/.codex/skills/* … ○ / <repo>/.claude/skills/* … ×
ln -s ../../.claude/skills/<name> .codex/skills/<name>   # → ○

# 5) usage の供給源（既に書かれている）
python3 - <<'PY'
import json,glob,os
f=max(glob.glob(os.path.expanduser("~/.codex/sessions/*/*/*/rollout-*.jsonl")),key=os.path.getmtime)
for line in open(f):
    p=json.loads(line).get("payload",{})
    if p.get("type")=="token_count": print(json.dumps(p,ensure_ascii=False)[:600]); break
PY
# → model_context_window / last_token_usage / rate_limits(primary=300分, secondary=10080分, plan_type)
```

## 付録 B. 参照した実コード

| 内容 | 場所 |
|---|---|
| 組込み engineer 役割 | `src/server/roles.ts:113-126` / プロンプト `:100-106` / 画像依頼節 `:86-93` |
| 役割定義のフィールド | `src/server/roles.ts:46-79` / カスタム登録 `:270` |
| codex 起動引数 | `src/server/backends/codex.ts:115-138` |
| permissionMode → sandbox 写像 | `src/server/backends/codex.ts:65-80` |
| ready 猶予 / readyPattern / fatalPatterns | `src/server/backends/codex.ts:180,188,195-212` |
| codex の性質（reportsUsage 等） | `src/server/backends/profiles.ts:111-130` |
| ACK 静かな故障の検知 | `src/server/backends/profiles.ts:47-99` / `src/server/index.ts:1282,1300` |
| 最終報告の自動転送マーカー | `src/server/finalReport.ts:43-49` |
| backend 別の追加引数 | `src/server/index.ts:193-197` |
| backend / model の解決順 | `src/server/index.ts:1106-1133` |
| 制御MCP の spec 生成 | `src/server/index.ts:206-231` |
| config の backends 正規化（command/defaultModel のみ） | `src/server/config.ts:216` |
| engineer ティアの MCP ツール | `src/mcp/control-server.ts:9,117,249` |
| usage の供給源（statusLine 前提） | `src/server/usageStore.ts:19-36` |
| context ガードの対象（master 固定） | `src/server/contextGuard.ts:59` |
| PTY 注入（本文 → 500ms → Enter） | `src/server/agent.ts:1198-1204` |
| 既存の運用知見 | `docs/backends/codex.md` / `docs/ops/codex-final-report-relay.md` / `docs/ops/imagegen-role.md` |
