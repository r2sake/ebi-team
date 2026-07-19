// アプリ層認証コア（トークン + cookie セッション + Origin 検証 + loopback 判定）。
//
// 設計方針（docs/mobile-mid-dev-plan.md §2 の承認済み B 案）:
// - 単一共有トークン `EBI_ACCESS_TOKEN`（env）。未設定なら「認証 OFF」＝従来どおり loopback 前提の挙動。
// - 認証 ON 時: 初回 HTTP `?token=` を timing-safe 比較で検証 → opaque な session id を発行し
//   HttpOnly cookie（`ebi_session`）へ昇格。以後の HTTP / WS は cookie（or ?token フォールバック）で認証。
// - Origin は WS upgrade / 状態変更系で許可リスト照合（自ホスト＋`EBI_ALLOWED_ORIGINS`＋loopback）。
// - フェイルクローズ: 認証有効時、判定不能・欠落・不一致はすべて拒否（open にフォールバックしない）。
//
// このモジュールはランタイム副作用を持たず、in-memory セッションストア（プロセス再起動で失効）だけを持つ。
// readonly（EBI_READONLY）強制は W2（A6）スコープのためここには入れない。

import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

/** cookie 名。opaque な session id を載せる（トークン本体は cookie に載せない）。 */
export const SESSION_COOKIE = "ebi_session";

/** 認証設定（env から正規化）。 */
export interface AuthOptions {
  /** 共有トークン。未設定/空なら認証 OFF。 */
  token?: string | null;
  /** 許可 Origin のカンマ区切り（例 "https://ebi.example.com,https://foo.dev"）。 */
  allowedOrigins?: string | null;
}

/**
 * HOST（bind 先）が loopback かどうか。
 * loopback = 127.0.0.0/8 の代表値・::1・localhost。0.0.0.0 や LAN/公開アドレスは非 loopback。
 */
export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return true; // 既定は 127.0.0.1（loopback）
  const h = host.trim().toLowerCase();
  if (h === "localhost" || h === "::1" || h === "[::1]") return true;
  if (h === "127.0.0.1") return true;
  // 127.0.0.0/8 全域を loopback とみなす。
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  return false;
}

/**
 * remoteAddress（接続元）が loopback かどうか。
 * node の remoteAddress は IPv4-mapped IPv6（`::ffff:127.0.0.1`）で来ることがあるため吸収する。
 */
export function isLoopbackAddr(addr: string | undefined | null): boolean {
  if (!addr) return false; // 判定不能はフェイルクローズ側（非 loopback 扱い）。
  let a = addr.trim().toLowerCase();
  if (a.startsWith("::ffff:")) a = a.slice("::ffff:".length);
  if (a === "::1") return true;
  if (a === "127.0.0.1") return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a)) return true;
  return false;
}

/** Origin 文字列を正規化する（`https://Example.com/` → `https://example.com`）。失敗時は null。 */
function normalizeOrigin(origin: string): string | null {
  try {
    const u = new URL(origin);
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch {
    return null;
  }
}

/** cookie ヘッダから指定 cookie の値を取り出す。無ければ null。 */
export function parseCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return part.slice(idx + 1).trim();
  }
  return null;
}

/** 2 つの文字列をタイミング安全に比較する（長さ不一致も定数時間で false）。 */
function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  // 長さが違うと timingSafeEqual は throw するので、同長バッファに畳んでから比較しつつ
  // 長さ一致フラグを AND する（長さの違い自体はリークするが値はリークしない）。
  const len = Math.max(ab.length, bb.length, 1);
  const pa = Buffer.alloc(len);
  const pb = Buffer.alloc(len);
  ab.copy(pa);
  bb.copy(pb);
  const eq = timingSafeEqual(pa, pb);
  return eq && ab.length === bb.length;
}

/**
 * 認証コンテキスト。index.ts / control.ts から DI で共有する。
 * enabled=false（トークン未設定）のときは一切のゲートをかけず従来挙動に完全互換。
 */
export class Auth {
  /** トークン未設定なら false（認証 OFF）。 */
  readonly enabled: boolean;
  private readonly token: string | null;
  private readonly allowedOrigins: Set<string>;
  /** 有効な opaque session id 集合（in-memory・プロセス再起動で失効）。 */
  private readonly sessions = new Set<string>();

  constructor(opts: AuthOptions) {
    const token = (opts.token ?? "").trim();
    this.token = token.length > 0 ? token : null;
    this.enabled = this.token !== null;
    this.allowedOrigins = new Set(
      (opts.allowedOrigins ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .map((s) => normalizeOrigin(s) ?? s.toLowerCase()),
    );
  }

  /** env から Auth を構築する。 */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): Auth {
    return new Auth({
      token: env.EBI_ACCESS_TOKEN ?? null,
      allowedOrigins: env.EBI_ALLOWED_ORIGINS ?? null,
    });
  }

  /** 与えられたトークンが共有トークンと一致するか（タイミング安全）。 */
  verifyToken(provided: string | null | undefined): boolean {
    if (!this.enabled || this.token === null) return false;
    if (!provided) return false;
    return timingSafeEqualStr(provided, this.token);
  }

  /** 新しい session を発行して id を返す。 */
  createSession(): string {
    const id = randomBytes(32).toString("hex");
    this.sessions.add(id);
    return id;
  }

  /** cookie の session id が有効か。 */
  verifySession(sessionId: string | null | undefined): boolean {
    if (!this.enabled) return false;
    if (!sessionId) return false;
    return this.sessions.has(sessionId);
  }

  /**
   * リクエストが認証済みか（cookie セッション or ?token フォールバック）。
   * 認証 OFF のときは常に true（ゲートしない）。
   */
  isRequestAuthenticated(req: IncomingMessage): boolean {
    if (!this.enabled) return true;
    const cookie = parseCookie(req.headers.cookie, SESSION_COOKIE);
    if (this.verifySession(cookie)) return true;
    // WS/HTTP とも初回は cookie 未確立で ?token を載せうるのでフォールバック許可する。
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (this.verifyToken(url.searchParams.get("token"))) return true;
    } catch {
      /* ignore */
    }
    return false;
  }

  /**
   * Set-Cookie ヘッダ値を組み立てる。
   * Secure は「ブラウザから見て HTTPS」のとき（X-Forwarded-Proto=https / TLS 終端）だけ付ける。
   * Cloudflare Tunnel は origin に平文 HTTP で来る（req.socket.encrypted=false）ため、
   * X-Forwarded-Proto を優先して見る。ローカル平文 HTTP テストでは Secure を付けない（cookie 保存可）。
   */
  buildSetCookie(sessionId: string, req: IncomingMessage): string {
    const xfProto = req.headers["x-forwarded-proto"];
    const proto = Array.isArray(xfProto) ? xfProto[0] : xfProto;
    const isHttps =
      proto === "https" || (req.socket as { encrypted?: boolean }).encrypted === true;
    const attrs = [
      `${SESSION_COOKIE}=${sessionId}`,
      "HttpOnly",
      "SameSite=Strict",
      "Path=/",
    ];
    if (isHttps) attrs.push("Secure");
    return attrs.join("; ");
  }

  /**
   * ?token を検証し、一致すれば session を発行して Set-Cookie 値を返す（cookie 昇格）。
   * 不一致/未設定/認証 OFF は null（呼び出し側は何もしない）。
   */
  maybePromote(req: IncomingMessage, query: URLSearchParams): string | null {
    if (!this.enabled) return null;
    if (!this.verifyToken(query.get("token"))) return null;
    const sid = this.createSession();
    return this.buildSetCookie(sid, req);
  }

  /**
   * Origin が許可されているか（WS upgrade / 状態変更系 HTTP 用）。
   * - Origin 欠落: 非ブラウザ経路（CSRF 被害者たり得ない）とみなし許可する。
   * - loopback Origin（localhost/127.x）: ローカル開発のため常に許可。
   * - 自ホスト（Origin の host == Host ヘッダ）: 許可（トンネルドメイン自身からのアクセス）。
   * - `EBI_ALLOWED_ORIGINS` に列挙: 許可。
   */
  isOriginAllowed(origin: string | undefined, hostHeader: string | undefined): boolean {
    if (!this.enabled) return true;
    if (!origin) return true; // ブラウザは WS でも必ず Origin を送る。欠落＝非ブラウザ。
    const norm = normalizeOrigin(origin);
    if (!norm) return false; // 壊れた Origin はフェイルクローズ。
    // loopback origin は常に許可。
    try {
      const oh = new URL(norm).hostname.toLowerCase();
      if (oh === "localhost" || isLoopbackAddr(oh)) return true;
    } catch {
      /* ignore */
    }
    if (this.allowedOrigins.has(norm)) return true;
    // 自ホスト一致（Host ヘッダの host と Origin の host が一致）。
    if (hostHeader) {
      try {
        const oHost = new URL(norm).host.toLowerCase();
        if (oHost === hostHeader.trim().toLowerCase()) return true;
      } catch {
        /* ignore */
      }
    }
    return false;
  }

  /** 起動ログ用の状態文字列。 */
  describeStartup(): string {
    if (!this.enabled) return "認証: 無効（EBI_ACCESS_TOKEN 未設定・loopback 前提）";
    const origins =
      this.allowedOrigins.size > 0 ? [...this.allowedOrigins].join(", ") : "（自ホスト＋loopback のみ）";
    return `認証: 有効（トークン設定済・cookie セッション）／許可 Origin: ${origins}`;
  }
}
