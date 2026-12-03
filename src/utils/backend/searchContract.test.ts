import { describe, expect, it } from 'bun:test';
import { normalizeFuzzyCorrection, normalizeSectionedResponse } from './searchContract';

// Shape produced by serde for `UnifiedSearchSectionedResponse` in
// src-tauri/src/models.rs (field renames are camelCase).
const rustPayload = {
  query: 'beatls',
  normalizedQuery: 'beatls',
  topResult: { type: 'artist', item: { id: 'a1', name: 'The Beatles' } },
  artists: [{ id: 'a1', name: 'The Beatles' }],
  tracks: [],
  albums: [{ id: 'b1', name: 'Abbey Road', artist: 'The Beatles', coverUrl: 'https://img/x.jpg', releaseYear: '1969', trackCount: 17, score: 1 }],
  didYouMean: { originalQuery: 'beatls', correctedQuery: 'beatles', similarity: 0.9, confidence: 'high' },
};

describe('search IPC contract', () => {
  it('maps the Rust camelCase payload to the TS shape', () => {
    const out = normalizeSectionedResponse(rustPayload)!;
    expect(out.normalized_query).toBe('beatls');
    expect(out.top_result).toMatchObject({ type: 'Artist', item: { id: 'a1', name: 'The Beatles' } });
    expect(out.albums[0].cover_url).toBe('https://img/x.jpg');
    expect(out.albums[0].release_year).toBe('1969');
    expect(out.albums[0].track_count).toBe(17);
    expect(out.did_you_mean).toEqual({
      original_query: 'beatls',
      corrected_query: 'beatles',
      similarity: 0.9,
      confidence: 'high',
    });
  });

  it('keeps already-normalized (web fallback) payloads intact', () => {
    const web = {
      query: 'x', normalized_query: 'x', top_result: null, artists: [], tracks: [], albums: [], did_you_mean: null,
    };
    expect(normalizeSectionedResponse(web)).toEqual(web);
    const withTop = { ...web, top_result: { type: 'Track', item: { t: 'x' } } };
    expect<unknown>(normalizeSectionedResponse(withTop)!.top_result).toEqual(withTop.top_result);
  });

  it('treats a correction without a corrected query as none', () => {
    expect(normalizeFuzzyCorrection({ originalQuery: 'a' })).toBeNull();
    expect(normalizeFuzzyCorrection(null)).toBeNull();
  });
});
