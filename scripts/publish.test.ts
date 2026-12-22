import { describe, expect, test } from 'bun:test';
import { assertAuditPassed, assertCheckpointPreserved, blocksToHtml, checkpointSnapshotExpr, chunkBlocks, convertTablesToText, detectImageMime, parseArgs, reopenDraftFromList, selectTokenExpr } from './publish';
import type { Block } from './markdown';

describe('rich HTML assembly regressions', () => {
  test('separates adjacent unordered and ordered lists', () => {
    const blocks: Block[] = [
      { kind: 'listitem', ordered: false, text: 'A', runs: [{ text: 'A' }], token: 'XAP-L-1-PLACEHOLDER' },
      { kind: 'listitem', ordered: false, text: 'B', runs: [{ text: 'B' }], token: 'XAP-L-2-PLACEHOLDER' },
      { kind: 'listitem', ordered: true, text: 'C', runs: [{ text: 'C' }], token: 'XAP-L-3-PLACEHOLDER' },
    ];

    expect(blocksToHtml(blocks)).toBe('<ul><li>A</li><li>B</li></ul><ol><li>C</li></ol>');
  });

  test('uses rich HTML by default and keeps an explicit legacy escape hatch', () => {
    expect(parseArgs(['article.md']).pasteHtml).toBe(true);
    expect(parseArgs(['article.md', '--legacy-inline']).pasteHtml).toBe(false);
  });
});

describe('table text instead of screenshots', () => {
  test('expands a table into copyable labeled rows without creating image tokens', () => {
    const blocks: Block[] = [
      { kind: 'paragraph', text: 'Before', runs: [{ text: 'Before' }] },
      {
        kind: 'table',
        rows: [['工具', '价格'], ['**Eden**', '[免费](https://example.com)'], ['Other', '']],
        raw: ['| 工具 | 价格 |', '| --- | --- |', '| **Eden** | [免费](https://example.com) |', '| Other | |'],
        token: 'XAP-TBL-1-PLACEHOLDER',
      },
      { kind: 'paragraph', text: 'After', runs: [{ text: 'After' }] },
    ];
    convertTablesToText({ blocks });
    expect(blocks.map(b => b.kind)).toEqual(['paragraph', 'paragraph', 'paragraph', 'paragraph']);
    expect(blocks[1]).toMatchObject({ text: '第 1 行｜工具：Eden；价格：免费' });
    expect(blocks[2]).toMatchObject({ text: '第 2 行｜工具：Other；价格：' });
    if (blocks[1]?.kind === 'paragraph') {
      expect(blocks[1].runs.some(r => r.bold && r.text === 'Eden')).toBe(true);
      expect(blocks[1].runs.some(r => r.url === 'https://example.com' && r.text === '免费')).toBe(true);
    }
    expect(blocksToHtml(blocks)).not.toContain('XAP-TBL-');
    expect(blocksToHtml(blocks)).not.toContain('<img');
    expect(blocksToHtml(blocks)).not.toContain('<table');
  });

  test('keeps header-only table content', () => {
    const blocks: Block[] = [{ kind: 'table', rows: [['A', 'B']], raw: ['| A | B |'], token: 'XAP-TBL-1-PLACEHOLDER' }];
    convertTablesToText({ blocks });
    expect(blocks).toMatchObject([{ kind: 'paragraph', text: '表格列｜A；B' }]);
  });
});

describe('audit gate', () => {
  test('rejects an incomplete draft instead of reporting ready', () => {
    expect(() => assertAuditPassed(false, 'https://x.com/compose/articles/edit/123')).toThrow(
      'Draft audit failed',
    );
    expect(() => assertAuditPassed(true, 'https://x.com/compose/articles/edit/123')).not.toThrow();
  });
});

describe('long article save checkpoint', () => {
  test('splits large bodies without breaking a contiguous list', () => {
    const p = (text: string): Block => ({ kind: 'paragraph', text, runs: [{ text }] });
    const li = (text: string): Block => ({ kind: 'listitem', ordered: false, text, runs: [{ text }], token: `XAP-${text}` });
    const chunks = chunkBlocks([p('a'), li('1'), li('2'), p('b'), p('c')], 2);
    expect(chunks.map(c => c.length)).toEqual([3, 2]);
  });
  test('focuses the editor before selecting the exact token', () => {
    const expr = selectTokenExpr('XAP-CODE-1-PLACEHOLDER', {
      composer: '[data-testid="composer"]', contentRoot: '[data-contents="true"]', contentEditable: '[contenteditable="true"]',
    } as any);
    expect(expr.indexOf('ce.focus()')).toBeLessThan(expr.indexOf('sel.addRange(range)'));
  });
  test('reopens the exact draft through the list instead of reloading its edit URL', async () => {
    const calls: string[] = [];
    const fake = {
      send: async (method: string, args: {url:string}) => { calls.push(`${method}:${args.url}`); },
      waitFor: async (expr: string) => { calls.push(`wait:${expr}`); return true; },
      eval: async (expr: string) => expr.includes('getBoundingClientRect') ? {x: 12, y: 34} : '123',
      bringToFront: async () => { calls.push('front'); },
      clickAt: async (x: number, y: number) => { calls.push(`click:${x},${y}`); },
    };
    await reopenDraftFromList(fake as any, '123', '[data-testid="composer"]', 100);
    expect(calls).toContain('Page.navigate:https://x.com/compose/articles');
    expect(calls).toContain('click:12,34');
    expect(calls.some(x => x.startsWith('Page.reload'))).toBe(false);
    expect(calls.some(x => x.includes('/compose/articles/edit/123') && x.includes('data-block'))).toBe(true);
  });
  test('queries inside the composer and returns numeric block and native card counts', () => {
    const blocks = [
      { innerText: 'remaining token', querySelector: () => null },
      { innerText: '', querySelector: (selector: string) => selector === 'button[aria-label="编辑块"]' ? {} : null },
    ];
    const document = { querySelector: (selector: string) => selector === '[data-testid="composer"]'
      ? { querySelectorAll: (selector: string) => selector === '[data-block="true"]' ? blocks : [] }
      : null };
    const result = new Function('document', `return ${checkpointSnapshotExpr('[data-testid="composer"]', 'remaining token')}`)(document);
    expect(result).toEqual({ blockCount: 2, cardCount: 1, pendingTokenPresent: true });
  });

  test('rejects missing body or invalid counts after reload', () => {
    const before = { blockCount: 1262, cardCount: 3, pendingTokenPresent: true };
    expect(() => assertCheckpointPreserved(before, { blockCount: 1, cardCount: 0, pendingTokenPresent: false }, 'next'))
      .toThrow('checkpoint lost');
    expect(() => assertCheckpointPreserved(before, undefined, 'next')).toThrow('checkpoint unreadable');
    expect(() => assertCheckpointPreserved(before, { blockCount: 1262, cardCount: 3, pendingTokenPresent: true }, 'next'))
      .not.toThrow();
  });

  test('detects image MIME from magic bytes even when extension disagrees', () => {
    expect(detectImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'misnamed.png')).toBe('image/jpeg');
    expect(detectImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'pic.jpg')).toBe('image/png');
    expect(detectImageMime(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), 'pic.png')).toBe('image/webp');
  });
});
