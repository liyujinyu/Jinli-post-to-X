import { describe, expect, test } from 'bun:test';
import { assertAuditPassed, blocksToHtml, convertTablesToText, parseArgs } from './publish';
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
