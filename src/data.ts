// Canonical palette lives in lib/palette.ts; re-exported for compatibility.
export { palette } from './lib/palette';

export interface I18nDict {
  searchPh: string;
  navigation: string;
  home: string;
  library: string;
  playlists: string;
  createPlaylist: string;
  madeForYou: string;
  recentlyPlayed: string;
  quickAccess: string;
  upNext: string;
  playAll: string;
  designSystem: string;
  arabicFontShowcase: string;
  designTokensTitle: string;
  // Player bar: load phases and the persistent playback error row.
  playerResolving: string;
  playerBuffering: string;
  playerErrorNoSource: string;
  playerErrorPlaybackFailed: string;
  playerErrorStopped: string;
  playerReasonTimeout: string;
  playerReasonOffline: string;
  playerReasonError: string;
  playerReasonNoMatch: string;
  playerRetry: string;
  playerDismiss: string;
}

export const i18n: Record<'en' | 'ar', I18nDict> = {
  en: {
    searchPh: "Search",
    navigation: "Navigation",
    home: "Home",
    library: "Library",
    playlists: "Playlists",
    createPlaylist: "Create playlist",
    madeForYou: "Made for you",
    recentlyPlayed: "Recently played",
    quickAccess: "Quick access",
    upNext: "Up next",
    playAll: "Play all",
    designSystem: "Design System Showcase",
    arabicFontShowcase: "Thmanyah Typeface Stack",
    designTokensTitle: "Sadda Design System Tokens",
    playerResolving: "Finding a source",
    playerBuffering: "Buffering",
    playerErrorNoSource: "Couldn't find a playable source",
    playerErrorPlaybackFailed: "Couldn't play this track",
    playerErrorStopped: "Playback stopped after several tracks failed in a row",
    playerReasonTimeout: "The search timed out.",
    playerReasonOffline: "You seem to be offline.",
    playerReasonError: "The sources returned an error.",
    playerReasonNoMatch: "No source has this track.",
    playerRetry: "Retry",
    playerDismiss: "Dismiss"
  },
  ar: {
    searchPh: "ابحث عن الأغاني والملحنين...",
    navigation: "التنقل Main",
    home: "الرئيسية",
    library: "المكتبة",
    playlists: "قوائم التشغيل",
    createPlaylist: "إنشاء قائمة",
    madeForYou: "صُنِع لأجلك",
    recentlyPlayed: "المُشغَّل مؤخراً",
    quickAccess: "وصول سريع",
    upNext: "التالي بالانتظار",
    playAll: "تشغيل الكل",
    designSystem: "عرض نظام التصميم",
    arabicFontShowcase: "خطوط ثمانية العربية الفاخرة",
    designTokensTitle: "رموز نظام تصميم تطبيق صدى",
    playerResolving: "جارٍ البحث عن مصدر",
    playerBuffering: "جارٍ التحميل",
    playerErrorNoSource: "تعذر العثور على مصدر للتشغيل",
    playerErrorPlaybackFailed: "تعذر تشغيل هذا المقطع",
    playerErrorStopped: "توقف التشغيل بعد فشل عدة مقاطع متتالية",
    playerReasonTimeout: "انتهت مهلة البحث.",
    playerReasonOffline: "يبدو أنك غير متصل بالإنترنت.",
    playerReasonError: "أرجعت المصادر خطأً.",
    playerReasonNoMatch: "لا يتوفر هذا المقطع في أي مصدر.",
    playerRetry: "إعادة المحاولة",
    playerDismiss: "إغلاق"
  }
};
