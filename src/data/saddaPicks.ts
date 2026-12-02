/**
 * saddaPicks.ts — Curated playlists hand-picked by the Sadda team.
 * Each artist has their own playlist with an exclusive designed cover.
 */

import { Track } from '../types';
import { TauriBackendService } from '../utils/tauriBackend';

// Designed covers (bundled with the app)
import aliceInChains from '../assets/sada-picks/alice-in-chains.jpg';
import aphexTwin from '../assets/sada-picks/aphex-twin.jpg';
import bjork from '../assets/sada-picks/bjork.jpg';
import blackSabbath from '../assets/sada-picks/black-sabbath.jpg';
import bobMarley from '../assets/sada-picks/bob-marley.jpg';
import crimson from '../assets/sada-picks/crimson.jpg';
import fairuz from '../assets/sada-picks/fairuz.jpg';
import jackson from '../assets/sada-picks/jackson.jpg';
import jeffBuckley from '../assets/sada-picks/jeff-buckley.jpg';
import kateBush from '../assets/sada-picks/kate-bush.jpg';
import lanaDelRey from '../assets/sada-picks/lana-del-rey.jpg';
import majida from '../assets/sada-picks/majida.jpg';
import metallica from '../assets/sada-picks/metallica.jpg';
import pinkFloyd from '../assets/sada-picks/pink-floyd.jpg';
import radiohead from '../assets/sada-picks/radiohead.jpg';
import rahbani from '../assets/sada-picks/rahbani.jpg';
import saddaPicksCover from '../assets/sada-picks/sadda-picks.jpg';
import slowdive from '../assets/sada-picks/slowdive.jpg';
import theCure from '../assets/sada-picks/the-cure.jpg';
import theSmiths from '../assets/sada-picks/the-smiths.jpg';
import theStrokes from '../assets/sada-picks/the-strokes.jpg';

export { saddaPicksCover };

export interface SaddaPick {
  id: string;
  /** Artist display name shown on the card */
  artist: string;
  /** Query used to build the artist's playlist tracks */
  query: string;
  coverUrl: string;
  descriptionEn: string;
  descriptionAr: string;
}

export const SADDA_PICKS: SaddaPick[] = [
  {
    id: 'pick_radiohead',
    artist: 'Radiohead',
    query: 'Radiohead',
    coverUrl: radiohead,
    descriptionEn: 'Art-rock pioneers — from Creep to A Moon Shaped Pool.',
    descriptionAr: 'رواد الروك الفني — من Creep إلى A Moon Shaped Pool.',
  },
  {
    id: 'pick_pink_floyd',
    artist: 'Pink Floyd',
    query: 'Pink Floyd',
    coverUrl: pinkFloyd,
    descriptionEn: 'Psychedelic epics and the greatest concept albums ever made.',
    descriptionAr: 'ملحمات سايكدلكية وأعظم الألبومات المفاهيمية على الإطلاق.',
  },
  {
    id: 'pick_the_cure',
    artist: 'The Cure',
    query: 'The Cure',
    coverUrl: theCure,
    descriptionEn: 'Gothic heartbreak and pop brilliance in one band.',
    descriptionAr: 'حزن قوطي وعبقرية بوب في فرقة واحدة.',
  },
  {
    id: 'pick_the_smiths',
    artist: 'The Smiths',
    query: 'The Smiths',
    coverUrl: theSmiths,
    descriptionEn: "Morrissey's melancholy meets Marr's jangling guitars.",
    descriptionAr: 'حزن موريسي يلتقي بإيتار مار الرنان.',
  },
  {
    id: 'pick_lana_del_rey',
    artist: 'Lana Del Rey',
    query: 'Lana Del Rey',
    coverUrl: lanaDelRey,
    descriptionEn: 'Cinematic sad-core and timeless American melancholia.',
    descriptionAr: 'حزن سينمائي خالد وحنين أمريكي أبدي.',
  },
  {
    id: 'pick_bjork',
    artist: 'Björk',
    query: 'Björk',
    coverUrl: bjork,
    descriptionEn: 'Icelandic icon — avant-garde electronics and soaring vocals.',
    descriptionAr: 'أيقونة آيسلندا — إلكترونيات طليعية وصوت يخترق السماء.',
  },
  {
    id: 'pick_kate_bush',
    artist: 'Kate Bush',
    query: 'Kate Bush',
    coverUrl: kateBush,
    descriptionEn: 'Art-pop sorcery — Running Up That Hill and far beyond.',
    descriptionAr: 'سحر البوب الفني — Running Up That Hill وما بعدها بكثير.',
  },
  {
    id: 'pick_aphex_twin',
    artist: 'Aphex Twin',
    query: 'Aphex Twin',
    coverUrl: aphexTwin,
    descriptionEn: 'Brain-dancing IDM from electronic music\u2019s most restless mind.',
    descriptionAr: 'موسيقى ذكية من أكثر عقول الموسيقى الإلكترونية جرأة.',
  },
  {
    id: 'pick_slowdive',
    artist: 'Slowdive',
    query: 'Slowdive',
    coverUrl: slowdive,
    descriptionEn: 'Dreamwash guitars — the definitive shoegaze experience.',
    descriptionAr: 'إيتارات كالحلم — التجربة الأسمى لموسيقى الشوجيز.',
  },
  {
    id: 'pick_the_strokes',
    artist: 'The Strokes',
    query: 'The Strokes',
    coverUrl: theStrokes,
    descriptionEn: 'NYC garage-cool that rewired indie rock in the 2000s.',
    descriptionAr: 'برودة الجراج النيويوركري التي أعادت تشكيل الإندي روك.',
  },
  {
    id: 'pick_jeff_buckley',
    artist: 'Jeff Buckley',
    query: 'Jeff Buckley',
    coverUrl: jeffBuckley,
    descriptionEn: 'A voice like no other — Grace and haunting live gems.',
    descriptionAr: 'صوت لا يشبه أحدًا — Grace وجواهر حية مؤثرة.',
  },
  {
    id: 'pick_alice_in_chains',
    artist: 'Alice In Chains',
    query: 'Alice In Chains',
    coverUrl: aliceInChains,
    descriptionEn: 'Seattle darkness — harmony-laden grunge at its heaviest.',
    descriptionAr: 'العتمة السياتلية — جرنج ثقيل بنغمات متناغمة.',
  },
  {
    id: 'pick_black_sabbath',
    artist: 'Black Sabbath',
    query: 'Black Sabbath',
    coverUrl: blackSabbath,
    descriptionEn: 'The birth of heavy metal. Everything starts here.',
    descriptionAr: 'ميلاد الهيفي ميتال. كل شيء بدأ من هنا.',
  },
  {
    id: 'pick_metallica',
    artist: 'Metallica',
    query: 'Metallica',
    coverUrl: metallica,
    descriptionEn: 'Masters of Puppets and thrash that conquered the world.',
    descriptionAr: 'سادة الثراش ميتال الذين فتحوا العالم.',
  },
  {
    id: 'pick_king_crimson',
    artist: 'King Crimson',
    query: 'King Crimson',
    coverUrl: crimson,
    descriptionEn: '21st Century prog — chaotic, brilliant, uncompromising.',
    descriptionAr: 'بروج روك فاخر — فوضوي، عبقري، بلا مساومة.',
  },
  {
    id: 'pick_bob_marley',
    artist: 'Bob Marley',
    query: 'Bob Marley',
    coverUrl: bobMarley,
    descriptionEn: 'One love — reggae anthems from the legend himself.',
    descriptionAr: 'حب واحد — أناشيد الريغي من الأسطورة نفسها.',
  },
  {
    id: 'pick_michael_jackson',
    artist: 'Michael Jackson',
    query: 'Michael Jackson',
    coverUrl: jackson,
    descriptionEn: 'The King of Pop — Thriller, Bad and pure showmanship.',
    descriptionAr: 'ملك البوب — Thriller وBad وبراعة عرض خالصة.',
  },
  {
    id: 'pick_fairuz',
    artist: 'Fairuz',
    query: 'Fairuz',
    coverUrl: fairuz,
    descriptionEn: 'The voice of the Arab world — mornings never sound the same.',
    descriptionAr: 'صوت العالم العربي — الصباح لا يكون جميلاً إلا بها.',
  },
  {
    id: 'pick_majida_el_roumi',
    artist: 'Majida El Roumi',
    query: 'Majida El Roumi',
    coverUrl: majida,
    descriptionEn: 'The lady of Arabic song — timeless tarab and poetry.',
    descriptionAr: 'سيدة الأغنية العربية — طراب وشعر لا يُنسى.',
  },
  {
    id: 'pick_rahbani_brothers',
    artist: 'Rahbani Brothers',
    query: 'Rahbani Brothers',
    coverUrl: rahbani,
    descriptionEn: 'Architects of the Lebanese musical golden age.',
    descriptionAr: 'مهندسو العصر الذهبي للموسيقى اللبنانية.',
  },
];

/* ------------------------------------------------------------------ */
/* Playlist building                                                   */
/* ------------------------------------------------------------------ */

const pickCache = new Map<string, Track[]>();
const pendingFetches = new Map<string, Promise<Track[]>>();

/** Fetch (and cache) the Sadda team-curated tracklist for one pick. */
export async function fetchSaddaPickTracks(pick: SaddaPick): Promise<Track[]> {
  const cached = pickCache.get(pick.id);
  if (cached && cached.length > 0) return cached;

  const inFlight = pendingFetches.get(pick.id);
  if (inFlight) return inFlight;

  const task = (async () => {
    let tracks: Track[] = [];
    try {
      // SoundCloud search returns streamable tracks directly
      tracks = await TauriBackendService.searchSoundCloudTracks(pick.query);
      if (!tracks || tracks.length < 5) {
        tracks = await TauriBackendService.searchTracks(pick.query);
      }
    } catch {
      try {
        tracks = await TauriBackendService.searchTracks(pick.query);
      } catch {
        tracks = [];
      }
    }
    // Keep only entries by the picked artist where possible
    const q = pick.artist.toLowerCase();
    const own = tracks.filter((t) => (t.a || '').toLowerCase().includes(q));
    const finalTracks = (own.length >= 5 ? own : tracks).slice(0, 30);
    if (finalTracks.length > 0) {
      pickCache.set(pick.id, finalTracks);
    }
    return finalTracks;
  })();

  pendingFetches.set(pick.id, task);
  try {
    return await task;
  } finally {
    pendingFetches.delete(pick.id);
  }
}
