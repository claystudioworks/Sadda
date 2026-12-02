import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Track } from '../../types';
import { SFSymbol } from '../icons/SFSymbol';
import { dialogBackdropTransition, dialogPanel } from '../../lib/animation-config';

export interface EditMetadataModalProps {
  isOpen: boolean;
  tracks: Track[];
  onClose: () => void;
  onSaveSingle: (
    track: Track,
    updates: { title: string; artist: string; album: string; coverUrl?: string },
    scopePlaylistId?: string | null
  ) => void;
  onSaveBatch: (
    tracks: Track[],
    updates: { artist?: string; album?: string },
    scopePlaylistId?: string | null
  ) => void;
  language?: 'en' | 'ar';
  playlistId?: string | null;
  playlistTitle?: string;
}

export const EditMetadataModal: React.FC<EditMetadataModalProps> = ({
  isOpen,
  tracks,
  onClose,
  onSaveSingle,
  onSaveBatch,
  language = 'en',
  playlistId = null,
  playlistTitle,
}) => {
  const isMulti = tracks.length > 1;
  const singleTrack = tracks[0];

  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [album, setAlbum] = useState('');
  const [coverUrl, setCoverUrl] = useState('');
  const [scope, setScope] = useState<'global' | 'playlist'>('global');

  const firstInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    // Default scope: playlist-only when opened from a playlist, otherwise global
    setScope(playlistId ? 'playlist' : 'global');

    if (isMulti) {
      // If all selected tracks share the same artist/album, prefill it
      const commonArtist = tracks.every((t) => t.a === tracks[0].a) ? tracks[0].a : '';
      const commonAlbum = tracks.every((t) => t.album === tracks[0].album)
        ? tracks[0].album || ''
        : '';
      setArtist(commonArtist);
      setAlbum(commonAlbum);
      setTitle('');
      setCoverUrl('');
    } else if (singleTrack) {
      setTitle(singleTrack.t || '');
      setArtist(singleTrack.a || '');
      setAlbum(singleTrack.album || '');
      setCoverUrl(singleTrack.coverUrl || '');
    }

    // Autofocus first input on open
    setTimeout(() => {
      firstInputRef.current?.focus();
    }, 50);
  }, [isOpen, tracks, isMulti, singleTrack]);

  // Handle escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || tracks.length === 0) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const effectivePlaylistId = scope === 'playlist' ? playlistId || null : null;
    if (isMulti) {
      onSaveBatch(tracks, {
        artist: artist.trim() ? artist.trim() : undefined,
        album: album.trim() ? album.trim() : undefined,
      }, effectivePlaylistId);
    } else if (singleTrack) {
      onSaveSingle(singleTrack, {
        title: title.trim() || singleTrack.t,
        artist: artist.trim() || singleTrack.a,
        album: album.trim(),
        coverUrl: coverUrl.trim() || undefined,
      }, effectivePlaylistId);
    }
    onClose();
  };

  const isRtl = language === 'ar';

  return (
    <AnimatePresence>
      <div
        className="fixed inset-0 z-modal flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
        dir={isRtl ? 'rtl' : 'ltr'}
      >
        {/* Backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={dialogBackdropTransition}
          onClick={onClose}
          className="absolute inset-0"
        />

        {/* Modal Window */}
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label={isRtl ? 'تحرير المعلومات' : 'Edit metadata'}
          initial={dialogPanel.initial}
          animate={dialogPanel.animate}
          exit={dialogPanel.exit}
          transition={dialogPanel.transition}
          className="relative w-full max-w-md bg-canvas ak-frame-border border-tint-strong ak-frame ak-frame-2xl/5 shadow-overlay text-ink z-10 select-none overflow-hidden"
        >
          {/* Ambient Glow */}
          <div className="absolute -top-24 -left-24 w-48 h-48 bg-link/15 rounded-full blur-3xl pointer-events-none" />
          <div className="absolute -bottom-24 -right-24 w-48 h-48 bg-primary/10 rounded-full blur-3xl pointer-events-none" />

          {/* Header */}
          <div className="flex items-center justify-between pb-3.5 border-b border-line mb-4">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-tint-strong flex items-center justify-center text-ink shrink-0 shadow-inner">
                <SFSymbol name="pencil" className="w-4 h-4 fill-current text-ink" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold truncate tracking-tight text-ink">
                  {isMulti
                    ? isRtl
                      ? `تعديل بيانات (${tracks.length}) أغاني`
                      : `Edit Metadata (${tracks.length} tracks)`
                    : isRtl
                    ? 'تعديل بيانات الأغنية'
                    : 'Edit Track Metadata'}
                </h3>
                <p className="text-2xs text-ink-muted truncate">
                  {isMulti
                    ? isRtl
                      ? 'تغيير الفنان أو الألبوم لجميع الأغاني المحددة'
                      : 'Batch update artist or album for all selected tracks'
                    : isRtl
                    ? 'تعديل العنوان، الفنان، ومعلومات الألبوم'
                    : 'Modify song title, artist name, and album info'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={language === 'ar' ? 'إغلاق' : 'Close'}
              className="ak-frame ak-frame-control/1.5 text-ink-muted hover:text-ink hover:bg-tint-strong transition-colors cursor-pointer"
            >
              <SFSymbol name="xmark" className="w-3.5 h-3.5 fill-current" />
            </button>
          </div>

          {/* Form */}
          <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
            {!isMulti && (
              <div>
                <label className="block text-2xs font-medium text-ink-muted mb-1">
                  {isRtl ? 'عنوان الأغنية' : 'Song Title'}
                </label>
                <input
                  ref={firstInputRef}
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="metadata-input"
                  placeholder={isRtl ? 'أدخل عنوان الأغنية' : 'Enter song title'}
                  required
                />
              </div>
            )}

            <div>
              <label className="block text-2xs font-medium text-ink-muted mb-1">
                {isRtl ? 'اسم الفنان' : 'Artist Name'}
              </label>
              <input
                ref={isMulti ? firstInputRef : undefined}
                type="text"
                value={artist}
                onChange={(e) => setArtist(e.target.value)}
                className="metadata-input"
                placeholder={
                  isMulti
                    ? isRtl
                      ? 'اتركه فارغاً للإبقاء بدون تغيير'
                      : 'Leave blank to keep unchanged'
                    : isRtl
                    ? 'أدخل اسم الفنان'
                    : 'Enter artist name'
                }
                required={!isMulti}
              />
            </div>

            <div>
              <label className="block text-2xs font-medium text-ink-muted mb-1">
                {isRtl ? 'الألبوم' : 'Album'}
              </label>
              <input
                type="text"
                value={album}
                onChange={(e) => setAlbum(e.target.value)}
                className="metadata-input"
                placeholder={isRtl ? 'اسم الألبوم (اختياري)' : 'Album name (optional)'}
              />
            </div>

            {!isMulti && (
              <div>
                <label className="block text-2xs font-medium text-ink-muted mb-1">
                  {isRtl ? 'رابط صورة الغلاف' : 'Cover Image URL'}
                </label>
                <input
                  type="text"
                  value={coverUrl}
                  onChange={(e) => setCoverUrl(e.target.value)}
                  className="metadata-input"
                  placeholder={isRtl ? 'رابط الصورة (اختياري)' : 'https://... (optional)'}
                />
              </div>
            )}

            {/* Playlist-scoped handling */}
            {playlistId && (
              <div className="ak-frame ak-frame-xl/3 bg-tint ak-frame-border border-tint space-y-2.5">
                <div className="flex items-center gap-2 text-2xs text-ink-muted">
                  <SFSymbol name="music.note.list" className="w-3.5 h-3.5 opacity-70" />
                  <span className="truncate">
                    {isRtl ? `داخل قائمة: ${playlistTitle || playlistId}` : `In playlist: ${playlistTitle || playlistId}`}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setScope('playlist')}
                    className={`h-8 rounded-xl text-xs font-medium border transition cursor-pointer ${scope === 'playlist' ? 'bg-blue-500 text-white border-transparent shadow-sm' : 'bg-tint text-ink-muted border-tint-strong hover:bg-tint-strong'}`}
                  >
                    {isRtl ? 'هذه القائمة فقط' : 'This playlist only'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setScope('global')}
                    className={`h-8 rounded-xl text-xs font-medium border transition cursor-pointer ${scope === 'global' ? 'bg-blue-500 text-white border-transparent shadow-sm' : 'bg-tint text-ink-muted border-tint-strong hover:bg-tint-strong'}`}
                  >
                    {isRtl ? 'كل المكتبة' : 'Everywhere'}
                  </button>
                </div>
                <p className="text-2xs leading-relaxed text-ink-faint">
                  {scope === 'playlist'
                    ? (isRtl ? 'سيتم تعديل الأغنية داخل هذه القائمة فقط. باقي القوائم والمكتبة لن تتأثر.' : 'Edit will affect only this playlist. Other playlists & library stay unchanged.')
                    : (isRtl ? 'سيتم تعديل الأغنية في كل القوائم، الأغاني المعجبة، والانتظار.' : 'Edit will update the track in every playlist, liked songs, and queue.')}
                </p>
              </div>
            )}

            {/* Footer Buttons */}
            <div className="flex items-center justify-end gap-2 pt-3 border-t border-line mt-4">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 h-8 rounded-xl text-xs font-medium text-ink-muted hover:text-ink hover:bg-tint-strong active:scale-95 transition cursor-pointer"
              >
                {isRtl ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="submit"
                className="px-4 h-8 rounded-xl bg-blue-500 text-white hover:bg-blue-600 text-xs font-semibold shadow-sm active:scale-95 transition cursor-pointer flex items-center gap-1.5"
              >
                <SFSymbol name="checkmark" className="w-3 h-3" />
                <span>{isRtl ? 'حفظ' : 'Save'}</span>
              </button>
            </div>
          </form>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
