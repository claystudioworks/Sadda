import React, { useId } from 'react';
import likedSongsStarPng from '../../assets/sf-symbols-online/star.fill.png';
import compilationsFolderPng from '../../assets/sf-symbols-online/folder.badge.person.crop.png';
import speakerPng from '../../assets/sf-symbols-online/speaker.fill.png';
import speakerOneWavePng from '../../assets/sf-symbols-online/speaker.1.fill.png';
import speakerTwoWavesPng from '../../assets/sf-symbols-online/speaker.2.fill.png';
import speakerThreeWavesPng from '../../assets/sf-symbols-online/speaker.3.fill.png';
import { SFIcon } from '@bradleyhodges/sfsymbols-react';
import type { IconDefinition } from '@bradleyhodges/sfsymbols-types';
import { useAppearancePrefs } from '../../utils/appearancePrefs';
import {
  sfAirplayAudio,
  sfAirplayVideo,
  sfAntennaRadiowavesLeftAndRight,
  sfAppleLogo,
  sfArrowClockwise,
  sfArrowDownCircle,
  sfArrowDownCircleFill,
  sfArrowDownRightAndArrowUpLeft,
  sfArrowTrianglehead2ClockwiseRotate90,
  sfArrowUpForwardApp,
  sfArrowUpLeftAndArrowDownRight,
  sfArrowUpRight,
  sfBackwardFill,
  sfBell,
  sfBellFill,
  sfBellSlash,
  sfBellSlashFill,
  sfBrandSoundcloud,
  sfBrandSpotify,
  sfBrandYoutube,
  sfCamera,
  sfCameraFill,
  sfChartLineUptrendXyaxis,
  sfCheckmark,
  sfCheckmarkCircleFill,
  sfCheckmarkSealFill,
  sfChevronDown,
  sfChevronLeft,
  sfChevronRight,
  sfChevronUp,
  sfClock,
  sfClockFill,
  sfCloudFill,
  sfDocumentOnDocument,
  sfDotRadiowavesLeftAndRight,
  sfEllipsis,
  sfEllipsisCircle,
  sfExclamationmarkCircle,
  sfExclamationmarkCircleFill,
  sfExclamationmarkTriangle,
  sfExclamationmarkTriangleFill,
  sfEye,
  sfEyeSlash,
  sfFlameFill,
  sfFolder,
  sfFolderBadgePlus,
  sfFolderFill,
  sfForwardFill,
  sfGear,
  sfGearCircle,
  sfGearCircleFill,
  sfGearshape,
  sfGearshapeFill,
  sfGlobe,
  sfHeadphones,
  sfHeart,
  sfHeartFill,
  sfHeartSquare,
  sfHeartSquareFill,
  sfHouse,
  sfHouseFill,
  sfInfoCircle,
  sfInfoCircleFill,
  sfKeyboard,
  sfLine3Horizontal,
  sfLine3HorizontalDecrease,
  sfLink,
  sfLinkBadgePlus,
  sfListBullet,
  sfLock,
  sfLockFill,
  sfLockOpen,
  sfLockOpenFill,
  sfMagnifyingglass,
  sfMappin,
  sfMicrophone,
  sfMicrophoneFill,
  sfMinus,
  sfMoonFill,
  sfMusicNote,
  sfMusicNoteList,
  sfMusicQuarternote3,
  sfOpticaldisc,
  sfPauseFill,
  sfPencil,
  sfPerson2Fill,
  sfPersonCircle,
  sfPersonCircleFill,
  sfPersonCropCircle,
  sfPersonCropCircleFill,
  sfPersonCropSquare,
  sfPersonCropSquareFill,
  sfPersonFill,
  sfPhoto,
  sfPin,
  sfPinFill,
  sfPip,
  sfPlayFill,
  sfPlus,
  sfPlusCircle,
  sfPlusSquare,
  sfQrcode,
  sfQuoteBubble,
  sfQuoteBubbleFill,
  sfRadio,
  sfRectanglePortraitAndArrowRight,
  sfRectangleStack,
  sfRepeat,
  sfRepeat1,
  sfSafari,
  sfShuffle,
  sfSidebarLeft,
  sfSliderVertical3,
  sfSparkles,
  sfSpeakerSlashFill,
  sfSpeakerWave1Fill,
  sfSpeakerWave2,
  sfSpeakerWave2Fill,
  sfSpeakerWave3Fill,
  sfSpeakerZzz,
  sfSpeakerZzzFill,
  sfSquare,
  sfSquareAndArrowUp,
  sfSquareGrid2x2,
  sfSquareGrid2x2Fill,
  sfSquareGrid3x3,
  sfSquareGrid3x3Square,
  sfSquareStack,
  sfSquareStackFill,
  sfStar,
  sfStarFill,
  sfStarSquare,
  sfStarSquareFill,
  sfSunMaxFill,
  sfTextBadgePlus,
  sfTextLineFirstAndArrowtriangleForward,
  sfTrash,
  sfTrashFill,
  sfWaveform,
  sfWaveformPathEcg,
  sfXmark,
  sfXmarkCircleFill,
} from '@bradleyhodges/sfsymbols';

/**
 * SF Symbols — every name here is an official Apple SF Symbol, rendered via the
 * official `@bradleyhodges/sfsymbols` pack (v7.0.4).
 *
 * Names are the canonical SF Symbol names; a few legacy/renamed names used by
 * this codebase are mapped to their closest pack equivalent (e.g. `mic` →
 * `microphone`, `speaker.2` → `speaker.wave.2`, `compass` → `safari`).
 * `brand` names (soundcloud, spotify) render official brand glyphs.
 */
export type SFSymbolName =
  | 'liked-songs-star'
  | 'folder.badge.person.crop'
  | 'airplayaudio'
  | 'airplayvideo'
  | 'antenna.radiowaves.left.and.right'
  | 'apple.logo'
  | 'arrow.clockwise'
  | 'arrow.down.circle'
  | 'arrow.down.circle.fill'
  | 'arrow.down.right.and.arrow.up.left'
  | 'arrow.triangle.2.circlepath'
  | 'arrow.up.forward.app'
  | 'arrow.up.left.and.arrow.down.right'
  | 'arrow.up.right'
  | 'backward.fill'
  | 'bell'
  | 'bell.fill'
  | 'bell.slash'
  | 'bell.slash.fill'
  | 'camera'
  | 'camera.fill'
  | 'chart.line.uptrend.xyaxis'
  | 'checkmark'
  | 'checkmark.circle.fill'
  | 'checkmark.seal.fill'
  | 'chevron.down'
  | 'chevron.left'
  | 'chevron.right'
  | 'chevron.up'
  | 'clock'
  | 'clock.fill'
  | 'cloud.fill'
  | 'compass'
  | 'doc.on.doc'
  | 'dot.radiowaves.left.and.right'
  | 'ellipsis'
  | 'ellipsis.circle'
  | 'exclamationmark.circle'
  | 'exclamationmark.circle.fill'
  | 'exclamationmark.triangle'
  | 'exclamationmark.triangle.fill'
  | 'eye'
  | 'eye.slash'
  | 'flame.fill'
  | 'folder'
  | 'folder.fill'
  | 'folder.badge.plus'
  | 'forward.fill'
  | 'gear'
  | 'gear.circle'
  | 'gear.circle.fill'
  | 'gear.fill'
  | 'gearshape'
  | 'gearshape.fill'
  | 'globe'
  | 'headphones'
  | 'heart'
  | 'heart.fill'
  | 'heart.square'
  | 'heart.square.fill'
  | 'house'
  | 'house.fill'
  | 'info.circle'
  | 'info.circle.fill'
  | 'keyboard'
  | 'line.3.horizontal'
  | 'line.3.horizontal.decrease'
  | 'link'
  | 'link.badge.plus'
  | 'list.bullet'
  | 'lock'
  | 'lock.fill'
  | 'lock.open'
  | 'lock.open.fill'
  | 'magnifyingglass'
  | 'mappin'
  | 'mic'
  | 'mic.fill'
  | 'minus'
  | 'moon.fill'
  | 'music.mic'
  | 'music.note'
  | 'music.note.list'
  | 'music.quarternote.3'
  | 'opticaldisc'
  | 'pause.fill'
  | 'pencil'
  | 'person.2.fill'
  | 'person.circle'
  | 'person.circle.fill'
  | 'person.crop.circle'
  | 'person.crop.circle.fill'
  | 'person.crop.square'
  | 'person.crop.square.fill'
  | 'person.fill'
  | 'photo'
  | 'pin'
  | 'pin.fill'
  | 'pip'
  | 'play.fill'
  | 'plus'
  | 'plus.circle'
  | 'plus.square'
  | 'qrcode'
  | 'quote.bubble'
  | 'quote.bubble.fill'
  | 'radio'
  | 'rectangle.portrait.and.arrow.right'
  | 'rectangle.stack'
  | 'repeat'
  | 'repeat.1'
  | 'safari'
  | 'shuffle'
  | 'sidebar.left'
  | 'slider.vertical.3'
  | 'sparkles'
  | 'speaker.1.fill'
  | 'speaker.2'
  | 'speaker.2.fill'
  | 'speaker.3.fill'
  | 'speaker.fill'
  | 'speaker.slash.fill'
  | 'speaker.wave.1.fill'
  | 'speaker.wave.2'
  | 'speaker.wave.2.fill'
  | 'speaker.wave.3.fill'
  | 'speaker.zzz'
  | 'speaker.zzz.fill'
  | 'square'
  | 'square.and.arrow.up'
  | 'square.grid.2x2'
  | 'square.grid.2x2.fill'
  | 'square.grid.3x3'
  | 'square.grid.3x3.square'
  | 'square.stack'
  | 'square.stack.fill'
  | 'star'
  | 'star.fill'
  | 'star.square'
  | 'star.square.fill'
  | 'sun.max.fill'
  | 'text.badge.plus'
  | 'text.line.first.and.arrowtriangle.forward'
  | 'trash'
  | 'trash.fill'
  | 'waveform'
  | 'waveform.path.ecg'
  | 'xmark'
  | 'xmark.circle.fill'
  | 'soundcloud'
  | 'spotify'
  | 'youtube';

/** Static symbol table: SFSymbolName → pack IconDefinition (7.0.4). */
const SF_SYMBOLS: Record<SFSymbolName, IconDefinition | string> = {
  'liked-songs-star': likedSongsStarPng,
  'folder.badge.person.crop': compilationsFolderPng,
  'speaker.fill': speakerPng,
  'speaker.1.fill': speakerOneWavePng,
  'speaker.2.fill': speakerTwoWavesPng,
  'speaker.3.fill': speakerThreeWavesPng,
  'airplayaudio': sfAirplayAudio,
  'airplayvideo': sfAirplayVideo,
  'antenna.radiowaves.left.and.right': sfAntennaRadiowavesLeftAndRight,
  'apple.logo': sfAppleLogo,
  'arrow.clockwise': sfArrowClockwise,
  'arrow.down.circle': sfArrowDownCircle,
  'arrow.down.circle.fill': sfArrowDownCircleFill,
  'arrow.down.right.and.arrow.up.left': sfArrowDownRightAndArrowUpLeft,
  'arrow.triangle.2.circlepath': sfArrowTrianglehead2ClockwiseRotate90,
  'arrow.up.forward.app': sfArrowUpForwardApp,
  'arrow.up.left.and.arrow.down.right': sfArrowUpLeftAndArrowDownRight,
  'arrow.up.right': sfArrowUpRight,
  'backward.fill': sfBackwardFill,
  'bell': sfBell,
  'bell.fill': sfBellFill,
  'bell.slash': sfBellSlash,
  'bell.slash.fill': sfBellSlashFill,
  'camera': sfCamera,
  'camera.fill': sfCameraFill,
  'chart.line.uptrend.xyaxis': sfChartLineUptrendXyaxis,
  'checkmark': sfCheckmark,
  'checkmark.circle.fill': sfCheckmarkCircleFill,
  'checkmark.seal.fill': sfCheckmarkSealFill,
  'chevron.down': sfChevronDown,
  'chevron.left': sfChevronLeft,
  'chevron.right': sfChevronRight,
  'chevron.up': sfChevronUp,
  'clock': sfClock,
  'clock.fill': sfClockFill,
  'cloud.fill': sfCloudFill,
  'compass': sfSafari,
  'doc.on.doc': sfDocumentOnDocument,
  'dot.radiowaves.left.and.right': sfDotRadiowavesLeftAndRight,
  'ellipsis': sfEllipsis,
  'ellipsis.circle': sfEllipsisCircle,
  'exclamationmark.circle': sfExclamationmarkCircle,
  'exclamationmark.circle.fill': sfExclamationmarkCircleFill,
  'exclamationmark.triangle': sfExclamationmarkTriangle,
  'exclamationmark.triangle.fill': sfExclamationmarkTriangleFill,
  'eye': sfEye,
  'eye.slash': sfEyeSlash,
  'flame.fill': sfFlameFill,
  'folder': sfFolder,
  'folder.fill': sfFolderFill,
  'folder.badge.plus': sfFolderBadgePlus,
  'forward.fill': sfForwardFill,
  'gear': sfGear,
  'gear.circle': sfGearCircle,
  'gear.circle.fill': sfGearCircleFill,
  'gear.fill': sfGearshapeFill,
  'gearshape': sfGearshape,
  'gearshape.fill': sfGearshapeFill,
  'globe': sfGlobe,
  'headphones': sfHeadphones,
  'heart': sfHeart,
  'heart.fill': sfHeartFill,
  'heart.square': sfHeartSquare,
  'heart.square.fill': sfHeartSquareFill,
  'house': sfHouse,
  'house.fill': sfHouseFill,
  'info.circle': sfInfoCircle,
  'info.circle.fill': sfInfoCircleFill,
  'keyboard': sfKeyboard,
  'line.3.horizontal': sfLine3Horizontal,
  'line.3.horizontal.decrease': sfLine3HorizontalDecrease,
  'link': sfLink,
  'link.badge.plus': sfLinkBadgePlus,
  'list.bullet': sfListBullet,
  'lock': sfLock,
  'lock.fill': sfLockFill,
  'lock.open': sfLockOpen,
  'lock.open.fill': sfLockOpenFill,
  'magnifyingglass': sfMagnifyingglass,
  'mappin': sfMappin,
  'mic': sfMicrophone,
  'mic.fill': sfMicrophoneFill,
  'minus': sfMinus,
  'moon.fill': sfMoonFill,
  'music.mic': sfMicrophone,
  'music.note': sfMusicNote,
  'music.note.list': sfMusicNoteList,
  'music.quarternote.3': sfMusicQuarternote3,
  'opticaldisc': sfOpticaldisc,
  'pause.fill': sfPauseFill,
  'pencil': sfPencil,
  'person.2.fill': sfPerson2Fill,
  'person.circle': sfPersonCircle,
  'person.circle.fill': sfPersonCircleFill,
  'person.crop.circle': sfPersonCropCircle,
  'person.crop.circle.fill': sfPersonCropCircleFill,
  'person.crop.square': sfPersonCropSquare,
  'person.crop.square.fill': sfPersonCropSquareFill,
  'person.fill': sfPersonFill,
  'photo': sfPhoto,
  'pin': sfPin,
  'pin.fill': sfPinFill,
  'pip': sfPip,
  'play.fill': sfPlayFill,
  'plus': sfPlus,
  'plus.circle': sfPlusCircle,
  'plus.square': sfPlusSquare,
  'qrcode': sfQrcode,
  'quote.bubble': sfQuoteBubble,
  'quote.bubble.fill': sfQuoteBubbleFill,
  'radio': sfRadio,
  'rectangle.portrait.and.arrow.right': sfRectanglePortraitAndArrowRight,
  'rectangle.stack': sfRectangleStack,
  'repeat': sfRepeat,
  'repeat.1': sfRepeat1,
  'safari': sfSafari,
  'shuffle': sfShuffle,
  'sidebar.left': sfSidebarLeft,
  'slider.vertical.3': sfSliderVertical3,
  'sparkles': sfSparkles,
  'speaker.2': sfSpeakerWave2,
  'speaker.slash.fill': sfSpeakerSlashFill,
  'speaker.wave.1.fill': sfSpeakerWave1Fill,
  'speaker.wave.2': sfSpeakerWave2,
  'speaker.wave.2.fill': sfSpeakerWave2Fill,
  'speaker.wave.3.fill': sfSpeakerWave3Fill,
  'speaker.zzz': sfSpeakerZzz,
  'speaker.zzz.fill': sfSpeakerZzzFill,
  'square': sfSquare,
  'square.and.arrow.up': sfSquareAndArrowUp,
  'square.grid.2x2': sfSquareGrid2x2,
  'square.grid.2x2.fill': sfSquareGrid2x2Fill,
  'square.grid.3x3': sfSquareGrid3x3,
  'square.grid.3x3.square': sfSquareGrid3x3Square,
  'square.stack': sfSquareStack,
  'square.stack.fill': sfSquareStackFill,
  'star': sfStar,
  'star.fill': sfStarFill,
  'star.square': sfStarSquare,
  'star.square.fill': sfStarSquareFill,
  'sun.max.fill': sfSunMaxFill,
  'text.badge.plus': sfTextBadgePlus,
  'text.line.first.and.arrowtriangle.forward': sfTextLineFirstAndArrowtriangleForward,
  'trash': sfTrash,
  'trash.fill': sfTrashFill,
  'waveform': sfWaveform,
  'waveform.path.ecg': sfWaveformPathEcg,
  'xmark': sfXmark,
  'xmark.circle.fill': sfXmarkCircleFill,
  'soundcloud': sfBrandSoundcloud,
  'spotify': sfBrandSpotify,
  'youtube': sfBrandYoutube,
};

interface SFSymbolProps extends React.SVGProps<SVGSVGElement> {
  name: SFSymbolName;
  size?: number | string;
  className?: string;
  strokeWidth?: number | string;
}

export const SFSymbol: React.FC<SFSymbolProps> = ({
  name,
  size,
  className = 'w-5 h-5',
  strokeWidth: _strokeWidth,
  color,
  ...props
}) => {
  const { accent, iconStyle } = useAppearancePrefs();
  const maskId = useId();
  const icon = SF_SYMBOLS[name];
  if (!icon) return null;
  // Explicit colors in existing components remain in control (alerts, status,
  // selected controls and brand marks). The preference colors unstyled symbols.
  const hasLocalColor = /(?:^|\s)text-(?:ink|link|primary|white|black|red|blue|green|emerald|amber|yellow|rose|neutral|zinc|slate|gray|orange|purple|pink|violet|\[)/.test(className);
  let themedColor: string | undefined;
  if (!color && !hasLocalColor && !['soundcloud', 'spotify', 'youtube', 'apple.logo'].includes(name)) {
    if (iconStyle === 'accent') themedColor = accent;
    if (iconStyle === 'colorful') {
      if (/heart|star|flame/.test(name)) themedColor = '#F04461';
      else if (/music|play|pause|backward|forward|radio|headphones|waveform|speaker|shuffle|repeat/.test(name)) themedColor = accent;
      else if (/checkmark|cloud|folder|lock/.test(name)) themedColor = '#24A86B';
      else if (/exclamation|trash|xmark/.test(name)) themedColor = '#E65353';
      else if (/person|house|globe|safari|magnifyingglass|sidebar/.test(name)) themedColor = '#3187E8';
      else themedColor = accent;
    }
  }
  if (typeof icon === 'string') {
    return (
      <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} className={className} color={color ?? themedColor} {...props}>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24" style={{ maskType: 'alpha' }}>
          <image href={icon} width="24" height="24" />
        </mask>
        <rect width="24" height="24" fill="currentColor" mask={'url(#' + maskId + ')'} />
      </svg>
    );
  }

  return <SFIcon icon={icon} size={size} className={className} color={color ?? themedColor} {...props} />;
};
