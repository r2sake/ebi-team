// 発言の文字列から「母艦のローカルのフルパス（/Users/… で始まるもの）」を見つける純関数。
//
// チャットの master の発言・TODO の詳細に書かれたパスを押せるようにする（押すと Finder で開く）
// ための前段。DOM 非依存（Node の単体テストから import する）。
//
// 切り方:
// - 空白（全角空白含む）・句読点（、。，．）・括弧（（）()「」『』【】[]<>）・引用符で切る。
// - 末尾の `.` `,` `:` `;` `!` `?` `…` は文の区切りとみなして外す（`…/a.md.` → `…/a.md`）。
// - インラインコードの中身が丸ごと 1 本のパスなら、空白入りでもその全体を 1 本とみなす
//   （`/Users/x/My Folder` のように書かれた場合。素の文では空白で切る）。

/** 見つけた 1 本。start/end は元の文字列上の位置（end は排他的）。 */
export interface LocalPathSpan {
  start: number;
  end: number;
  path: string;
}

/** パスの終わりとみなす文字（この文字の直前で切る）。 */
const STOP = "\\s\\u3000、。，．,（）()「」『』【】\\[\\]<>\"'`|*";
const PATH_RE = new RegExp(`/Users/[^${STOP}]+`, "g");
/** 末尾から外す区切り文字。 */
const TRAILING = /[.,:;!?…]+$/;

/** text の中のローカルのフルパスを、出てきた順に返す。 */
export function findLocalPaths(text: string): LocalPathSpan[] {
  const out: LocalPathSpan[] = [];
  PATH_RE.lastIndex = 0;
  for (let m = PATH_RE.exec(text); m; m = PATH_RE.exec(text)) {
    const start = m.index;
    // `foo/Users/x` のように別の語の途中から始まるものは拾わない（直前が英数字や / なら除外）。
    if (start > 0 && /[A-Za-z0-9_\-./~]/.test(text[start - 1])) continue;
    const path = m[0].replace(TRAILING, "");
    // `/Users/` だけ（中身なし）は対象外。
    if (path.length <= "/Users/".length) continue;
    out.push({ start, end: start + path.length, path });
  }
  return out;
}

/**
 * インラインコードの中身が丸ごと 1 本のパスか。そうならそのパス（前後の空白は除く）を返す。
 * 空白入りのパスを書く時はインラインコードで囲むのが普通なので、そこだけ空白を許す。
 */
export function wholeCodeAsPath(value: string): string | null {
  const v = value.trim();
  if (!v.startsWith("/Users/") || v.length <= "/Users/".length) return null;
  if (/[\n\r\t]/.test(v)) return null;
  return v;
}
