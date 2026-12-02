/**
 * Japanese romanization tables — 1:1 port of Sonora
 * `crates/music/src/lyrics/japanese.rs` data + pure functions.
 *
 * Sonora resolves kanji readings through `kakasi` (native). There is no
 * kakasi binding in this web client, so:
 * - kana-only text follows the Sonora path exactly (`runs` → `words` →
 *   `roman` → `polish`);
 * - text containing kanji falls back to the `transliteration` package as the
 *   kakasi substitute, then the same `polish` pass.
 */
import { transliterate } from 'transliteration';

const READINGS: Array<[string, string, string]> = [
  ['君', '', 'きみ'],
  ['月', '', 'つき'],
  ['人', '', 'ひと'],
  ['名', '', 'な'],
  ['日', '', 'ひ'],
  ['愛', 'して', 'あい'],
  ['愛', 'した', 'あい'],
  ['愛', 'しま', 'あい'],
  ['降', 'っ', 'ふ'],
];

const CASE: string[] = [
  'から', 'まで', 'より', 'では', 'には', 'とは', 'は', 'が', 'を', 'に', 'へ', 'と', 'の',
];

const AUX: string[] = [
  'なんだ', 'なんて', 'なんか', 'だから', 'だけど', 'だけ', 'でも', 'ので', 'のに',
  'けど', 'です', 'だ', 'で',
];

const FINALS: string[] = ['よ', 'ね'];

const LONE: string[] = ['も', 'や', 'か', 'ね', 'よ', 'さ', 'な', 'わ', 'ぞ', 'ば', 'ら'];

const KEEP: string[] = [
  'こと', 'もの', 'ひと', 'あと', 'そと', 'おと', 'もと', 'なに', 'みの', 'その',
];

const TAILS: Array<[string, string]> = [['では', 'dewa'], ['には', 'niwa'], ['とは', 'towa']];

const WORDS: Array<[string, string]> = [
  ['は', 'wa'],
  ['へ', 'e'],
  ['を', 'o'],
  ['こんにちは', 'konnichiwa'],
  ['こんばんは', 'konbanwa'],
];

const MARKS: Array<[string, string]> = [
  ['、', ','], ['。', '.'], ['，', ','], ['．', '.'], ['！', '!'],
  ['？', '?'], ['：', ':'], ['；', ';'], ['（', '('], ['）', ')'],
  ['「', '"'], ['」', '"'], ['『', '"'], ['』', '"'], ['・', ' '],
];

const HEPBURN: Array<[string, string]> = [
  ['きゃ', 'kya'], ['きゅ', 'kyu'], ['きょ', 'kyo'],
  ['しゃ', 'sha'], ['しゅ', 'shu'], ['しょ', 'sho'],
  ['ちゃ', 'cha'], ['ちゅ', 'chu'], ['ちょ', 'cho'],
  ['にゃ', 'nya'], ['にゅ', 'nyu'], ['にょ', 'nyo'],
  ['ひゃ', 'hya'], ['ひゅ', 'hyu'], ['ひょ', 'hyo'],
  ['みゃ', 'mya'], ['みゅ', 'myu'], ['みょ', 'myo'],
  ['りゃ', 'rya'], ['りゅ', 'ryu'], ['りょ', 'ryo'],
  ['ぎゃ', 'gya'], ['ぎゅ', 'gyu'], ['ぎょ', 'gyo'],
  ['じゃ', 'ja'], ['じゅ', 'ju'], ['じょ', 'jo'],
  ['ぢゃ', 'ja'], ['ぢゅ', 'ju'], ['ぢょ', 'jo'],
  ['びゃ', 'bya'], ['びゅ', 'byu'], ['びょ', 'byo'],
  ['ぴゃ', 'pya'], ['ぴゅ', 'pyu'], ['ぴょ', 'pyo'],
  ['ふぁ', 'fa'], ['ふぃ', 'fi'], ['ふぇ', 'fe'], ['ふぉ', 'fo'], ['ふゅ', 'fyu'],
  ['うぃ', 'wi'], ['うぇ', 'we'], ['うぉ', 'wo'],
  ['ゔぁ', 'va'], ['ゔぃ', 'vi'], ['ゔぇ', 've'], ['ゔぉ', 'vo'],
  ['てぃ', 'ti'], ['でぃ', 'di'], ['とぅ', 'tu'], ['どぅ', 'du'],
  ['しぇ', 'she'], ['じぇ', 'je'], ['ちぇ', 'che'],
  ['つぁ', 'tsa'], ['つぃ', 'tsi'], ['つぇ', 'tse'], ['つぉ', 'tso'],
  ['あ', 'a'], ['い', 'i'], ['う', 'u'], ['え', 'e'], ['お', 'o'],
  ['か', 'ka'], ['き', 'ki'], ['く', 'ku'], ['け', 'ke'], ['こ', 'ko'],
  ['さ', 'sa'], ['し', 'shi'], ['す', 'su'], ['せ', 'se'], ['そ', 'so'],
  ['た', 'ta'], ['ち', 'chi'], ['つ', 'tsu'], ['て', 'te'], ['と', 'to'],
  ['な', 'na'], ['に', 'ni'], ['ぬ', 'nu'], ['ね', 'ne'], ['の', 'no'],
  ['は', 'ha'], ['ひ', 'hi'], ['ふ', 'fu'], ['へ', 'he'], ['ほ', 'ho'],
  ['ま', 'ma'], ['み', 'mi'], ['む', 'mu'], ['め', 'me'], ['も', 'mo'],
  ['や', 'ya'], ['ゆ', 'yu'], ['よ', 'yo'],
  ['ら', 'ra'], ['り', 'ri'], ['る', 'ru'], ['れ', 're'], ['ろ', 'ro'],
  ['わ', 'wa'], ['ゐ', 'i'], ['ゑ', 'e'], ['を', 'o'],
  ['が', 'ga'], ['ぎ', 'gi'], ['ぐ', 'gu'], ['げ', 'ge'], ['ご', 'go'],
  ['ざ', 'za'], ['じ', 'ji'], ['ず', 'zu'], ['ぜ', 'ze'], ['ぞ', 'zo'],
  ['だ', 'da'], ['ぢ', 'ji'], ['づ', 'zu'], ['で', 'de'], ['ど', 'do'],
  ['ば', 'ba'], ['び', 'bi'], ['ぶ', 'bu'], ['べ', 'be'], ['ぼ', 'bo'],
  ['ぱ', 'pa'], ['ぴ', 'pi'], ['ぷ', 'pu'], ['ぺ', 'pe'], ['ぽ', 'po'],
  ['ゔ', 'vu'],
  ['ぁ', 'a'], ['ぃ', 'i'], ['ぅ', 'u'], ['ぇ', 'e'], ['ぉ', 'o'],
  ['ゃ', 'ya'], ['ゅ', 'yu'], ['ょ', 'yo'], ['ゎ', 'wa'],
];

type Script = 'kanji' | 'kata' | 'kana' | 'mark' | 'gap';

interface Piece { script: Script; source: string; kana: string; bound: boolean; }

function kanji(letter: string): boolean {
  const cp = letter.codePointAt(0) ?? 0;
  return cp === 0x3005 || (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff);
}

export function isKana(letter: string): boolean {
  return isHiragana(letter) || isKatakana(letter);
}

function isKatakana(letter: string): boolean {
  const cp = letter.codePointAt(0) ?? 0;
  return (cp >= 0x30a1 && cp <= 0x30fa) || (cp >= 0xff66 && cp <= 0xff9d);
}

function isHiragana(letter: string): boolean {
  const cp = letter.codePointAt(0) ?? 0;
  return cp >= 0x3041 && cp <= 0x309f;
}

function hasKanji(text: string): boolean {
  for (const ch of text) if (kanji(ch)) return true;
  return false;
}

function scriptOf(letter: string): Script {
  if (/\s/.test(letter)) return 'gap';
  if (kanji(letter)) return 'kanji';
  if (isKatakana(letter) || letter === 'ー') return 'kata';
  if (isHiragana(letter)) return 'kana';
  return 'mark';
}

function content(script: Script): boolean {
  return script === 'kanji' || script === 'kata';
}

/** Sonora `romanize`: kana path is exact; kanji uses transliteration as kakasi. */
export function romanizeJapanese(text: string): string {
  if (!hasKanji(text)) {
    const pieces = kanaPieces(text);
    if (pieces) {
      const wordList = words(pieces);
      return polish(wordList.map(roman).join(' '));
    }
  }
  try {
    return polish(transliterate(text));
  } catch {
    return polish(text);
  }
}

/** Build Sonora `pieces` for kanji-free text (kana runs read as themselves). */
function kanaPieces(source: string): Piece[] | null {
  const chars = Array.from(source);
  const runs: Array<{ start: number; end: number; script: Script }> = [];
  // UTF-16 offsets to stay consistent with the rest of the engine.
  let u16 = 0;
  for (const ch of chars) {
    const script = scriptOf(ch);
    const end = u16 + ch.length;
    const last = runs[runs.length - 1];
    if (last && last.script === script && script !== 'gap') last.end = end;
    else runs.push({ start: u16, end, script });
    u16 = end;
  }
  const pieces: Piece[] = runs.map((run) => {
    const src = source.slice(run.start, run.end);
    if (run.script === 'kana' || run.script === 'kata') {
      return { script: run.script, source: src, kana: src, bound: false };
    }
    return { script: run.script, source: src, kana: run.script === 'gap' ? '' : src, bound: false };
  });
  for (let i = 0; i < pieces.length; i++) {
    const reading = readingFor(pieces, i);
    if (reading) pieces[i].kana = reading;
  }
  return pieces;
}

function readingFor(pieces: Piece[], index: number): string | undefined {
  const piece = pieces[index];
  if (piece.script !== 'kanji') return undefined;
  const next = index + 1 < pieces.length && pieces[index + 1].script === 'kana'
    ? pieces[index + 1].kana
    : '';
  const hit = READINGS.find(([k, after]) => k === piece.source && next.startsWith(after));
  return hit?.[2];
}

function words(pieces: Piece[]): string[] {
  const out: string[] = [];
  let previous: Piece | undefined;
  for (const piece of pieces) {
    if (piece.script === 'gap') {
      // skip
    } else if (piece.script === 'mark') {
      if ([...piece.source].some((c) => /[\p{L}\p{N}]/u.test(c))) out.push(piece.source);
      else attach(out, piece.source);
    } else if (piece.script === 'kanji' || piece.script === 'kata') {
      out.push(piece.kana);
    } else {
      const follows = previous !== undefined && content(previous.script);
      const bound = previous !== undefined && previous.bound;
      let fresh = !follows;
      for (const part of around(piece.kana)) {
        if (part === 'を') {
          out.push(part);
          fresh = true;
        } else if (fresh) {
          out.push(part);
        } else {
          split(part, out, bound);
        }
      }
    }
    previous = piece;
  }
  return joined(out);
}

function joined(wordList: string[]): string[] {
  const merged: string[] = [];
  for (const w of wordList) {
    const last = merged[merged.length - 1];
    if (last !== undefined && [...last].every((c) => '「『（("'.includes(c))) {
      merged[merged.length - 1] = last + w;
    } else merged.push(w);
  }
  return merged;
}

function around(run: string): string[] {
  const parts: string[] = [];
  let rest = run;
  while (true) {
    const at = rest.indexOf('を');
    if (at === -1) break;
    if (at > 0) parts.push(rest.slice(0, at));
    parts.push('を');
    rest = rest.slice(at + 'を'.length);
  }
  if (rest) parts.push(rest);
  return parts;
}

function split(run: string, wordList: string[], bound: boolean): void {
  if (LONE.includes(run)) {
    wordList.push(run);
    return;
  }
  let rest = run;
  let opened = false;
  if (!bound) {
    const head = CASE.find((p) => rest.startsWith(p));
    if (head) {
      wordList.push(head);
      rest = rest.slice(head.length);
      opened = true;
    } else {
      const aux = AUX.find(
        (p) => rest.startsWith(p) && (Array.from(p).length > 1 || detachable(wordList)),
      );
      if (aux) {
        let finals = '';
        for (const ch of rest.slice(aux.length)) {
          if (FINALS.includes(ch)) finals += ch;
          else break;
        }
        wordList.push(aux + finals);
        rest = rest.slice(aux.length + finals.length);
        opened = true;
      }
    }
  }
  const [body, particles] = peeled(rest, opened);
  if (body) {
    if (opened) wordList.push(body);
    else attach(wordList, body);
  }
  wordList.push(...particles);
}

function peeled(run: string, opened: boolean): [string, string[]] {
  let body = run;
  const particles: string[] = [];
  while (true) {
    const particle = peelable(body, opened);
    if (!particle) break;
    body = body.slice(0, body.length - particle.length);
    particles.unshift(particle);
    if (particle === 'だ' || peelable(body, opened) !== 'だ') break;
  }
  return [body, particles];
}

function peelable(run: string, opened: boolean): string | undefined {
  const particle = [...CASE, 'だ'].find((p) => run.endsWith(p));
  if (!particle) return undefined;
  const body = run.slice(0, run.length - particle.length);
  const last = Array.from(body).pop();
  const joins = last === 'ん' || last === 'っ';
  const vowel = last === 'い' && particle === 'だ';
  const stranded = opened && body.length > 0 && Array.from(body).length < 2;
  const word = last !== undefined && KEEP.includes(`${last}${particle}`);
  return !joins && !vowel && !stranded && !word ? particle : undefined;
}

function attach(wordList: string[], text: string): void {
  if (wordList.length === 0) wordList.push(text);
  else wordList[wordList.length - 1] += text;
}

function detachable(wordList: string[]): boolean {
  const last = wordList[wordList.length - 1];
  const ch = last ? Array.from(last).pop() : undefined;
  return ch !== undefined && ch !== 'ん' && ch !== 'っ';
}

function roman(word: string): string {
  const direct = WORDS.find(([k]) => k === word);
  if (direct) return direct[1];
  const tail = TAILS.find(([t]) => word.endsWith(t));
  if (tail) return roman(word.slice(0, word.length - tail[0].length)) + tail[1];
  const letters = Array.from(word);
  let out = '';
  let i = 0;
  while (i < letters.length) {
    const ch = letters[i];
    if (ch === 'っ' || ch === 'ッ') {
      const next = syllable(letters, i + 1);
      if (next) {
        if (next.startsWith('ch')) out += 't';
        else {
          const first = Array.from(next)[0];
          if (first && !'aiueo'.includes(first)) out += first;
        }
      }
      i++;
      continue;
    }
    if (ch === 'ん' || ch === 'ン') {
      out += 'n';
      const next = syllable(letters, i + 1);
      const first = next ? Array.from(next)[0] : undefined;
      if (first && 'aiueoy'.includes(first)) out += "'";
      i++;
      continue;
    }
    if (ch === 'ー') {
      const last = Array.from(out).pop();
      if (last) out += last;
      i++;
      continue;
    }
    const pair = letters.slice(i, i + 2).join('');
    const two = HEPBURN.find(([k]) => k === pair);
    if (two) {
      out += two[1];
      i += 2;
      continue;
    }
    const one = HEPBURN.find(([k]) => k === ch);
    if (one) out += one[1];
    else {
      const mark = MARKS.find(([m]) => m === ch);
      out += mark ? mark[1] : ch;
    }
    i++;
  }
  return out;
}

function syllable(letters: string[], index: number): string | undefined {
  const pair = letters.slice(index, index + 2).join('');
  const single = letters[index] ?? '';
  return HEPBURN.find(([k]) => k === pair)?.[1] ??
    HEPBURN.find(([k]) => k === single)?.[1];
}

export function polish(text: string): string {
  return text.split(/\s+/).filter((p) => p.length > 0).join(' ')
    .replace(' ,', ',').replace(' .', '.').replace(' !', '!').replace(' ?', '?');
}
