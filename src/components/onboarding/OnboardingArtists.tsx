import React, { useState, useEffect } from 'react';
import { useUser } from '../../context/UserContext';
import { createLogger } from '../../utils/logger';
import { getCatalogTopCharts } from '../../services/catalogService';
import { ArtistFollow } from '../../types';
import { SFSymbol } from '../icons/SFSymbol';
import { Button } from '@pikoloo/darwin-ui';

const log = createLogger('OnboardingArtists');

const DEFAULT_REAL_ARTISTS: ArtistFollow[] = [
  { id: 'real_1', name: 'Radiohead', genre: 'Alternative', initials: 'RH', followed: false },
  { id: 'real_2', name: 'The Weeknd', genre: 'R&B / Pop', initials: 'TW', followed: false },
  { id: 'real_3', name: 'Daft Punk', genre: 'Electronic', initials: 'DP', followed: false },
  { id: 'real_4', name: 'Lana Del Rey', genre: 'Indie Pop', initials: 'LR', followed: false },
  { id: 'real_5', name: 'Kendrick Lamar', genre: 'Hip-Hop', initials: 'KL', followed: false },
  { id: 'real_6', name: 'Arctic Monkeys', genre: 'Indie Rock', initials: 'AM', followed: false }
];

export const OnboardingArtists: React.FC = () => {
  const { user, updateProfile, toggleArtistFollow, setOnboardingStep } = useUser();
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (user.followedArtists.length === 0) {
      getCatalogTopCharts().then((charts) => {
        if (charts && charts.topArtists.length > 0) {
          const dynamic: ArtistFollow[] = charts.topArtists.slice(0, 12).map((art, idx) => ({
            id: `top_${idx}_${art.name.replace(/\s+/g, '_')}`,
            name: art.name,
            genre: 'Trending',
            initials: art.name.slice(0, 2).toUpperCase(),
            followed: false
          }));
          updateProfile({ followedArtists: dynamic });
        } else {
          updateProfile({ followedArtists: DEFAULT_REAL_ARTISTS });
        }
      }).catch(() => {
        updateProfile({ followedArtists: DEFAULT_REAL_ARTISTS });
      });
    }
  }, []);

  const filteredArtists = user.followedArtists.filter(art => 
    art.name.toLowerCase().includes(search.toLowerCase()) || 
    art.genre.toLowerCase().includes(search.toLowerCase())
  );

  const followedArtists = user.followedArtists.filter(art => art.followed);
  const followedCount = followedArtists.length;

  const handleToggleFollow = (artist: ArtistFollow) => {
    log.debug('Artist follow toggled', { name: artist.name, following: !artist.followed });
    toggleArtistFollow(artist.id);
  };

  return (
    <div className="w-full max-w-2xl flex flex-col gap-8 text-center animate-step-blur">
      <div className="space-y-3">
        <p className="eyebrow">Step 3 of 3</p>
        <h1 className="text-3xl font-special">Follow a few artists</h1>
        <p className="text-sm text-ink-muted">Pick at least 3 to shape your dashboard and recommendations.</p>
        
        {/* Selected Artists Avatar Group Primitive */}
        {followedCount > 0 && (
          <div className="flex justify-center items-center gap-2 pt-1 animate-slide-fade">
            <div className="flex -space-x-2 overflow-hidden py-1">
              {followedArtists.slice(0, 6).map(art => (
                <div
                  key={art.id}
                  className="w-8 h-8 rounded-full border-2 flex items-center justify-center font-semibold text-3xs shadow-sm transition-transform hover:z-10 bg-surface border-canvas text-ink"
                >
                  {art.initials}
                </div>
              ))}
            </div>
            <span className="text-xs font-numeral text-ink-muted">
              +{followedCount} selected
            </span>
          </div>
        )}
      </div>

      <label className="input flex items-center gap-2 w-full max-w-sm mx-auto shadow-xs bg-surface-hover border-line">
        <SFSymbol name="magnifyingglass" className="w-4 h-4 opacity-50 shrink-0" />
        <input 
          type="text" 
          autoComplete="off"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search artists…" 
          className="grow bg-transparent outline-none" 
        />
      </label>

      <div className="card-surface ak-frame ak-frame-2xl/6">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-start">
          {filteredArtists.map((artist, idx) => (
            <div 
              key={artist.id}
              onClick={() => handleToggleFollow(artist)}
              className={`animate-slide-fade rounded-xl p-4 flex items-center gap-3 border cursor-pointer transition duration-200 active:scale-95 ${
                artist.followed 
                  ? 'border-ink bg-surface-active shadow-sm' 
                  : 'border-line card-surface hover:bg-surface-hover'
              }`}
              style={{ animationDelay: `${idx * 40}ms` }}
            >
              <div className="avatar placeholder shrink-0">
                <div className="w-11 h-11 rounded-full flex items-center justify-center font-semibold text-xs bg-surface-hover text-ink-muted">
                  <span>{artist.initials}</span>
                </div>
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate text-ink">{artist.name}</p>
                <p className="text-xs truncate text-ink-faint">{artist.genre}</p>
              </div>
              <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs shrink-0 transition duration-300 ${
                artist.followed ? 'bg-ink text-canvas scale-110' : 'border border-line text-ink-faint'
              }`}>
                {artist.followed ? (
                  <SFSymbol name="checkmark" className="w-3.5 h-3.5" strokeWidth={3} />
                ) : (
                  <SFSymbol name="plus" className="w-3.5 h-3.5" strokeWidth={2.5} />
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      <p className="text-sm font-numeral text-ink-muted">
        {followedCount >= 3
          ? `${followedCount} selected — looking good!`
          : `${followedCount} of at least 3 selected`}
      </p>

      <div className="flex gap-3">
        <Button 
          variant="ghost"
          size="lg"
          onClick={() => setOnboardingStep('bio')} 
        >
          Back
        </Button>
        <Button 
          variant="primary"
          size="lg"
          onClick={() => { log.debug('Finish setup'); setOnboardingStep('done'); }} 
          className="flex-1"
          disabled={followedCount < 3}
          title={followedCount < 3 ? 'Pick at least 3 artists to continue' : undefined}
        >
          {followedCount < 3 ? `Pick ${3 - followedCount} more` : 'Finish setup'}
        </Button>
      </div>
    </div>
  );
};
