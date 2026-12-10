import type { ViewerRecord } from "../shared/protocol.ts";
import { parseMarkdown, type MdBlock, type MdInline } from "./markdown.ts";
import { findLocalPaths, wholeCodeAsPath } from "../shared/localPath.ts";
import { pathLinkElement, revealPathEnabled } from "./pathLink.ts";

/**
 * viewer（読み取り専用の md/txt/画像プレビュー）パネル。
 * REGISTRY の viewer 行を選んだときにメイン領域へ描画する DOM。
 * Dashboard と同じく setVisible()/update() インターフェースを持ち、master-detail の 1 枚として出す。
 *
 * XSS 安全: markdown は自前パーサ（markdown.ts）で AST 化し、テキストは **必ず textContent** で
 * 挿入する。innerHTML には生コンテンツを一切入れない（md 中の HTML タグは文字列として表示される）。
 * 画像（format="image"）は content に載っていない。サーバの読み取り専用配信
 * `GET /control/viewer-file?id=<viewer id>` を <img src> で参照する（src は id だけで組み立て、
 * パスは一切載せない）。
 */
export class Viewer {
  private current: ViewerRecord | null = null;
  /** 最後に描いた record（同じ中身なら描き直さない＝読んでいる位置を保つ）。undefined は未描画。 */
  private rendered: ViewerRecord | null | undefined = undefined;
  /** viewer ごとの読んでいた位置（別の viewer へ移って戻ったときに戻す。メモリのみ）。 */
  private readonly scrollById = new Map<string, number>();

  constructor(
    private readonly el: HTMLElement,
    /** ✗（閉じる）押下時に呼ぶ。closeViewer をサーバへ送る配線に使う。 */
    private readonly onClose: (id: string) => void,
  ) {}

  /** 表示/非表示を切り替える。表示中の viewer を渡すと内容も反映する。 */
  setVisible(visible: boolean, record?: ViewerRecord | null): void {
    this.el.hidden = !visible;
    if (!visible) return;
    if (record !== undefined) this.current = record;
    this.renderIfChanged();
  }

  /** 現在表示中の viewer を差し替えて再描画する（表示中のみ）。 */
  update(record: ViewerRecord | null): void {
    this.current = record;
    if (!this.el.hidden) this.renderIfChanged();
  }

  /**
   * 中身が変わったときだけ描き直す。registry / viewers を受けるたびに setVisible / update が
   * 呼ばれるので、毎回 render() すると `.viewer-body` が入れ替わって先頭へ戻ってしまう。
   * 描き直すときは、離れる viewer の位置を覚えておき、描いた viewer に覚えた位置があれば戻す
   *（別の viewer を開いて閉じた後や、同じ viewer の内容が変わったときも読んでいた所に居られる）。
   */
  private renderIfChanged(): void {
    const prev = this.rendered;
    const next = this.current;
    if (prev !== undefined && !viewerNeedsRender(prev, next)) return;
    const prevBody = this.bodyEl();
    if (prev && prevBody) this.scrollById.set(prev.id, prevBody.scrollTop);
    this.render();
    this.rendered = next;
    const saved = next ? this.scrollById.get(next.id) : undefined;
    const body = this.bodyEl();
    if (saved !== undefined && body) body.scrollTop = saved;
  }

  private bodyEl(): HTMLElement | null {
    return this.el.querySelector<HTMLElement>(".viewer-body");
  }

  /** パネル全体を描画する。 */
  private render(): void {
    this.el.innerHTML = "";
    const rec = this.current;
    if (!rec) {
      const empty = document.createElement("p");
      empty.className = "viewer-empty";
      empty.textContent = "viewer が選択されていません。";
      this.el.appendChild(empty);
      return;
    }

    // ヘッダ: タイトル＋パス＋✗。
    const head = document.createElement("div");
    head.className = "viewer-head";

    const titleWrap = document.createElement("div");
    titleWrap.className = "viewer-title-wrap";
    const title = document.createElement("span");
    title.className = "viewer-title";
    title.textContent = `${rec.format === "image" ? "🖼" : "📄"} ${rec.title}`;
    const pathEl = document.createElement("span");
    pathEl.className = "viewer-path";
    pathEl.textContent = rec.path;
    pathEl.title = rec.path;
    titleWrap.append(title, pathEl);

    const closeBtn = document.createElement("button");
    closeBtn.className = "viewer-close";
    closeBtn.textContent = "✕";
    closeBtn.title = "この viewer を閉じる";
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.onClose(rec.id);
    });

    head.append(titleWrap, closeBtn);

    // 本文。
    const body = document.createElement("div");
    body.className = "viewer-body";
    if (rec.format === "image") {
      // 画像はバイト列をサーバから直接取る（openedAt を付けて開き直し時のキャッシュを避ける）。
      body.classList.add("image");
      const img = document.createElement("img");
      img.className = "viewer-img";
      img.alt = rec.title;
      img.src = `/control/viewer-file?id=${encodeURIComponent(rec.id)}&t=${rec.openedAt ?? 0}`;
      img.addEventListener("error", () => {
        // 配信に失敗（削除済み・許可ルート外へ移動など）したら壊れアイコンではなく理由を出す。
        img.remove();
        const err = document.createElement("p");
        err.className = "viewer-empty";
        err.textContent = "画像を読み込めませんでした（ファイルが移動/削除された可能性があります）。";
        body.appendChild(err);
      });
      body.appendChild(img);
    } else if (rec.format === "txt") {
      // .txt は等幅の生テキスト（textContent で安全に）。
      const pre = document.createElement("pre");
      pre.className = "viewer-txt";
      pre.textContent = rec.content;
      body.appendChild(pre);
    } else {
      body.classList.add("md");
      renderMarkdownInto(body, rec.content);
    }

    this.el.append(head, body);
  }
}

/** 描いたもの（prev）と表示したいもの（next）で描き直しが要るか（表示に出る欄のどれかが違えば要る）。 */
export function viewerNeedsRender(prev: ViewerRecord | null, next: ViewerRecord | null): boolean {
  if (prev === next) return false;
  if (!prev || !next) return true;
  return (
    prev.id !== next.id ||
    prev.openedAt !== next.openedAt ||
    prev.format !== next.format ||
    prev.title !== next.title ||
    prev.path !== next.path ||
    prev.content !== next.content
  );
}

/** renderMarkdownInto のオプション。 */
export interface RenderMarkdownOptions {
  /**
   * 文中・コード中のローカルのフルパス（/Users/…）を「押すと Finder で開く」リンクにするか
   * （チャットの master の発言・TODO の詳細だけ。サーバが許した接続でなければ何もしない）。
   */
  pathLinks?: boolean;
}

/** 描画中だけ立てる「パスをリンクにする」フラグ（renderMarkdownInto は同期なので安全）。 */
let linkPaths = false;

/** markdown 文字列を AST 化し、el 配下へ安全な DOM として構築する。 */
export function renderMarkdownInto(el: HTMLElement, src: string, opts: RenderMarkdownOptions = {}): void {
  const prev = linkPaths;
  linkPaths = opts.pathLinks === true && revealPathEnabled();
  try {
    for (const block of parseMarkdown(src)) {
      el.appendChild(buildBlock(block));
    }
  } finally {
    linkPaths = prev;
  }
}

/** 文字列を、パスの部分だけリンクにしたノード列へ（パスが無ければテキストノード 1 個）。 */
function textWithPaths(text: string): Node {
  if (!linkPaths) return document.createTextNode(text);
  const spans = findLocalPaths(text);
  if (spans.length === 0) return document.createTextNode(text);
  const frag = document.createDocumentFragment();
  let pos = 0;
  for (const sp of spans) {
    if (sp.start > pos) frag.appendChild(document.createTextNode(text.slice(pos, sp.start)));
    frag.appendChild(pathLinkElement(text.slice(sp.start, sp.end), sp.path));
    pos = sp.end;
  }
  if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
  return frag;
}

/** ブロック AST → 要素。 */
function buildBlock(block: MdBlock): HTMLElement {
  switch (block.type) {
    case "heading": {
      const level = Math.min(Math.max(block.level, 1), 6);
      const h = document.createElement(`h${level}`);
      appendInline(h, block.children);
      return h;
    }
    case "paragraph": {
      const p = document.createElement("p");
      appendInline(p, block.children);
      return p;
    }
    case "code": {
      const pre = document.createElement("pre");
      pre.className = "md-code";
      const code = document.createElement("code");
      if (block.lang) code.dataset.lang = block.lang;
      code.appendChild(textWithPaths(block.value)); // 生テキスト（テキストノードで安全）。
      pre.appendChild(code);
      return pre;
    }
    case "list": {
      const list = document.createElement(block.ordered ? "ol" : "ul");
      for (const item of block.items) {
        const li = document.createElement("li");
        appendInline(li, item);
        list.appendChild(li);
      }
      return list;
    }
    case "blockquote": {
      const bq = document.createElement("blockquote");
      for (const inner of block.children) bq.appendChild(buildBlock(inner));
      return bq;
    }
    case "hr":
      return document.createElement("hr");
    case "table": {
      const table = document.createElement("table");
      table.className = "md-table";
      const thead = document.createElement("thead");
      const htr = document.createElement("tr");
      for (const cell of block.header) {
        const th = document.createElement("th");
        appendInline(th, cell);
        htr.appendChild(th);
      }
      thead.appendChild(htr);
      table.appendChild(thead);
      const tbody = document.createElement("tbody");
      for (const row of block.rows) {
        const tr = document.createElement("tr");
        for (const cell of row) {
          const td = document.createElement("td");
          appendInline(td, cell);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      return table;
    }
  }
}

/** インライン AST 配列を親要素へ追加する（テキストは常に textContent 相当で安全）。 */
function appendInline(parent: HTMLElement, nodes: MdInline[]): void {
  for (const node of nodes) {
    parent.appendChild(buildInline(node));
  }
}

/** インライン AST 1 件 → Node。 */
function buildInline(node: MdInline): Node {
  switch (node.type) {
    case "text":
      // 生 HTML タグ等もここに来る。テキストノードなので実行されず文字列表示になる。
      return textWithPaths(node.value);
    case "code": {
      const code = document.createElement("code");
      code.className = "md-inline-code";
      // 中身が丸ごと 1 本のパスなら空白入りでも全体をリンクに（`/Users/x/My Folder`）。
      const whole = linkPaths ? wholeCodeAsPath(node.value) : null;
      if (whole) code.appendChild(pathLinkElement(node.value, whole));
      else code.appendChild(textWithPaths(node.value));
      return code;
    }
    case "strong": {
      const strong = document.createElement("strong");
      appendInline(strong, node.children);
      return strong;
    }
    case "em": {
      const em = document.createElement("em");
      appendInline(em, node.children);
      return em;
    }
    case "link": {
      const a = document.createElement("a");
      // href は属性としてセットするが、テキストは textContent。javascript: 等のスキームは弾く。
      a.href = safeHref(node.href);
      a.textContent = node.text || node.href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      // href をツールチップにも出す（クリック遷移前に確認できるように）。
      a.title = node.href;
      return a;
    }
  }
}

/**
 * リンク href の安全化。http/https/mailto/相対・アンカーのみ許可し、
 * javascript: 等の危険スキームは無効化（"#" に置換）する。
 */
function safeHref(href: string): string {
  const trimmed = href.trim();
  if (/^(https?:|mailto:|#|\/|\.\/|\.\.\/)/i.test(trimmed)) return trimmed;
  // スキーム付き（`foo:`）で許可リスト外なら無効化。スキーム無し（相対）は許可。
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return "#";
  return trimmed;
}
