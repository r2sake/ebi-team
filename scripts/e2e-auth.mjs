// アプリ層認証（トークン + cookie セッション + Origin 検証 + 起動ガード）の E2E（実課金なし）。
// EBI_COMMAND=bash + 別ポートで一時 ebi-team サーバを立て、以下を確認する:
//
//  A. 認証 OFF（EBI_ACCESS_TOKEN 未設定）で従来挙動に完全互換:
//     - WS が token/cookie 無しで確立し registry を受信できる
//     - /control/agents が loopback から素通り
//  B. 認証 ON:
//     - cookie/token 無しの WS upgrade が拒否される（101 を返さない）
//     - GET /?token=正 で Set-Cookie(ebi_session, HttpOnly) が返る（cookie 昇格）
//     - その cookie + 許可 Origin で WS 確立 → registry を受信
//     - 正しい cookie でも不許可 Origin なら upgrade 拒否
//     - 誤 token を WS ?token に載せても cookie 無しなら拒否
//     - loopback からの /control/* は token 無しでも素通り（remoteAddr 免除）
//     - （可能なら）非 loopback からの /control/* は token 無しで 403
//  C. A5 起動ガード:
//     - EBI_HOST=0.0.0.0 かつ EBI_ACCESS_TOKEN 未設定 → プロセスが非ゼロ終了
//     - EBI_HOST=0.0.0.0 かつ token 設定済 → 起動成功（/control/agents 200）
//
// 実 claude は使わず bash fallback。別ポート・後始末込み。

import { spawn } from "node:child_process";
import { rmSync, mkdtempSync } from "node:fs";
import { tmpdir, networkInterfaces } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

const TOKEN = "test-secret-token-abc123";
const tmpDir = mkdtempSync(join(tmpdir(), "ebi-e2e-auth-"));

const results = [];
const ok = (m) => { results.push(true); console.log("  OK:", m); };
const fail = (m) => { results.push(false); console.error("  NG:", m); };
const skip = (m) => { console.log("  SKIP:", m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 非 internal な IPv4 を 1 つ返す（非 loopback 制御API テスト用）。無ければ null。 */
function firstExternalIpv4() {
  const ifs = networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const ni of ifs[name] ?? []) {
      if (ni.family === "IPv4" && !ni.internal) return ni.address;
    }
  }
  return null;
}

/** ebi-team サーバを 1 つ起動する。extraEnv で EBI_ACCESS_TOKEN 等を上書き。 */
function startServer({ port, host, token, allowedOrigins, readonly, tag }) {
  const env = {
    ...process.env,
    EBI_PORT: String(port),
    EBI_COMMAND: "bash",
    EBI_DUMP_PATH: join(tmpDir, `registry-${port}.json`),
    EBI_IDLE_MS: "300",
    EBI_MIN_BOOT_MS: "200",
    // 環境変数残留による誤動作を避けるため明示 unset 相当（未設定にする）。
    EBI_CONFIG_PATH: join(tmpDir, "does-not-exist.config.json"),
  };
  if (host) env.EBI_HOST = host;
  if (token) env.EBI_ACCESS_TOKEN = token;
  else delete env.EBI_ACCESS_TOKEN;
  if (allowedOrigins) env.EBI_ALLOWED_ORIGINS = allowedOrigins;
  else delete env.EBI_ALLOWED_ORIGINS;
  if (readonly) env.EBI_READONLY = "1";
  else delete env.EBI_READONLY;
  const srv = spawn("node", ["--import", "tsx", "src/server/index.ts"], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  srv.stdout.on("data", (d) => process.stdout.write(`[${tag}] ` + d));
  srv.stderr.on("data", (d) => process.stderr.write(`[${tag}-err] ` + d));
  return srv;
}

/** WS 接続を試み、確立して registry を受信できたら resolve(true)、拒否/失敗なら resolve(false)。 */
function tryWs(port, { cookie, origin, tokenQuery } = {}) {
  return new Promise((resolve2) => {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (origin) headers.Origin = origin;
    const q = tokenQuery ? `?token=${encodeURIComponent(tokenQuery)}` : "";
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; try { ws.close(); } catch {} resolve2(v); } };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${q}`, { headers });
    const timer = setTimeout(() => done(false), 4000);
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "registry") { clearTimeout(timer); done(true); }
      } catch { /* ignore */ }
    });
    ws.on("error", () => { clearTimeout(timer); done(false); });
    ws.on("unexpected-response", () => { clearTimeout(timer); done(false); });
    ws.on("close", () => { clearTimeout(timer); done(false); });
  });
}

/**
 * WS を確立し、初回 registry 受信後に sendMsg を 1 本送って、以後 waitMs 間に届いた
 * サーバメッセージを配列で返す（readonly の拒否 notice / 許可応答の検証用）。
 */
function wsCollect(port, { sendMsg, waitMs = 1200, cookie, origin } = {}) {
  return new Promise((resolve2) => {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (origin) headers.Origin = origin;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const got = [];
    let sent = false;
    let settled = false;
    const finishC = () => { if (settled) return; settled = true; try { ws.close(); } catch {} resolve2(got); };
    const hardTimer = setTimeout(finishC, waitMs + 3000);
    ws.on("message", (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!sent && msg.type === "registry") {
        sent = true;
        if (sendMsg) ws.send(JSON.stringify(sendMsg));
        setTimeout(() => { clearTimeout(hardTimer); finishC(); }, waitMs);
        return;
      }
      if (sent) got.push(msg);
    });
    ws.on("error", () => { clearTimeout(hardTimer); finishC(); });
    ws.on("unexpected-response", () => { clearTimeout(hardTimer); finishC(); });
  });
}

async function getRaw(base, path, headers = {}) {
  const res = await fetch(`${base}${path}`, { headers });
  return { status: res.status, setCookie: res.headers.get("set-cookie"), body: await res.text() };
}

const servers = [];
async function cleanup(code) {
  for (const s of servers) { try { s.kill("SIGTERM"); } catch {} }
  await sleep(500);
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  process.exit(code);
}

async function finish() {
  const okCount = results.filter(Boolean).length;
  console.log(`\n==== auth E2E 結果: ${okCount}/${results.length} OK ====`);
  await cleanup(okCount === results.length ? 0 : 1);
}

async function main() {
  // ===== A. 認証 OFF（従来互換）=====
  console.log("\n--- A. 認証 OFF（従来互換）---");
  const PORT_OFF = 8811;
  const BASE_OFF = `http://127.0.0.1:${PORT_OFF}`;
  const srvOff = startServer({ port: PORT_OFF, tag: "off" });
  servers.push(srvOff);
  await sleep(3000);
  {
    const connected = await tryWs(PORT_OFF, {});
    connected ? ok("認証 OFF: token/cookie 無しで WS 確立 → registry 受信") : fail("認証 OFF なのに WS が確立しない");
  }
  {
    const r = await getRaw(BASE_OFF, "/control/agents");
    r.status === 200 ? ok("認証 OFF: /control/agents が loopback から 200") : fail("認証 OFF の control が不正: " + r.status);
  }

  // ===== B. 認証 ON =====
  console.log("\n--- B. 認証 ON（トークン + cookie + Origin）---");
  const PORT_ON = 8812;
  const BASE_ON = `http://127.0.0.1:${PORT_ON}`;
  const ALLOWED = "https://ebi.example.com";
  const srvOn = startServer({ port: PORT_ON, token: TOKEN, allowedOrigins: ALLOWED, tag: "on" });
  servers.push(srvOn);
  await sleep(3000);

  // B-1. cookie/token 無しの WS → 拒否
  {
    const connected = await tryWs(PORT_ON, {});
    !connected ? ok("認証 ON: cookie/token 無しの WS upgrade が拒否される") : fail("認証 ON なのに無認証 WS が確立してしまった");
  }

  // B-2. GET /?token=正 → Set-Cookie(ebi_session, HttpOnly)
  // 注: cookie 昇格は HTTP 応答ステータス（静的配信の 200/404）と独立に行う設計。
  // e2e は client 未ビルド（dist/client 無し）で `/` が 404 になりうるが、昇格ヘッダは付く。
  let sessionCookie = null;
  {
    const r = await getRaw(BASE_ON, "/?token=" + encodeURIComponent(TOKEN));
    const sc = r.setCookie ?? "";
    if (/ebi_session=/.test(sc) && /HttpOnly/i.test(sc)) {
      ok(`認証 ON: GET /?token=正 → Set-Cookie(ebi_session; HttpOnly) 発行（status=${r.status}）`);
      const m = sc.match(/ebi_session=([^;]+)/);
      sessionCookie = m ? `ebi_session=${m[1]}` : null;
    } else {
      fail("cookie 昇格が不正: status=" + r.status + " set-cookie=" + sc);
    }
  }

  // B-3. 誤 token → Set-Cookie 無し
  {
    const r = await getRaw(BASE_ON, "/?token=WRONG");
    (!r.setCookie || !/ebi_session=/.test(r.setCookie))
      ? ok("認証 ON: 誤 token では cookie を発行しない")
      : fail("誤 token で cookie が発行された: " + r.setCookie);
  }

  // B-4. 正しい cookie + 許可 Origin → WS 確立
  {
    const connected = await tryWs(PORT_ON, { cookie: sessionCookie, origin: ALLOWED });
    connected ? ok("認証 ON: 正しい cookie + 許可 Origin で WS 確立 → registry 受信") : fail("正しい cookie でも WS が確立しない");
  }

  // B-5. 正しい cookie でも不許可 Origin → 拒否
  {
    const connected = await tryWs(PORT_ON, { cookie: sessionCookie, origin: "https://evil.example.org" });
    !connected ? ok("認証 ON: 不許可 Origin は WS upgrade で拒否される") : fail("不許可 Origin なのに WS が確立してしまった");
  }

  // B-6. 誤 token を ?token に載せても cookie 無し → 拒否
  {
    const connected = await tryWs(PORT_ON, { tokenQuery: "WRONG", origin: ALLOWED });
    !connected ? ok("認証 ON: 誤 ?token では WS が拒否される") : fail("誤 ?token で WS が確立してしまった");
  }

  // B-6b. 正 token を ?token に載せる（cookie フォールバック）→ 確立
  {
    const connected = await tryWs(PORT_ON, { tokenQuery: TOKEN, origin: ALLOWED });
    connected ? ok("認証 ON: 正 ?token フォールバックで WS 確立") : fail("正 ?token フォールバックで WS が確立しない");
  }

  // B-7. loopback からの /control/* は token 無しでも素通り
  {
    const r = await getRaw(BASE_ON, "/control/agents");
    r.status === 200 ? ok("認証 ON: loopback からの /control/agents は token 無しで 200（remoteAddr 免除）") : fail("loopback control が不正: " + r.status);
  }

  // B-8.（可能なら）非 loopback からの /control/* は token 無しで 403
  {
    const ip = firstExternalIpv4();
    if (!ip) {
      skip("非 loopback 制御APIテスト: 非 internal IPv4 が見つからないためスキップ（networkless 環境）");
    } else {
      // 非 loopback bind + token 設定でサーバを立て、その IP へアクセスして remoteAddr を非 loopback にする。
      const PORT_PUB = 8813;
      const srvPub = startServer({ port: PORT_PUB, host: "0.0.0.0", token: TOKEN, tag: "pub" });
      servers.push(srvPub);
      await sleep(3000);
      try {
        const r = await fetch(`http://${ip}:${PORT_PUB}/control/agents`);
        r.status === 403
          ? ok(`認証 ON: 非 loopback（${ip}）からの /control/agents は token 無しで 403`)
          : fail(`非 loopback control が 403 でない: ${r.status}`);
        // 正しいトークンヘッダなら通る。
        const r2 = await fetch(`http://${ip}:${PORT_PUB}/control/agents`, { headers: { "X-Ebi-Token": TOKEN } });
        r2.status === 200
          ? ok("認証 ON: 非 loopback + 正トークンヘッダで /control/agents 200")
          : fail(`非 loopback + 正トークンが 200 でない: ${r2.status}`);
      } catch (e) {
        skip("非 loopback 制御APIテスト: 接続失敗（環境要因）: " + (e?.message ?? e));
      }
    }
  }

  // ===== D. /auth/status（B6 認証フロント用エンドポイント）=====
  console.log("\n--- D. /auth/status（認証フロント）---");
  // getRaw の body を JSON として読む小ヘルパ。
  const getJson = async (base, path, headers = {}) => {
    const r = await getRaw(base, path, headers);
    let json = null;
    try { json = JSON.parse(r.body); } catch { /* ignore */ }
    return { ...r, json };
  };

  // D-1. 認証 OFF サーバ: enabled=false（クライアントは素通り）。
  {
    const r = await getJson(BASE_OFF, "/auth/status");
    r.status === 200 && r.json && r.json.enabled === false
      ? ok("D: 認証 OFF → /auth/status enabled=false（クライアント素通り）")
      : fail("D: 認証 OFF の /auth/status が不正: " + r.body);
  }

  // D-2. 認証 ON・未認証（cookie/token 無し）: enabled=true, authenticated=false → ゲート表示相当。
  {
    const r = await getJson(BASE_ON, "/auth/status");
    r.status === 200 && r.json && r.json.enabled === true && r.json.authenticated === false
      ? ok("D: 認証 ON・未認証 → enabled=true, authenticated=false（パスコード画面を出す）")
      : fail("D: 未認証の /auth/status が不正: " + r.body);
  }

  // D-3. 認証 ON・正 token 送信: authenticated=true かつ Set-Cookie(ebi_session; HttpOnly) 発行。
  //      （＝パスコード送信 → cookie 昇格の導線）
  let statusCookie = null;
  {
    const r = await getJson(BASE_ON, "/auth/status?token=" + encodeURIComponent(TOKEN));
    const sc = r.setCookie ?? "";
    const promoted = /ebi_session=/.test(sc) && /HttpOnly/i.test(sc);
    if (r.json && r.json.authenticated === true && promoted) {
      ok("D: 認証 ON・正 token 送信 → authenticated=true かつ cookie 昇格");
      const m = sc.match(/ebi_session=([^;]+)/);
      statusCookie = m ? `ebi_session=${m[1]}` : null;
    } else {
      fail("D: 正 token 送信で昇格しない: authenticated=" + (r.json?.authenticated) + " set-cookie=" + sc);
    }
  }

  // D-4. 認証 ON・誤 token 送信: authenticated=false かつ cookie 発行なし（拒否表示相当）。
  {
    const r = await getJson(BASE_ON, "/auth/status?token=WRONG");
    const noCookie = !r.setCookie || !/ebi_session=/.test(r.setCookie);
    r.json && r.json.authenticated === false && noCookie
      ? ok("D: 認証 ON・誤 token 送信 → authenticated=false・cookie 発行なし（拒否表示）")
      : fail("D: 誤 token 送信が拒否されない: " + r.body + " set-cookie=" + r.setCookie);
  }

  // D-5. 認証 ON・発行済み cookie で問い合わせ: authenticated=true（以後は cookie で認証される）。
  {
    if (!statusCookie) {
      skip("D: 発行済み cookie が取れなかったため cookie 認証確認をスキップ");
    } else {
      const r = await getJson(BASE_ON, "/auth/status", { Cookie: statusCookie });
      r.json && r.json.authenticated === true
        ? ok("D: 認証 ON・発行済み cookie → authenticated=true")
        : fail("D: 発行済み cookie で認証済みにならない: " + r.body);
    }
  }

  // ===== C. A5 起動ガード =====
  console.log("\n--- C. A5 起動ガード（非 loopback + token 未設定 → 起動拒否）---");
  // C-1. 0.0.0.0 + token 未設定 → 非ゼロ終了
  {
    const PORT_GUARD = 8814;
    const srvGuard = startServer({ port: PORT_GUARD, host: "0.0.0.0", tag: "guard" });
    const code = await new Promise((r) => {
      let done = false;
      srvGuard.on("exit", (c) => { if (!done) { done = true; r(c); } });
      setTimeout(() => { if (!done) { done = true; try { srvGuard.kill("SIGKILL"); } catch {} r(null); } }, 4000);
    });
    code !== 0 && code !== null
      ? ok(`A5: EBI_HOST=0.0.0.0 + token 未設定 → 非ゼロ終了（code=${code}）`)
      : fail(`A5 起動ガードが効かない（起動してしまった）: code=${code}`);
  }
  // C-2. 0.0.0.0 + token 設定済 → 起動成功
  {
    const PORT_PUB2 = 8815;
    const srvPub2 = startServer({ port: PORT_PUB2, host: "0.0.0.0", token: TOKEN, tag: "pub2" });
    servers.push(srvPub2);
    await sleep(3000);
    try {
      // loopback からアクセスすれば remoteAddr 免除で 200 になる（起動成功の確認）。
      const r = await fetch(`http://127.0.0.1:${PORT_PUB2}/control/agents`);
      r.status === 200
        ? ok("A5: EBI_HOST=0.0.0.0 + token 設定済 → 起動成功（/control/agents 200）")
        : fail("A5: token 設定済 0.0.0.0 が起動しない: " + r.status);
    } catch (e) {
      fail("A5: token 設定済 0.0.0.0 へ接続できない: " + (e?.message ?? e));
    }
  }

  // ===== D. A6 readonly（閲覧専用）強制 =====
  console.log("\n--- D. A6 readonly（閲覧専用）サーバ強制 ---");
  // 認証 OFF（loopback）だが EBI_READONLY=1。書込み系はサーバ側で拒否・表示系は許可を確認。
  const PORT_RO = 8816;
  const BASE_RO = `http://127.0.0.1:${PORT_RO}`;
  const srvRo = startServer({ port: PORT_RO, readonly: true, tag: "ro" });
  servers.push(srvRo);
  await sleep(3000);

  // D-1. WS input → 拒否 notice が返る（PTY へは書かれない）。
  {
    const msgs = await wsCollect(PORT_RO, { sendMsg: { type: "input", id: "ebi-x", data: "echo pwned\r" } });
    const notice = msgs.find((m) => m.type === "notice" && /閲覧専用/.test(m.text ?? ""));
    notice ? ok("readonly: WS input が拒否され notice が返る") : fail("readonly: WS input が拒否されない（notice 無し）: " + JSON.stringify(msgs));
  }

  // D-2. WS spawn → 拒否。/control/agents の件数が増えないことで実強制を確認。
  {
    const before = JSON.parse((await getRaw(BASE_RO, "/control/agents")).body).agents.length;
    const msgs = await wsCollect(PORT_RO, { sendMsg: { type: "spawn", cwd: tmpDir }, waitMs: 1500 });
    const notice = msgs.find((m) => m.type === "notice" && /閲覧専用/.test(m.text ?? ""));
    const after = JSON.parse((await getRaw(BASE_RO, "/control/agents")).body).agents.length;
    notice && after === before
      ? ok(`readonly: WS spawn が拒否され agent が増えない（${before}→${after}）`)
      : fail(`readonly: WS spawn 拒否が不十分（notice=${!!notice} ${before}→${after}）`);
  }

  // D-3. WS list（表示系）→ 許可され registry が返る。
  {
    const msgs = await wsCollect(PORT_RO, { sendMsg: { type: "list" }, waitMs: 800 });
    const reg = msgs.find((m) => m.type === "registry");
    reg ? ok("readonly: WS list（表示系）は許可され registry が返る") : fail("readonly: WS list が通らない");
  }

  // D-4. 制御API: 状態変更系は 403 / 表示系は 200。
  {
    const spawnPost = await fetch(`${BASE_RO}/control/spawn`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    spawnPost.status === 403 ? ok("readonly: POST /control/spawn が 403") : fail("readonly: POST /control/spawn が 403 でない: " + spawnPost.status);
  }
  {
    const injectPost = await fetch(`${BASE_RO}/control/inject`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: "master", message: "x" }) });
    injectPost.status === 403 ? ok("readonly: POST /control/inject が 403") : fail("readonly: POST /control/inject が 403 でない: " + injectPost.status);
  }
  {
    const r = await getRaw(BASE_RO, "/control/agents");
    r.status === 200 ? ok("readonly: GET /control/agents（表示系）は 200") : fail("readonly: GET /control/agents が 200 でない: " + r.status);
  }

  // D-5. readonly OFF（認証 OFF の従来サーバ）では WS input が notice 拒否されない（従来挙動）。
  {
    const msgs = await wsCollect(PORT_OFF, { sendMsg: { type: "input", id: "ebi-none", data: "x\r" }, waitMs: 800 });
    const notice = msgs.find((m) => m.type === "notice" && /閲覧専用/.test(m.text ?? ""));
    !notice ? ok("readonly OFF: WS input が readonly notice で拒否されない（従来挙動）") : fail("readonly OFF なのに readonly notice が出た");
  }
  // D-6. readonly OFF: POST /control/spawn は 200（従来どおり spawn できる）。
  {
    const r = await fetch(`${BASE_OFF}/control/spawn`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cwd: tmpDir }) });
    r.status === 200 ? ok("readonly OFF: POST /control/spawn は 200（従来どおり）") : fail("readonly OFF: POST /control/spawn が 200 でない: " + r.status);
  }

  await finish();
}

const overall = setTimeout(() => { fail("全体タイムアウト"); finish(); }, 90000);
main().catch(async (e) => { clearTimeout(overall); fail("例外: " + (e?.stack ?? e)); await finish(); });
