import fs from 'node:fs';
import path from 'node:path';
import { sleep, type CdpClient } from './cdp';
import type { Block, ParsedArticle } from './markdown';
import { blocksToHtml } from './publish';

export const LEXICAL_BODY = '[data-article-part="body"][data-lexical-editor="true"]';
const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function lexicalHtml(blocks: Block[]): string {
  return blocksToHtml(blocks)
    .replace(/<h1>/g, '<h2>')
    .replace(/<\/h1>/g, '</h2>')
    // Replace native blocks by their unique serialized placeholder, not arbitrary text.
    .replace(/<p>(XAP-[^<]+)<\/p>/g, (whole, token) => {
      const b = blocks.find((item) => 'token' in item && esc(item.token) === token);
      if (b?.kind === 'code') return `<pre>${esc(b.text)}</pre>`;
      if (b?.kind === 'hr') return '<hr>';
      return whole;
    });
}

export type LexicalSnapshot = {
  title: string;
  blocks: { kind: string; text: string }[];
  links: string[];
  cover: boolean;
  imagesReady: boolean;
};

const clean = (s: string) => s.replace(/\s+/g, '');

export function assertLexicalSnapshot(article: ParsedArticle, s: LexicalSnapshot): void {
  if (s.title.trim() !== article.title.trim()) throw new Error(`Lexical audit: title mismatch (got "${s.title}")`);
  if (!s.imagesReady) throw new Error('Lexical audit: image not loaded');
  if (article.coverImage && !s.cover) throw new Error('Lexical audit: cover missing');
  if (s.blocks.some((b) => b.text.includes('XAP-'))) throw new Error('Lexical audit: placeholder remains');
  if (s.blocks.length !== article.blocks.length) {
    throw new Error(`Lexical audit: blocks ${s.blocks.length}/${article.blocks.length}`);
  }
  article.blocks.forEach((b, i) => {
    const kind =
      b.kind === 'heading'
        ? 'H2'
        : b.kind === 'listitem'
          ? b.ordered
            ? 'OL'
            : 'UL'
          : ({ paragraph: 'P', quote: 'QUOTE', code: 'CODE', hr: 'HR', image: 'IMG' } as Record<string, string>)[b.kind];
    const actual = s.blocks[i]!;
    if (actual.kind !== kind || ('text' in b && clean(actual.text) !== clean(b.text))) {
      throw new Error(
        `Lexical audit: block ${i + 1} expected ${kind} ${'text' in b ? b.text.slice(0, 35) : ''}, got ${actual.kind} ${actual.text.slice(0, 35)}`,
      );
    }
    if ('runs' in b) {
      for (const r of b.runs) {
        if (r.url && !s.links.some((href) => href === r.url || href.includes(r.url!))) {
          throw new Error(`Lexical audit: link missing ${r.url}`);
        }
      }
    }
  });
}

export const lexicalSnapshotExpr = `(() => {
  const c = document.querySelector('${LEXICAL_BODY}');
  if (!c) throw new Error('Lexical editor missing');
  const blocks = [];
  const text = (e) => e.innerText || '';
  for (const e of c.children) {
    const t = e.tagName;
    if (t === 'UL' || t === 'OL') {
      for (const li of e.children) blocks.push({ kind: t, text: text(li) });
      continue;
    }
    const kind = /^H[1-6]$/.test(t)
      ? 'H2'
      : t === 'BLOCKQUOTE'
        ? 'QUOTE'
        : t === 'CODE' || t === 'PRE'
          ? 'CODE'
          : t === 'HR'
            ? 'HR'
            : e.querySelector('img')
              ? 'IMG'
              : 'P';
    if (kind === 'P' && !text(e).trim()) continue;
    blocks.push({ kind, text: kind === 'IMG' ? '' : text(e) });
  }
  const titleEl =
    document.querySelector('textarea[data-article-part="title"]') ||
    document.querySelector('textarea[placeholder="添加标题"]') ||
    document.querySelector('textarea[placeholder="Add a title"]') ||
    document.querySelector('textarea[name="Article Title"]') ||
    document.querySelector('textarea[name="文章标题"]');
  const title = titleEl ? (titleEl.value || '') : '';
  const images = [...c.querySelectorAll('img')];
  const cover = [...document.querySelectorAll('img')].some(
    (e) =>
      !c.contains(e) &&
      (/封面|cover/i.test(e.alt || '') ||
        !!e.closest('[data-article-part="cover"]') ||
        (/pbs\\.twimg\\.com\\/media\\//.test(e.src || '') && e.naturalWidth > 200)),
  );
  return {
    title,
    blocks,
    links: [...c.querySelectorAll('a[href]')].map((e) => e.getAttribute('href') || ''),
    cover,
    imagesReady: images.every((e) => e.complete && e.naturalWidth > 0),
  };
})()`;

export function selectLexicalTokenExpr(token: string): string {
  return `(() => {
    const c = document.querySelector('${LEXICAL_BODY}');
    if (!c) return false;
    c.focus();
    const tok = ${JSON.stringify(token)};
    const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      const t = n.textContent || '';
      const idx = t.indexOf(tok);
      if (idx >= 0) {
        if (n.parentElement) n.parentElement.scrollIntoView({ block: 'center' });
        const r = document.createRange();
        r.setStart(n, idx);
        r.setEnd(n, idx + tok.length);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
        return s.toString() === tok;
      }
    }
    return false;
  })()`;
}

async function pasteHtml(client: CdpClient, html: string, expectedMinChildren: number): Promise<void> {
  await client.eval(
    `(() => {
      const c = document.querySelector('${LEXICAL_BODY}');
      c.focus();
      const d = new DataTransfer();
      d.setData('text/html', ${JSON.stringify(html)});
      return c.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
    })()`,
  );
  await client
    .waitFor(
      `(() => { const c = document.querySelector('${LEXICAL_BODY}'); return !!c && c.children.length >= ${Math.max(1, expectedMinChildren)}; })()`,
      20_000,
      300,
    )
    .catch(() => false);
  await sleep(2000);
}

async function waitForLexicalSaved(client: CdpClient): Promise<void> {
  await sleep(4000);
  await client
    .waitFor(
      `(() => { const t = document.body?.innerText || ''; return /已保存|Saved/i.test(t) && !/正在保存|Saving/i.test(t); })()`,
      25_000,
      500,
    )
    .catch(() => false);
  await sleep(3000);
}

export async function assembleLexical(
  client: CdpClient,
  article: ParsedArticle,
  finishOnly = false,
): Promise<void> {
  const url = await client.eval<string>('location.href');
  const id = url.match(/edit\/(\d+)/)?.[1];
  if (!id) throw new Error('Lexical draft ID missing');
  console.log(`[lexical] detected new editor; draft ${id}`);
  if (!finishOnly) {
    const length = await client.eval<number>(
      `((document.querySelector('${LEXICAL_BODY}')?.innerText || '').trim()).length`,
    );
    if (length > 0) throw new Error(`Lexical new draft is not empty (${length} chars); refusing to overwrite`);

    const html = lexicalHtml(article.blocks);
    await pasteHtml(client, html, Math.min(article.blocks.length, 5));

    const images = article.blocks.filter((b): b is Extract<Block, { kind: 'image' }> => b.kind === 'image');
    for (const [i, b] of [...images].reverse().entries()) {
      if ((await client.eval<string>('location.href')) !== url) {
        throw new Error('Lexical draft changed during upload');
      }
      const selected = await client.eval<boolean>(selectLexicalTokenExpr(b.token));
      if (!selected) throw new Error(`Lexical image token not found: ${b.token}`);
      await sleep(250);
      // File paste uses Lexical's normal media uploader and selected insertion position.
      const mime = /\.jpe?g$/i.test(b.path)
        ? 'image/jpeg'
        : /\.webp$/i.test(b.path)
          ? 'image/webp'
          : /\.gif$/i.test(b.path)
            ? 'image/gif'
            : 'image/png';
      const data = fs.readFileSync(b.path).toString('base64');
      const before = await client.eval<number>(
        `document.querySelector('${LEXICAL_BODY}').querySelectorAll('img').length`,
      );
      await client.eval(
        `(() => {
          const c = document.querySelector('${LEXICAL_BODY}');
          const d = new DataTransfer();
          d.items.add(new File([Uint8Array.from(atob(${JSON.stringify(data)}), (v) => v.charCodeAt(0))], ${JSON.stringify(path.basename(b.path))}, { type: ${JSON.stringify(mime)} }));
          c.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
          return true;
        })()`,
      );
      if (
        !(await client.waitFor(
          `document.querySelector('${LEXICAL_BODY}').querySelectorAll('img').length === ${before + 1}`,
          45_000,
        ))
      ) {
        throw new Error(`Lexical image upload failed ${b.path}`);
      }
      // Some Lexical media commands insert after selected text rather than replacing it.
      const remaining = await client.eval<boolean>(
        `(document.querySelector('${LEXICAL_BODY}')?.innerText || '').includes(${JSON.stringify(b.token)})`,
      );
      if (remaining) {
        await client.eval(selectLexicalTokenExpr(b.token));
        await sleep(200);
        await client.pressKey(8, 'Backspace', 'Backspace');
      }
      await sleep(1500);
      console.log(`[lexical] image ${i + 1}/${images.length}`);
    }

    if (article.coverImage) {
      const evalRes = await client.send<{ result: { objectId?: string } }>('Runtime.evaluate', {
        expression: `document.querySelector('input[type="file"][aria-hidden="true"], input[data-testid="fileInput"], input[type="file"][accept*="image"]')`,
        returnByValue: false,
      });
      const objectId = evalRes.result.objectId;
      if (!objectId) throw new Error('Lexical cover input missing');
      await client.send('DOM.setFileInputFiles', { files: [article.coverImage], objectId });
      // Click Apply if X opens a crop confirmation modal for the cover image.
      const hasApply = await client
        .waitFor(`!!document.querySelector('[data-testid="applyButton"]')`, 3500, 250)
        .catch(() => false);
      if (hasApply) {
        await client.eval(`document.querySelector('[data-testid="applyButton"]')?.click(); true`);
        await sleep(1500);
      } else {
        await sleep(3500);
      }
    }
  }

  const check = async () => {
    const snap = await client.eval<LexicalSnapshot>(lexicalSnapshotExpr);
    assertLexicalSnapshot(article, snap);
    console.log(
      `[lexical audit] title, ${snap.blocks.length} ordered blocks, complete text, links, images and cover passed`,
    );
  };
  await check();
  await waitForLexicalSaved(client);
  await client.navigate('https://x.com/compose/articles');
  const link = `a[href="/compose/articles/edit/${id}"]`;
  if (!(await client.waitFor(`!!document.querySelector(${JSON.stringify(link)})`, 60_000))) {
    throw new Error('Lexical saved draft absent from list');
  }
  await client.eval(
    `(() => { const a = document.querySelector(${JSON.stringify(link)}); if (a) { a.scrollIntoView({ block: 'center' }); a.click(); return true; } return false; })()`,
  );
  if (
    !(await client.waitFor(
      `location.href.endsWith('/edit/${id}') && !!document.querySelector('${LEXICAL_BODY}')`,
      60_000,
    ))
  ) {
    throw new Error('Lexical saved draft did not reopen');
  }
  await sleep(4000);
  await check();
  console.log(`\n✓ Draft ready (NOT published): ${url}`);
}
