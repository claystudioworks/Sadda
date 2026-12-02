import { Art } from './common/Art';
import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Track, SoundCloudComment } from '../types';
import { TauriBackendService } from '../utils/tauriBackend';
import { SoundCloudService } from '../services/soundcloudService';
import { SoundCloudWaveformSeekbar } from './SoundCloudWaveformSeekbar';
import { SFSymbol } from './icons/SFSymbol';
import { createLogger } from '../utils/logger';
import { dialogBackdropTransition, dialogPanel } from '../lib/animation-config';

const log = createLogger('SoundCloudTrackDetails');

/** Raw SoundCloud API shapes (provider JSON, fields optional by endpoint). */
interface SCRawTrack {
  id?: number | string;
  title?: string;
  description?: string;
  genre?: string;
  duration?: number;
  artwork_url?: string;
  playback_count?: number;
  likes_count?: number;
  reposts_count?: number;
  comment_count?: number;
  created_at?: string;
  release_date?: string;
  display_date?: string;
  tag_list?: string;
  user?: { id?: number | string; username?: string; avatar_url?: string };
}

interface SCTrackDetails {
  track?: SCRawTrack;
  waveform?: { samples?: number[] };
  comments?: { collection?: SoundCloudComment[] } | SoundCloudComment[];
  related?: { collection?: SCRawTrack[] };
}

interface SoundCloudTrackDetailsModalProps {
  track: Track;
  currentTime?: number;
  duration?: number;
  isOpen: boolean;
  onClose: () => void;
  onSeek?: (seconds: number) => void;
  onPlayTrack?: (track: Track) => void;
  onOpenUserProfile?: (userIdentifier: string, username: string) => void;
}

export const SoundCloudTrackDetailsModal: React.FC<SoundCloudTrackDetailsModalProps> = ({
  track,
  currentTime = 0,
  duration = 0,
  isOpen,
  onClose,
  onSeek,
  onPlayTrack,
  onOpenUserProfile,
}) => {
  const [details, setDetails] = useState<SCTrackDetails | null>(null);
  const [comments, setComments] = useState<SoundCloudComment[]>([]);
  const [relatedTracks, setRelatedTracks] = useState<Track[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'description' | 'comments' | 'related'>('description');
  const [isDescExpanded, setIsDescExpanded] = useState(false);
  const fetchedIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen || !track) return;

    const trackId = track.id || track.t;

    // Don't refetch if we already loaded this exact track
    if (fetchedIdRef.current === trackId && details) return;

    let isMounted = true;
    setIsLoading(true);
    fetchedIdRef.current = trackId;

    // Single unified call — get_track_details now fetches track JSON, comments,
    // waveform, and related tracks ALL concurrently on the Rust side.
    // Falls back to the public SoundCloud API when running outside Tauri (browser).
    const loadDetails = async () => {
      let res: SCTrackDetails | null = null;

      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        res = await TauriBackendService.getSoundCloudTrackDetails(trackId);
      }
      if (!res) {
        res = await SoundCloudService.getTrackDetailsWeb(trackId);
      }

      if (!isMounted) return;

      if (res) {
        setDetails(res);

        // Extract comments from the bundled response
        const commentsData = res.comments;
        const rawList: SoundCloudComment[] = Array.isArray(commentsData)
          ? commentsData
          : (commentsData?.collection ?? []);
        setComments(rawList);

        // Extract related tracks from the bundled response
        const relatedData = res.related;
        if (relatedData?.collection && Array.isArray(relatedData.collection)) {
          const mapped: Track[] = (relatedData.collection || [])
            .filter((rt) => rt && rt.id && rt.title)
            .map((rt) => ({
              id: `sc_${rt.id}`,
              t: rt.title || 'Untitled',
              a: rt.user?.username || 'SoundCloud Artist',
              d: rt.duration ? `${Math.floor(rt.duration / 60000)}:${String(Math.floor((rt.duration % 60000) / 1000)).padStart(2, '0')}` : undefined,
              // SoundCloud tracks have no album. `rt.genre` used to land here and
              // then drove album-page lookups by genre name.
              album: undefined,
              durationSec: rt.duration ? Math.floor(rt.duration / 1000) : undefined,
              coverUrl: rt.artwork_url?.replace('-large.', '-t500x500.') || rt.user?.avatar_url,
              audioUrl: undefined,
            }));
          setRelatedTracks(mapped);
        } else {
          setRelatedTracks([]);
        }
      }

      setIsLoading(false);
    };

    loadDetails().catch((err) => {
      log.warn('Failed to load SoundCloud track details', err);
      if (isMounted) setIsLoading(false);
    });

    return () => {
      isMounted = false;
    };
  }, [isOpen, track]);

  if (!isOpen) return null;

  // Raw API JSON — fields are at top level: description, playback_count, etc.
  const scTrack = details?.track || {};
  const descriptionText = scTrack.description || '';
  const genre = scTrack.genre || track.album || 'SoundCloud';
  const playCount = scTrack.playback_count ? Number(scTrack.playback_count).toLocaleString() : null;
  const likesCount = scTrack.likes_count ? Number(scTrack.likes_count).toLocaleString() : null;
  const repostsCount = scTrack.reposts_count ? Number(scTrack.reposts_count).toLocaleString() : null;
  const commentCount = scTrack.comment_count ? Number(scTrack.comment_count).toLocaleString() : null;
  const createdAt = scTrack.created_at ? new Date(scTrack.created_at).toLocaleDateString() : null;
  const uploader = scTrack.user || { username: track.a };
  const releaseDate = scTrack.release_date || scTrack.display_date;
  const tagList = scTrack.tag_list || '';
  const waveformSamples: number[] = details?.waveform?.samples || [];

  // Compute effective duration from API data
  const effectiveDuration = duration > 0
    ? duration
    : (scTrack.duration ? Math.floor(scTrack.duration / 1000) : 210);

  const formatTimestamp = (ms?: number) => {
    if (ms === undefined || ms === null) return '0:00';
    const totalSec = Math.floor(ms / 1000);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  // Linkify URLs in description text
  const renderDescription = (text: string) => {
    if (!text) return <span className="text-ink-faint italic">No description</span>;

    const urlRegex = /(https?:\/\/[^\s]+)/g;
    const parts = text.split(urlRegex);

    return parts.map((part, i) => {
      if (urlRegex.test(part)) {
        urlRegex.lastIndex = 0; // reset regex state
        return (
          <a
            key={i}
            href={part}
            target="_blank"
            rel="noopener noreferrer"
            className="text-orange-400 hover:text-orange-300 underline underline-offset-2 break-all"
            onClick={(e) => e.stopPropagation()}
          >
            {part}
          </a>
        );
      }
      return <span key={i}>{part}</span>;
    });
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={dialogBackdropTransition}
          className="fixed inset-0 z-modal flex items-center justify-center p-4 bg-black/75 backdrop-blur-md select-none"
          onClick={onClose}
        >
          <motion.div
            initial={dialogPanel.initial}
            animate={dialogPanel.animate}
            exit={dialogPanel.exit}
            transition={dialogPanel.transition}
            className="relative w-full max-w-3xl max-h-[85vh] flex flex-col ak-frame ak-frame-2xl/0 overflow-hidden ak-frame-border border-tint-strong shadow-overlay bg-canvas text-ink"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header Bar */}
            <div className="flex items-center justify-between px-6 py-3.5 border-b border-tint-strong bg-surface">
              <div className="flex items-center gap-3">
                <span className="w-3 h-3 rounded-full bg-[#ff5500]" />
                <h2 className="font-semibold text-base truncate">SoundCloud Studio</h2>
              </div>
              <button
                onClick={onClose}
                aria-label="Close"
                className="w-8 h-8 rounded-full flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
              >
                <SFSymbol name="xmark" className="w-4 h-4" strokeWidth={2} />
              </button>
        </div>

        {/* Loading State */}
        {isLoading ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 py-16">
            <span className="loading loading-spinner loading-lg text-orange-500" />
            <p className="text-sm text-ink-muted">Loading…</p>
          </div>
        ) : (
          /* Scrollable Content Container */
          <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-5">
            {/* Main Track Banner Card */}
            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-5 ak-frame ak-frame-xl/4 bg-surface ak-frame-border border-tint-strong">
              {track.coverUrl ? (
                <Art
                  src={track.coverUrl}
                  alt={track.t}
                  className="w-28 h-28 rounded-xl object-cover shadow-lg shrink-0 border border-line"
                />
              ) : (
                <div className="w-28 h-28 rounded-xl bg-gradient-to-br from-orange-500 to-amber-600 flex items-center justify-center text-white shrink-0 shadow-lg">
                  <SFSymbol name="cloud.fill" className="w-12 h-12" />
                </div>
              )}

              <div className="flex-1 min-w-0 space-y-1.5 text-center sm:text-start">
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                  {genre && genre !== 'SoundCloud' && (
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-orange-500/20 text-orange-400 border border-orange-500/30">
                      {genre}
                    </span>
                  )}
                  {createdAt && (
                    <span className="text-2xs text-ink-faint font-mono">Released {createdAt}</span>
                  )}
                </div>

                <h1 className="text-lg font-semibold truncate leading-tight">{track.t}</h1>

                <div className="flex items-center justify-center sm:justify-start gap-2 text-sm text-ink-muted">
                  {uploader.avatar_url && (
                    <Art src={uploader.avatar_url} alt="" className="w-5 h-5 rounded-full object-cover" />
                  )}
                  <span
                    onClick={() => onOpenUserProfile && uploader.id && onOpenUserProfile(String(uploader.id), uploader.username || track.a)}
                    className="font-medium hover:underline hover:text-orange-400 cursor-pointer transition-colors"
                  >
                    {uploader.username || track.a}
                  </span>
                </div>

                {/* Engagement Stats */}
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-3.5 pt-1 text-2xs text-ink-muted">
                  {playCount && <span className="flex items-center gap-1"><SFSymbol name="play.fill" className="w-3 h-3" />{playCount} plays</span>}
                  {likesCount && <span className="flex items-center gap-1 text-primary"><SFSymbol name="heart.fill" className="w-3 h-3 fill-current" />{likesCount} likes</span>}
                  {repostsCount && <span className="flex items-center gap-1 text-emerald-400"><SFSymbol name="repeat" className="w-3 h-3" />{repostsCount} reposts</span>}
                  <span className="flex items-center gap-1"><SFSymbol name="quote.bubble" className="w-3 h-3" />{commentCount || comments.length} comments</span>
                </div>
              </div>
            </div>

            {/* Interactive Waveform Seekbar */}
            <div className="bg-surface ak-frame ak-frame-xl/3 ak-frame-border border-tint-strong">
              <SoundCloudWaveformSeekbar
                waveformSamples={waveformSamples}
                currentTime={currentTime}
                duration={effectiveDuration}
                comments={comments}
                onSeek={(sec) => onSeek && onSeek(sec)}
              />
            </div>

            {/* Nav Tabs */}
            <div className="tabs tabs-border gap-4 border-b border-line">
              <button
                role="tab"
                onClick={() => setActiveTab('description')}
                className={`tab pb-2 text-sm font-semibold transition-colors ${activeTab === 'description'
                    ? 'tab-active text-orange-400'
                    : 'text-ink-muted hover:text-ink'
                  }`}
              >
                Description
              </button>
              <button
                role="tab"
                onClick={() => setActiveTab('comments')}
                className={`tab pb-2 text-sm font-semibold transition-colors flex items-center gap-1.5 ${activeTab === 'comments'
                    ? 'tab-active text-orange-400'
                    : 'text-ink-muted hover:text-ink'
                  }`}
              >
                <span>Comments</span>
                <span className="px-1.5 py-0.5 text-3xs rounded-full bg-surface-hover text-ink-muted leading-none">
                  {comments.length}
                </span>
              </button>
              <button
                role="tab"
                onClick={() => setActiveTab('related')}
                className={`tab pb-2 text-sm font-semibold transition-colors flex items-center gap-1.5 ${activeTab === 'related'
                    ? 'tab-active text-orange-400'
                    : 'text-ink-muted hover:text-ink'
                  }`}
              >
                <span>Track Radio</span>
                <span className="px-1.5 py-0.5 text-3xs rounded-full bg-surface-hover text-ink-muted leading-none">
                  {relatedTracks.length}
                </span>
              </button>
            </div>

            {/* Tab 1: Formatted & Wrapped Description */}
            {activeTab === 'description' && (
              <div className="space-y-3 bg-surface ak-frame ak-frame-xl/4 ak-frame-border border-tint-strong">
                <div
                  className={`text-sm text-ink whitespace-pre-line leading-relaxed font-sans transition overflow-hidden ${!isDescExpanded ? 'max-h-48' : ''
                    }`}
                >
                  {renderDescription(descriptionText)}
                </div>
                {descriptionText.length > 200 && (
                  <button
                    onClick={() => setIsDescExpanded(!isDescExpanded)}
                    className="text-xs font-semibold text-orange-400 hover:text-orange-300 transition-colors cursor-pointer pt-1"
                  >
                    {isDescExpanded ? 'Show Less ▲' : 'Show Full Description ▼'}
                  </button>
                )}

                {/* Tags */}
                {tagList && (
                  <div className="flex flex-wrap gap-1.5 pt-2 border-t border-line">
                    {tagList.split(/\s+/).filter(Boolean).slice(0, 12).map((tag: string, i: number) => (
                      <span key={i} className="px-2 py-0.5 text-3xs rounded-full bg-surface-hover text-ink-muted border border-line">
                        #{tag.replace(/"/g, '')}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Tab 2: Timed Comments List */}
            {activeTab === 'comments' && (
              <div className="flex flex-col gap-2 max-h-80 overflow-y-auto pe-1">
                {comments.length === 0 ? (
                  <p className="text-center text-xs text-ink-faint py-8">No comments</p>
                ) : (
                  comments.map((comment, idx) => (
                    <div
                      key={comment.id || idx}
                      className="flex items-start gap-3 ak-frame ak-frame-control/3 bg-tint hover:bg-tint-strong ak-frame-border border-tint-strong transition-colors"
                    >
                      {comment.user?.avatar_url ? (
                        <Art src={comment.user.avatar_url} alt="" className="w-7 h-7 rounded-full object-cover shrink-0 mt-0.5" />
                      ) : (
                        <div className="w-7 h-7 rounded-full bg-orange-500/20 text-orange-400 flex items-center justify-center font-semibold text-3xs shrink-0 mt-0.5">
                          {(comment.user?.username || 'U')[0]}
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-ink truncate">
                            {comment.user?.username || 'User'}
                          </span>
                          {(comment.timestamp !== undefined && comment.timestamp !== null) && (
                            <button
                              onClick={() => onSeek && onSeek(comment.timestamp! / 1000)}
                              className="px-2 py-0.5 rounded text-3xs font-mono bg-orange-500/15 text-orange-400 hover:bg-orange-500/30 transition-colors cursor-pointer flex items-center gap-1"
                            >
                              <SFSymbol name="clock" className="w-3 h-3" />
                              {formatTimestamp(comment.timestamp)}
                            </button>
                          )}
                        </div>
                        <p className="text-xs text-ink-muted mt-0.5 whitespace-pre-line leading-relaxed">
                          {comment.body}
                        </p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {/* Tab 3: Related Track Radio */}
            {activeTab === 'related' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-80 overflow-y-auto pe-1">
                {relatedTracks.length === 0 ? (
                  <p className="col-span-2 text-center text-xs text-ink-faint py-8">No related tracks</p>
                ) : (
                  relatedTracks.map((relTr, idx) => (
                    <div
                      key={relTr.id || idx}
                      className="flex items-center gap-3 ak-frame ak-frame-xl/2.5 bg-tint hover:bg-tint-strong ak-frame-border border-tint-strong transition-colors group cursor-pointer"
                      onClick={() => onPlayTrack && onPlayTrack(relTr)}
                    >
                      {relTr.coverUrl ? (
                        <Art src={relTr.coverUrl} alt="" className="w-11 h-11 rounded-control object-cover shrink-0 shadow" />
                      ) : (
                        <div className="w-11 h-11 rounded-control bg-orange-500/20 text-orange-400 flex items-center justify-center shrink-0">
                          <SFSymbol name="music.note.list" className="w-5 h-5" />
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-semibold text-ink truncate group-hover:text-orange-400 transition-colors">
                          {relTr.t}
                        </p>
                        <p className="text-2xs text-ink-muted truncate">{relTr.a}</p>
                      </div>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (onPlayTrack) onPlayTrack(relTr);
                        }}
                        className="w-7 h-7 rounded-full bg-orange-500 text-white flex items-center justify-center text-xs opacity-0 group-hover:opacity-100 transition-opacity shadow-md shrink-0 cursor-pointer"
                      >
                        <SFSymbol name="play.fill" className="w-3 h-3 fill-white" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </motion.div>
    </motion.div>
  )}
</AnimatePresence>
);
};
