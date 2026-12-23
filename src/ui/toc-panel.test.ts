import { describe, expect, it } from 'vitest';
import type { SectionInfo, TocItem } from '../renderer';
import { findActiveTocHref, stripHrefFragment } from './toc-panel';

const sections: readonly SectionInfo[] = [
  { index: 0, id: 'OEBPS/ch1.xhtml', href: 'OEBPS/ch1.xhtml', title: 'Chapter 1', linear: true },
  { index: 1, id: 'OEBPS/ch2.xhtml', href: 'OEBPS/ch2.xhtml', title: 'Chapter 2', linear: true },
  { index: 2, id: 'OEBPS/ch3.xhtml', href: 'OEBPS/ch3.xhtml', title: 'Chapter 3', linear: true },
];

const nestedToc: readonly TocItem[] = [
  {
    label: 'Part I',
    href: null,
    subitems: [
      {
        label: 'Chapter 1',
        href: 'OEBPS/ch1.xhtml',
        subitems: [
          { label: 'Section 1.1', href: 'OEBPS/ch1.xhtml#s1-1', subitems: [] },
          { label: 'Section 1.2', href: 'OEBPS/ch1.xhtml#s1-2', subitems: [] },
        ],
      },
      {
        label: 'Chapter 2',
        href: 'OEBPS/ch2.xhtml#intro',
        subitems: [{ label: 'Section 2.1', href: 'OEBPS/ch2.xhtml#s2-1', subitems: [] }],
      },
    ],
  },
];

describe('stripHrefFragment', () => {
  it('removes #fragment and safely decodes URI-encoded paths', () => {
    expect(stripHrefFragment('OEBPS/chapter%201.xhtml#sec-2')).toBe('OEBPS/chapter 1.xhtml');
    expect(stripHrefFragment('OEBPS/ch1.xhtml')).toBe('OEBPS/ch1.xhtml');
    expect(stripHrefFragment('OEBPS/%E0%A4%A.xhtml#bad')).toBe('OEBPS/%E0%A4%A.xhtml');
  });
});

describe('findActiveTocHref', () => {
  it('prefers the bare section entry over fragment subitems when no fragment was explicitly selected', () => {
    expect(findActiveTocHref(nestedToc, sections, { sectionIndex: 0, characterOffset: 0 }, null)).toBe(
      'OEBPS/ch1.xhtml',
    );
  });

  it('preserves an explicitly selected fragment while the reader stays in the same spine section', () => {
    expect(
      findActiveTocHref(nestedToc, sections, { sectionIndex: 0, characterOffset: 120 }, 'OEBPS/ch1.xhtml#s1-2'),
    ).toBe('OEBPS/ch1.xhtml#s1-2');
  });

  it('resynchronizes to the new section when navigating away from a previously selected fragment', () => {
    expect(
      findActiveTocHref(nestedToc, sections, { sectionIndex: 1, characterOffset: 0 }, 'OEBPS/ch1.xhtml#s1-2'),
    ).toBe('OEBPS/ch2.xhtml#intro');
  });

  it('returns null when the current spine section has no matching TOC entry', () => {
    expect(findActiveTocHref(nestedToc, sections, { sectionIndex: 2, characterOffset: 0 }, null)).toBeNull();
  });
});
