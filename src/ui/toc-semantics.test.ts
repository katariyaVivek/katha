import { describe, expect, it } from 'vitest';
import type { PageListItem } from '../renderer';
import { findPageListItem, formatPageListLabel } from './toc-panel';

describe('page-list UI helpers', () => {
  const pageList: readonly PageListItem[] = [
    { label: 'iv', href: 'OEBPS/preface.xhtml#p-iv' },
    { label: '1', href: 'OEBPS/ch1.xhtml#p1' },
    { label: '12', href: 'OEBPS/ch2.xhtml#p12' },
    { label: 'Page 24', href: 'OEBPS/ch3.xhtml#p24' },
  ];

  it('formats print page labels without duplicating a leading Page prefix', () => {
    expect(formatPageListLabel('12')).toBe('Page 12');
    expect(formatPageListLabel('iv')).toBe('Page iv');
    expect(formatPageListLabel('Page 24')).toBe('Page 24');
    expect(formatPageListLabel('  ')).toBe('Page');
  });

  it('matches print pages by exact label, case-insensitive roman numerals, or optional "page " prefix', () => {
    expect(findPageListItem(pageList, '12')).toEqual(pageList[2]);
    expect(findPageListItem(pageList, 'IV')).toEqual(pageList[0]);
    expect(findPageListItem(pageList, 'page 12')).toEqual(pageList[2]);
    expect(findPageListItem(pageList, '24')).toEqual(pageList[3]);
    expect(findPageListItem(pageList, '999')).toBeNull();
    expect(findPageListItem(pageList, '   ')).toBeNull();
  });
});
