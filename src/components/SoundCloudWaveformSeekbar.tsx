import { Art } from './common/Art';
import React, { useMemo, useState } from 'react';
import { SFSymbol } from './icons/SFSymbol';
import type { SoundCloudComment } from '../types';

interface SoundCloudWaveformSeekbarProps {
  waveformSamples?: number[];
  currentTime: number;
  duration: number;
  comments?: SoundCloudComment[];
  onSeek: (seconds: number) => void;
}

export const SoundCloudWaveformSeekbar: React.FC<SoundCloudWaveformSeekbarProps> = ({
  waveformSamples,
  currentTime,
  duration,
  comments = [],
  onSeek,
}) => {
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverComment, setHoverComment] = useState<SoundCloudComment | null>(null);

  // SoundCloud returns up to 1800 raw samples. Rendering them all with a 2px
  // gap makes each bar sub-pixel wide (invisible), so bucket them down to a
  // renderable bar count. Falls back to synthetic bars when no data is present.
  const samples = useMemo(() => {
    const MAX_BARS = 160;
    const raw = (waveformSamples && waveformSamples.length > 0)
      ? waveformSamples
      : Array.from({ length: 80 }, (_, i) => Math.floor(Math.sin(i * 0.15) * 35 + 45));

    if (raw.length <= MAX_BARS) return raw;

    const out: number[] = [];
    const step = raw.length / MAX_BARS;
    for (let i = 0; i < MAX_BARS; i++) {
      const start = Math.floor(i * step);
      const end = Math.max(start + 1, Math.floor((i + 1) * step));
      let sum = 0;
      for (let j = start; j < end; j++) sum += raw[j];
      out.push(sum / (end - start));
    }
    return out;
  }, [waveformSamples]);

  const progressPercent = duration > 0 ? (currentTime / duration) * 100 : 0;
  const hoverPercent = (hoverTime !== null && duration > 0) ? (hoverTime / duration) * 100 : null;

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const offsetX = e.clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, offsetX / rect.width));
    const targetSeconds = ratio * duration;
    setHoverTime(targetSeconds);

    // Check if hovering near a comment marker (+/- 3 seconds window)
    const targetMs = targetSeconds * 1000;
    const matched = comments.find(
      (c) => c.timestamp !== undefined && c.timestamp !== null && Math.abs(c.timestamp - targetMs) < 4000
    );
    setHoverComment(matched || null);
  };

  const handleMouseLeave = () => {
    setHoverTime(null);
    setHoverComment(null);
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const offsetX = e.clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, offsetX / rect.width));
    onSeek(ratio * duration);
  };

  const formatSec = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  return (
    <div className="relative w-full py-2 select-none">
      {/* Tooltip on Hover */}
      {hoverTime !== null && (
        <div
          className="absolute -top-10 -translate-x-1/2 bg-neutral-900 text-white text-2xs font-mono px-2.5 py-1 rounded-control shadow-xl border border-neutral-700 pointer-events-none z-20 flex items-center gap-2"
          style={{ left: `${hoverPercent}%` }}
        >
          <span>{formatSec(hoverTime)}</span>
          {hoverComment && (
            <span className="text-orange-400 font-sans truncate max-w-[180px] flex items-center gap-1">
              <SFSymbol name="quote.bubble" className="w-3 h-3 shrink-0" />
              {hoverComment.user?.username || 'User'}: {hoverComment.body}
            </span>
          )}
        </div>
      )}

      {/* Waveform Bar Canvas / SVG Container */}
      <div
        className="relative h-16 w-full flex items-end gap-[2px] cursor-pointer group ak-frame ak-frame-control/1 bg-black/20 backdrop-blur-sm overflow-hidden"
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onClick={handleClick}
      >
        {(() => {
          const maxVal = Math.max(...samples, 1);
          return samples.map((sample, idx) => {
            const barPercent = (idx / samples.length) * 100;
            const isPlayed = barPercent <= progressPercent;
            const isHovered = hoverPercent !== null && barPercent <= hoverPercent;
            const heightPercent = Math.max(12, Math.round((sample / maxVal) * 100));

            return (
              <div
                key={idx}
                className={`flex-1 rounded-full transition duration-75 ${
                  isPlayed
                    ? 'bg-[#ff5500] opacity-100'
                    : isHovered
                    ? 'bg-[#ff8844] opacity-80'
                    : 'bg-ink-faint opacity-45'
                }`}
                style={{ height: `${heightPercent}%` }}
              />
            );
          });
        })()}

        {/* Timed Comment Markers Overlay */}
        {comments.map((comment, idx) => {
          if (comment.timestamp === undefined || comment.timestamp === null || duration <= 0) return null;
          const posPercent = ((comment.timestamp / 1000) / duration) * 100;
          if (posPercent < 0 || posPercent > 100) return null;

          return (
            <div
              key={comment.id || `c_${idx}`}
              onClick={(e) => {
                e.stopPropagation();
                onSeek(comment.timestamp! / 1000);
              }}
              className="absolute bottom-0 w-3.5 h-3.5 -ml-1.5 rounded-full border border-black/80 shadow-md cursor-pointer hover:scale-150 transition-transform z-10 overflow-hidden"
              style={{ left: `${posPercent}%` }}
            >
              {comment.user?.avatar_url ? (
                <Art src={comment.user.avatar_url} alt="" className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full bg-orange-500" />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
