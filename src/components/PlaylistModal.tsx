import { Art } from './common/Art';
import React, { useState, useRef, useEffect } from 'react';
import { Playlist, Track } from '../types';
import { usePlayerStatic } from '../context/PlayerContext';
import { SFSymbol } from './icons/SFSymbol';
import {
  Input,
  Textarea,
  Button,
} from '@pikoloo/darwin-ui';
import { FrameModal as Modal } from './ui/FrameModal';
import { Tabs, TabsList, TabsTrigger, TabsContent } from './ui/Tabs';
import { createLogger } from '../utils/logger';

const log = createLogger('PlaylistModal');

interface PlaylistModalProps {
  isOpen: boolean;
  playlistToEdit?: Playlist | null;
  initialTracks?: Track[] | null;
  onClose: () => void;
}

export const PlaylistModal: React.FC<PlaylistModalProps> = ({ isOpen, playlistToEdit, initialTracks, onClose }) => {
  const {
    createPlaylist,
    updatePlaylist,
    copyPlaylistLink,
    importSoundCloudPlaylist,
    importYouTubePlaylist,
    importSpotifyPlaylist,
    language,
  } = usePlayerStatic();

  const [activeTab, setActiveTab] = useState<string>('create');
  const [title, setTitle] = useState(playlistToEdit?.title || '');
  const [desc, setDesc] = useState(playlistToEdit?.desc || '');
  const [coverUrl, setCoverUrl] = useState(playlistToEdit?.coverUrl || '');
  const [isPublic, setIsPublic] = useState(playlistToEdit?.isPublic ?? false);
  const [isCopying, setIsCopying] = useState(false);
  const [isCopied, setIsCopied] = useState(false);

  // Import Link states
  const [soundCloudUrl, setSoundCloudUrl] = useState('');
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [spotifyUrl, setSpotifyUrl] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setTitle(playlistToEdit?.title || '');
      setDesc(playlistToEdit?.desc || '');
      setCoverUrl(playlistToEdit?.coverUrl || '');
      setIsPublic(playlistToEdit?.isPublic ?? false);
      setIsCopied(false);
      setIsCopying(false);
      setSoundCloudUrl('');
      setYoutubeUrl('');
      setSpotifyUrl('');
      setImportError('');
      setIsImporting(false);
      setActiveTab('create');
    }
  }, [isOpen, playlistToEdit]);

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        if (event.target?.result) {
          log.debug('Cover image uploaded', { size: String(event.target.result).length });
          setCoverUrl(event.target.result as string);
        }
      };
      reader.onerror = (err) => {
        log.warn('Cover image read failed', err);
      };
      reader.readAsDataURL(file);
    }
  };

  const handleCopyLink = async () => {
    if (!playlistToEdit) return;
    setIsCopying(true);
    try {
      const link = await copyPlaylistLink(playlistToEdit.id);
      if (link) {
        setIsCopied(true);
        setIsPublic(true);
        setTimeout(() => setIsCopied(false), 2500);
      }
    } finally {
      setIsCopying(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;

    if (playlistToEdit) {
      log.debug('Updating playlist', { id: playlistToEdit.id, title: title.trim(), isPublic });
      updatePlaylist(playlistToEdit.id, {
        title: title.trim(),
        desc: desc.trim(),
        coverUrl,
        isPublic,
      });
    } else {
      log.debug('Creating playlist', { title: title.trim(), isPublic, initialTrackCount: initialTracks?.length ?? 0 });
      createPlaylist({
        title: title.trim(),
        desc: desc.trim(),
        coverUrl,
        isPublic,
        initialCustomTracks: initialTracks && initialTracks.length > 0 ? [...initialTracks] : [],
      });
    }

    onClose();
  };

  const handleSoundCloudImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!soundCloudUrl.trim()) return;

    setIsImporting(true);
    setImportError('');

    log.debug('Importing SoundCloud playlist', { url: soundCloudUrl.trim() });
    const success = await importSoundCloudPlaylist(soundCloudUrl.trim());
    setIsImporting(false);

    if (success) {
      log.info('SoundCloud playlist imported successfully');
      onClose();
    } else {
      log.warn('SoundCloud playlist import failed', { url: soundCloudUrl.trim() });
      setImportError(
        language === 'ar'
          ? 'تعذر تحميل قائمة ساوند كلاود. يرجى التأكد من صحة الرابط.'
          : 'Could not load SoundCloud playlist. Please check the URL and try again.'
      );
    }
  };

  const handleYouTubeImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!youtubeUrl.trim()) return;

    setIsImporting(true);
    setImportError('');

    log.debug('Importing YouTube playlist', { url: youtubeUrl.trim() });
    const success = await importYouTubePlaylist(youtubeUrl.trim());
    setIsImporting(false);

    if (success) {
      log.info('YouTube playlist imported successfully');
      onClose();
    } else {
      log.warn('YouTube playlist import failed', { url: youtubeUrl.trim() });
      setImportError(
        language === 'ar'
          ? 'تعذر تحميل قائمة يوتيوب. يرجى التأكد من صحة الرابط.'
          : 'Could not load YouTube playlist. Please check the URL and try again.'
      );
    }
  };

  const handleSpotifyImport = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawInput = spotifyUrl.trim();
    if (!rawInput) return;

    setIsImporting(true);
    setImportError('');

    log.debug('Importing Spotify link(s)', { url: rawInput });

    // Support single or multiple URLs (separated by newlines, spaces, or commas)
    const urls = rawInput.split(/[\n,\s]+/).filter((u) => u.includes('spotify.com') || u.startsWith('spotify:'));
    const targets = urls.length > 0 ? urls : [rawInput];

    let anySuccess = false;
    for (const targetUrl of targets) {
      const success = await importSpotifyPlaylist(targetUrl.trim());
      if (success) anySuccess = true;
    }

    setIsImporting(false);

    if (anySuccess) {
      log.info('Spotify link(s) imported successfully');
      onClose();
    } else {
      log.warn('Spotify import failed', { url: rawInput });
      setImportError(
        language === 'ar'
          ? 'تعذر استيراد قائمة أو ألبوم سبوتيفاي. يرجى التأكد من صحة الرابط والاتصال بالإنترنت.'
          : 'Could not import Spotify playlist or album. Please check the URL and your internet connection.'
      );
    }
  };

  const modalTitle = playlistToEdit
    ? (language === 'ar' ? 'تعديل قائمة التشغيل' : 'Edit Playlist')
    : (language === 'ar' ? 'قائمة تشغيل جديدة' : 'New playlist');

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={modalTitle}
      size="md"
      glass
    >
      <div className="space-y-4 pt-1">
        {/* Tab switcher for Create Manual vs Import SoundCloud vs Import YouTube vs Spotify */}
        {!playlistToEdit ? (
          <Tabs value={activeTab} onValueChange={(val) => { setActiveTab(val); setImportError(''); }}>
            {/* Content-sized tabs (an equal 4-column grid clipped "Custom" under
                the wider "SoundCloud"), with "create" split from the importers. */}
            <TabsList className="w-full flex gap-0.5 mb-4">
              <TabsTrigger value="create" className="flex-1 px-2.5" icon={<SFSymbol name="plus" className="w-3.5 h-3.5" />}>
                {language === 'ar' ? 'جديدة' : 'New'}
              </TabsTrigger>
              <span aria-hidden className="w-px h-5 shrink-0 bg-line mx-1" />
              <TabsTrigger value="soundcloud" className="flex-1 px-2.5" icon={<SFSymbol name="soundcloud" className="w-3.5 h-3.5" />}>
                SoundCloud
              </TabsTrigger>
              <TabsTrigger value="youtube" className="flex-1 px-2.5" icon={<SFSymbol name="youtube" className="w-3.5 h-3.5" />}>
                YouTube
              </TabsTrigger>
              <TabsTrigger value="spotify" className="flex-1 px-2.5" icon={<SFSymbol name="spotify" className="w-3.5 h-3.5" />}>
                Spotify
              </TabsTrigger>
            </TabsList>

            {/* Tab 1: Custom Playlist */}
            <TabsContent value="create">
              <form onSubmit={handleSubmit} className="space-y-4">
                {initialTracks && initialTracks.length > 0 && !playlistToEdit && (
                  <p className="text-xs font-medium text-ink-muted px-1">
                    {language === 'ar'
                      ? `سيتم إضافة ${initialTracks.length} مقطع إلى هذه القائمة`
                      : `${initialTracks.length} track${initialTracks.length > 1 ? 's' : ''} will be added to this playlist`}
                  </p>
                )}
                {/* Cover Image Upload & Preview */}
                <div className="flex items-center gap-4">
                  <div
                    className="w-24 h-24 rounded-2xl border border-tint-strong flex items-center justify-center relative overflow-hidden shrink-0 group cursor-pointer shadow-sm bg-surface-hover"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {coverUrl ? (
                      <Art src={coverUrl} alt="Cover Preview" className="w-full h-full object-cover" />
                    ) : (
                      <div className="text-center p-2">
                        <SFSymbol name="music.note.list" className="w-7 h-7 mx-auto opacity-40 mb-1" />
                        <p className="text-3xs text-ink-faint">
                          Cover
                        </p>
                      </div>
                    )}
                    <div className="absolute inset-0 bg-black/50 text-white flex items-center justify-center text-xs opacity-0 group-hover:opacity-100 transition-opacity">
                      Change
                    </div>
                  </div>

                  <input
                    type="file"
                    ref={fileInputRef}
                    onChange={handleImageUpload}
                    accept="image/*"
                    className="hidden"
                  />

                  <div className="space-y-1.5 flex-1 text-start">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      Choose Image
                    </Button>
                    {coverUrl && (
                      <div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setCoverUrl('')}
                          className="text-red-500 hover:text-red-400 h-6 text-xs px-2"
                        >
                          Remove image
                        </Button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Title Input */}
                <div className="space-y-1.5 text-start">
                  <label className="eyebrow font-semibold">
                    Playlist Name
                  </label>
                  <Input
                    size="md"
                    type="text"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Late Night Chill"
                  />
                </div>

                {/* Description Input */}
                <div className="space-y-1.5 text-start rtl:text-end">
                  <label className="eyebrow font-semibold">
                    {language === 'ar' ? 'الوصف' : 'Description'}
                  </label>
                  <Textarea
                    rows={2}
                    value={desc}
                    onChange={(e) => setDesc(e.target.value)}
                    placeholder={language === 'ar' ? 'أضف وصفاً اختيارياً...' : 'Add an optional description...'}
                  />
                </div>

                {/* Privacy Setting: Public / Private */}
                <div className="space-y-1.5 text-start rtl:text-end">
                  <label className="eyebrow font-semibold flex items-center justify-between">
                    <span>{language === 'ar' ? 'الخصوصية' : 'Privacy'}</span>
                    <span className="text-2xs font-normal text-ink-faint lowercase">
                      {isPublic ? (language === 'ar' ? 'متاحة للجميع' : 'public') : (language === 'ar' ? 'خاصة بك فقط' : 'private')}
                    </span>
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {/* Private Option */}
                    <button
                      type="button"
                      onClick={() => setIsPublic(false)}
                      className={`flex items-start gap-2.5 p-2.5 rounded-xl border transition cursor-pointer text-start rtl:text-end ${
                        !isPublic
                          ? 'bg-black/[0.08] dark:bg-white/[0.12] border-black/20 dark:border-white/30 shadow-xs'
                          : 'bg-black/[0.02] dark:bg-white/[0.03] border-tint-strong hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                      }`}
                    >
                      <div className={`w-7 h-7 rounded-control flex items-center justify-center shrink-0 mt-0.5 ${
                        !isPublic ? 'bg-amber-500/20 text-amber-500 dark:text-amber-400' : 'bg-tint text-ink-faint'
                      }`}>
                        <SFSymbol name="lock.fill" className="w-3.5 h-3.5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-ink">
                          {language === 'ar' ? 'خاصة' : 'Private'}
                        </p>
                        <p className="text-2xs text-ink-faint leading-tight mt-0.5">
                          {language === 'ar' ? 'أنت فقط من يمكنه رؤية هذه القائمة' : 'Only you can view this playlist'}
                        </p>
                      </div>
                    </button>

                    {/* Public Option */}
                    <button
                      type="button"
                      onClick={() => setIsPublic(true)}
                      className={`flex items-start gap-2.5 p-2.5 rounded-xl border transition cursor-pointer text-start rtl:text-end ${
                        isPublic
                          ? 'bg-black/[0.08] dark:bg-white/[0.12] border-link/50 dark:border-link/60 shadow-xs ring-1 ring-link/30'
                          : 'bg-black/[0.02] dark:bg-white/[0.03] border-tint-strong hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                      }`}
                    >
                      <div className={`w-7 h-7 rounded-control flex items-center justify-center shrink-0 mt-0.5 ${
                        isPublic ? 'bg-link/20 text-link' : 'bg-tint text-ink-faint'
                      }`}>
                        <SFSymbol name="globe" className="w-3.5 h-3.5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-ink">
                          {language === 'ar' ? 'عامة' : 'Public'}
                        </p>
                        <p className="text-2xs text-ink-faint leading-tight mt-0.5">
                          {language === 'ar' ? 'يمكن لأي شخص لديه الرابط الاستماع' : 'Anyone with the link can listen'}
                        </p>
                      </div>
                    </button>
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-tint-strong">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onClose}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary" size="sm">
                    {playlistToEdit ? 'Save Changes' : 'Create playlist'}
                  </Button>
                </div>
              </form>
            </TabsContent>

            {/* Tab 2: Import SoundCloud */}
            <TabsContent value="soundcloud">
              <form onSubmit={handleSoundCloudImport} className="space-y-4">
                <div className="space-y-1.5 text-start">
                  <label className="eyebrow font-semibold">
                    SoundCloud Playlist or Track URL
                  </label>
                  <Input
                    size="md"
                    type="url"
                    required
                    value={soundCloudUrl}
                    onChange={(e) => setSoundCloudUrl(e.target.value)}
                    placeholder="https://soundcloud.com/user/sets/playlist-name"
                  />
                </div>

                {importError && (
                  <p className="text-xs text-red-500 font-medium px-1">
                    {importError}
                  </p>
                )}

                <div className="flex justify-end gap-2 pt-3 border-t border-tint-strong">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onClose}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={isImporting || !soundCloudUrl.trim()}
                    loading={isImporting}
                    loadingText={language === 'ar' ? 'جاري التحميل...' : 'Importing...'}
                    className="!bg-[#ff5500] hover:!bg-[#e04b00] !text-white !border-0"
                  >
                    {language === 'ar' ? 'استيراد القائمة' : 'Import SoundCloud'}
                  </Button>
                </div>
              </form>
            </TabsContent>

            {/* Tab 3: Import YouTube */}
            <TabsContent value="youtube">
              <form onSubmit={handleYouTubeImport} className="space-y-4">
                <div className="space-y-1.5 text-start">
                  <label className="eyebrow font-semibold">
                    YouTube / YouTube Music Playlist URL
                  </label>
                  <Input
                    size="md"
                    type="url"
                    required
                    value={youtubeUrl}
                    onChange={(e) => setYoutubeUrl(e.target.value)}
                    placeholder="https://music.youtube.com/playlist?list=..."
                  />
                </div>

                {importError && (
                  <p className="text-xs text-red-500 font-medium px-1">
                    {importError}
                  </p>
                )}

                <div className="flex justify-end gap-2 pt-3 border-t border-tint-strong">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onClose}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={isImporting || !youtubeUrl.trim()}
                    loading={isImporting}
                    loadingText={language === 'ar' ? 'جاري التحميل...' : 'Importing...'}
                    className="!bg-[#ff0000] hover:!bg-[#d90000] !text-white !border-0"
                  >
                    {language === 'ar' ? 'استيراد القائمة' : 'Import YouTube'}
                  </Button>
                </div>
              </form>
            </TabsContent>

            {/* Tab 4: Import Spotify */}
            <TabsContent value="spotify">
              <form onSubmit={handleSpotifyImport} className="space-y-4">
                <div className="space-y-1.5 text-start">
                  <label className="eyebrow font-semibold">
                    Spotify Playlist, Album, or Track URL
                  </label>
                  <Input
                    size="md"
                    type="url"
                    required
                    value={spotifyUrl}
                    onChange={(e) => setSpotifyUrl(e.target.value)}
                    placeholder="https://open.spotify.com/playlist/..."
                  />
                </div>

                {importError && (
                  <p className="text-xs text-red-500 font-medium px-1">
                    {importError}
                  </p>
                )}

                <div className="flex justify-end gap-2 pt-3 border-t border-tint-strong">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onClose}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={isImporting || !spotifyUrl.trim()}
                    loading={isImporting}
                    loadingText={language === 'ar' ? 'جاري التحميل...' : 'Importing...'}
                    className="!bg-[#1DB954] hover:!bg-[#1aa34a] !text-white !border-0"
                  >
                    {language === 'ar' ? 'استيراد من سبوتيفاي' : 'Import Spotify'}
                  </Button>
                </div>
              </form>
            </TabsContent>
          </Tabs>
        ) : (
          /* Edit Playlist Form */
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <div className="flex items-center gap-4">
              <div
                className="w-24 h-24 rounded-2xl border border-tint-strong flex items-center justify-center relative overflow-hidden shrink-0 group cursor-pointer shadow-sm bg-surface-hover"
                onClick={() => fileInputRef.current?.click()}
              >
                {coverUrl ? (
                  <Art src={coverUrl} alt="Cover Preview" className="w-full h-full object-cover" />
                ) : (
                  <div className="text-center p-2">
                    <SFSymbol name="music.note.list" className="w-7 h-7 mx-auto opacity-40 mb-1" />
                    <p className="text-3xs text-ink-faint">Cover</p>
                  </div>
                )}
                <div className="absolute inset-0 bg-black/50 text-white flex items-center justify-center text-xs opacity-0 group-hover:opacity-100 transition-opacity">
                  Change
                </div>
              </div>

              <input
                type="file"
                ref={fileInputRef}
                onChange={handleImageUpload}
                accept="image/*"
                className="hidden"
              />

              <div className="space-y-1.5 flex-1 text-start">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  Choose Image
                </Button>
                {coverUrl && (
                  <div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setCoverUrl('')}
                      className="text-red-500 hover:text-red-400 h-6 text-xs px-2"
                    >
                      Remove image
                    </Button>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-1.5 text-start">
              <label className="eyebrow font-semibold">
                Playlist Name
              </label>
              <Input
                size="md"
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Late Night Chill"
              />
            </div>

            <div className="space-y-1.5 text-start rtl:text-end">
              <label className="eyebrow font-semibold">
                {language === 'ar' ? 'الوصف' : 'Description'}
              </label>
              <Textarea
                rows={2}
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                placeholder={language === 'ar' ? 'أضف وصفاً اختيارياً...' : 'Add an optional description...'}
              />
            </div>

            {/* Privacy Setting: Public / Private */}
            <div className="space-y-1.5 text-start rtl:text-end">
              <label className="eyebrow font-semibold flex items-center justify-between">
                <span>{language === 'ar' ? 'الخصوصية' : 'Privacy'}</span>
                <span className="text-2xs font-normal text-ink-faint lowercase">
                  {isPublic ? (language === 'ar' ? 'متاحة للجميع' : 'public') : (language === 'ar' ? 'خاصة بك فقط' : 'private')}
                </span>
              </label>
              <div className="grid grid-cols-2 gap-2">
                {/* Private Option */}
                <button
                  type="button"
                  onClick={() => setIsPublic(false)}
                  className={`flex items-start gap-2.5 p-2.5 rounded-xl border transition cursor-pointer text-start rtl:text-end ${
                    !isPublic
                      ? 'bg-black/[0.08] dark:bg-white/[0.12] border-black/20 dark:border-white/30 shadow-xs'
                      : 'bg-black/[0.02] dark:bg-white/[0.03] border-tint-strong hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <div className={`w-7 h-7 rounded-control flex items-center justify-center shrink-0 mt-0.5 ${
                    !isPublic ? 'bg-amber-500/20 text-amber-500 dark:text-amber-400' : 'bg-tint text-ink-faint'
                  }`}>
                    <SFSymbol name="lock.fill" className="w-3.5 h-3.5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-ink">
                      {language === 'ar' ? 'خاصة' : 'Private'}
                    </p>
                    <p className="text-2xs text-ink-faint leading-tight mt-0.5">
                      {language === 'ar' ? 'أنت فقط من يمكنه رؤية هذه القائمة' : 'Only you can view this playlist'}
                    </p>
                  </div>
                </button>

                {/* Public Option */}
                <button
                  type="button"
                  onClick={() => setIsPublic(true)}
                  className={`flex items-start gap-2.5 p-2.5 rounded-xl border transition cursor-pointer text-start rtl:text-end ${
                    isPublic
                      ? 'bg-black/[0.08] dark:bg-white/[0.12] border-link/50 dark:border-link/60 shadow-xs ring-1 ring-link/30'
                      : 'bg-black/[0.02] dark:bg-white/[0.03] border-tint-strong hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <div className={`w-7 h-7 rounded-control flex items-center justify-center shrink-0 mt-0.5 ${
                    isPublic ? 'bg-link/20 text-link' : 'bg-tint text-ink-faint'
                  }`}>
                    <SFSymbol name="globe" className="w-3.5 h-3.5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-ink">
                      {language === 'ar' ? 'عامة' : 'Public'}
                    </p>
                    <p className="text-2xs text-ink-faint leading-tight mt-0.5">
                      {language === 'ar' ? 'يمكن لأي شخص لديه الرابط الاستماع' : 'Anyone with the link can listen'}
                    </p>
                  </div>
                </button>
              </div>
            </div>

            {/* Copy Playlist Link (in Edit mode) */}
            {playlistToEdit && playlistToEdit.id !== 'liked_songs' && playlistToEdit.id !== 'downloaded_tracks' && (
              <div className="ak-frame ak-frame-xl/3 bg-black/[0.03] dark:bg-white/[0.04] ak-frame-border border-tint-strong space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0 text-start rtl:text-end">
                    <div className="w-7 h-7 rounded-control bg-link/15 text-link flex items-center justify-center shrink-0">
                      <SFSymbol name="link" className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink">
                        {language === 'ar' ? 'رابط قائمة التشغيل' : 'Playlist Link'}
                      </p>
                      <p className="text-2xs text-ink-faint truncate">
                        {isPublic
                          ? (language === 'ar' ? 'جاهز للمشاركة مع الأصدقاء' : 'Ready to share with friends')
                          : (language === 'ar' ? 'مشاركة الرابط ستجعل القائمة عامة' : 'Sharing will make this playlist public')}
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant={isCopied ? 'primary' : 'secondary'}
                    size="sm"
                    disabled={isCopying}
                    onClick={handleCopyLink}
                    className="shrink-0 h-7 text-xs px-2.5 gap-1.5"
                  >
                    <SFSymbol name={isCopied ? 'checkmark' : 'link'} className="w-3 h-3" />
                    <span>{isCopied ? (language === 'ar' ? 'تم النسخ' : 'Copied') : (language === 'ar' ? 'نسخ الرابط' : 'Copy Link')}</span>
                  </Button>
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-3 border-t border-tint-strong">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onClose}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm">
                Save Changes
              </Button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
};
