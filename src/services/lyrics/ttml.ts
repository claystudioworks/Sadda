/**
 * TTML sheets — 1:1 port of Sonora `crates/music/src/lyrics/ttml.rs`.
 *
 * Apple Music (Binimum) sheets: `p` paragraphs carry `begin`/`end`, word
 * `span`s carry `begin`/`end`, `x-bg` spans become background lanes, and
 * `x-translation` / `x-roman` asides are skipped. Timed sheets go through
 * the standard `normalize`; untimed ones become plain text.
 */
import type { Lyrics, LyricsLane, LyricsLine, LyricsWord } from './types';
import { normalize } from './lrc';

const META = 'http://www.w3.org/ns/ttml#metadata';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const BACKGROUND = 'x-bg';
const ASIDES = ['x-translation', 'x-roman'];

export interface TtmlSheet {
  lyrics: Lyrics;
  writers: string[];
}

export function parseTtml(xml: string): TtmlSheet {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const singers = readSingers(doc);
  const lead = readLead(doc, singers);
  const lines: LyricsLine[] = [];
  for (const p of paragraphs(doc)) {
    const line = readLine(p, lead, singers);
    if (line) lines.push(line);
  }
  const timed = lines.some((line) => line.end !== undefined || (line.words && line.words.length > 0));
  const lyrics: Lyrics = timed
    ? (() => {
      normalize(lines);
      return { kind: 'synced', lines } as Lyrics;
    })()
    : {
      kind: 'plain',
      text: lines.map((line) => line.text).join('\n'),
    };
  return { lyrics, writers: readWriters(doc) };
}

function paragraphs(doc: Document): Element[] {
  return Array.from(doc.getElementsByTagNameNS('*', 'p')) as Element[];
}

function readWriters(doc: Document): string[] {
  const out: string[] = [];
  const nodes = Array.from(doc.getElementsByTagNameNS('*', 'songwriter')) as Element[];
  for (const node of nodes) {
    const name = node.textContent?.trim() ?? '';
    if (name) out.push(name);
  }
  return out;
}

function readSingers(doc: Document): Map<string, boolean> {
  const map = new Map<string, boolean>();
  const nodes = Array.from(doc.getElementsByTagNameNS('*', 'agent')) as Element[];
  for (const node of nodes) {
    const id = node.getAttributeNS(XML_NS, 'id') ?? node.getAttribute('xml:id');
    if (!id) continue;
    map.set(id, node.getAttribute('type') === 'person');
  }
  return map;
}

function readLead(doc: Document, singers: Map<string, boolean>): string | undefined {
  for (const p of paragraphs(doc)) {
    const agent = attrNS(p, META, 'agent');
    if (agent && sings(singers, agent)) return agent;
  }
  return undefined;
}

function readLine(
  paragraph: Element,
  lead: string | undefined,
  singers: Map<string, boolean>,
): LyricsLine | undefined {
  const [words, secondary] = sung(paragraph);
  const text = words.length === 0 ? spoken(paragraph) : joined(words);
  if (!text && secondary.length === 0) return undefined;
  const start = stamp(paragraph, 'begin') ??
    words[0]?.start ??
    secondary[0]?.start ??
    0;
  const endRaw = stamp(paragraph, 'end') ?? words[words.length - 1]?.end;
  const end = endRaw !== undefined ? Math.max(endRaw, start) : undefined;
  return {
    start,
    end,
    text,
    words: words.length > 0 ? words : undefined,
    secondary,
    voice: voiceOf(paragraph, lead, singers),
  };
}

function voiceOf(
  paragraph: Element,
  lead: string | undefined,
  singers: Map<string, boolean>,
): 'lead' | 'counter' {
  const agent = attrNS(paragraph, META, 'agent');
  if (!agent) return 'lead';
  return sings(singers, agent) && agent !== lead ? 'counter' : 'lead';
}

function sings(singers: Map<string, boolean>, agent: string): boolean {
  return singers.get(agent) ?? false;
}

function sung(parent: Element): [LyricsWord[], LyricsLane[]] {
  const words: LyricsWord[] = [];
  const lanes: LyricsLane[] = [];
  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType === 3) {
      const text = child.textContent ?? '';
      const last = words[words.length - 1];
      if (last) last.text += text;
      continue;
    }
    if (child.nodeType !== 1) continue;
    const el = child as Element;
    const role = roleOf(el);
    if (role === BACKGROUND) {
      const lane = readLane(el);
      if (lane) lanes.push(lane);
    } else if (role !== undefined && ASIDES.includes(role)) {
      continue;
    } else if (el.hasAttribute('begin')) {
      const word = readWord(el);
      if (word) words.push(word);
    } else {
      const [inner, nested] = sung(el);
      words.push(...inner);
      lanes.push(...nested);
    }
  }
  return [words, lanes];
}

function readLane(span: Element): LyricsLane | undefined {
  const [words] = sung(span);
  const text = joined(words);
  if (!text) return undefined;
  const start = stamp(span, 'begin') ?? words[0]?.start;
  if (start === undefined) return undefined;
  const endRaw = stamp(span, 'end') ?? words[words.length - 1]?.end;
  return {
    start,
    end: endRaw,
    text,
    words: words.length > 0 ? words : undefined,
  };
}

function readWord(span: Element): LyricsWord | undefined {
  const start = stamp(span, 'begin');
  if (start === undefined) return undefined;
  const endRaw = stamp(span, 'end') ?? start;
  let text = '';
  for (const child of Array.from(span.childNodes)) {
    if (child.nodeType === 3) text += child.textContent ?? '';
  }
  if (!text.trim()) return undefined;
  return { start, end: Math.max(endRaw, start), text };
}

function spoken(paragraph: Element): string {
  const parts: string[] = [];
  const walker = paragraph.ownerDocument.createTreeWalker(paragraph, 4);
  let node = walker.nextNode();
  while (node) {
    if (!isAside(node)) parts.push(node.textContent ?? '');
    node = walker.nextNode();
  }
  return parts.join('').split(/\s+/).filter((p) => p.length > 0).join(' ');
}

function isAside(node: Node): boolean {
  let current = node.parentNode;
  while (current && current.nodeType === 1) {
    const role = roleOf(current as Element);
    if (role === BACKGROUND || (role !== undefined && ASIDES.includes(role))) return true;
    current = current.parentNode;
  }
  return false;
}

function joined(words: LyricsWord[]): string {
  return words.map((w) => w.text).join('').trim();
}

function roleOf(node: Element): string | undefined {
  return attrNS(node, META, 'role') ?? undefined;
}

function attrNS(el: Element, ns: string, name: string): string | undefined {
  const direct = el.getAttributeNS(ns, name);
  if (direct !== null && direct !== '') return direct;
  // Serialized fallbacks (`ttm:role`, bare `role`).
  for (const alt of [`ttm:${name}`, `ttml:${name}`, name]) {
    const value = el.getAttribute(alt);
    if (value !== null && value !== '') return value;
  }
  return undefined;
}

function stamp(node: Element, name: string): number | undefined {
  const raw = node.getAttribute(name);
  if (!raw) return undefined;
  const clean = raw.trim().replace(/s$/, '');
  let seconds = 0;
  for (const part of clean.split(':')) {
    const value = parseFloat(part);
    if (!Number.isFinite(value)) return undefined;
    seconds = seconds * 60 + value;
  }
  if (!Number.isFinite(seconds)) return undefined;
  const clamped = Math.max(0, seconds);
  return Number.isFinite(clamped) ? clamped : undefined;
}
