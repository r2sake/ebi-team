// 発言中のローカルのパスを「押すと母艦の Finder で開く」リンクにする（チャットの master の発言・TODO の詳細）。
//
// - リンクにするのは、サーバが capabilities で revealPath:true を返した接続だけ
//   （母艦ローカルのブラウザ。スマホ・LAN の端末ではリンクにしない）。
// - 押すと WS `revealPath` を送り、`revealPathResult` で失敗が返ったらリンクの直後に短く出す。

import type { RevealPathResultMessage } from "../shared/protocol.ts";

type Sender = (msg: { type: "revealPath"; reqId: number; path: string }) => void;

let enabled = false;
let sender: Sender | null = null;
let seq = 0;
const pending = new Map<number, HTMLElement>();

/** capabilities を受けたら呼ぶ。 */
export function setRevealPathEnabled(on: boolean): void {
  enabled = on;
}

/** WS の送信関数を渡す（main.ts）。 */
export function setRevealPathSender(fn: Sender): void {
  sender = fn;
}

/** 今パスをリンクにするか。 */
export function revealPathEnabled(): boolean {
  return enabled && sender !== null;
}

/** パス 1 本ぶんのリンク要素を作る（文字は元のまま・色は既存のリンクに合わせる）。 */
export function pathLinkElement(text: string, path: string): HTMLElement {
  const a = document.createElement("a");
  a.className = "md-path";
  a.href = "#";
  a.textContent = text;
  a.title = "Finder で開く";
  a.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!sender) return;
    const reqId = ++seq;
    pending.set(reqId, a);
    sender({ type: "revealPath", reqId, path });
  });
  return a;
}

/** サーバの `revealPathResult` を受けたら呼ぶ。失敗ならリンクの直後に数秒だけ理由を出す。 */
export function handleRevealPathResult(msg: RevealPathResultMessage): void {
  const a = pending.get(msg.reqId);
  pending.delete(msg.reqId);
  if (!a || msg.ok) return;
  const old = a.nextElementSibling;
  if (old && old.classList.contains("md-path-error")) old.remove();
  const note = document.createElement("span");
  note.className = "md-path-error";
  note.textContent = `（開けません: ${msg.error ?? "不明"}）`;
  a.after(note);
  setTimeout(() => note.remove(), 4000);
}
