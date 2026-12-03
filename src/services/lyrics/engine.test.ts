import { describe, expect, it } from 'bun:test';
import { parse, stampOf } from './lrc';
import { activeLine, activeWord, rank, score, undecorated } from './rank';
import { sheetHeaded, sheetInstrumental } from './sheet';
import { romanizePlain } from './romanize';
import { romanizeJapanese } from './japanese';
import { parseYrc } from './providers/netease';
import { parseLyricsfile } from './providers/lyricsfile';
import type { LyricsHit, LyricsLine, LyricsQuery, LyricsWord } from './types';

function line(start: number, end: number, text: string): LyricsLine {
  return { start, end, text, secondary: [], voice: 'lead' };
}

function hit(title: string, artist: string, seconds: number, synced: boolean): LyricsHit {
  return {
    source: 'test',
    trust: 0,
    lyrics: synced
      ? { kind: 'synced', lines: [line(0, Math.max(0, seconds - 2), title)] }
      : { kind: 'plain', text: `la ${title}` },
    instrumental: false,
    title,
    artist,
    duration: seconds,
    writers: [],
  };
}

function query(): LyricsQuery {
  return { title: 'Jaded', artist: 'Spiritbox', duration: 263 };
}

describe('stampOf', () => {
  it('reads mm:ss.cc, mm:ss, hh:mm:ss and comma fractions', () => {
    expect(stampOf('01:02.50')).toBe(62.5);
    expect(stampOf('00:09')).toBe(9);
    expect(stampOf('01:02:03.5')).toBe(3723.5);
    expect(stampOf('01:02,50')).toBe(62.5);
  });
  it('rejects garbage and overflow', () => {
    expect(stampOf('bogus')).toBeUndefined();
    expect(stampOf('00:1e30')).toBeUndefined();
  });
});

describe('parse', () => {
  it('closes lines at the next stamp and skips bad rows', () => {
    const lines = parse('[00:10.00] first\n[00:14.50] second\n[bad] skipped\n');
    expect(lines).toHaveLength(2);
    expect(lines[0].text).toBe('first');
    expect(lines[0].end).toBe(14.5);
  });
  it('turns empty timed rows into gaps', () => {
    const lines = parse('[00:09.36] sung\n[00:11.97]\n[00:24.16] next\n');
    expect(lines).toHaveLength(2);
    expect(lines[0].end).toBe(11.97);
    expect(lines[1].start).toBe(24.16);
  });
  it('reads inline word tags and clamps the last word', () => {
    const lines = parse('[00:12.50]<00:12.50>I <00:12.80>see <00:13.10>trees\n[00:15.00]next');
    expect(lines[0].words).toHaveLength(3);
    expect(lines[0].words?.[0].text).toBe('I ');
    expect(lines[0].words?.[1].start).toBe(12.8);
    expect(lines[0].words?.[2].end).toBe(15);
    expect(lines[0].text).toBe('I see trees');
  });
  it('fans multi-stamps out and shifts repeated word timings', () => {
    const lines = parse('[00:01.00][00:31.00]<00:01.00>one <00:01.50>two');
    expect(lines).toHaveLength(2);
    expect(lines[1].words?.[0].start).toBe(31);
  });
  it('honours offset and drops structural labels', () => {
    expect(parse('[offset:+500]\n[00:10.00] shifted')[0].start).toBeCloseTo(9.5, 9);
    const lines = parse('[00:01.00][Chorus]\n[00:02.00].\n[00:08.00]Actual lyric');
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe('Actual lyric');
  });
});

describe('rank', () => {
  it('prefers the closest duration, then synced sheets', () => {
    const byDuration = rank(query(), [
      hit('Jaded', 'Spiritbox', 200, true),
      hit('Jaded', 'Spiritbox', 263, false),
    ]);
    expect(byDuration[0].duration).toBe(263);
    const bySync = rank(query(), [
      hit('Jaded', 'Spiritbox', 263, false),
      hit('Jaded', 'Spiritbox', 263, true),
    ]);
    expect(bySync[0].lyrics.kind).toBe('synced');
  });
  it('rejects wrong tracks and scores drift', () => {
    const ranked = rank(query(), [
      hit('Something Else', 'Nobody', 263, true),
      hit('Jaded', 'Spiritbox', 261, false),
    ]);
    expect(ranked).toHaveLength(1);
    expect(ranked[0].title).toBe('Jaded');
    expect(score(query(), hit('Jaded', 'Spiritbox', 263, true))).toBeGreaterThan(
      score(query(), hit('Jaded', 'Spiritbox', 200, true)),
    );
  });
  it('folds decorations for title matching', () => {
    expect(undecorated("Don't Stop")).toBe(undecorated('dont stop'));
    expect(undecorated('Jaded (Remastered 2024)')).toBe(undecorated('Jaded'));
  });
});

describe('active', () => {
  it('holds lines till the next starts and words till their end', () => {
    const lines = [line(0, 5, 'one'), line(5, 9, 'two')];
    expect(activeLine(lines, 2)).toBe(0);
    expect(activeLine(lines, 30)).toBe(1);
    const words: LyricsWord[] = [
      { start: 0, end: 0.4, text: 'one ' },
      { start: 0.4, end: 0.9, text: 'two' },
    ];
    expect(activeWord(words, 0.1)).toBe(0);
    expect(activeWord(words, 0.5)).toBe(1);
    expect(activeWord(words, 2)).toBeUndefined();
  });
});

describe('sheet guards', () => {
  it('spots quiet sheets and strips credit headers', () => {
    expect(sheetInstrumental([line(0, 1, 'Instrumental')])).toBe(true);
    const lines = [line(0, 1, 'Artist: Someone'), line(1, 2, 'real lyric')];
    expect(sheetHeaded(lines, 'Song', ['Someone'])).toBe(true);
    expect(lines).toHaveLength(1);
  });
});

describe('parseYrc', () => {
  it('reads absolute word timings', () => {
    const lines = parseYrc("[27360,1290](27360,240,0)I've (27600,90,0)been\n");
    expect(lines[0].words).toHaveLength(2);
    expect(lines[0].text).toBe("I've been");
    expect(lines[0].start).toBe(27.36);
  });
});

describe('parseLyricsfile', () => {
  it('reads the worded YAML shape', () => {
    const lines = parseLyricsfile(
      "version: '1.0'\nmetadata:\n  title: Jaded\n  artist: Spiritbox\nlines:\n" +
        "- text: 'Hello world'\n  start_ms: 1200\n  end_ms: 2800\n  words:\n" +
        "  - text: 'Hello '\n    start_ms: 1200\n    end_ms: 1900\n" +
        "  - text: 'world'\n    start_ms: 1900\n    end_ms: 2800\n",
    );
    expect(lines?.[0].words).toHaveLength(2);
    expect(lines?.[0].text).toBe('Hello world');
  });
});

describe('romanize', () => {
  it('romanizes Cyrillic and kana, skips Latin', () => {
    expect(romanizePlain('Привет')?.text).toBe('Privet');
    expect(romanizePlain('Déjà vu')).toBeUndefined();
    expect(romanizeJapanese('こんにちは')).toBe('konnichiwa');
  });
});
