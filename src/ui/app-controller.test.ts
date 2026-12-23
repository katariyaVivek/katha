import { describe, expect, it } from 'vitest';
import { formatSectionAnnouncement } from './app-controller';

describe('formatSectionAnnouncement', () => {
  it('formats section number with trimmed chapter title when present', () => {
    const session = {
      sections: [
        { index: 0, id: 'ch1', href: 'ch1.xhtml', title: '  Chapter 1: Fog at the Pier  ', linear: true },
        { index: 1, id: 'ch2', href: 'ch2.xhtml', title: 'Chapter 2: The Bell Tower', linear: true },
      ],
    };

    expect(formatSectionAnnouncement(session, { sectionIndex: 0, characterOffset: 0 })).toBe(
      'Section 1 of 2: Chapter 1: Fog at the Pier',
    );
    expect(formatSectionAnnouncement(session, { sectionIndex: 1, characterOffset: 0 })).toBe(
      'Section 2 of 2: Chapter 2: The Bell Tower',
    );
  });

  it('omits the colon when a section has no title or only whitespace', () => {
    const session = {
      sections: [
        { index: 0, id: 's1', href: 's1.xhtml', linear: true },
        { index: 1, id: 's2', href: 's2.xhtml', title: '   ', linear: true },
      ],
    };

    expect(formatSectionAnnouncement(session, { sectionIndex: 0, characterOffset: 0 })).toBe('Section 1 of 2');
    expect(formatSectionAnnouncement(session, { sectionIndex: 1, characterOffset: 0 })).toBe('Section 2 of 2');
  });
});
