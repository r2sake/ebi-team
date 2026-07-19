// 認証フロント（B6・docs/mobile-mid-dev-plan.md §2.2 B案のクライアント側）。
//
// サーバは静的 shell を未認証でも配信するため、認証必要環境で cookie 未確立のとき、
// 生の WS 接続失敗ではなく「トークン/パスコード入力画面」を出す。入力→サーバ検証
// （/auth/status?token=→cookie 昇格）→成功で通常 UI へ、という導線を担う。
//
// 設計:
// - 起動時 `ensureAuthenticated()` で /auth/status を問い合わせ、
//   ・認証 OFF（enabled=false） or 認証済み → 即 resolve（素通り）
//   ・認証必要かつ未確立 → ゲートを出し、成功まで待ってから resolve
// - パスコード送信は GET /auth/status?token= で行う。サーバ側 maybePromote が ?token を検証し
//   HttpOnly cookie を発行、同応答の authenticated=true で成功を検知する（追加 API 不要）。
// - WS 切断時の分類にも使う: enabled かつ未認証なら「認証切れ（セッション失効）」、
//   /auth/status 自体が不通なら「サーバ停止」と区別できる。

/** サーバの認証状態。 */
export interface AuthState {
  /** 認証が必要か（EBI_ACCESS_TOKEN 設定済みなら true）。 */
  enabled: boolean;
  /** 現在のリクエストが認証済みか（cookie セッション or ?token 一致）。 */
  authenticated: boolean;
}

const AUTH_STATUS_URL = "/auth/status";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * 現在の認証状態を取得する。
 * ネットワーク不通（サーバ停止等）や非 2xx 応答は null を返す（＝「認証切れ」とは区別する）。
 */
export async function fetchAuthState(): Promise<AuthState | null> {
  try {
    const res = await fetch(AUTH_STATUS_URL, { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<AuthState>;
    return { enabled: !!data.enabled, authenticated: !!data.authenticated };
  } catch {
    return null; // サーバ不通。
  }
}

/**
 * トークン/パスコードを検証する。一致すればサーバが Set-Cookie(HttpOnly) を返し、
 * 以後の WS/HTTP は cookie で認証される。戻り値は認証成立したか（true/false）。
 */
async function submitToken(token: string): Promise<boolean> {
  try {
    const res = await fetch(`${AUTH_STATUS_URL}?token=${encodeURIComponent(token)}`, {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return false;
    const data = (await res.json()) as Partial<AuthState>;
    return !!data.authenticated;
  } catch {
    return false;
  }
}

/**
 * 認証ゲート（フルスクリーンのパスコード入力オーバーレイ）。
 * DOM は自前で生成して body に足す（index.html を触らず並行作業と干渉しない）。
 */
export class AuthGate {
  private readonly overlay: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly submitBtn: HTMLButtonElement;
  private readonly errorEl: HTMLElement;
  private readonly reasonEl: HTMLElement;
  /** waitForAuth の resolve。成功時に呼んで解放する。 */
  private resolveWaiter: (() => void) | null = null;
  /** 連続失敗回数（簡易ディレイの増分に使う）。 */
  private attempts = 0;

  constructor() {
    const overlay = document.createElement("div");
    overlay.className = "auth-gate";
    overlay.hidden = true;

    const card = document.createElement("div");
    card.className = "auth-card";

    const title = document.createElement("div");
    title.className = "auth-title";
    title.textContent = "🦐 ebi-team";

    const reason = document.createElement("p");
    reason.className = "auth-reason";
    reason.textContent = "アクセストークンを入力してください";

    const form = document.createElement("form");
    form.className = "auth-form";
    form.autocomplete = "off";

    const input = document.createElement("input");
    input.className = "auth-input";
    input.type = "password";
    input.name = "ebi-access-token";
    input.placeholder = "アクセストークン";
    // スマホでの入力しやすさ優先: 自動大文字化/補正/スペルチェックを切り、貼り付けは許可（既定）。
    input.autocomplete = "off";
    input.setAttribute("autocapitalize", "off");
    input.setAttribute("autocorrect", "off");
    input.spellcheck = false;
    input.setAttribute("inputmode", "text");
    input.setAttribute("enterkeyhint", "go");

    const submit = document.createElement("button");
    submit.className = "auth-submit";
    submit.type = "submit";
    submit.textContent = "接続";

    const error = document.createElement("p");
    error.className = "auth-error";
    error.hidden = true;

    form.append(input, submit);
    card.append(title, reason, form, error);
    overlay.append(card);
    document.body.appendChild(overlay);

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.onSubmit();
    });

    this.overlay = overlay;
    this.input = input;
    this.submitBtn = submit;
    this.errorEl = error;
    this.reasonEl = reason;
  }

  /** ゲートが表示中か。 */
  get visible(): boolean {
    return !this.overlay.hidden;
  }

  /**
   * 認証が確立している（or 認証 OFF）ことを保証する。
   * - サーバ不通（状態取得不可）: ゲートは出さず即 resolve（呼び出し側の再接続ループに委ねる）。
   * - 認証 OFF or 認証済み: 即 resolve。
   * - 認証必要かつ未確立: ゲートを出して成功まで待ってから resolve。
   * @param reason 未認証時にゲートへ表示する理由（省略時は既定文言）。
   */
  async ensureAuthenticated(reason?: string): Promise<void> {
    const state = await fetchAuthState();
    if (state === null) return; // サーバ不通。ゲートは出さない。
    if (!state.enabled || state.authenticated) {
      this.hide();
      return;
    }
    await this.waitForAuth(reason);
  }

  /** ゲートを表示し、認証成功まで待つ Promise を返す。 */
  private waitForAuth(reason?: string): Promise<void> {
    this.show(reason);
    return new Promise<void>((resolve) => {
      this.resolveWaiter = resolve;
    });
  }

  /** ゲートを表示する。 */
  show(reason?: string): void {
    if (reason) this.reasonEl.textContent = reason;
    this.errorEl.hidden = true;
    this.overlay.hidden = false;
    // 表示直後にフォーカス（スマホでキーボードが出やすいよう）。
    setTimeout(() => this.input.focus(), 0);
  }

  /** ゲートを閉じる。 */
  hide(): void {
    this.overlay.hidden = true;
  }

  private setBusy(busy: boolean): void {
    this.submitBtn.disabled = busy;
    this.input.disabled = busy;
    this.submitBtn.textContent = busy ? "確認中…" : "接続";
  }

  private async onSubmit(): Promise<void> {
    const token = this.input.value.trim();
    if (!token) return;
    this.setBusy(true);
    const okAuth = await submitToken(token);
    if (okAuth) {
      this.attempts = 0;
      this.input.value = "";
      this.setBusy(false);
      this.hide();
      const resolve = this.resolveWaiter;
      this.resolveWaiter = null;
      resolve?.();
      return;
    }
    // 失敗: エラー表示 + 簡易ディレイ（総当り抑制）。試行回数に応じて入力を一時ロックする。
    this.attempts++;
    this.errorEl.textContent = "トークンが正しくありません。再入力してください。";
    this.errorEl.hidden = false;
    const delay = Math.min(3000, 400 * this.attempts);
    await sleep(delay);
    this.setBusy(false);
    this.input.select();
  }
}
