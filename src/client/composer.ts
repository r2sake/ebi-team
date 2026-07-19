// 送信ボックス優先 UI（composer）。
// xterm 直入力はスマホのソフトキーボードで操作困難なため、画面下部に専用の
// textarea＋送信ボタンを置き、確定テキストを active エビの PTY へまとめて送る。
// IME 変換中の Enter 誤送信・Enter/Shift+Enter の挙動を UI 側で吸収する。
// WS プロトコルには依存せず、送信は onSubmit(text) コールバックで呼び出し側に委ねる。

/** Enter 押下時の挙動判定結果。 */
export interface EnterDecision {
  /** テキストを送信する（onSubmit を呼ぶ）。 */
  submit: boolean;
  /** textarea に改行を挿入する（ブラウザ既定に委ねる）。 */
  newline: boolean;
}

/**
 * Enter 押下時に「送信」「改行」「無視」のどれにするかを純粋に決める。
 * - IME 変換確定中（composing）の Enter は送信も改行もしない（変換確定に委ねる）＝誤送信防止。
 * - Shift+Enter は改行。
 * - 素の Enter は送信。
 * DOM に依存しないのでユニットテストから直接呼べる。
 */
export function decideEnter(opts: { shiftKey: boolean; composing: boolean }): EnterDecision {
  if (opts.composing) return { submit: false, newline: false };
  if (opts.shiftKey) return { submit: false, newline: true };
  return { submit: true, newline: false };
}

/**
 * 画面下部の送信ボックス。active エビの id を setTarget で受け取り、
 * 送信テキストを onSubmit(text) で呼び出し側へ渡す（PTY への書き込みは呼び出し側の責務）。
 */
export class Composer {
  readonly el: HTMLDivElement;
  private readonly textarea: HTMLTextAreaElement;
  private readonly sendBtn: HTMLButtonElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly targetLabel: HTMLSpanElement;
  private readonly body: HTMLDivElement;
  /** IME 変換中フラグ（keydown の isComposing が拾えないブラウザ向けの保険）。 */
  private composing = false;
  private collapsed = false;
  /** 送信先 agent id（null なら送信不可＝disable）。 */
  private targetId: string | null = null;
  /** 閲覧専用（サーバ readonly）モード。true の間は送信先に関わらず常に disable。 */
  private readonlyMode = false;
  /** 送信履歴（↑↓で呼び戻す）。最大 50 件。 */
  private readonly history: string[] = [];
  /** 履歴参照位置（-1 は「履歴を見ていない＝入力中」）。 */
  private historyIdx = -1;
  /** 履歴閲覧を始める前に入力していたドラフト（↓で最後まで戻したら復元）。 */
  private draft = "";

  constructor(private readonly onSubmit: (text: string) => void) {
    this.el = document.createElement("div");
    this.el.className = "composer";

    // ヘッダ（折りたたみトグル＋送信先表示）。
    const head = document.createElement("div");
    head.className = "composer-head";

    this.toggleBtn = document.createElement("button");
    this.toggleBtn.className = "composer-toggle";
    this.toggleBtn.type = "button";
    this.toggleBtn.title = "送信ボックスの開閉";
    this.toggleBtn.addEventListener("click", () => this.setCollapsed(!this.collapsed));

    this.targetLabel = document.createElement("span");
    this.targetLabel.className = "composer-target";

    head.append(this.toggleBtn, this.targetLabel);

    // 本体（textarea＋送信ボタン）。折りたたみ時は body だけ隠す。
    this.body = document.createElement("div");
    this.body.className = "composer-body";

    this.textarea = document.createElement("textarea");
    this.textarea.className = "composer-input";
    this.textarea.rows = 2;
    this.textarea.placeholder = "エビへ送信（Enter=送信 / Shift+Enter=改行）";
    this.textarea.addEventListener("compositionstart", () => (this.composing = true));
    this.textarea.addEventListener("compositionend", () => (this.composing = false));
    this.textarea.addEventListener("keydown", (e) => this.onKeyDown(e));

    this.sendBtn = document.createElement("button");
    this.sendBtn.className = "composer-send";
    this.sendBtn.type = "button";
    this.sendBtn.textContent = "送信 ▶";
    this.sendBtn.addEventListener("click", () => this.submit());

    this.body.append(this.textarea, this.sendBtn);
    this.el.append(head, this.body);

    this.setTarget(null);
    // 既定は展開。composer はデスクトップ幅では CSS で丸ごと非表示になり、
    // モバイル幅でのみ表示される。表示されるとき（モバイル）は常に展開状態にしておく
    // ことで、デスクトップ→モバイルへのリサイズでも展開済みで現れる（トグルは残す）。
    this.setCollapsed(false);
  }

  /** 送信先エビを設定する。null（viewer/dashboard 選択中など）なら送信を無効化。 */
  setTarget(id: string | null): void {
    this.targetId = id;
    const disabled = this.readonlyMode || id === null;
    this.textarea.disabled = disabled;
    this.sendBtn.disabled = disabled;
    this.el.classList.toggle("no-target", disabled);
    this.targetLabel.textContent = this.readonlyMode
      ? "閲覧専用モード（送信は無効です）"
      : id
        ? `→ ${id}`
        : "送信先のエビを選択してください";
  }

  /**
   * 閲覧専用（サーバ readonly）モードを設定する。true の間は送信先に関わらず送信不可。
   * サーバ側でも書込みは拒否されるため、これは UI 上の明示（誤操作防止）。
   */
  setReadonly(ro: boolean): void {
    this.readonlyMode = ro;
    this.setTarget(this.targetId); // disable 状態とラベルを再適用。
  }

  /** 折りたたみ状態を切り替える。 */
  setCollapsed(collapsed: boolean): void {
    this.collapsed = collapsed;
    this.el.classList.toggle("collapsed", collapsed);
    this.toggleBtn.textContent = collapsed ? "▲ 送信ボックス" : "▼ 送信ボックス";
    if (!collapsed) this.textarea.focus();
  }

  private onKeyDown(e: KeyboardEvent): void {
    // 履歴呼び戻し（textarea が単一行状態のときだけ↑↓を横取り。複数行編集を邪魔しない）。
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !this.textarea.value.includes("\n")) {
      if (this.history.length > 0) {
        e.preventDefault();
        this.navigateHistory(e.key === "ArrowUp" ? -1 : 1);
        return;
      }
    }
    if (e.key !== "Enter") return;
    // keydown 時点の変換状態は isComposing が最も確実。保険で自前フラグも見る。
    const composing = e.isComposing || this.composing;
    const d = decideEnter({ shiftKey: e.shiftKey, composing });
    if (d.submit) {
      e.preventDefault();
      this.submit();
    }
    // newline / 無視のときは preventDefault せず、ブラウザ既定（改行 or IME 確定）に委ねる。
  }

  private submit(): void {
    if (this.targetId === null) return;
    const text = this.textarea.value;
    if (text.trim() === "") return;
    this.onSubmit(text);
    // 履歴へ積む（連続同一は重複させない）。
    if (this.history[this.history.length - 1] !== text) {
      this.history.push(text);
      while (this.history.length > 50) this.history.shift();
    }
    this.historyIdx = -1;
    this.draft = "";
    this.textarea.value = "";
    this.textarea.focus();
  }

  /** 履歴を dir（-1=古い方へ / +1=新しい方へ）に辿る。 */
  private navigateHistory(dir: number): void {
    if (this.historyIdx === -1) {
      // 履歴閲覧の開始。現在の入力をドラフト退避。↑で最新の履歴から。
      if (dir < 0) {
        this.draft = this.textarea.value;
        this.historyIdx = this.history.length - 1;
      } else {
        return; // 閲覧していないのに↓は無視。
      }
    } else {
      this.historyIdx += dir;
    }
    if (this.historyIdx >= this.history.length) {
      // 最新より新しい＝ドラフトへ復帰。
      this.historyIdx = -1;
      this.textarea.value = this.draft;
      return;
    }
    if (this.historyIdx < 0) this.historyIdx = 0;
    this.textarea.value = this.history[this.historyIdx];
  }
}
