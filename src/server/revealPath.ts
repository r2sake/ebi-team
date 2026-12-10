// チャットの発言に書かれたローカルのパスを、この mac の Finder で開く（ボスの UI 操作だけ）。
//
// 経路: 画面でパスを押す → WS `revealPath` → index.ts（ローカルのブラウザの接続だけ通す）→ ここ。
//
// 守り:
// - 許可ルートは open_viewer / chat_image と同じ（既定 $HOME/workspace・EBI_VIEWER_ROOTS）。
// - パスは絶対パスだけ受ける。realpath で実体に直してから許可ルートの包含を判定する
//   （`../` で外へ出るもの・シンボリックリンクで外へ出るものを拒む）。
// - 実在しないパスは開かずに知らせる。
// - シェルを通さない。execFile に引数の配列で渡す（フォルダ → `open <dir>`、ファイル → `open -R <file>`）。
//   渡すのは realpath 済みの絶対パス（必ず `/` で始まる）なので、オプションと取り違えられない。

import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, normalize, sep } from "node:path";

/** 検証エラー（画面に短く出す文言を持つ）。 */
export class RevealPathError extends Error {}

/** 開き方。dir → open <path>、file → open -R <path>（入っているフォルダでそのファイルを選ぶ）。 */
export interface RevealTarget {
  realPath: string;
  kind: "dir" | "file";
}

async function realRootsOf(roots: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const r of roots) {
    try {
      out.push(await realpath(r));
    } catch {
      // 存在しないルートは飛ばす。
    }
  }
  return out;
}

/** パスを検証して、開く実体と種類を返す。失敗は RevealPathError。 */
export async function resolveRevealPath(rawPath: unknown, roots: string[]): Promise<RevealTarget> {
  if (typeof rawPath !== "string" || rawPath.trim() === "") {
    throw new RevealPathError("パスが空です");
  }
  const p = rawPath.trim();
  if (p.length > 4096 || p.includes("\0")) throw new RevealPathError("パスが不正です");
  if (!isAbsolute(p)) throw new RevealPathError("フルパスではありません");

  let real: string;
  try {
    real = await realpath(normalize(p));
  } catch {
    throw new RevealPathError("見つかりません");
  }
  const realRoots = await realRootsOf(roots);
  if (!realRoots.some((r) => real === r || real.startsWith(r + sep))) {
    throw new RevealPathError("許可された場所の外です");
  }
  const st = await stat(real);
  if (st.isDirectory()) return { realPath: real, kind: "dir" };
  if (st.isFile()) return { realPath: real, kind: "file" };
  throw new RevealPathError("フォルダでもファイルでもありません");
}

/** `open` に渡す引数（純関数・テスト用に分けてある）。 */
export function openArgsFor(target: RevealTarget): string[] {
  return target.kind === "dir" ? [target.realPath] : ["-R", target.realPath];
}

/** 実際に macOS の open を呼ぶ関数の型（テストで差し替える）。 */
export type OpenRunner = (args: string[]) => Promise<void>;

/** 既定の runner: /usr/bin/open を引数の配列で呼ぶ（シェルを通さない）。 */
export const defaultOpenRunner: OpenRunner = (args) =>
  new Promise((resolveP, reject) => {
    execFile("/usr/bin/open", args, { timeout: 10_000 }, (err) => {
      if (err) reject(new RevealPathError("Finder で開けませんでした"));
      else resolveP();
    });
  });

/** 検証して開く。成功時は開いた種類を返す。 */
export async function revealInFinder(
  rawPath: unknown,
  roots: string[],
  run: OpenRunner = defaultOpenRunner,
): Promise<RevealTarget> {
  if (process.platform !== "darwin" && run === defaultOpenRunner) {
    throw new RevealPathError("この機能は mac でだけ使えます");
  }
  const target = await resolveRevealPath(rawPath, roots);
  await run(openArgsFor(target));
  return target;
}
