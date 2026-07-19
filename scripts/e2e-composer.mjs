// 送信ボックス優先 UI（composer）の単体 + E2E（実課金なし）。
// tsx で実行して composer.ts の純粋ロジックを直接 import する
// （package.json の e2e:composer は `node --import tsx` で起動）。
//
// 単体（IME ガードのユニット相当）:
//   U1. decideEnter: IME 変換中の Enter は送信も改行もしない（誤送信防止）／
//       Shift+Enter は改行／素の Enter は送信。
//
// E2E（別ポート・EBI_COMMAND=bash。稼働中 8787 に非干渉）:
//   E1. WS で dynamic な bash エビを spawn。
//   E2. composer が組み立てるのと同じ payload `{type:"input", id, data:"...\r"}` を WS で送信
//       → 対象 PTY で実行され、scrollback に出力が現れる（＝送信ボックス→PTY 到達を担保）。
//
// 実 claude/engineer は使わず bash fallback で疎通確認する。後始末まで行う。

import { spawn } from "node:child_process";
import { rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

import { decideEnter } from "../src/client/composer.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

const PORT = 8805;
const BASE = `http://127.0.0.1:${PORT}`;

const results = [];
const ok = (m) => { results.push(true); console.log("  OK:", m); };
const fail = (m) => { results.push(false); console.error("  NG:", m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmpDir = mkdtempSync(join(tmpdir(), "ebi-e2e-composer-"));

// ========== U1. IME ガード（decideEnter 純粋ロジック）==========
function unitDecideEnter() {
  console.log("\n--- U1. decideEnter（IME ガードのユニット相当）---");

  const composingEnter = decideEnter({ shiftKey: false, composing: true });
  if (!composingEnter.submit && !composingEnter.newline)
    ok("IME 変換中の Enter → 送信も改行もしない（誤送信防止）");
  else fail("IME 変換中の Enter が誤送信/改行になる: " + JSON.stringify(composingEnter));

  // Shift+Enter は composing でも変換確定優先で送信しない（改行もしない）。
  const composingShift = decideEnter({ shiftKey: true, composing: true });
  if (!composingShift.submit) ok("IME 変換中の Shift+Enter → 送信しない");
  else fail("IME 変換中の Shift+Enter が送信になる: " + JSON.stringify(composingShift));

  const shiftEnter = decideEnter({ shiftKey: true, composing: false });
  if (!shiftEnter.submit && shiftEnter.newline) ok("Shift+Enter → 改行（送信しない）");
  else fail("Shift+Enter の挙動が不正: " + JSON.stringify(shiftEnter));

  const plainEnter = decideEnter({ shiftKey: false, composing: false });
  if (plainEnter.submit && !plainEnter.newline) ok("素の Enter → 送信");
  else fail("素の Enter の挙動が不正: " + JSON.stringify(plainEnter));
}

// ========== E2E: 実サーバ ==========
let server;
let ws;
const messages = []; // 受信した全 ServerMessage

function startServer() {
  server = spawn("node", ["--import", "tsx", "src/server/index.ts"], {
    cwd: root,
    env: {
      ...process.env,
      EBI_PORT: String(PORT),
      EBI_COMMAND: "bash",
      EBI_DUMP_PATH: join(tmpDir, "registry.json"),
      EBI_IDLE_MS: "300",
      EBI_MIN_BOOT_MS: "200",
      EBI_IDLE_NOTIFY: "off",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => process.stdout.write("[srv] " + d));
  server.stderr.on("data", (d) => process.stderr.write("[srv-err] " + d));
}

async function getJson(path) {
  const res = await fetch(`${BASE}${path}`);
  return { status: res.status, body: await res.json().catch(() => null) };
}

function connectWs() {
  return new Promise((resolveWs, reject) => {
    ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    ws.on("message", (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      messages.push(msg);
    });
    ws.on("open", () => resolveWs());
    ws.on("error", reject);
  });
}

/** pred(msg) を満たす受信メッセージが現れるまで待つ。 */
async function waitMsg(pred, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const hit = messages.find(pred);
    if (hit) return hit;
    await sleep(100);
  }
  return null;
}

async function e2e() {
  console.log("\n--- E2E（実サーバ・別ポート・EBI_COMMAND=bash）---");
  startServer();
  await sleep(2500);
  await connectWs();
  ws.send(JSON.stringify({ type: "list" }));

  // E1. dynamic な bash エビを spawn（composer の送信先を用意）。
  ws.send(JSON.stringify({ type: "spawn" }));
  const spawned = await waitMsg((m) => m.type === "spawned");
  if (spawned?.agent?.id) ok(`E1: dynamic エビを spawn（id=${spawned.agent.id}）`);
  else { fail("E1: spawn できない: " + JSON.stringify(messages.slice(-3))); return; }
  const id = spawned.agent.id;

  // 購読（composer と同じく表示中エビは購読する）。bash が prompt を出すまで少し待つ。
  ws.send(JSON.stringify({ type: "subscribe", id }));
  await sleep(1500);

  // E2. composer が組み立てるのと同じ payload を WS で送信（末尾 "\r"＝Enter で確定）。
  const MARKER = "COMPOSER_HELLO_E2E";
  ws.send(JSON.stringify({ type: "input", id, data: `echo ${MARKER}\r` }));
  await sleep(1500);

  const sb = await getJson(`/control/scrollback?id=${id}`);
  if (sb.status === 200 && (sb.body?.data ?? "").includes(MARKER))
    ok("E2: composer 送信 payload が PTY で実行され scrollback に出力（送信ボックス→PTY 到達）");
  else fail("E2: マーカーが scrollback に出ない: " + JSON.stringify(sb.body?.data?.slice?.(-200)));

  // 後始末（動的エビ kill）。
  ws.send(JSON.stringify({ type: "kill", id }));
  await sleep(300);
}

async function finish() {
  try { ws?.close(); } catch {}
  try { server?.kill("SIGTERM"); } catch {}
  await sleep(500);
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  const okCount = results.filter(Boolean).length;
  console.log(`\n==== composer 単体+E2E 結果: ${okCount}/${results.length} OK ====`);
  process.exit(okCount === results.length ? 0 : 1);
}

async function main() {
  unitDecideEnter();
  await e2e();
  await finish();
}

const overall = setTimeout(() => { fail("全体タイムアウト"); finish(); }, 40000);
main()
  .then(() => clearTimeout(overall))
  .catch(async (e) => { fail("例外: " + (e?.stack ?? e)); await finish(); });
