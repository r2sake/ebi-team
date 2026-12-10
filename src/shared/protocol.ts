// ebi-team の WebSocket プロトコル定義（クライアント↔サーバ共通）。
// クライアント/サーバの双方が import するため、ランタイム依存を持たない型のみを置く。

/**
 * inject の送信先に指定すると「全エビへ一斉注入（ブロードキャスト）」になる sentinel。
 * agent id は `ebi-N` 採番なので衝突しない。型のみの方針の例外だが、
 * client/server 双方で同じ値を使う必要があるためここに置く。
 *
 * 注: UI の @mention 注入欄は廃止したが、制御API `/control/inject`（master が MCP の
 * inject_message で `to:"all"` 一斉注入に使う）と registry.resolveAndInject は引き続き
 * この sentinel を使うため、定義はサーバ側で残す。
 */
export const BROADCAST_TARGET = "all";

/** agent（エビ）の稼働状態。 */
export type AgentStatus = "idle" | "busy";

/**
 * エビの種別。
 * - master: エビチーム最高責任者（削除不可・常駐・Opus）。Discord/Slack 等の MCP は排除。
 * - supervisor: 監督・要約担当（削除不可・常駐・Haiku）。
 * - dynamic: 従来どおり追加/削除できる動的エビ（engineer 等）。既定値。
 */
export type AgentKind = "master" | "supervisor" | "dynamic";

/**
 * agent の接続モード。
 * - connected: 親プロセス/他 agent と疎通する想定（MVP は常にこれ）
 * - isolated: 隔離（次弾で worktree と組み合わせて使う想定）
 */
export type AgentMode = "connected" | "isolated";

/**
 * viewer（md/txt/画像プレビュー）の表示フォーマット。
 * - md: 軽量 markdown レンダラで整形表示（見出し/箇条書き/コード/表 等）。
 * - txt: 生テキストを等幅で表示（.txt はレンダリングしない）。
 * - image: 画像（.png/.jpg/.jpeg/.webp/.gif）。バイト列は content に載せず、
 *   `GET /control/viewer-file?id=<viewer id>` から取得して <img> で表示する。
 */
export type ViewerFormat = "md" | "txt" | "image";

/**
 * viewer（読み取り専用の md/txt プレビュー）1 件分のスキーマ。
 * プロセスを持たない UI エンティティで、AgentRecord とは別のコレクション
 * （src/server/viewerRegistry.ts）でサーバが保持する。master が open_viewer で開く。
 * content は open 時点のスナップショット（読み取り専用・以後追従しない）。
 */
export interface ViewerRecord {
  /** viewer id（`viewer-N` 採番。agent id とは名前空間が別）。 */
  id: string;
  /** 開いた元ファイルの絶対パス（表示・ツールチップ用）。 */
  path: string;
  /** 表示タイトル（未指定時はファイル名）。 */
  title: string;
  /** レンダリング形式（拡張子から判定）。 */
  format: ViewerFormat;
  /**
   * ファイル内容（open 時点のスナップショット・UTF-8）。
   * `format === "image"` のときは常に空文字（バイナリは WS ペイロードに載せず、
   * `GET /control/viewer-file?id=` で別途配信する）。
   */
  content: string;
  /**
   * 開いた時刻（epoch ms）。viewers.json への永続化・再起動後の並び順復元に使う。
   * 永続化を使わない構成の互換のため optional。
   */
  openedAt?: number;
}

/**
 * ファイルピッカー（ユーザーが自分で md を開くための簡易ブラウザ）1 エントリ分。
 * 許可ルート配下のディレクトリ 1 件をサーバが列挙して返す。
 */
export interface DirEntry {
  /** 表示名（ファイル/ディレクトリ名。ルート階層ではルートの絶対パスそのもの）。 */
  name: string;
  /** このエントリの絶対パス（ディレクトリなら降りる先、ファイルなら開く対象）。 */
  path: string;
  /** 種別。 */
  type: "dir" | "file";
  /** ファイルのとき、viewer で開ける拡張子（.md/.markdown/.txt/画像）か。ディレクトリでは undefined。 */
  eligible?: boolean;
}

/**
 * ファイルピッカーのディレクトリ一覧レスポンス。
 * すべて許可ルート配下に制限され、ルート外の存在有無は漏らさない（サーバ側で検証済み）。
 */
export interface DirListing {
  /** true のとき「許可ルートそのものの一覧」（最上位）を表す。 */
  atRoot: boolean;
  /** いま列挙しているディレクトリの絶対パス。atRoot のときは空文字。 */
  cwd: string;
  /** 「上へ」の遷移先。null=上へ不可、""=ルート一覧へ、それ以外=親ディレクトリの絶対パス。 */
  up: string | null;
  /** 子エントリ（ディレクトリ→ファイルの順・名前昇順）。 */
  entries: DirEntry[];
  /** 許可ルート一覧（パンくず等の文脈表示用）。 */
  roots: string[];
}

/** registry に保持する agent 1件分のスキーマ。 */
export interface AgentRecord {
  id: string;
  cwd: string;
  /** git ブランチ名。MVP では null 固定でよい。 */
  branch: string | null;
  status: AgentStatus;
  mode: AgentMode;
  /** spawn したプロセスの pid。spawn 前は null。 */
  pid: number | null;
  /** エビ種別（master/supervisor/dynamic）。既定 dynamic。 */
  kind: AgentKind;
  /**
   * 固定エビ（削除不可）か。master/supervisor は true。
   * true の agent は kill をサーバ側で拒否し、自動再起動の対象になる。
   */
  pinned: boolean;
  /** 起動に使ったモデル（表示用。alias または full ID。未指定 spawn なら null）。 */
  model: string | null;
  /**
   * 動的エビの役割（roles.ts の EBI_ROLES の id。既定同梱は engineer）。
   * 素の dynamic spawn（役割なし）や固定エビ（master/supervisor）では null。
   * UI のバッジ表示に使う（kind は増やさず role で種別を表す）。
   */
  role?: string | null;
  /**
   * このエビを動かしているバックエンド（エージェント CLI）の id
   * （"claude" | "codex" | "gemini"）。3 つとも実装済み。
   * UI はこの値でバッジ（🟣 claude / 🟢 codex / 🔵 gemini）と usage 欠測表示
   *（reportsUsage=false の backend は cost/context を「—（未対応）」と明示）を出す。
   * 表示メタの SoT は src/shared/backendBadge.ts。
   */
  backend?: string;
}

// ===== クライアント → サーバ =====

/** agent を新規 spawn する。 */
export interface SpawnMessage {
  type: "spawn";
  /** 作業ディレクトリ。未指定ならサーバ既定。worktree 有効時は無視され、生成された worktree パスが使われる。 */
  cwd?: string;
  /** id を明示したい場合（省略時はサーバ採番）。 */
  id?: string;
  /** true なら git worktree を切って隔離 cwd で起動する。 */
  useWorktree?: boolean;
  /** worktree の元になる git repo パス。未指定なら cwd（無ければサーバ既定）を repo とみなす。 */
  repoPath?: string;
  /** 生成する（または再利用する）ブランチ名。未指定なら `ebi/<agent-id>` を採番。 */
  branch?: string;
  /**
   * バックエンド（エージェント CLI）id。未指定ならサーバ既定（claude）。
   * 値域は BackendId（"claude" | "codex" | "gemini"）だが、shared は server の型に依存させない
   * ため string で持つ。未実装 id はサーバが明示エラーで弾く。
   * UI ヘッダの backend セレクト（既定は空＝サーバ既定に任せる）から送られる。
   */
  backend?: string;
}

/** agent を kill して registry から除去する。 */
export interface KillMessage {
  type: "kill";
  id: string;
}

/** ペインからの生キー入力を対象 agent の stdin へ書き込む。 */
export interface InputMessage {
  type: "input";
  id: string;
  data: string;
}

/** ペインのリサイズを対象 PTY へ反映する。 */
export interface ResizeMessage {
  type: "resize";
  id: string;
  cols: number;
  rows: number;
}

/** 現在の registry 一覧を要求する。 */
export interface ListMessage {
  type: "list";
}

/**
 * agent の接続モード（connected/isolated）を切り替える。
 * isolated にすると @all ブロードキャストや他 agent 由来の単体注入を受けなくなる。
 */
export interface SetModeMessage {
  type: "setMode";
  id: string;
  mode: AgentMode;
}

/**
 * 指定 agent の output 購読を開始する。
 * この WS 接続には、購読中の agent の `output` のみが配信される。
 * `ids` 指定で複数まとめて購読できる（`id` 単体指定も可）。
 */
export interface SubscribeMessage {
  type: "subscribe";
  id?: string;
  ids?: string[];
}

/** 指定 agent の output 購読を解除する。 */
export interface UnsubscribeMessage {
  type: "unsubscribe";
  id?: string;
  ids?: string[];
}

/**
 * 対象 agent の直近スクロールバックを Haiku でオンデマンド要約する。
 * 監督機能（既定 OFF）が有効なときだけクライアントから送られる。
 * サーバは要約結果を `summary` で返す（失敗時は `notice`）。
 */
export interface SummarizeMessage {
  type: "summarize";
  id: string;
}

/**
 * viewer を閉じる（クライアント → サーバ）。
 * viewer はプロセスを持たないため kill 意味論は使わず、専用の close 経路にする。
 * サーバは viewerRegistry.close(id) 後に `viewers` を再 broadcast する。
 */
export interface CloseViewerMessage {
  type: "closeViewer";
  id: string;
}

/**
 * ユーザーが自分でファイルを開くためのファイルピッカーのディレクトリ列挙要求
 * （クライアント → サーバ）。path 省略時は許可ルート一覧を返す。
 * サーバは許可ルート配下に限定して検証し、結果を `dirListing` で返す
 * （AI を介さず UI 操作だけで開けるようにするための経路）。
 */
export interface ListDirMessage {
  type: "listDir";
  /** 列挙するディレクトリの絶対パス。省略・空なら許可ルート一覧。 */
  path?: string;
}

/**
 * ユーザー操作による viewer オープン要求（クライアント → サーバ）。
 * master の open_viewer（MCP → POST /control/open-viewer）と同一の
 * ViewerRegistry.open 検証（許可ルート/拡張子/サイズ/シンボリックリンク脱出）を通す。
 * 成功時はサーバが `viewers` を broadcast する。失敗時は `notice`（id="viewer-open"）。
 */
export interface OpenViewerMessage {
  type: "openViewer";
  /** 開くファイルの絶対パス。 */
  path: string;
  /** 表示タイトル（省略時はファイル名）。 */
  title?: string;
}

/**
 * チャットの発言・TODO の詳細に書かれたローカルのパスを、母艦の Finder で開く（クライアント → サーバ）。
 * フォルダはそのフォルダを、ファイルは入っているフォルダでそのファイルを選んだ状態で開く。
 * 許可ルート（EBI_VIEWER_ROOTS）配下だけ。母艦ローカルのブラウザの接続からだけ受ける。
 * 結果は `revealPathResult` で返す。
 */
export interface RevealPathMessage {
  type: "revealPath";
  /** 画面側で振る番号（結果の突き合わせ用）。 */
  reqId: number;
  /** 開くパス（絶対パス）。 */
  path: string;
}

/**
 * ファイル編集画面で 1 ファイルを開く（クライアント → サーバ）。
 * サーバは許可ルート（EBI_EDIT_ROOTS）配下に限定して検証し、**要求した接続にだけ**
 * `fileEditLoaded` で本文を返す（broadcast しない・チャットのログにも載せない）。
 */
export interface FileEditOpenMessage {
  type: "fileEditOpen";
  /** 開くファイルの絶対パス（`~` 可）。無ければ新規作成として開く。 */
  path: string;
  /** master の request_file_edit の依頼から開いたときの依頼 id。 */
  requestId?: string;
}

/**
 * ファイル編集画面での保存（クライアント → サーバ）。
 * content は**要求した接続とサーバの間だけ**を流れる（ログ・会話履歴・master には渡さない）。
 */
export interface FileEditSaveMessage {
  type: "fileEditSave";
  path: string;
  content: string;
  /**
   * 開いたときの本文の sha256（`FileEditView.baseHash`）。新規作成は null。
   * サーバの現物と食い違えば保存しない（開いた後に他所で書き換わった＝上書き事故の防止）。
   */
  baseHash: string | null;
  /** 親フォルダが無いとき作ってよいか（ボスが確認した印）。 */
  createDirs: boolean;
  /** 上書き前に控え（`<file>.bak-YYYYMMDD-HHMMSS`）を残すか。 */
  backup: boolean;
  requestId?: string;
}

/** master の request_file_edit の依頼を断る（クライアント → サーバ）。 */
export interface FileEditCancelMessage {
  type: "fileEditCancel";
  requestId: string;
}

export type ClientMessage =
  | SpawnMessage
  | KillMessage
  | InputMessage
  | ResizeMessage
  | ListMessage
  | SetModeMessage
  | SubscribeMessage
  | UnsubscribeMessage
  | SummarizeMessage
  | CloseViewerMessage
  | ListDirMessage
  | OpenViewerMessage
  | RevealPathMessage
  | ChatSendMessage
  | ChatAnswerMessage
  | ChatStopMessage
  | ChatNewMessage
  | ChatHistoryMessage
  | FileEditOpenMessage
  | FileEditSaveMessage
  | FileEditCancelMessage
  | TodoAnswerMessage;

// ===== サーバ → クライアント =====

/** registry の全件スナップショット。状態変化のたびに配信。 */
export interface RegistryMessage {
  type: "registry";
  agents: AgentRecord[];
}

/** 指定 agent の PTY 出力チャンク。 */
export interface OutputMessage {
  type: "output";
  id: string;
  data: string;
}

/**
 * 再アタッチ用スクロールバック。subscribe 初回時に、その接続へ
 * リングバッファの内容を一括送信するために使う。
 * 順序保証: この scrollback を全部送ってから以降の live `output` を流す。
 * クライアントは受信したら xterm に write して画面を復元する。
 */
export interface ScrollbackMessage {
  type: "scrollback";
  id: string;
  data: string;
}

/** agent が spawn された通知（registry も別途飛ぶ）。 */
export interface SpawnedMessage {
  type: "spawned";
  agent: AgentRecord;
}

/** agent が終了/除去された通知。 */
export interface ExitedMessage {
  type: "exited";
  id: string;
  /** プロセス終了コード（kill 等で不明なら null）。 */
  exitCode: number | null;
}

/** 単一 agent の status 変化通知。 */
export interface StatusMessage {
  type: "status";
  id: string;
  status: AgentStatus;
}

/** 注入がキューに積まれた/flush された等の情報通知。 */
export interface NoticeMessage {
  type: "notice";
  id: string;
  text: string;
  /**
   * 過去 notice の再送か（新規 WS 接続時の replay）。
   * 接続前に流れた固定エビの crashloop 停止通知等を後から見せるため、サーバが直近 N 件を
   * リングバッファに保持して接続直後に送る（src/server/noticeBuffer.ts）。
   * クライアントは replay 時に副作用（要約ローディング解除・モーダル表示）を起こさない。
   */
  replay?: boolean;
  /** 発生時刻（epoch ms）。replay のときに当時の時刻で表示するために付く。 */
  ts?: number;
}

/** エラー通知。 */
export interface ErrorMessage {
  type: "error";
  text: string;
}

/**
 * `summarize` に対する Haiku 要約結果（監督機能・既定 OFF）。
 * text は日本語の短い要約（3〜5行想定）。
 */
export interface SummaryMessage {
  type: "summary";
  id: string;
  text: string;
}

/**
 * サーバ起動時の能力（capabilities）通知。接続直後に 1 度だけ送る。
 * クライアントは supervisor が true のときだけ「要約」UI を出す。
 */
export interface CapabilitiesMessage {
  type: "capabilities";
  /** 監督・要約機能が有効か（＝サブスクの claude CLI が使えるか）。 */
  supervisor: boolean;
  /**
   * サーバ起動時に決まったセキュリティモード（"standard" | "secure"）。
   * 起動後は変わらない（切り替えは再起動）。古いサーバは送らない＝未指定は standard 扱い。
   */
  securityMode?: "standard" | "secure";
  /**
   * この接続からパスを Finder で開けるか（母艦ローカルのブラウザの接続だけ true）。
   * スマホ・LAN の端末では false＝画面はパスをリンクにしない。古いサーバは送らない＝ false 扱い。
   */
  revealPath?: boolean;
}

/** `revealPath` への応答。失敗時は error に短い理由。 */
export interface RevealPathResultMessage {
  type: "revealPathResult";
  reqId: number;
  ok: boolean;
  error?: string;
}

/** ダッシュボード: エビ 1 体分の使用状況（cost/context/model）。 */
export interface UsageAgent {
  /** エビ id（EBI_ID）。 */
  id: string;
  /** モデル表示名（statusLine の model.display_name、無ければ id）。 */
  model: string | null;
  /** 推定コスト（USD）。Max は実質サブスク内・実請求とは別の「推定」値。 */
  costUsd: number | null;
  /** context window 使用率（%）。 */
  contextUsedPct: number | null;
  /** context window 全体サイズ（トークン）。 */
  contextSize: number | null;
  /** トークン内訳（直近の current_usage）。 */
  tokens: {
    input: number | null;
    output: number | null;
    cacheRead: number | null;
    cacheCreation: number | null;
  };
  /** このエビの usage を最後に受信した時刻（epoch ms）。 */
  updatedAt: number;
}

/** ダッシュボード: アカウント単位のレート制限（全エビ共通）。 */
export interface UsageRateLimits {
  /** 5 時間枠。未受信なら null。 */
  fiveHour: { usedPct: number; resetsAt: number } | null;
  /** 7 日枠。未受信なら null。 */
  sevenDay: { usedPct: number; resetsAt: number } | null;
}

/**
 * 使用状況スナップショット。接続直後に現在値を 1 度送り、`/control/usage` 受信のたびに
 * broadcast する。cost はあくまで「推定」（Max サブスクの実請求とは別）。
 */
export interface UsageMessage {
  type: "usage";
  agents: UsageAgent[];
  rateLimits: UsageRateLimits;
  /** 全エビの推定コスト合計（USD）。 */
  totalCostUsd: number;
}

/**
 * viewer コレクションの全件スナップショット（サーバ → クライアント）。
 * 接続直後に 1 度、および open/close のたびに broadcast する。
 * クライアントは registry サイドバーに viewer 行を合成表示し、選択でパネル表示する。
 */
export interface ViewersMessage {
  type: "viewers";
  viewers: ViewerRecord[];
}

/**
 * ファイルピッカーのディレクトリ列挙結果（サーバ → クライアント）。
 * `listDir` 要求への応答。成功時は listing、検証失敗（許可ルート外/不存在/非ディレクトリ）
 * は error に理由を入れる（ルート外の存在有無は漏らさない汎用メッセージ）。
 */
export interface DirListingMessage {
  type: "dirListing";
  listing?: DirListing;
  error?: string;
}

export type ServerMessage =
  | RevealPathResultMessage
  | RegistryMessage
  | OutputMessage
  | ScrollbackMessage
  | SpawnedMessage
  | ExitedMessage
  | StatusMessage
  | NoticeMessage
  | ErrorMessage
  | SummaryMessage
  | CapabilitiesMessage
  | UsageMessage
  | ViewersMessage
  | DirListingMessage
  | ChatEventMessage
  | ChatSnapshotMessage
  | ChatStateMessage
  | FileEditLoadedMessage
  | FileEditSavedMessage
  | TodosMessage
  | TodoAnswerResultMessage;

// ===== ボスの TODO（ボスがやらなければならないこと）=====
//
// 追加・解決は master の MCP（todo_add / todo_resolve）から、回答はボスの UI（todoAnswer）から。
// 番号 no は通し番号で使い回さない（消えた番号が別の TODO と混ざらない）。設計: docs/plans/boss-todo-plan.md

/** TODO の種類（質問 / 権限の許可 / 作業＝ボスの手作業）。 */
export type TodoKind = "question" | "permission" | "action";

/** 質問の選択肢 1 つ。 */
export interface TodoOption {
  label: string;
  description?: string;
}

/** TODO 1 件。 */
export interface TodoItem {
  /** 通し番号（「N番」）。消しても使い回さない。 */
  no: number;
  /** 件名（1 行）。 */
  title: string;
  /** 詳細（Markdown）。 */
  detail: string;
  kind: TodoKind;
  /** どのエビか（無ければ null）。 */
  ebi: string | null;
  /** どの案件か（自由文字列・無ければ null）。 */
  project: string | null;
  /** 選択肢（質問以外は空でよい）。 */
  options: TodoOption[];
  /** 推奨する選択肢の label（options にあるものだけ）。 */
  recommended: string | null;
  /** 作った時刻（epoch ms）。 */
  createdAt: number;
  /**
   * master のチャットの発言（seq）とのつながり。TODO パネルの「💬 チャットで見る」で飛ぶ先。
   * todo_add の chat_seq（chat_image が返す seq）、無ければ追加した時点の最新 seq。
   * chat master が居ない構成・つながりを持たない古い TODO では null。
   */
  chatSeq: number | null;
}

/** 未解決の TODO の全件（サーバ → クライアント）。接続直後と変化のたびに送る。 */
export interface TodosMessage {
  type: "todos";
  items: TodoItem[];
}

/**
 * ボスが UI から TODO に答える（クライアント → サーバ）。
 * サーバは答えを master へ `[TODO #N への回答] …` として流し、受け付けられたら台帳から消す。
 * - choice: 選んだ選択肢の label
 * - text:   自由入力（補足）
 * - done:   true なら「✓ 対応した」（選択肢の無い作業・許可向け）
 */
export interface TodoAnswerMessage {
  type: "todoAnswer";
  no: number;
  choice?: string;
  text?: string;
  done?: boolean;
}

// ===== ファイル編集（ボスが UI からファイルを書き換える）=====
//
// 本文（秘密の値を含みうる）は **fileEditOpen / fileEditSave を送った接続とサーバの間だけ**を流れる。
// broadcast・チャットのトランスクリプト・JSONL・master への通知のどれにも載せない。

/** 編集画面に渡す 1 ファイル分。 */
export interface FileEditView {
  /** 書き込み先の絶対パス（シンボリックリンクは解決済み）。 */
  path: string;
  /** 既にあるファイルか（false なら新規作成）。 */
  exists: boolean;
  /** 現在の本文（新規は null）。 */
  content: string | null;
  /** 現在の本文の sha256（新規は null）。保存時にそのまま返す。 */
  baseHash: string | null;
  /** 秘密を含みそうなファイルか（.env / *.key 等。UI は既定で伏せ字にする）。 */
  secret: boolean;
  /** 作る必要がある親フォルダ（浅い順の絶対パス）。空なら親はある。 */
  missingDirs: string[];
  /** 現在のサイズ（バイト・新規は 0）。 */
  size: number;
}

/** 保存の結果（本文は含めない）。 */
export interface FileEditSaveSummary {
  path: string;
  action: "create" | "update";
  bytes: number;
  /** 残した控えの絶対パス（残さなかった・新規作成は null）。 */
  backupPath: string | null;
  /** 新しく作った親フォルダ。 */
  createdDirs: string[];
}

/** `fileEditOpen` への応答（要求した接続にだけ送る）。 */
export interface FileEditLoadedMessage {
  type: "fileEditLoaded";
  /** 要求したパス（応答の突き合わせ用）。 */
  path: string;
  requestId?: string;
  file?: FileEditView;
  error?: string;
}

/** `fileEditSave` への応答（要求した接続にだけ送る）。 */
export interface FileEditSavedMessage {
  type: "fileEditSaved";
  path: string;
  requestId?: string;
  saved?: FileEditSaveSummary;
  error?: string;
  /** 開いた後に他所で書き換わっていたため保存しなかった（開き直しを促す）。 */
  conflict?: boolean;
}

// ===== master チャット UI（ui:"chat"）のプロトコル =====
//
// 設計書: docs/design/master-chat-ui-2026-09-05.md §5.4（r3）
//
// サーバ内部の MasterEvent（src/server/master/brain.ts）と 1:1 で対応する**ワイヤ表現**。
// shared はランタイム依存も server 型依存も持たない規約なので、union をここに写像として
// 定義し、サーバ側 `toChatEvent()` が exhaustive switch（漏れをコンパイルエラーにする）で
// 変換する。ワイヤ側にしか無い kind が 2 つある:
//  - `user`:    ボスがチャット欄から送った発話（再接続時の復元に必要）
//  - `inbound`: エビからの reply_to_master / idle 通知（`deliveryTag` を剥がして構造化）

/**
 * チャットに添付したファイル 1 件（PR-M4）。
 *
 * 実体は **サーバが保存した絶対パス**で、クライアントは `POST /control/chat-attach` の
 * 応答として受け取ったものをそのまま送り返す（クライアントから任意パスは指定できない＝
 * サーバ側は保存ディレクトリ配下の basename だけを受け付ける）。
 */
/**
 * 返信（引用）の参照先（PR-M11）。
 *
 * seq は `MasterChatEnvelope.seq`＝**会話ログの採番**で、JSONL に載り再起動を跨いで安定する。
 * excerpt は表示用の抜粋で、クライアントが作ってサーバが clamp する（中身は信用しない）。
 * master の CLI へは `> [reply to master#<seq>] <excerpt>` の 1 行として届く。
 */
export interface ChatReplyRef {
  /** 引用元イベントの seq。 */
  seq: number;
  /** 表示用の抜粋（1 行・サーバ側で MAX_REPLY_EXCERPT 文字に clamp）。 */
  excerpt: string;
}

/** 引用抜粋の上限（サーバが clamp する。クライアントはこれより短く作る）。 */
export const MAX_REPLY_EXCERPT = 200;

export interface ChatAttachment {
  /** 保存先の basename（`chat-<ts>-<rand>.png` 形式）。サーバの検証キー。 */
  name: string;
  /** 保存先の絶対パス（表示・master への提示用）。 */
  path: string;
  /** MIME（`image/png` 等。image/* だけが image ブロックとして投入される）。 */
  mediaType: string;
  /** サムネイル取得用の URL（`/control/chat-attachment?name=...`）。 */
  url: string;
  /** バイト数（UI 表示用）。 */
  bytes: number;
}

/**
 * master がチャットへ共有した画像 1 枚（PR-M10）。
 *
 * 実体は **添付保管庫（`.ebi-team/chat-attachments/`）へコピーされたもの**で、
 * 参照キーは name（basename）だけ。元の絶対パス（sourcePath）は表示用メタで、
 * **配信経路では一切参照しない**（新しいパストラバーサル面を増やさない）。
 */
export interface ChatImage {
  /** 保管庫の basename（`chat-<ts>-<rand>.png` 形式）。配信の唯一のキー。 */
  name: string;
  /** サムネイル/拡大表示の URL（`/control/chat-attachment?name=...`）。 */
  url: string;
  /** MIME（`image/png` 等）。 */
  mediaType: string;
  /** バイト数（UI 表示用）。 */
  bytes: number;
  /** 共有元の絶対パス（表示・master が Read するとき用。配信には使わない）。 */
  sourcePath: string;
  /** 見出し（未指定は null → UI は basename を出す）。 */
  title: string | null;
  /** 説明文（未指定は null）。 */
  caption: string | null;
}

/** チャット UI に出す usage（MasterUsage のワイヤ表現）。 */
export interface MasterChatUsage {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheCreation: number | null;
  /** 文脈占有トークン（input + cacheRead + cacheCreation）。 */
  contextTokens: number | null;
  /** 文脈窓（分母）。 */
  contextSize: number | null;
  /** 文脈使用率(%)。算出できない backend は null（UI は「—（未対応）」）。 */
  contextUsedPct: number | null;
}

/** チャット 1 イベント（サーバ内部 MasterEvent ＋ user / inbound）。 */
export type MasterChatEvent =
  | {
      kind: "session";
      sessionId: string;
      model: string | null;
      apiKeySource: string | null;
      mcpServers: { name: string; status: string }[];
      capabilities: string[];
    }
  | { kind: "user"; text: string; attachments?: ChatAttachment[]; replyTo?: ChatReplyRef }
  /**
   * master がチャットへ共有した画像（PR-M10・`chat_image` ツール）。
   * `user` / `inbound` と同じ「ワイヤ側にしか無い kind」で、MasterSession.shareImage()
   * から直接載せる（MasterEvent には足さない＝ backend 実装に影響しない）。
   * 配列にしてあるのは将来 1 呼び出しで複数枚を出せるようにするため（現状は常に 1 枚）。
   */
  | { kind: "image"; images: ChatImage[] }
  | {
      kind: "inbound";
      /** 送信元エビ id。 */
      from: string;
      /** 配送種別（[reply]/[idle] タグは剥がしてここへ移す）。 */
      tag: "reply" | "idle" | "message";
      text: string;
    }
  | { kind: "text"; text: string; partial: boolean }
  | { kind: "thinking"; text: string; partial: boolean }
  | { kind: "toolCall"; id: string; name: string; input: unknown }
  | { kind: "toolResult"; id: string; ok: boolean; content: string }
  | { kind: "permission"; id: string; toolName: string; input: unknown; suggestions?: string[] }
  | {
      kind: "question";
      id: string;
      header: string;
      question: string;
      options: { label: string; description?: string }[];
      multi: boolean;
    }
  | {
      kind: "turnEnd";
      ok: boolean;
      /** ユーザー中断か（true のとき UI は「中断しました」を出しエラー扱いしない）。 */
      aborted: boolean;
      usage: MasterChatUsage | null;
      /** このプロセスの累積コスト(USD)。resume で 0 に戻る。 */
      costUsd: number | null;
      /** プロセスを跨いだ会話としての累計コスト(USD)。 */
      totalCostUsd: number | null;
      errorText: string | null;
    }
  /**
   * 承認/質問 1 件が決着した（PR-M5）。UI はこれを見てボタンを畳み、結果を出す。
   * - allowed:   許可した（承認）/ 回答した（質問）。answer に選んだ内容が入る
   * - denied:    拒否した
   * - discarded: 破棄された（プロセス終了・新しい会話・サーバ再起動）
   * トランスクリプトに載せているのは、**再接続や再起動のあとでも**決着済みかどうかを
   * snapshot から復元できるようにするため（chatState.pending は件数しか持たない）。
   */
  | {
      kind: "permissionSettled";
      id: string;
      outcome: "allowed" | "denied" | "discarded";
      answer: string | null;
    }
  | { kind: "notice"; level: "info" | "warn" | "error"; text: string }
  /**
   * master の request_file_edit による「このファイルにこの鍵を入れてください」の依頼。
   * チャットに入力カードを出す。**値は載らない**（鍵名・パス・メモだけ）。
   */
  | {
      kind: "fileEditRequest";
      id: string;
      path: string;
      /** 入れてほしい鍵名（空なら本文を自由に編集する依頼）。 */
      keys: string[];
      note: string | null;
      /** 依頼した送り手（MCP ブリッジの EBI_ID）。 */
      from: string;
    }
  /** ファイル編集依頼の決着（保存した / 断った / 破棄された）。summary に値は入れない。 */
  | {
      kind: "fileEditSettled";
      id: string;
      outcome: "saved" | "cancelled" | "discarded";
      summary: string | null;
    }
  /**
   * 「新しい会話」（WS `chatNew`）で文脈をリセットした区切り。
   *
   * `notice` の 1 行ではなく構造化イベントにしてあるのは、**UI がここでトランスクリプトを
   * 畳める**ようにするため（それまでの表示を捨てて軽くする）。ring に 1 件残るので、
   * 再接続・サーバ再起動後の snapshot 復元でも同じ「区切り済み」状態が再現する
   *（`permissionSettled` と同じ流儀）。JSONL は追記のままで過去は失われない。
   *
   * 未知の kind として無視する旧クライアントは、これまでどおり全ログを出し続けるだけ。
   */
  | { kind: "cleared" }
  | { kind: "exit"; code: number | null; signal: string | null };

/** seq / ts を付けた配信単位。seq は master セッション内で単調増加（欠落検出用）。 */
export interface MasterChatEnvelope {
  seq: number;
  ts: number;
  event: MasterChatEvent;
}

/**
 * チャット master の状態。
 * - starting: プロセス起動中（まだ 1 通目を受け付けられない）
 * - idle:     待機中（発話を受け付けられる）
 * - busy:     ターン実行中
 * - waiting:  未応答の承認/質問がある（PR-M5 で実際に立つ）
 * - stopped:  プロセスが落ちている（自動 --resume 復帰の待機中を含む）
 */
export type MasterChatState = "starting" | "idle" | "busy" | "waiting" | "stopped";

/** master へ発話する（クライアント → サーバ）。 */
export interface ChatSendMessage {
  type: "chatSend";
  /** master の agent id（既定 "master"）。 */
  id: string;
  text: string;
  /**
   * 添付画像（PR-M4）。`POST /control/chat-attach` で保存済みのものだけを参照する。
   * サーバは image/* のものを stream-json の image content block として投入する。
   */
  attachments?: ChatAttachment[];
  /**
   * 返信の引用元（PR-M11）。付いていると master へ届く本文の先頭に
   * `> [reply to master#<seq>] <抜粋>` が 1 行足される。
   */
  replyTo?: ChatReplyRef;
}

/**
 * 承認/質問への応答（クライアント → サーバ）。
 *
 * 応答は claude の stdin ではなく、**保留中の `permission_prompt` MCP ツール呼び出しの
 * 戻り値**として返る（PR-M5 実測・設計書 §0.6-N）。
 * - 承認（permission）: `allow` の true/false。false のとき `text` は拒否理由になる
 * - 質問（question）:   `choice`（選んだラベル）と `text`（「その他」の自由入力）
 */
export interface ChatAnswerMessage {
  type: "chatAnswer";
  id: string;
  /** permission / question イベントの id。 */
  requestId: string;
  allow?: boolean;
  choice?: string[];
  text?: string;
}

/** 実行中ターンの中断（クライアント → サーバ）。 */
export interface ChatStopMessage {
  type: "chatStop";
  id: string;
}

/**
 * 新しい会話を始める（クライアント → サーバ）。
 * ヘッドレス CLI には `/clear` が無いため、サーバは頭脳プロセスを止めて
 * **`--resume` を付けずに** 起動し直す（＝文脈をリセットする）。会話ログ自体は消さない。
 * 設計書 §10 Q-3（長文脈対策は「新しい会話」ボタン先行）。
 */
export interface ChatNewMessage {
  type: "chatNew";
  id: string;
}

/** 過去ログのページング要求（クライアント → サーバ）。 */
export interface ChatHistoryMessage {
  type: "chatHistory";
  id: string;
  /** この seq より前を返す（未指定なら最新から）。 */
  before?: number;
  /** 最大件数（既定 200・上限はサーバ側で clamp）。 */
  limit?: number;
}

/** チャットイベント 1 件の配信（サーバ → クライアント）。 */
export interface ChatEventMessage {
  type: "chatEvent";
  id: string;
  seq: number;
  ts: number;
  event: MasterChatEvent;
}

/**
 * 会話の一括復元（サーバ → クライアント）。
 * 接続直後と `chatHistory` への応答で送る。events は seq 昇順。
 * hasMore=true なら先頭 seq より前にまだログがある（`chatHistory` の before で辿れる）。
 */
export interface ChatSnapshotMessage {
  type: "chatSnapshot";
  id: string;
  events: MasterChatEnvelope[];
  hasMore: boolean;
}

/** チャット master の状態通知（サーバ → クライアント）。 */
export interface ChatStateMessage {
  type: "chatState";
  id: string;
  state: MasterChatState;
  /** 未応答の承認/質問の件数（「待機 N 件」ではない。busy 中の投入はキューされない）。 */
  pending: number;
}

/** todoAnswer の結果（サーバ → 送った接続だけ）。ok=false のとき TODO は消えずに残る。 */
export interface TodoAnswerResultMessage {
  type: "todoAnswerResult";
  no: number;
  ok: boolean;
  error?: string;
}
