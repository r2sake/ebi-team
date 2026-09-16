# Codex 開発エビ（Phase 2 + M-1）の適用手順

対象: この PR（`feat/codex-dev-roles`）で入った変更を、**稼働中の 8787 サーバへ反映する**ときの手順。
根拠と検討は `docs/codex-dev-role-plan.md`（2026-09-17・ボス裁定「推奨で」＝Q-1〜Q-8 すべて推奨）。

> この PR 自体は **稼働サーバ・`ebi-team.config.json`（稼働 config）・`~/.codex` に一切触っていない**。
> 下の手順は「反映するとき」に運用者（または master）が実行するもの。

---

## 0. 反映の要否と再起動の要否（先に）

| # | 変更 | どこに入っているか | 反映に要る作業 | サーバ再起動 |
|---|---|---|---|---|
| 1 | 報告マーカー `ebi_report: v1`（M-1） | `src/server/finalReport.ts` | `npm run build` | **要** |
| 2 | 役割ごとの追加起動引数（`EbiRole.args`・M-4） | `src/server/roles.ts` / `src/server/index.ts` | `npm run build` | **要** |
| 3 | codex の `envDenyList`（秘密キーの遮断） | `src/server/backends/profiles.ts` | `npm run build` | **要** |
| 4 | 役割 `engineer-codex` / `researcher-codex` | `ebi-team.config.example.json`（雛形） | 稼働 `ebi-team.config.json` へ転記 | **要**（config は起動時に読む） |
| 5 | master の振り分け規則（§4） | `ebi-team.config.example.json` の master プロンプト | 稼働 config へ転記 | **要**（master の再 spawn が要る） |
| 6 | `~/.codex/AGENTS.md`（S-1） | `docs/codex/AGENTS.md.template` | 運用者が手でコピー（§2） | **不要**（次に spawn する codex から載る） |
| 7 | `EBI_CODEX_ARGS`（§3） | `.env` | `.env` を編集 | **要**（env は起動時に読む） |

**再起動の副作用**: サーバを落とすと **動的エビは全滅**する（PTY の子プロセスごと落ちる）。
固定エビ（master / supervisor）は起動時に自動で立て直る。
反映は「動いている実装タスクが 1 本も無いこと」を `list_ebi` で確認してから行うこと。

---

## 1. コードの反映

```bash
cd ~/workspace/GitHub/ebi-team
git fetch && git switch main && git pull      # この PR がマージされた後
npm run build                                  # dist を作り直す（本番は dist 起動）
# 稼働中サーバの停止 → 起動は普段の手順（launchd / npm start）で
```

`npm run test:unit` が通ることは PR 側で確認済み（506 → 511 件）。

---

## 2. `~/.codex/AGENTS.md`（共通ポリシー・S-1）

**ebi-team はこのファイルを書かない。** 運用者が手で置く。

```bash
# 既存があるなら必ず退避してから（codex 側で既に使っている可能性がある）
[ -f ~/.codex/AGENTS.md ] && cp ~/.codex/AGENTS.md ~/.codex/AGENTS.md.bak-$(date +%Y%m%d)
# 先頭の HTML コメント（テンプレートの注意書き）は消してから貼るのが読みやすい
cp docs/codex/AGENTS.md.template ~/.codex/AGENTS.md
```

確認（**モデル呼び出しを伴わない**ので枠を消費しない）:

```bash
codex debug prompt-input "hi" | grep -c "共通ポリシー（エビチーム"   # → 1 以上なら載っている
```

効く範囲は**すべての codex セッション**（imagegen エビを含む）。
imagegen の役割プロンプトとぶつかる文を足さないこと（テンプレートの禁止事項は先頭コメント参照）。

---

## 3. `EBI_CODEX_ARGS` と役割 args の使い分け

| 設定 | 置き場所 | 波及範囲 | 推奨内容 |
|---|---|---|---|
| `EBI_CODEX_ARGS` | `.env` | **全 codex エビ**（imagegen 含む） | `-c model_reasoning_effort=medium`（現行どおり） |
| 役割の `args` | config の `roles.<id>.args` | その役割で spawn したエビだけ | `-c project_doc_fallback_filenames=["CLAUDE.md"]` |

検討書 Q-4 は「`EBI_CODEX_ARGS` に書く（imagegen への波及は無害）」を推奨としていたが、
その理由は **「役割ごとの args がまだ無いから」**（M-4 未実装）だった。この PR で M-4 が入ったので、
**波及を取らずに済む**役割 args 側を既定の置き場にする。

波及させた場合に何が起きるかの再確認（無害の中身）:

- 実害の中心は「imagegen エビが毎回、画像生成に無関係な CLAUDE.md を数 KB 読む」こと
  （`project_doc_max_bytes` の上限内で切られる）。課金はサブスク枠なので USD は増えない。
- ただし**無害と言い切れない**部分がある: 対象リポの CLAUDE.md には作業ルール（コミット規約・
  ディレクトリ規約等）が書いてあり、imagegen の役割プロンプト（「加工はリサイズと形式変換だけ」等）と
  競合しうる。imagegen は誤作動の代償が大きい（作り直しが枠を食う）ので、避けられる波及は避ける。

つまり `.env` に足すのは **backend 全体に効かせたい設定だけ**にする。

---

## 4. master の振り分け規則（S-4）

稼働 `ebi-team.config.json` の `fixedEbi[] (id: "master")` の `appendSystemPrompt` 末尾に、
次の 4 行を足す（`ebi-team.config.example.json` には適用済み。差分はそこを見るのが早い）:

```text
タスクの振り分け: 調査・読解・docs 書き（設計メモ / 運用手順 / 調査レポート）は role="researcher-codex"、
受け入れ条件が明確な定型実装（テスト追加・型付け・機械的な横展開・小さなリファクタ）は role="engineer-codex" に回す。
設計・アーキテクチャの判断、ボスの意図の解釈が要るもの、複雑な競合解消、本番反映・deploy・D1 操作・8790 切替は
role="engineer"（claude/Opus）か自分で行う。codex 役割へ渡すタスク文には受け入れ条件（通すコマンド）を必ず書き、
skill の使用やサブエージェントの起動を前提にした指示は書かない。
```

理由（検討書 R-6）: 現 master プロンプトは claude 語彙（skills / Agent(Task) で subagent）で書かれており、
同じ文面を codex エビに流すと解釈がぶれる。

---

## 5. 動作確認

反映後、稼働サーバ（8787）で 1 本だけ試すのが早い。

```bash
# 調査役（読み取り専用）
curl -s localhost:8787/control/spawn -H 'content-type: application/json' \
  -d '{"role":"researcher-codex","cwd":"/path/to/repo","useWorktree":false}'
```

見るところ:

1. **役割 args が付いているか**: ダッシュボードの起動引数（または `ps -wwwE`）に
   `-c project_doc_fallback_filenames=["CLAUDE.md"]` が 1 回だけ出る。imagegen を同時に立てて
   **そちらには付いていない**ことも確認する（M-4 の眼目）。
2. **報告が届くか**: `reply_to_master` が来る。呼び忘れた場合でも、`ebi_report: v1` ブロックを
   書いて idle になれば `[自動転送]` 付きで master に届く（M-1）。
3. **秘密が渡っていないか**: エビのセッションで `echo $EBI_AUTH_TOKEN` が空（envDenyList）。

稼働サーバに触らずに回帰を見たいときは live e2e:

```bash
npm run e2e:codex                    # 10 ラウンド（専用ポート 8809・稼働 8787 に依存しない）
EBI_E2E_ROUNDS=3 npm run e2e:codex   # 枠を使いたくないときは回数を減らす
```

`e2e:codex` は ChatGPT サブスク枠を消費する（極小プロンプト 1 往復 × ラウンド数）。
imagegen が忙しい週は回数を絞ること（週枠は imagegen と共有・検討書 R-4）。

---

## 6. `verifiedVersion` を 0.153.4 に上げる前の再確認項目

`CODEX_TRAITS.preflight.verifiedVersion` は **0.146.0 のまま**にしてある（この PR では上げない）。
上げてよいのは、実機 0.153.4 で次が**すべて**確認できてから（検討書 M-5 / R-8）。

| # | 確認すること | 見方 |
|---|---|---|
| 1 | `-c projects={...}` の trust 宣言が効く（フォルダ信頼ゲートが出ない） | `e2e:codex` が 1 ラウンドも fatal で止まらない |
| 2 | `-c check_for_update_on_startup=false` が効く（更新ダイアログが出ない） | 同上 |
| 3 | `-c features.apps=false` が効く（`codex_apps` が立たない＝MCP が数秒で揃う） | 起動後 `pgrep -fl codex` で子 MCP を数える |
| 4 | `-c mcp_servers.ebi-control.*` の TOML 方言が変わっていない | `reply_to_master` 着弾率（10 ラウンド中の成功数） |
| 5 | `-c default_tools_approval_mode="approve"` で承認ダイアログが出ない | 同上 |
| 6 | `readyPattern` `/OpenAI\s+Codex\s+\(v/` がバナーに当たる | ready まで進む（ready 待ちタイムアウトが 0 件） |
| 7 | ACK 静かな故障の検知（`CODEX_ACK_FAILURE_PATTERNS`）が誤発火しない | e2e の respawn 回数 |
| 8 | 最終報告の抽出（ANSI 除去・TUI 枠線での終端）が効く | `ebi_report: v1` を書いて終えるタスクを 1 本流し、`[自動転送]` が届く |

上げるときは `profiles.ts` の 1 行と `docs/backends/codex.md` 冒頭の注記を同時に直すこと。

---

## 7. 巻き戻し

| 戻したいもの | 手順 |
|---|---|
| 役割ごと（config） | 稼働 config の `roles.engineer-codex` / `roles.researcher-codex` を消して再起動 |
| 報告の自動転送 | `.env` に `EBI_FINAL_REPORT_RELAY=off`（imagegen ぶんも止まる点に注意）＋再起動 |
| 共通ポリシー | `~/.codex/AGENTS.md` を削除（または `.bak` を戻す）。再起動は不要 |
| 役割 args | 稼働 config の `roles.<id>.args` を消して再起動 |
| envDenyList | コードを戻して `npm run build` ＋再起動（env が要るタスクは claude engineer へ回すのが先） |
