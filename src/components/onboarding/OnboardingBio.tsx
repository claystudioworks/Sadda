import React, { useState, useEffect, useMemo } from 'react';
import { useUser } from '../../context/UserContext';
import { createLogger } from '../../utils/logger';
import { SFSymbol } from '../icons/SFSymbol';
import { UserAvatar } from '../common/UserAvatar';
import { Button } from '@pikoloo/darwin-ui';
import { MultiSelect, type SelectOption } from '../ui/Select';
import { Textarea } from '../ui/Textarea';

const log = createLogger('OnboardingBio');

const GENRE_OPTIONS: SelectOption[] = [
  { value: 'Indie', label: 'Indie' },
  { value: 'Late night', label: 'Late night' },
  { value: 'Coastal pop', label: 'Coastal pop' },
  { value: 'Synthwave', label: 'Synthwave' },
  { value: 'Ambient', label: 'Ambient' },
  { value: 'Folk', label: 'Folk' },
  { value: 'Lo-Fi', label: 'Lo-Fi' },
  { value: 'Jazz', label: 'Jazz' },
  { value: 'Hip-Hop', label: 'Hip-Hop' },
  { value: 'Rock', label: 'Rock' },
  { value: 'R&B', label: 'R&B' },
  { value: 'Electronic', label: 'Electronic' },
  { value: 'Classical', label: 'Classical' },
  { value: 'Shoegaze', label: 'Shoegaze' },
  { value: 'Soul', label: 'Soul' },
  { value: 'Pop', label: 'Pop' },
  { value: 'Acoustic', label: 'Acoustic' },
];

const PLACEHOLDERS = [
  'Share a little bit about your music taste and favorite artists...',
  'Collector of 90s shoegaze cassettes & ambient vinyls...',
  'Late-night lofi, synthwave & coastal indie pop enthusiast...',
  'Obsessed with deep basslines, synth lines & live acoustics...'
];

export const OnboardingBio: React.FC = () => {
  const { user, updateProfile, setOnboardingStep } = useUser();
  const [placeholderIdx, setPlaceholderIdx] = useState(0);

  // Rotating placeholder interval
  useEffect(() => {
    const timer = setInterval(() => {
      setPlaceholderIdx(prev => (prev + 1) % PLACEHOLDERS.length);
    }, 4000);
    return () => clearInterval(timer);
  }, []);

  const handleBioChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    log.debug('Bio updated', { length: e.target.value.length });
    updateProfile({ bio: e.target.value });
  };

  const getInitials = () => {
    const name = user.displayName || user.username || 'PC';
    return name.slice(0, 2).toUpperCase();
  };

  // Combine default options with any custom genres the user already has
  const allGenreOptions: SelectOption[] = useMemo(() => {
    const defaultVals = new Set(GENRE_OPTIONS.map((o) => o.value));
    const extra: SelectOption[] = (user.genres || [])
      .filter((g) => !defaultVals.has(g))
      .map((g) => ({ value: g, label: g }));
    return [...GENRE_OPTIONS, ...extra];
  }, [user.genres]);

  return (
    <div className="w-full max-w-md flex flex-col gap-8 text-center animate-step-blur">
      <div className="space-y-2">
        <p className="eyebrow">Step 2 of 3</p>
        <h1 className="text-3xl font-special">Tell us about your taste</h1>
        <p className="text-sm text-ink-muted">A short bio shows up on your public profile.</p>
      </div>

      <div className="card-surface auth-card text-start border border-tint">
        {/* User Avatar + Editable Handle / Display Name */}
        <div className="flex items-center gap-3">
          <div className="avatar placeholder shrink-0">
            <div className="w-12 h-12 rounded-full flex items-center justify-center font-semibold overflow-hidden border border-line bg-surface-hover text-ink">
              <UserAvatar className="w-full h-full object-cover" />
            </div>
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1">
              <span className="text-sm font-medium opacity-60">@</span>
              <input
                type="text"
                value={user.username || ''}
                onChange={(e) => updateProfile({
                  username: e.target.value.toLowerCase().replace(/\s+/g, '_'),
                  displayName: e.target.value
                })}
                placeholder="your_username"
                className="font-medium text-sm bg-transparent outline-none border-b border-dashed border-line focus:border-ink transition-colors py-0.5 max-w-[180px] text-ink"
              />
              <SFSymbol name="pencil" className="w-3.5 h-3.5 opacity-40 shrink-0 ms-1" />
            </div>
            <p className="text-2xs text-ink-faint">Click handle to edit username</p>
          </div>
        </div>

        {/* Bio Textarea */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="eyebrow font-semibold">Bio</label>
            <span
              className={`text-xs font-numeral transition-colors duration-200 ${
                user.bio.length >= 140 ? 'text-amber-500 font-semibold' : 'text-ink-faint'
              }`}
            >
              {user.bio.length} / 160
            </span>
          </div>
          <Textarea
            rows={3}
            maxLength={160}
            autoResize
            glass
            value={user.bio}
            onChange={handleBioChange}
            placeholder={PLACEHOLDERS[placeholderIdx]}
          />
        </div>

        {/* Genre MultiSelect */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="eyebrow font-semibold">
              Favorite Genres
            </label>
            {user.genres.length > 0 && (
              <span className="text-xs font-mono text-ink-muted">
                {user.genres.length} selected
              </span>
            )}
          </div>

          <MultiSelect
            options={allGenreOptions}
            value={user.genres}
            onChange={(selectedGenres) => {
              log.debug('Genres updated via MultiSelect', { count: selectedGenres.length });
              updateProfile({ genres: selectedGenres });
            }}
            placeholder="Select your favorite genres..."
            searchable
            showTags
            glass
            className="w-full"
            leftIcon={<SFSymbol name="music.note" className="w-4 h-4" />}
          />
        </div>
      </div>

      <div className="flex gap-3">
        <Button
          variant="ghost"
          size="lg"
          onClick={() => setOnboardingStep('avatar')}
        >
          Back
        </Button>
        <Button
          variant="primary"
          size="lg"
          onClick={() => setOnboardingStep('artists')}
          className="flex-1"
        >
          Continue
        </Button>
      </div>
      <button
        onClick={() => setOnboardingStep('artists')}
        className="text-sm underline block mx-auto cursor-pointer text-ink-muted"
      >
        Skip this step
      </button>
    </div>
  );
};
