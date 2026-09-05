# master(Fable 5.1) を Claude Pro で回せるか — 実測ベース見積もり

- 調査日: 2026-09-05
- 問い: 「master だけ Claude Pro プラン、engineer 等は GPT(Codex/ChatGPT Pro) に移す」構成で Claude Pro の枠に収まるか
- 一次データ: `~/.claude/projects/*/**.jsonl`（assistant メッセージの `message.usage`、`message.id` で重複排除）／`~/.claude.json` の契約情報／Anthropic 公式ヘルプセンター
- 集計期間: 直近 7 日（2026-08-29 12:00 JST 〜 2026-09-05 11:45 JST、JST 日付で日別化）

---

## 0. 結論（先に）

**Pro では「枠が足りる／足りない」以前に、枠の話にならない。**
公式ヘルプセンターの明記どおり、**Pro プランでは Fable 5 / 5.1 はプラン使用量に含まれず、従量課金クレジット（API 標準単価）で課金される**。
実測した master の 7 日負荷をそのまま Fable 5.1 の API 単価に当てると **約 $1,687 / 7日 = 約 $241/日 = 月換算 約 $7,200**。$20/月の Pro に載せる話ではない。

> "On Pro plans, Fable 5 and Fable 5.1 aren't included in your plan's usage limits. You can use them with usage credits."
> — [Claude Fable models on your plan](https://support.claude.com/en/articles/15424964-claude-fable-models-on-your-plan)

一方、**現行契約は Max 20x**（`~/.claude.json` の `organizationRateLimitTier: "default_claude_max_20x"`、`hasExtraUsageEnabled: true`）。Max では Fable は追加費用なしで**週次上限の最大 50% まで**使える。
したがって現実的な選択肢は「Pro に落とす」ではなく **「Max 20x → Max 5x に落とせるか」** の判断になる（§4）。

---

## 1. 実測: master の消費（直近 7 日）

master の cwd は `~/workspace/GitHub/r2sake/minaebi`。同ディレクトリの全セッションを master 系として集計した。

### 1-1. 日別（トークン、生値）

| 日付(JST) | input | cache write | cache read | output | assistant msgs |
|---|---:|---:|---:|---:|---:|
| 08-29(部分) | 651 | 967,409 | 43,396,222 | 186,078 | 327 |
| 08-30 | 953 | 831,885 | 205,984,177 | 227,079 | 481 |
| 08-31 | 661 | 2,032,597 | 214,669,155 | 211,778 | 335 |
| 09-01 | 743 | 1,103,209 | 122,450,849 | 215,592 | 376 |
| 09-02 | 27,058 | 1,839,358 | 222,974,845 | 491,546 | 739 |
| 09-03 | 44,584 | 4,353,744 | 279,599,161 | 506,656 | 759 |
| 09-04 | 22,689 | 1,253,062 | 202,842,427 | 388,971 | 571 |
| 09-05(部分) | 11,334 | 678,227 | 17,270,722 | 84,383 | 119 |
| **7日計** | **108,673** | **13,059,491** | **1,309,187,558** | **2,312,083** | **3,707** |

- cache write は全て **1h TTL**（`ephemeral_1h_input_tokens`）。5m 書き込みは 0。
- モデル内訳(msgs): fable-5-1 1,948 / fable-5 1,522 / sonnet-5 144 / opus-5 93（後2つは master セッション内のサブエージェント等）。

### 1-2. コンテキストサイズ（cache read /メッセージ）

| 指標 | 値 |
|---|---:|
| 中央値 | **312,598 tok** |
| 平均 | 353,166 tok |
| p90 | 672,567 tok |
| 最大 | 992,557 tok |

master は常時 **30 万〜100 万トークンの文脈**で回っている。これが後述のとおりコストの 78% を作っている。

### 1-3. API 単価換算（Fable 5.1: in $10 / out $50 per MTok、cache read 0.1x、1h write 2.0x）

| 内訳 | トークン | 相当額(7日) | 比率 |
|---|---:|---:|---:|
| cache read | 1,309.2M | **$1,309** | 78% |
| cache write(1h) | 13.1M | $261 | 15% |
| output | 2.31M | $116 | 7% |
| input | 0.11M | $1 | 0% |
| **合計** | | **$1,687** | 100% |

日別: 08-30 $231 / 08-31 $271 / 09-01 $151 / 09-02 $281 / 09-03 $391 / 09-04 $248 → **平均 約 $241/日、月換算 約 $7,200**。

### 1-4. 5 時間ローリング窓（master 単独）

| 指標 | cache read | 相当額 |
|---|---:|---:|
| ピーク窓（09-03 04:47 終端） | **179.9M** | **$198** |
| 中央値窓 | — | $53 |

---

## 2. 参考: engineer エビ（Opus 5、GPT に移せば Claude 側から消える分）

minaebi 以外の全プロジェクト（ebi-team ワークツリー、guild-rpg ワークツリー等）の `claude-opus-5` 行。

| 指標 | 値 |
|---|---:|
| assistant msgs (7日) | 26,218 |
| cache read | 3,757.8M |
| cache write | 53.7M |
| output | 14.61M |
| 相当額(Opus 5: $5/$25) | **$2,579〜$2,780 / 7日**（月換算 $11,000〜$11,900）|
| 5h ローリング窓ピーク | cache read 376.5M / output 1.16M |

> cache write の 5m/1h 内訳は非 minaebi 側では未分解のため、1.25x〜2.0x の幅で示した。

**アカウント全体（7日）の相当額 ≒ $4,270〜$4,470。うち master は約 38〜40%。**
= GPT へ engineer を移すと Claude 側の負荷は現状の **約 4 割** に落ちる。

---

## 3. 公式の枠（2026-09-05 時点で公開されている情報）

| 項目 | 公式の記述 | 出典 |
|---|---|---|
| Fable 5.1 の対象プラン | "Claude Fable 5.1 is available to Pro, Max, Team, and Enterprise users." | [anthropic.com/claude/fable](https://www.anthropic.com/claude/fable) |
| **Pro での Fable** | **プラン使用量に含まれない。従量課金クレジットで利用**（Fable 5 移行時の一度きり無料クレジットは 5.1 には無し） | [Fable models on your plan](https://support.claude.com/en/articles/15424964-claude-fable-models-on-your-plan) |
| **Max / Team Premium / Enterprise Premium での Fable** | **標準で含まれる。ただし週次上限の最大 50% まで**。通常モデルより速く上限を消費する | 同上 |
| Claude Code の必要バージョン | Fable 5 は 2.1.170 以降、Fable 5.1 は **2.1.255 以降**（当環境は 2.1.258 ✓） | 同上 |
| 枠のリセット | 全プランに **5時間ローリング窓**、有料プランはさらに**週次上限**（固定時刻リセット、全モデル対象） | [What is the Pro plan?](https://support.claude.com/en/articles/8325606-what-is-the-pro-plan) |
| Pro 価格 / Max | Pro $20/月、Max 5x $100/月〜、Max 20x | [claude.com/pricing](https://claude.com/pricing) |
| Max の倍率 | Max 5x = **Pro の 5 倍/セッション**、Max 20x = **Pro の 20 倍/セッション** | [What is the Max plan?](https://support.claude.com/en/articles/11049741-what-is-the-max-plan) |
| 具体的な数値目安 | **公表なし**。"there's no fixed message count"。実測は Settings > Usage の進捗バーで見る、が公式回答 | [How do usage and length limits work?](https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work) / [Models, usage, and limits in Claude Code](https://support.claude.com/en/articles/14552983-models-usage-and-limits-in-claude-code) |
| 従量課金クレジット | Claude Code も対象。**standard API pricing rates** で課金。1日上限 $2,000 | [Manage usage credits](https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans) |
| API 単価 | Opus 5 $5/$25、Sonnet 5 $2/$10、**Fable 5.1 $10/$50** per MTok | [claude.com/pricing](https://claude.com/pricing) |

> **重要**: Anthropic は「Pro の 5時間枠 = 何トークン」を一切公表していない。以下の突き合わせは **相対倍率（Pro=1, Max5x=5, Max20x=20）と API 単価換算**による**推定**であり、絶対量の検証はできていない。

---

## 4. 突き合わせ — 判定

### 4-1. Pro + master(Fable 5.1) → **不可（枠の問題ではなく全額従量課金）**

Pro では Fable は枠に入らない。実測負荷そのままで **月 約 $7,200 の従量課金**。$20 の Pro に載る構成ではない。判定は「日中に枯渇」ですらなく **「初手から課金」**。

### 4-2. Pro + master をプラン内モデル(Opus 5 / Sonnet 5)に変更した場合 → **推定で不足**

現在のアカウント消費に占める master の比率は約 **39%**（§2）。現行 Max 20x の週次上限の消費率を `U`（未知）とすると、master 単独が Pro で必要とする枠は

```
必要Pro枠 = 0.39 × U × 20 = 7.8U  (Pro枠 = 1.0)
```

つまり **U ≤ 約 13% でないと Pro には収まらない**。engineer エビ群と合わせて Max 20x を回している現状で週次消費が 13% 未満とは考えにくく、**不足と推定**する。
（Fable → Opus 5 に落とせば同一負荷の課金/枠消費は約 1/2、Sonnet 5 なら約 1/5 になる。§5-3）

### 4-3. Max 5x + master(Fable 5.1) → **U ≤ 約 32% なら収まる（有力候補）**

Max 20x 換算の容量単位で見る（Max20x = 1.0、Max5x = 0.25、Pro = 0.05）。
Max では Fable は **週次上限の 50% まで**しか無償枠に載らない。master は事実上 Fable 100% なので、実効的に使えるのは各プランの **半分**。

| プラン | 容量(Max20x=1) | Fable 上限(50%) | master が収まる条件 |
|---|---:|---:|---|
| Pro | 0.05 | **枠対象外(従量課金)** | — |
| Max 5x | 0.25 | 0.125 | `0.39U ≤ 0.125` → **U ≤ 32%** |
| Max 20x（現行） | 1.00 | 0.50 | `0.39U ≤ 0.50` → U ≤ 128%（常に成立） |

engineer を GPT に移して master だけ残すなら、**Max 20x → Max 5x（$200→$100/月）へのダウングレードが現実的な着地点**。ただし週次消費率 U の実測が必要（§6）。

### 4-4. 5時間窓の観点

master 単独の 5h ピーク窓は cache read 179.9M（相当額 $198）、中央値窓は $53。**ピークは中央値の約 4 倍**で、深夜帯（09-03 04:47 終端）に立っている。
Max 5x にした場合、この 4 倍スパイクが 5h 枠を一時的に食い切る可能性がある＝「週間で枯渇」より先に **「特定の 5 時間窓で一時停止」** が起きやすい。§5 の平準化策が効く。

---

## 5. 削減余地（効果見積もり付き）

master のコストは **cache read が 78%**。cache read 量 ≒ `1ターンあたりの文脈サイズ × ターン数`。効くのはこの 2 つだけ。

| # | 施策 | 効くところ | 効果見積もり |
|---|---|---|---|
| 1 | **文脈サイズを半減**（現状 中央値 313k / p90 673k / 最大 993k → 目標 150k 前後） | cache read | cache read $1,309 → 約 $655。**総額 -39%**（$1,687 → 約 $1,033） |
| 2 | **`read_scrollback` の抑制**：engineer の生ログを master 文脈に取り込まず、`reply_to_master` の要約だけ受ける（本リポジトリの設計思想どおり） | 文脈サイズの増加要因を断つ | #1 を実現する主手段。1 回の scrollback 取り込みが以後**全ターンの** cache read に上乗せされるため、効果は累積的 |
| 3 | **`ask_supervisor` 経由の要約**：調査結果を supervisor（Haiku/Gemini 等の安価バックエンド）に要約させてから master に渡す | 文脈サイズ | #2 と同系統。supervisor 側コストは Fable の 1/10 以下 |
| 4 | **セッション分割 / 定期 `/clear`**：master の 1 メッセージあたり平均 353k cache read は長寿命セッション由来。タスク境界で切る | cache read（ターンあたり） | 文脈が 993k まで伸びた区間を 300k で頭打ちにできれば、p90 帯のターンで **-55%** |
| 5 | **モデル差し替え**（同一負荷での相当額） | 単価 | Fable 5.1 **$1,687** → Opus 5 **$844**（-50%）→ Sonnet 5 **$337**（-80%）／7日 |
| 6 | **1h キャッシュ → 5m キャッシュ**：現状 cache write は 100% 1h TTL（2.0x）。master が 5 分以上アイドルしない稼働なら 5m(1.25x) で足りる | cache write $261 | 最大 -$98/7日（総額 -6%）。ただし master は常駐待機型でアイドルが長く、5m だと write 再発生で逆効果になりうる。**要実測** |
| 7 | **effort / thinking を下げる** | output $116（7%） | 最大でも総額 -3〜5%。**費用対効果は低い** |

**推奨の組み合わせ**: #2 + #3 + #4（文脈を 150k 前後に抑える）で **総額 -40%**、そこに #5（Fable → Opus 5）を重ねると **-70%（$1,687 → 約 $500/7日）**。この水準なら Max 5x の Fable 50% 制約も余裕を持って満たせる。

---

## 6. 最大の不確実点 / 次アクション

1. **`U`（Max 20x の実際の週次消費率）が未計測**。判定 4-2 / 4-3 はこの 1 変数に完全に依存する。
   - ebi-team は `statusLine` JSON の `rate_limits.five_hour.used_percentage` / `seven_day.used_percentage` を `/control/usage` に POST し `UsageStore` が保持している（`src/server/usageStore.ts`）。**ただし in-memory のみで永続化されていない**ため、過去の履歴は残っていなかった（jsonl・ログ・`stats-cache.json` を全走査したが実測値の記録はゼロ）。
   - → **次アクション A**: `UsageStore` の `rateLimits` を JSONL に追記保存する（1行/更新）。数日でピーク U が取れ、Max 5x 判定が確定する。
   - → **次アクション B**: 即答が要るなら Claude の Settings > Usage の進捗バーを目視（公式が案内している唯一の確認手段）。
2. **Anthropic は Pro/Max の絶対トークン量を非公表**。§4 の倍率換算（Pro=1 / 5x=5 / 20x=20）は公式の "5x/20x more usage per session" 記述に基づく推定であり、週次上限が同じ倍率で効くかは明記されていない。
3. **Fable の「上限を速く消費する」係数が非公表**。本稿は API 単価比（Fable $10/$50 = Opus の 2倍）を代理指標に使ったが、実際の枠消費係数が単価比と一致する保証はない。
4. **engineer 側の cache write 5m/1h 内訳が未分解**（§2 の $2,579〜$2,780 の幅の理由）。master 判定には影響しない。
5. 集計は assistant メッセージの `usage` を `message.id` で重複排除したもの。サブエージェント（sidechain）の消費も含む。8/29 と 9/5 は部分日。

---

## 付録: 再現手順

```
# 対象: ~/.claude/projects/*/*.jsonl の type=="assistant" 行
# 重複排除: (ファイル, message.id)
# master: proj == "-Users-yoimaro-workspace-GitHub-r2sake-minaebi"
# 単価: Fable5.1 in $10 / out $50、cache read = in×0.1、1h write = in×2.0、5m write = in×1.25
```

契約確認: `~/.claude.json` → `oauthAccount.organizationRateLimitTier == "default_claude_max_20x"`, `hasExtraUsageEnabled == true`
