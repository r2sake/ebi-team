// 発言中のパスを押して Finder で開く機能のテスト。
// - パスの見つけ方（src/shared/localPath.ts・markdown の分断防止）
// - サーバの検証（src/server/revealPath.ts）: 許可ルートの外・../・シンボリックリンク・空白・日本語・実在しない
//
// 実行: node --import tsx --test test/revealPath.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findLocalPaths, wholeCodeAsPath } from "../src/shared/localPath.ts";
import { parseInline } from "../src/client/markdown.ts";
import {
  resolveRevealPath,
  revealInFinder,
  openArgsFor,
  RevealPathError,
} from "../src/server/revealPath.ts";

const paths = (s: string) => findLocalPaths(s).map((p) => p.path);

// ---- パスの見つけ方 ----

test("findLocalPaths: 素のフルパスを拾い、位置も返す", () => {
  const s = "**フォルダ**: /Users/yoimaro/workspace/foo を見て";
  const r = findLocalPaths(s);
  assert.equal(r.length, 1);
  assert.equal(r[0].path, "/Users/yoimaro/workspace/foo");
  assert.equal(s.slice(r[0].start, r[0].end), r[0].path);
});

test("findLocalPaths: 句読点・括弧・空白で切る", () => {
  assert.deepEqual(paths("保存先は /Users/a/b/c.md。"), ["/Users/a/b/c.md"]);
  assert.deepEqual(paths("（/Users/a/b）と（/Users/a/c）"), ["/Users/a/b", "/Users/a/c"]);
  assert.deepEqual(paths("「/Users/a/b」、/Users/a/d、"), ["/Users/a/b", "/Users/a/d"]);
  assert.deepEqual(paths("(/Users/a/b) [x](y)"), ["/Users/a/b"]);
  assert.deepEqual(paths("/Users/a/My Folder/x"), ["/Users/a/My"]);
  assert.deepEqual(paths("/Users/a/b　次"), ["/Users/a/b"]);
});

test("findLocalPaths: 末尾の文の区切り（. , : 等）は外す・拡張子の . は残す", () => {
  assert.deepEqual(paths("見て /Users/a/b.md."), ["/Users/a/b.md"]);
  assert.deepEqual(paths("/Users/a/b: ここ"), ["/Users/a/b"]);
  assert.deepEqual(paths("/Users/a/dir/, 次"), ["/Users/a/dir/"]);
});

test("findLocalPaths: 日本語のパス・_ 入りのパス", () => {
  assert.deepEqual(paths("画像は /Users/a/画像/立ち絵_01.png です"), ["/Users/a/画像/立ち絵_01.png"]);
});

test("findLocalPaths: 別の語の途中・/Users/ だけ・ほかの場所は拾わない", () => {
  assert.deepEqual(paths("http://x/Users/a/b"), []);
  assert.deepEqual(paths("foo/Users/a"), []);
  assert.deepEqual(paths("/Users/ だけ"), []);
  assert.deepEqual(paths("/tmp/a と /etc/passwd"), []);
});

test("wholeCodeAsPath: インラインコードが丸ごとパスなら空白入りでも 1 本", () => {
  assert.equal(wholeCodeAsPath("/Users/a/My Folder"), "/Users/a/My Folder");
  assert.equal(wholeCodeAsPath(" /Users/a/b "), "/Users/a/b");
  assert.equal(wholeCodeAsPath("cd /Users/a/b"), null);
  assert.equal(wholeCodeAsPath("/Users/a\n/Users/b"), null);
});

test("parseInline: パスの中の _ を強調と取り違えて分断しない", () => {
  const nodes = parseInline("先 /Users/a/x_y_z/2026_a_b.md と _強調_");
  assert.deepEqual(nodes[0], { type: "text", value: "先 /Users/a/x_y_z/2026_a_b.md と " });
  assert.equal(nodes[1].type, "em");
});

test("parseInline: 太字の中のパス・コードの中のパスは従来どおり", () => {
  const nodes = parseInline("**/Users/a/b** と `/Users/a/c`");
  assert.equal(nodes[0].type, "strong");
  assert.deepEqual(nodes[2], { type: "code", value: "/Users/a/c" });
});

// ---- サーバの検証 ----

async function fixture() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "reveal-")));
  const root = join(base, "root");
  const outside = join(base, "outside");
  await mkdir(join(root, "sub dir with space"), { recursive: true });
  await mkdir(join(root, "日本語フォルダ"), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(root, "a.md"), "x");
  await writeFile(join(root, "日本語フォルダ", "メモ.md"), "x");
  await writeFile(join(outside, "secret.txt"), "x");
  await symlink(outside, join(root, "link-out"));
  await symlink(join(root, "sub dir with space"), join(root, "link-in"));
  return { base, root, outside, cleanup: () => rm(base, { recursive: true, force: true }) };
}

test("resolveRevealPath: フォルダは dir・ファイルは file（open / open -R）", async () => {
  const f = await fixture();
  try {
    const d = await resolveRevealPath(f.root, [f.root]);
    assert.deepEqual(d, { realPath: f.root, kind: "dir" });
    assert.deepEqual(openArgsFor(d), [f.root]);
    const file = await resolveRevealPath(join(f.root, "a.md"), [f.root]);
    assert.equal(file.kind, "file");
    assert.deepEqual(openArgsFor(file), ["-R", join(f.root, "a.md")]);
  } finally {
    await f.cleanup();
  }
});

test("resolveRevealPath: 空白入り・日本語のパスも開ける", async () => {
  const f = await fixture();
  try {
    const sp = await resolveRevealPath(join(f.root, "sub dir with space"), [f.root]);
    assert.equal(sp.realPath, join(f.root, "sub dir with space"));
    const jp = await resolveRevealPath(join(f.root, "日本語フォルダ", "メモ.md"), [f.root]);
    assert.equal(jp.kind, "file");
    assert.equal(jp.realPath, join(f.root, "日本語フォルダ", "メモ.md"));
  } finally {
    await f.cleanup();
  }
});

test("resolveRevealPath: 許可ルートの外・../ で外へ出るものを拒む", async () => {
  const f = await fixture();
  try {
    await assert.rejects(resolveRevealPath(f.outside, [f.root]), RevealPathError);
    await assert.rejects(resolveRevealPath(join(f.root, "..", "outside", "secret.txt"), [f.root]), /許可された場所の外/);
    await assert.rejects(resolveRevealPath(join(f.root, "sub dir with space", "..", ".."), [f.root]), /許可された場所の外/);
  } finally {
    await f.cleanup();
  }
});

test("resolveRevealPath: シンボリックリンクで外へ出るものは拒み、内側を指すものは通す", async () => {
  const f = await fixture();
  try {
    await assert.rejects(resolveRevealPath(join(f.root, "link-out"), [f.root]), /許可された場所の外/);
    await assert.rejects(resolveRevealPath(join(f.root, "link-out", "secret.txt"), [f.root]), /許可された場所の外/);
    const inside = await resolveRevealPath(join(f.root, "link-in"), [f.root]);
    assert.equal(inside.realPath, join(f.root, "sub dir with space"));
  } finally {
    await f.cleanup();
  }
});

test("resolveRevealPath: 実在しない・相対・空・NUL 入りは拒む", async () => {
  const f = await fixture();
  try {
    await assert.rejects(resolveRevealPath(join(f.root, "nope"), [f.root]), /見つかりません/);
    await assert.rejects(resolveRevealPath("root/a.md", [f.root]), /フルパスではありません/);
    await assert.rejects(resolveRevealPath("", [f.root]), RevealPathError);
    await assert.rejects(resolveRevealPath(123, [f.root]), RevealPathError);
    await assert.rejects(resolveRevealPath(`${f.root}/a\0.md`, [f.root]), RevealPathError);
  } finally {
    await f.cleanup();
  }
});

test("revealInFinder: 検証を通ったものだけ runner に引数の配列で渡す", async () => {
  const f = await fixture();
  try {
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
    };
    const tricky = join(f.root, "sub dir with space");
    await revealInFinder(tricky, [f.root], run);
    await assert.rejects(revealInFinder(f.outside, [f.root], run), RevealPathError);
    assert.deepEqual(calls, [[tricky]]);
  } finally {
    await f.cleanup();
  }
});
