/**
 * Genius provider — Sadda plain-lyrics source wrapped in the Sonora
 * `LyricsProvider` contract (source `Genius`, trust 0).
 *
 * Strategy mirrors the legacy `LyricsPlugin` fallback: direct slug
 * candidates → tokenless multi-search → page scrape (`__PRELOADED_STATE__` / lyrics
 * containers). Plain text only; ranked like any other hit.
 */
import type { LyricsHit, LyricsQuery } from '../types';
import { romanizePlain } from '../romanize';
import type { LyricsProvider } from './types';

export const GENIUS_SOURCE = 'Genius';


export class GeniusProvider implements LyricsProvider {
  readonly name = GENIUS_SOURCE;

  async search(query: LyricsQuery): Promise<LyricsHit[]> {
    const text = await fetchGeniusLyrics(query.title, query.artist);
    if (!text || !text.trim()) return [];
    return [{
      source: GENIUS_SOURCE,
      trust: 0,
      lyrics: { kind: 'plain', text: text.trim(), romanized: romanizePlain(text.trim()) },
      instrumental: false,
      title: query.title,
      artist: query.artist,
      album: query.album,
      duration: query.duration !== 0 ? query.duration : undefined,
      writers: [],
    }];
  }
}

export async function fetchGeniusLyrics(
  trackName: string,
  artistName: string,
): Promise<string | undefined> {
  try {
    const cleanTrack = trackName
      .replace(/^yt_/, '')
      .replace(/\(Official Audio\)/gi, '')
      .replace(/\(Official Video\)/gi, '')
      .replace(/\(Official Music Video\)/gi, '')
      .replace(/\(Lyrics\)/gi, '')
      .replace(/\[HD\]/gi, '')
      .replace(/\[HQ\]/gi, '')
      .trim();
    const cleanArtist = artistName.replace(/\s*-\s*Topic/gi, '').trim();
    const query = `${cleanArtist} ${cleanTrack}`;
    const candidateUrls: string[] = [];
    const aSlug = toSlug(cleanArtist);
    const tSlug = toSlug(cleanTrack);
    if (aSlug && tSlug) {
      candidateUrls.push(`https://genius.com/${aSlug}-${tSlug}-lyrics`);
      if (aSlug.toLowerCase().startsWith('the-')) {
        candidateUrls.push(`https://genius.com/${aSlug.slice(4)}-${tSlug}-lyrics`);
      }
    }
    // Token-authenticated API search runs in Rust (metadata.rs) when the user
    // configured a Genius token; the bundle never carries one.
    try {
      const multi = await fetch(`https://genius.com/api/search/multi?q=${encodeURIComponent(query)}`, {
        headers: { Accept: 'application/json, text/plain, */*' },
      });
      if (multi.ok) {
        const data = (await multi.json()) as {
          response?: { sections?: Array<{ hits?: Array<{ result?: { url?: string } }> }> };
        };
        for (const section of data.response?.sections ?? []) {
          for (const hit of section.hits ?? []) {
            const url = hit.result?.url;
            if (url && url.includes('-lyrics') && !candidateUrls.includes(url)) candidateUrls.push(url);
          }
        }
      }
    } catch {
      /* multi search is best-effort */
    }
    for (const songUrl of candidateUrls) {
      let page: Response | null = null;
      try {
        page = await fetch(songUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          },
        });
      } catch {
        continue;
      }
      if (!page.ok) continue;
      const html = await page.text();
      const lyrics = extractFromHtml(html);
      if (lyrics) return lyrics;
    }
  } catch {
    /* genius is best-effort */
  }
  return undefined;
}

function toSlug(s: string): string {
  return s.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function extractFromHtml(html: string): string | undefined {
  try {
    const state = html.match(/window\.__PRELOADED_STATE__\s*=\s*JSON\.parse\('([\s\S]*?)'\);/);
    if (state) {
      const parsed = JSON.parse(state[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\')) as {
        songPage?: { lyricsData?: { body?: { html?: string } } };
      };
      const bodyHtml = parsed.songPage?.lyricsData?.body?.html;
      if (bodyHtml) {
        const cleaned = cleanHtml(bodyHtml);
        if (cleaned) return cleaned;
      }
    }
  } catch {
    /* fall through */
  }
  const raw = html.match(/"lyricsData"[\s\S]*?"html":"([\s\S]*?)"\s*,\s*"children"/);
  if (raw) {
    const cleaned = cleanHtml(
      raw[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\//g, '/').replace(/\\'/g, "'"),
    );
    if (cleaned) return cleaned;
  }
  const marker = 'data-lyrics-container="true"';
  const sections: string[] = [];
  let searchIdx = 0;
  while (true) {
    const pos = html.indexOf(marker, searchIdx);
    if (pos === -1) break;
    const tagEnd = html.indexOf('>', pos);
    if (tagEnd === -1) break;
    const contentStart = tagEnd + 1;
    let depth = 1;
    let curr = contentStart;
    while (curr < html.length && depth > 0) {
      if (html.startsWith('<div', curr) && (curr + 4 >= html.length || html[curr + 4] === ' ' || html[curr + 4] === '>')) {
        depth++;
        curr += 4;
      } else if (html.startsWith('</div>', curr)) {
        depth--;
        if (depth === 0) {
          let section = html.slice(contentStart, curr);
          section = section.replace(/<div[^>]*data-exclude-from-selection="true"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/gi, '');
          section = section.replace(/<div[^>]*data-exclude-from-selection="true"[\s\S]*?<\/div>/gi, '');
          const cleaned = cleanHtml(section);
          if (cleaned) sections.push(cleaned);
          break;
        }
        curr += 6;
      } else curr++;
    }
    searchIdx = Math.max(curr, contentStart);
    if (searchIdx <= pos) break;
  }
  return sections.length > 0 ? sections.join('\n\n') : undefined;
}

function cleanHtml(html: string): string {
  let content = html;
  content = content.replace(/<br\s*\/?>/gi, '\n');
  content = content.replace(/<\/p>|<\/div>/gi, '\n\n');
  content = content.replace(/<header[\s\S]*?<\/header>/gi, '');
  content = content.replace(/<[^>]+>/g, '');
  content = content
    .replace(/&amp;/g, '&').replace(/&#x27;|&#039;/g, "'").replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&#8212;/g, '—').replace(/&#8217;/g, '’')
    .replace(/&#8220;/g, '“').replace(/&#8221;/g, '”');
  return content
    .split('\n').map((l) => l.trim())
    .filter((l) => !(l.includes('Contributors') ||
      (l.includes('Lyrics') && (l.startsWith('How to Format') || l.endsWith('Lyrics')))))
    .join('\n').trim();
}
