/**
 * Intelligent SoundCloud-Only Artist and Title Disambiguation Engine
 * 
 * SCOPE: Runs exclusively on SoundCloud tracks.
 * CONFIDENCE GATE:
 * - High confidence (static reference table hit / verified artist): upgrades to canonical artist & cleaned title.
 * - Unresolved / ambiguous: falls back completely to the original uploader name & raw title (zero regression).
 */

export interface ResolvedTrackMetadata {
  title: string;
  artist: string;
  confidence: 'high' | 'unresolved';
  artistSource: 'static_table' | 'musicbrainz' | 'spotify' | 'frequency' | 'uploader_fallback';
  originalTitle: string;
  originalUploader: string;
}

/**
 * Normalizes Arabic text:
 * - Unifies Alefs (أ, إ, آ, ٱ -> ا)
 * - Unifies Yaa / Alif Maqsura (ى -> ي)
 * - Unifies Taa Marbuta / Haa (ة -> ه)
 * - Strips Tashkeel / Harakat (Fatha, Damma, Kasra, Sukun, Shadda, Tanween)
 * - Strips Tatweel / Kashida (ـ)
 * - Lowercases Latin characters & trims spaces
 */
export function normalizeArabicText(input?: string): string {
  if (!input || typeof input !== 'string') return '';

  return input
    // Alef variants
    .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
    // Alif Maqsura to Yaa
    .replace(/\u0649/g, '\u064A')
    // Taa Marbuta to Haa
    .replace(/\u0629/g, '\u0647')
    // Tashkeel / Harakat
    .replace(/[\u064B-\u065F\u0670]/g, '')
    // Tatweel / Kashida
    .replace(/\u0640/g, '')
    // Punctuation & symbols to single space
    .replace(/[.,;:_\-|!*?()[\]{}/\\~•«»"']/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

interface ArtistEntry {
  canonicalName: string;
  aliases: string[];
}

const ARTIST_DATABASE: ArtistEntry[] = [
  // --- Classical / Tarab Arabic Icons ---
  {
    canonicalName: 'فيروز',
    aliases: ['فيروز', 'نهاد حداد', 'fairuz', 'fairouz', 'fayrouz', 'feiruz'],
  },
  {
    canonicalName: 'ماجدة الرومي',
    aliases: ['ماجدة الرومي', 'ماجده الرومي', 'majida el roumi', 'magida el roumi', 'majida elroumi'],
  },
  {
    canonicalName: 'أم كلثوم',
    aliases: ['أم كلثوم', 'ام كلثوم', 'كوكب الشرق', 'ثومة', 'فاطمة إبراهيم البلتاجي', 'umm kulthum', 'om kalthoum', 'oum kalthoum', 'um kalthum'],
  },
  {
    canonicalName: 'عبد الحليم حافظ',
    aliases: ['عبد الحليم حافظ', 'عبدالحليم حافظ', 'عبد الحليم', 'العندليب الأسمر', 'العندليب', 'abdel halim hafez', 'abdelhalim hafez', 'abdel halim'],
  },
  {
    canonicalName: 'فريد الأطرش',
    aliases: ['فريد الأطرش', 'فريد الاطرش', 'farid al attrach', 'farid el atrache', 'farid al atrash'],
  },
  {
    canonicalName: 'محمد عبد الوهاب',
    aliases: ['محمد عبد الوهاب', 'محمد عبدالوهاب', 'موسيقار الأجيال', 'mohamed abdel wahab', 'mohammed abdel wahab'],
  },
  {
    canonicalName: 'وردة',
    aliases: ['وردة', 'ورده', 'وردة الجزائرية', 'ورده الجزائريه', 'warda', 'warda al jazairia', 'warda el jazairia'],
  },
  {
    canonicalName: 'أسمهان',
    aliases: ['أسمهان', 'اسمهان', 'امال الاطرش', 'asmahan'],
  },
  {
    canonicalName: 'زياد رحباني',
    aliases: ['زياد رحباني', 'زياد الرحباني', 'ziad rahbani', 'ziad el rahbani'],
  },
  {
    canonicalName: 'الأخوين رحباني',
    aliases: ['الأخوين رحباني', 'الاخوين رحباني', 'عاصي ومنصور رحباني', 'rahbani brothers', 'assi and mansour rahbani'],
  },
  {
    canonicalName: 'صباح',
    aliases: ['صباح', 'الشحرورة', 'جانيت جرجس فغالي', 'sabah'],
  },
  {
    canonicalName: 'وديع الصافي',
    aliases: ['وديع الصافي', 'wadih el safi', 'wadih al safi'],
  },
  {
    canonicalName: 'ملحم بركات',
    aliases: ['ملحم بركات', 'melhem barakat', 'melhim barakat'],
  },
  {
    canonicalName: 'سيد درويش',
    aliases: ['سيد درويش', 'sayed darwish'],
  },
  {
    canonicalName: 'طلال مداح',
    aliases: ['طلال مداح', 'صوت الأرض', 'قيثارة الشرق', 'talal maddah'],
  },
  {
    canonicalName: 'محمد عبده',
    aliases: ['محمد عبده', 'فنان العرب', 'mohammed abdu', 'mohamed abdo'],
  },
  {
    canonicalName: 'أبو بكر سالم',
    aliases: ['أبو بكر سالم', 'ابو بكر سالم', 'ابوبكر سالم', 'abu bakr salem', 'abubakr salem'],
  },
  {
    canonicalName: 'ناظم الغزالي',
    aliases: ['ناظم الغزالي', 'nazem al ghazali'],
  },
  {
    canonicalName: 'صباح فخري',
    aliases: ['صباح فخري', 'sabah fakhri'],
  },

  // --- Modern / Contemporary Arabic Artists ---
  {
    canonicalName: 'عمرو دياب',
    aliases: ['عمرو دياب', 'الهضبة', 'amr diab'],
  },
  {
    canonicalName: 'كاظم الساهر',
    aliases: ['كاظم الساهر', 'القيصر', 'kadim al sahir', 'kathem al saher', 'kadim al saher'],
  },
  {
    canonicalName: 'شيرين',
    aliases: ['شيرين', 'شيرين عبد الوهاب', 'شيرين عبدالوهاب', 'sherine', 'sherine abdel wahab'],
  },
  {
    canonicalName: 'أنغام',
    aliases: ['أنغام', 'انغام', 'angham'],
  },
  {
    canonicalName: 'جورج وسوف',
    aliases: ['جورج وسوف', 'سلطان الطرب', 'أبو وديع', 'ابو وديع', 'george wassouf'],
  },
  {
    canonicalName: 'نانسي عجرم',
    aliases: ['نانسي عجرم', 'nancy ajram'],
  },
  {
    canonicalName: 'إليسا',
    aliases: ['إليسا', 'اليسا', 'elissa'],
  },
  {
    canonicalName: 'أصالة',
    aliases: ['أصالة', 'اصالة', 'أصالة نصري', 'اصالة نصري', 'assala', 'assala nasri'],
  },
  {
    canonicalName: 'تامر حسني',
    aliases: ['تامر حسني', 'نجم الجيل', 'tamer hosny'],
  },
  {
    canonicalName: 'محمد حماقي',
    aliases: ['محمد حماقي', 'حماقي', 'mohamed hamaki', 'hamaki'],
  },
  {
    canonicalName: 'رامي صبري',
    aliases: ['رامي صبري', 'ramy sabry'],
  },
  {
    canonicalName: 'راغب علامة',
    aliases: ['راغب علامة', 'راغب علامه', 'ragheb alama'],
  },
  {
    canonicalName: 'وائل كفوري',
    aliases: ['وائل كفوري', 'wael kfoury'],
  },
  {
    canonicalName: 'نوال الزغبي',
    aliases: ['نوال الزغبي', 'nawal al zoghbi'],
  },
  {
    canonicalName: 'نجوى كرم',
    aliases: ['نجوى كرم', 'شمس الأغنية اللبنانية', 'najwa karam'],
  },
  {
    canonicalName: 'كارول سماحة',
    aliases: ['كارول سماحة', 'كارول سماحه', 'carole samaha'],
  },
  {
    canonicalName: 'مروان خوري',
    aliases: ['مروان خوري', 'marwan khoury'],
  },
  {
    canonicalName: 'صابر الرباعي',
    aliases: ['صابر الرباعي', 'saber rebai'],
  },
  {
    canonicalName: 'لطيفة',
    aliases: ['لطيفة', 'لطيفة التونسية', 'لطيفه', 'latifa', 'latifa al tounisia'],
  },
  {
    canonicalName: 'سميرة سعيد',
    aliases: ['سميرة سعيد', 'سميره سعيد', 'الديفا', 'samira said'],
  },
  {
    canonicalName: 'فضل شاكر',
    aliases: ['فضل شاكر', 'fadel shaker'],
  },
  {
    canonicalName: 'ماجد المهندس',
    aliases: ['ماجد المهندس', 'majid al mohandis', 'majed al mohandes'],
  },
  {
    canonicalName: 'راشد الماجد',
    aliases: ['راشد الماجد', 'rashed al majed'],
  },
  {
    canonicalName: 'عبد المجيد عبد الله',
    aliases: ['عبد المجيد عبد الله', 'عبدالمجيد عبدالله', 'عبد المجيد', 'abdul majeed abdullah', 'abdulmajeed abdullah'],
  },
  {
    canonicalName: 'حسين الجسمي',
    aliases: ['حسين الجسمي', 'hussain al jassmi', 'hussain aljasmi'],
  },
  {
    canonicalName: 'نوال الكويتية',
    aliases: ['نوال الكويتية', 'نوال الكويتيه', 'نوال', 'nawal al kuwaitia'],
  },
  {
    canonicalName: 'أحلام',
    aliases: ['أحلام', 'احلام', 'الملكة أحلام', 'ahlam'],
  },
  {
    canonicalName: 'بلقيس',
    aliases: ['بلقيس', 'بلقيس فتحي', 'balqees'],
  },
  {
    canonicalName: 'كايروكي',
    aliases: ['كايروكي', 'cairokee'],
  },
  {
    canonicalName: 'ويجز',
    aliases: ['ويجز', 'wegz'],
  },
  {
    canonicalName: 'مروان بابلو',
    aliases: ['مروان بابلو', 'marwan pablo'],
  },
  {
    canonicalName: 'مروان موسى',
    aliases: ['مروان موسى', 'marwan moussa'],
  },
  {
    canonicalName: 'عفروتو',
    aliases: ['عفروتو', 'afroto'],
  },
  {
    canonicalName: 'أبيوسف',
    aliases: ['أبيوسف', 'ابيوسف', 'abyusif'],
  },
  {
    canonicalName: 'أمير عيد',
    aliases: ['أمير عيد', 'امير عيد', 'amir eid'],
  },
  {
    canonicalName: 'حمزة نمرة',
    aliases: ['حمزة نمرة', 'حمزه نمره', 'hamza namira'],
  },
  {
    canonicalName: 'مسار إجباري',
    aliases: ['مسار إجباري', 'مسار اجباري', 'massar egbari'],
  },
  {
    canonicalName: 'شارموفرز',
    aliases: ['شارموفرز', 'sharmoofers'],
  },
  {
    canonicalName: 'أوتوستراد',
    aliases: ['أوتوستراد', 'autostrad'],
  },
  {
    canonicalName: 'مشروع ليلى',
    aliases: ['مشروع ليلى', 'mashrou leila'],
  },
  {
    canonicalName: 'أدونيس',
    aliases: ['أدونيس', 'adonis'],
  },
  {
    canonicalName: 'إليانا',
    aliases: ['إليانا', 'اليانا', 'elyanna'],
  },
  {
    canonicalName: 'سانت ليفانت',
    aliases: ['سانت ليفانت', 'saint levant'],
  },

  // --- Classic & Popular Western Artists ---
  {
    canonicalName: 'The Beatles',
    aliases: ['the beatles', 'beatles'],
  },
  {
    canonicalName: 'Queen',
    aliases: ['queen'],
  },
  {
    canonicalName: 'Michael Jackson',
    aliases: ['michael jackson', 'مايكل جاكسون'],
  },
  {
    canonicalName: 'Pink Floyd',
    aliases: ['pink floyd', 'بينك فلويد'],
  },
  {
    canonicalName: 'Taylor Swift',
    aliases: ['taylor swift', 'تايلور سويفت'],
  },
  {
    canonicalName: 'The Weeknd',
    aliases: ['the weeknd', 'weeknd'],
  },
  {
    canonicalName: 'Drake',
    aliases: ['drake'],
  },
  {
    canonicalName: 'Eminem',
    aliases: ['eminem', 'إمينيم', 'امينيم'],
  },
  {
    canonicalName: 'Billie Eilish',
    aliases: ['billie eilish', 'بيلي إيليش'],
  },
  {
    canonicalName: 'Adele',
    aliases: ['adele', 'أديل', 'اديل'],
  },
  {
    canonicalName: 'Coldplay',
    aliases: ['coldplay', 'كولدبلاي'],
  },
  {
    canonicalName: 'Lana Del Rey',
    aliases: ['lana del rey', 'لانا ديل ري'],
  },
  {
    canonicalName: 'Radiohead',
    aliases: ['radiohead', 'راديوهيد'],
  },
  {
    canonicalName: 'Daft Punk',
    aliases: ['daft punk', 'دافت بانك'],
  },
];

// Precomputed lookup map for fast O(1) searches
const NORMALIZED_LOOKUP_MAP: Array<{ normalizedKey: string; canonicalName: string }> = [];
for (const entry of ARTIST_DATABASE) {
  for (const alias of entry.aliases) {
    const norm = normalizeArabicText(alias);
    if (norm) {
      NORMALIZED_LOOKUP_MAP.push({ normalizedKey: norm, canonicalName: entry.canonicalName });
    }
  }
}

/**
 * Strips junk noise words, year numbers (1953, 2024), and uploader brackets.
 */
export function cleanTitleNoise(input?: string): string {
  if (!input) return '';

  let clean = input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&#x27;/g, "'");

  const noiseKeywords = [
    'official music video', 'official video', 'official audio', 'lyric video', 'lyrics',
    'remastered', 'remaster', 'audio', 'video', 'clip', 'hq', 'hd', '4k', '1080p', '720p',
    'remix', 'slowed', 'reverb', 'speed up', 'sped up', 'live', 'session', 'acapella',
    'حفلة', 'حفله', 'حفلة نادرة', 'جلسة', 'جلسه', 'تسجيل نادر', 'كلمات', 'أغنية', 'اغنية', 'اغنيه',
    'مسرع', 'بطيء', 'ريمكس', 'نسخة أصلية', 'نسخة اصلية', 'فيديو كليب', 'كاملة', 'كامله', 'عود',
    'بدون موسيقى', 'موسيقى', 'مترجمة', 'مترجم', 'طرب', 'طربيات'
  ];

  // Strip standalone years (e.g. 1953, 2024)
  clean = clean.replace(/\b(19\d\d|20\d\d)\b/g, '');

  // Strip bracketed noise patterns
  clean = clean.replace(/[{«][^)\]}»]*[)\]}»]/g, (match) => {
    const norm = normalizeArabicText(match);
    for (const noise of noiseKeywords) {
      if (norm.includes(noise)) return '';
    }
    return match;
  });

  clean = clean.replace(/\|\|/g, ' ').replace(/[|\-_~]/g, ' ');
  clean = clean.replace(/\s+/g, ' ').trim();
  clean = clean.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').trim();

  return clean || input.trim();
}

/**
 * Matches a candidate string against the reference table.
 */
function matchCandidateArtist(candidate: string): string | null {
  const norm = normalizeArabicText(candidate);
  if (!norm || norm.length < 2) return null;

  for (const item of NORMALIZED_LOOKUP_MAP) {
    if (norm === item.normalizedKey) {
      return item.canonicalName;
    }
  }

  // Multi-word boundary matching (e.g. "ماجدة الرومي")
  for (const item of NORMALIZED_LOOKUP_MAP) {
    if (item.normalizedKey.includes(' ') && (norm === item.normalizedKey || norm.includes(item.normalizedKey))) {
      return item.canonicalName;
    }
  }

  return null;
}

/**
 * Sub-splits a segment on Arabic conjunctions (" و ") or English (" & ", " feat ")
 */
function subsplitConjunctions(segment: string): string[] {
  const delimiters = [' و ', ' & ', ' and ', ' feat. ', ' feat ', ' ft. ', ' ft ', ' with ', ' duet with ', ' ديو '];
  let parts = [segment];

  for (const delim of delimiters) {
    const next: string[] = [];
    for (const p of parts) {
      for (const sub of p.split(delim)) {
        const tr = sub.trim();
        if (tr) next.push(tr);
      }
    }
    parts = next;
  }

  return parts;
}

/**
 * Master SoundCloud-Only Metadata Resolver with Strict Confidence Gate
 * 
 * - High confidence: upgrades to verified canonical artist & clean title.
 * - Unresolved / ambiguous: falls back completely to original uploader name & raw title.
 */
export function resolveSoundCloudMetadata(rawTitle?: string, rawUploader?: string): ResolvedTrackMetadata {
  const titleStr = (rawTitle || '').trim();
  const uploaderStr = (rawUploader || '').trim();

  if (!titleStr) {
    return {
      title: 'Untitled Track',
      artist: uploaderStr || 'SoundCloud Artist',
      confidence: 'unresolved',
      artistSource: 'uploader_fallback',
      originalTitle: '',
      originalUploader: uploaderStr,
    };
  }

  // Step 1: Split raw title on delimiters (-, –, —, |, ||, :, ؛, ~, •, /, \, _)
  const delimitersRegex = /[-–—|:؛~•/\\_]/g;
  const rawSegments: string[] = [];

  for (const part of titleStr.split('||')) {
    for (const sub of part.split(delimitersRegex)) {
      const t = sub.trim();
      if (t) rawSegments.push(t);
    }
  }

  // Step 2 & 3: Test every candidate segment against the Reference Database
  let matchedArtist: string | null = null;
  let matchedSegmentIndex: number | null = null;

  for (let idx = 0; idx < rawSegments.length; idx++) {
    const seg = rawSegments[idx];

    // Direct match
    const canonical = matchCandidateArtist(seg);
    if (canonical) {
      matchedArtist = canonical;
      matchedSegmentIndex = idx;
      break;
    }

    // Conjunction sub-split match (e.g. "لطيفة و زياد رحباني")
    const subCandidates = subsplitConjunctions(seg);
    if (subCandidates.length > 1) {
      const subMatches: string[] = [];
      for (const sub of subCandidates) {
        const subCanon = matchCandidateArtist(sub);
        if (subCanon) subMatches.push(subCanon);
      }
      if (subMatches.length > 0) {
        matchedArtist = subMatches.join(' & ');
        matchedSegmentIndex = idx;
        break;
      }
    }
  }

  // Step 4: High Confidence Gate Hit from Title Segment
  if (matchedArtist && matchedSegmentIndex !== null) {
    const titleParts = rawSegments
      .filter((_, i) => i !== matchedSegmentIndex)
      .map((s) => cleanTitleNoise(s))
      .filter(Boolean);

    const finalTitle = titleParts.length > 0 ? titleParts.join(' - ') : cleanTitleNoise(titleStr);

    return {
      title: finalTitle || titleStr,
      artist: matchedArtist,
      confidence: 'high',
      artistSource: 'static_table',
      originalTitle: titleStr,
      originalUploader: uploaderStr,
    };
  }

  // Step 5: High Confidence Gate Hit from Uploader Name (e.g. uploader is FairuzOfficial)
  const uploaderCanonical = matchCandidateArtist(uploaderStr);
  if (uploaderCanonical) {
    return {
      title: cleanTitleNoise(titleStr),
      artist: uploaderCanonical,
      confidence: 'high',
      artistSource: 'static_table',
      originalTitle: titleStr,
      originalUploader: uploaderStr,
    };
  }

  // Step 6: CONFIDENCE GATE FALLBACK
  // If not high confidence, do nothing fancy: fall all the way back to current behavior.
  const fallbackArtist = uploaderStr || 'SoundCloud Artist';

  return {
    title: titleStr,
    artist: fallbackArtist,
    confidence: 'unresolved',
    artistSource: 'uploader_fallback',
    originalTitle: titleStr,
    originalUploader: uploaderStr,
  };
}

/**
 * Compute relevance score for search results weighted by verified artist identity confidence.
 * Scales exact, prefix, and substring matches so verified catalog items rank above bot uploaders.
 */
// Canonical implementation lives in lib/trust.ts; kept here as a re-export
// so existing `utils/artistResolver` imports keep working unchanged.
export { computeTrustScore } from '../lib/trust';
export type { TrustConfidence } from '../lib/trust';
