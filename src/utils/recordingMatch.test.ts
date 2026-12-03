import { describe, it, expect } from 'bun:test';
import { isSameRecording, pickSameRecording } from './recordingMatch';

const want = { artist: 'The Weeknd', title: 'Blinding Lights', durationSec: 200 };

describe('isSameRecording', () => {
  it('accepts the same song with cosmetic differences', () => {
    expect(isSameRecording(want, { artist: 'the weeknd', title: 'Blinding Lights', durationSec: 201 })).toBe(true);
    expect(isSameRecording(want, { artist: 'The Weeknd', title: 'Blinding Lights - Remastered 2020' })).toBe(true);
  });

  it('accepts a featured-artist credit on either side', () => {
    expect(isSameRecording(
      { artist: 'Drake', title: 'Jimmy Cooks' },
      { artist: 'Drake, 21 Savage', title: 'Jimmy Cooks (feat. 21 Savage)' },
    )).toBe(true);
  });

  it('matches Arabic names with different diacritics / letter forms', () => {
    expect(isSameRecording(
      { artist: 'عمرو دياب', title: 'تملي معاك' },
      { artist: 'عمرو دياب', title: 'تملى معاك' },
    )).toBe(true);
  });

  it('rejects a different artist with the same title', () => {
    expect(isSameRecording(want, { artist: 'Some Cover Band', title: 'Blinding Lights' })).toBe(false);
  });

  it('rejects a different song by the same artist', () => {
    expect(isSameRecording(want, { artist: 'The Weeknd', title: 'Save Your Tears' })).toBe(false);
  });

  it('rejects another version (live, remix, acoustic, sped up) the caller did not ask for', () => {
    for (const v of ['Blinding Lights (Live)', 'Blinding Lights - Major Lazer Remix', 'Blinding Lights (Acoustic)', 'Blinding Lights (Sped Up)']) {
      expect(isSameRecording(want, { artist: 'The Weeknd', title: v }), v).toBe(false);
    }
  });

  it('accepts that version when the caller asked for it', () => {
    expect(isSameRecording(
      { artist: 'The Weeknd', title: 'Blinding Lights (Live)' },
      { artist: 'The Weeknd', title: 'Blinding Lights - Live' },
    )).toBe(true);
  });

  it('rejects when both durations are known and differ by more than 5s', () => {
    expect(isSameRecording(want, { artist: 'The Weeknd', title: 'Blinding Lights', durationSec: 260 })).toBe(false);
  });
});

describe('pickSameRecording', () => {
  it('returns the first candidate that is really the same recording, not the first hit', () => {
    const hits = [
      { artist: 'Cover Band', title: 'Blinding Lights', album: 'Covers Vol 3' },
      { artist: 'The Weeknd', title: 'Blinding Lights', album: 'After Hours' },
    ];
    expect(pickSameRecording(want, hits, (h) => h)?.album).toBe('After Hours');
  });

  it('returns undefined when nothing matches', () => {
    expect(pickSameRecording(want, [{ artist: 'X', title: 'Y' }], (h) => h)).toBeUndefined();
  });
});
