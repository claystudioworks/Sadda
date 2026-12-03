import { describe, expect, it } from 'bun:test';
import { matchesCatalogFilters, parseCatalogQuery } from './catalogSearchQuery';

describe('catalog search filters', () => {
  it('parses quoted values and a range while retaining unfiltered text', () => {
    const input = parseCatalogQuery('live artist:"Dead Can Dance" year:1985-1995');
    expect(input.text).toBe('live');
    expect(input.invalid).toBe(false);
    expect(matchesCatalogFilters(input.filters, { artist: 'Dead Can Dance', year: '1993' })).toBe(true);
    expect(matchesCatalogFilters(input.filters, { artist: 'Dead Can Dance', year: '1999' })).toBe(false);
  });

  it('reports malformed filters', () => {
    expect(parseCatalogQuery('year:next').invalid).toBe(true);
    expect(parseCatalogQuery('artist:"unfinished').invalid).toBe(true);
    expect(parseCatalogQuery('tag:invalid').invalid).toBe(true);
  });

  it('requires a dated release no more than two weeks old for tag:new', () => {
    const { filters } = parseCatalogQuery('tag:new');
    const now = Date.parse('2026-02-20');
    expect(matchesCatalogFilters(filters, { releasedAt: '2026-02-12' }, now)).toBe(true);
    expect(matchesCatalogFilters(filters, { releasedAt: '2026-03-01' }, now)).toBe(false);
    expect(matchesCatalogFilters(filters, {}, now)).toBe(false);
  });
});
