import type { SFSymbolName } from './SFSymbol';

export function volumeSymbol(level: number): SFSymbolName {
  if (level <= 0) return 'speaker.slash.fill';
  if (level < 10) return 'speaker.fill';
  if (level <= 33) return 'speaker.1.fill';
  if (level <= 66) return 'speaker.2.fill';
  return 'speaker.3.fill';
}
