# Codex CLI の画像生成は ChatGPT Plus サブスクだけで動くか（2026-09-05 裏取り）

対象: codex-cli **0.146.0**（ローカル導入版）／調査ブランチ `ebi/ebiteam-codex-imagegen-evidence`
前提資料: `docs/poc/imagegen-poc-2026-09-05.md`（無料垢では `image_gen` が tools に配られないところまで実測済み）
制約: 課金なし・再ログインなし・Chrome 拡張なし。証拠は公式ドキュメント／OSS ソース／GitHub issue／ローカルバイナリのみ。

---

## 0. 結論

> **Plus で動く: 確定（Confirmed）**
>
> 根拠の強さ: **一次証拠 2 本（OpenAI 公式ドキュメント＋当該バージョンの公式ソースコード）が一致**。
> ローカル無料垢が弾かれている理由も、そのソース上の分岐 1 行で完全に説明がつく。

- codex 0.146.0 のツール登録関数 `image_generation_available()` は、**`PlanType::Free` のときだけ明示的に `false` を返す**。
  Plus / Pro / Team / Business / Edu / Enterprise は列挙上いずれもこの分岐に該当しない。
- OpenAI 公式ドキュメントも「**Image generation isn't available on the Free plan.**」と明記し、
  Go / Plus / Pro / Business / Enterprise・Edu では ChatGPT の利用枠（included limits）に含まれるとしている。
- したがって **無料 → Plus に切り替えるだけで `image_gen` はセッションの tools に載る**。
  残る不確実性は「OpenAI 側の一時障害・App 版の不具合」といった運用リスクであって、エンタイトルメントの問題ではない。

**注意点（コストのみ）**: 画像生成は Plus の通常利用枠を **1 回あたり通常ターンの約 3〜5 倍**の速さで食う（公式記載）。無制限ではない。

---

## 1. 一次証拠 A: 公式ソースコード（decisive）

`openai/codex` タグ **`rust-v0.146.0`**（= ローカル導入版と同一）
`codex-rs/core/src/tools/spec_plan.rs` **L363-L403**
<https://github.com/openai/codex/blob/rust-v0.146.0/codex-rs/core/src/tools/spec_plan.rs#L363-L403>

```rust
fn image_generation_available(turn_context: &TurnContext) -> bool {
    if !turn_context.config.features.get().enabled(Feature::ImageGeneration) {
        return false;                                    // (1) feature flag
    }

    if turn_context
        .auth_manager
        .as_deref()
        .and_then(AuthManager::auth_cached)
        .and_then(|auth| auth.account_plan_type())
        == Some(PlanType::Free)
    {
        return false;                                    // (2) ★ Free プランだけを弾く
    }

    let capabilities = turn_context.provider.capabilities();
    if !capabilities.image_generation || !capabilities.namespace_tools {
        return false;                                    // (3) プロバイダ能力
    }

    if !turn_context.model_info.input_modalities.contains(&InputModality::Image) {
        return false;                                    // (4) モデルが画像入力対応か
    }

    let provider = turn_context.provider.info();
    provider.uses_openai_actor_authorization()            // (5) OpenAI 認証経路か
        || (provider.requires_openai_auth
            && turn_context.auth_manager.as_deref()
                .is_some_and(AuthManager::current_auth_uses_codex_backend))
}
```

同ファイル **L1043-L1046** で、この関数が `false` のとき `image_gen.imagegen` ツールを
**ツール一覧から `continue` で丸ごと除外**している（＝サーバに送られない）。PoC で観測した
「`response.tools` に `image_gen` が入らない」現象と完全に一致する。

### 各条件を我々の環境に当てはめる

| # | 条件 | 現状（無料垢） | Plus に変えた場合 |
|---|---|---|---|
| (1) | `Feature::ImageGeneration` | **OK**（`codex features list` → `image_generation stable **true**`。本日再実測） | OK |
| (2) | `PlanType != Free` | **NG ← ここだけで落ちている** | **OK**（下記 PlanType 列挙） |
| (3) | provider capabilities | OK（既定 `openai` プロバイダ） | OK |
| (4) | モデルが画像入力対応 | OK（gpt-5.x 系） | OK |
| (5) | ChatGPT ログイン経路 | OK（`auth.json` は ChatGPT OAuth） | OK |

`PlanType` の定義（`codex-rs/protocol/src/account.rs` L12-L32, 同タグ）:

```rust
pub enum PlanType {
    #[default] Free, Go, Plus, Pro, ProLite, Team,
    SelfServeBusinessUsageBased, Business, Ent26,
    EnterpriseCbpUsageBased, Enterprise, Edu, Unknown,
}
```

→ **`Free` 以外はすべて通過する。`Plus` は素通り。**

### この分岐が入った経緯（意図的なプラン制限であることの裏取り）

- PR **#34850「Disable image generation for Free-plan accounts」**（merged **2026-07-23**、変更ファイルは
  `codex-rs/core/src/tools/spec_plan.rs` の 1 本のみ）
  <https://github.com/openai/codex/pull/34850>
  > "Skip registering the standalone `image_generation` tool when cached authentication identifies the account plan as Free.
  > **Leave the existing feature, provider capability, model modality, and authorization checks intact for other account plans.**"

  → 「**Free だけを外す。他プランは従来どおり**」と PR 本文が明言している。これが最も直接的な証拠。
- 併せて PR **#31596「Use the image generation extension by default」**（2026-07-09）で、
  image generation 拡張は**既定で有効**になっている。

### 判定: `-c` で強制できるか → **できない**

(2) の Free 判定は **設定値を一切参照しない**（`auth_cached().account_plan_type()` のみ）。
`-c` / `--enable image_generation` で操作できるのは (1) の feature flag だけで、そこは既に `true`。
**クライアント側に無料垢のまま抜ける穴は無い。**

`plan_type` の出どころは `auth.json` の **id_token の JWT クレーム** `chatgpt_plan_type`
（`codex-rs/login/src/token_data.rs` L31-L34、同タグ）。ローカル実測値:

```json
{"chatgpt_plan_type": "free", "chatgpt_subscription_active_until": null}
```

→ **サブスク契約後は id_token を更新する必要がある**（トークンリフレッシュを待つより
`codex login` をやり直すのが確実）。契約しただけで既存 `auth.json` は書き変わらない。

---

## 2. 一次証拠 B: OpenAI 公式ドキュメント

| 出典 | 記述 |
|---|---|
| **Pricing（Codex）** <https://learn.chatgpt.com/docs/pricing>（旧 `developers.openai.com/codex/pricing` から 308 リダイレクト） | **「Image generation isn't available on the Free plan.」**／Go・Plus・Pro・Business・Enterprise/Edu では画像生成は含まれ、「Image generation counts toward the same general usage limits as local messages and cloud chats」「included limits を通常ターンの **3–5x** の速さで消費する」 |
| **Image generation（Codex）** <https://learn.chatgpt.com/docs/image-generation>（旧 `developers.openai.com/codex/image-generation`） | **CLI で動く**と明記。「Describe the image in an interactive session or include `$imagegen` to invoke the image generation skill explicitly.」／組み込み経路は **`gpt-image-2`** を使い「counts toward your general Codex usage limits」／`OPENAI_API_KEY` は**大量バッチで API 課金にしたい場合のみ**（"For larger batches, set `OPENAI_API_KEY` ... so API pricing applies"） |
| **Codex app 発表** <https://openai.com/index/introducing-the-codex-app/> | 「anyone with a ChatGPT **Plus**, Pro, Business, Enterprise or Edu subscription can use Codex across the **CLI**, web, IDE-extension and app with their ChatGPT login」 |

→ 「プラン別の可否」「CLI で使えるか」「API キー不要か」の 3 点すべてが公式で肯定されている。
ローカル同梱の `~/.codex/skills/.system/imagegen/SKILL.md` の記述
（"built-in `image_gen` tool … **Does not require `OPENAI_API_KEY`**"）とも整合。

---

## 3. GitHub の Plus ユーザー報告（ノイズの切り分け）

`openai/codex` の issue を `image_gen` で全件洗った（40 件超）。**「Plus なのに CLI で使えない」報告は存在するが、
いずれも今回の構成には当てはまらない**。

| issue | 日付 / 版 | 申告プラン | 内容 | 今回への影響 |
|---|---|---|---|---|
| [#21640](https://github.com/openai/codex/issues/21640) codex cli image_gen tool is not available | 2026-05-08 / **0.129.0** | plus | CLI で使えない。同調コメント複数（open のまま） | **低**。**画像生成拡張が既定 ON になる PR #31596（07-09）より前**のバージョン。当時は「配られていない」のが既定挙動 |
| [#36832](https://github.com/openai/codex/issues/36832) app は出すのに CLI は filter する | 2026-08-04 / **0.146.0** | （**API キー / カスタムプロバイダ**） | 上記 `spec_plan.rs` L363-397 を自力で特定し「CLI が provider/認証チェックで落としている」と報告 | **なし**（むしろ味方）。落ちているのは条件 (3)(5)＝**カスタムプロバイダ＋API キー**のため。ChatGPT OAuth の既定プロバイダなら通る |
| [#19133](https://github.com/openai/codex/issues/19133) Windows/WSL で unavailable | 2026-04-23 / 0.120-0.123 | **Azure OpenAI** | 同上（Azure プロバイダ） | なし |
| [#40248](https://github.com/openai/codex/issues/40248) / [#36887](https://github.com/openai/codex/issues/36887) / [#28102](https://github.com/openai/codex/issues/28102) | 2026-06〜08 | Plus / **Pro** | **Codex App（デスクトップ）**でツールが露出しない。特定ビルドの回帰 | 低（別サーフェス。CLI ではない） |
| [#26572](https://github.com/openai/codex/issues/26572) / [#26981](https://github.com/openai/codex/issues/26981) / [#26731](https://github.com/openai/codex/issues/26731) / [#28848](https://github.com/openai/codex/issues/28848) | 2026-06 | Plus 等 | **image_gen が動いた上での**品質・保存パス・レート制限の不具合 | **有力な傍証**：有料垢では CLI/App で `image_gen` が実際に呼べている |

**2026-08-01 以降に、`ChatGPT Plus + 既定 openai プロバイダ + CLI 0.146+` で image_gen が出ないという報告は見つからなかった**
（該当期間のヒットは #36832=カスタムプロバイダ、#37718=Windows カスタムプロバイダ回帰 の 2 件のみ）。

### 二次情報（実践報告・参考）

- [jdmnk/codex-imagegen-cli](https://github.com/jdmnk/codex-imagegen-cli) README:
  「The built-in Codex image generation path is gated to ChatGPT auth (**Plus, Pro, Business, Edu, Enterprise**).
  **It is not available on the Free plan** and does not work with an `OPENAI_API_KEY` session」
- 日本語の実践記事（Claude Code から `codex exec` 経由で `image_gen` を叩く手順を紹介。
  「ChatGPT Plus 以上なら追加の API キー無しで `gpt-image-2` を呼べる」）:
  [note.com/brave_quince241](https://note.com/brave_quince241/n/nb0be3839a24f) ／
  [note.com/mauekusa](https://note.com/mauekusa/n/nf373aedc8664)

---

## 4. 代替経路（サブスクのみで自動取得できる正規の口）

| 経路 | 可否 | 所見 |
|---|---|---|
| **Codex CLI 組み込み `image_gen`（Plus）** | **◎ 推奨** | 本命。`$CODEX_HOME/generated_images/` に PNG が落ちる＝ローカルファイルとして機械的に回収できる。エビ運用（`codex exec` / PTY）にそのまま乗る |
| Codex App（デスクトップ / web） | △ | Plus に含まれるが **GUI 前提**。ファイル取得の自動化口が無く、issue 群（#40248 等）のとおり不安定。エビからは使いにくい |
| Codex cloud（クラウドタスク） | △ | Plus に含まれるが、生成画像をローカルへ落とす正規 API が無い。CLI で足りる以上わざわざ使う理由が無い |
| ChatGPT web を自動操作して画像を取る | **除外** | ToS 上の自動化・スクレイピングに触れる。採らない |
| `OPENAI_API_KEY` + `scripts/image_gen.py`（`gpt-image-2`） | 別課金 | サブスクとは別の従量課金。今回の縛りの外 |

→ **サブスク枠だけで「エビが自動的に PNG を得る」正規経路は、実質 Codex CLI の組み込み `image_gen` 一択。**
逆に言えば、CLI が通ればそれで足りる。

---

## 5. 契約後の手順（そのまま実行できる形）

1. ボスが ChatGPT **Plus** を契約する（個人垢 `spdba.y.ota@gmail.com`）。
2. **`codex login` をやり直す**。`auth.json` の id_token に `chatgpt_plan_type: "plus"` が入るまで
   `image_generation_available()` は Free 判定のまま落ち続ける。確認コマンド:
   ```bash
   python3 -c "import json,base64,os;t=json.load(open(os.path.expanduser('~/.codex/auth.json')))['tokens']['id_token'].split('.')[1];\
   print(json.loads(base64.urlsafe_b64decode(t+'='*(-len(t)%4)))['https://api.openai.com/auth']['chatgpt_plan_type'])"
   # → plus と出れば OK（現状は free）
   ```
3. tools 配列に載ったことを直接確認（PoC と同じ手口）:
   ```bash
   RUST_LOG=trace codex exec -s read-only "hi" 2>&1 | grep -o '"image_gen[^"]*"' | head
   ```
4. 通ったら `node scripts/poc-imagegen-ebi.mjs codex` を再実行し、PNG 生成 → `tmp/imagegen/` 回収まで確認。
   viewer の画像対応は main に取り込み済みなので、そのまま `open_viewer` で見られる。

**残リスク（低）**: (a) 生成が Plus の利用枠を 3〜5 倍速で食う、(b) OpenAI 側の一時障害・レート制限（#26731 等）、
(c) Codex App の回帰は CLI とは別サーフェス。いずれも「Plus で使えるか」の判定を覆すものではない。

---

## 付録: 本調査で実行した検証コマンド

```bash
# ローカル 0.146.0 の feature flag
codex features list | grep image_generation
#   → image_generation                      stable             true

# バイナリ内の imagegen 実装（PoC の再確認）
strings -n 6 ~/.npm-global/lib/node_modules/@openai/codex/node_modules/@openai/\
codex-darwin-x64/vendor/x86_64-apple-darwin/bin/codex | grep -n "ext/image-generation"
#   → ext/image-generation/src/{extension,tool,backend}.rs / codex-api/src/endpoint/images.rs
#   ※ バイナリ内に plan_type と image_gen を結ぶ文字列は無い（分岐は文字列を伴わないコード）ため、
#     判定根拠は同タグのソース（§1）に取った

# 該当バージョンのソースを直接取得
gh api "repos/openai/codex/contents/codex-rs/core/src/tools/spec_plan.rs?ref=rust-v0.146.0" \
  -q .content | base64 -d | sed -n '363,403p'
gh api "repos/openai/codex/contents/codex-rs/protocol/src/account.rs?ref=rust-v0.146.0" \
  -q .content | base64 -d | sed -n '12,32p'
gh pr view 34850 -R openai/codex
```
