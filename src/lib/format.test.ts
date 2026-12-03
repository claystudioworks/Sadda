import { describe, it, expect } from 'bun:test';
import { totalDurationSeconds, trackDurationSeconds } from './format';

describe('trackDurationSeconds', () => {
  it('prefers durationSec', () => expect(trackDurationSeconds({ durationSec: 90, d: '9:99' })).toBe(90));
  it('parses m:ss and h:mm:ss', () => {
    expect(trackDurationSeconds({ d: '3:05' })).toBe(185);
    expect(trackDurationSeconds({ d: '1:02:03' })).toBe(3723);
  });
  it('treats missing or malformed labels as 0', () => {
    expect(trackDurationSeconds({})).toBe(0);
    expect(trackDurationSeconds({ d: '--:--' })).toBe(0);
    expect(trackDurationSeconds({ d: '42' })).toBe(0);
  });
  it('sums a list', () => expect(totalDurationSeconds([{ d: '1:00' }, { durationSec: 30 }, {}])).toBe(90));
});
