import React, { useState, useRef } from 'react';

import { useUser } from '../../../context/UserContext';

import { usePlayerStatic } from '../../../context/PlayerContext';

import { SFSymbol } from '../../icons/SFSymbol';
import { UserAvatar } from '../../common/UserAvatar';

import { createLogger } from '../../../utils/logger';

import { Button, Input, Badge,  } from '@pikoloo/darwin-ui';

import { Textarea } from '../../ui/Textarea';


const log = createLogger('SettingsProfileTab');

interface ProfileTabProps {
  notifySaved: () => void;
}

export const ProfileTab: React.FC<ProfileTabProps> = ({ notifySaved }) => {
  const { setCurrentView, language } = usePlayerStatic();
  const { user, updateProfile, addGenre, removeGenre, signOut, startSignIn, cloudAvailable } = useUser();
  const [displayName, setDisplayName] = useState(user.displayName || '');
  const [username, setUsername] = useState(user.username || '');
  const [bio, setBio] = useState(user.bio || '');
  const [newGenre, setNewGenre] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    log.debug('Saving profile', { displayName, username: username.toLowerCase(), bio });
    updateProfile({
      displayName,
      username: username.toLowerCase(),
      bio,
    });
    notifySaved();
  };
  const handleAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        if (event.target?.result) {
          log.debug('Avatar updated', { size: String(event.target.result).length });
          updateProfile({ avatar: event.target.result as string });
        }
      };
      reader.onerror = (err) => {
        log.warn('Avatar read failed', err);
      };
      reader.readAsDataURL(file);
    }
  };
  const getInitials = () => {
    const name = displayName || username || 'PC';
    return name.slice(0, 2).toUpperCase();
  };
  return (
    <>
          <form onSubmit={handleSave} className="flex flex-col gap-6">
            {/* Avatar Settings */}
            <div className="flex items-center gap-5">
              <div className="avatar">
                <div
                  className="w-20 h-20 rounded-full flex items-center justify-center font-semibold text-xl overflow-hidden shadow-sm border border-black/5 dark:border-white/10 bg-surface-hover"
                >
                  <UserAvatar className="w-full h-full object-cover" />
                </div>
              </div>
              <input type="file" ref={fileInputRef} onChange={handleAvatarUpload} accept="image/*" className="hidden" />
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  {language === 'ar' ? 'تغيير الصورة' : 'Change photo'}
                </Button>
                {user.avatar && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      log.debug('Removing avatar');
                      updateProfile({ avatar: '' });
                    }}
                  >
                    {language === 'ar' ? 'إزالة' : 'Remove'}
                  </Button>
                )}
              </div>
            </div>

            <div className="card-surface panel">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="eyebrow font-semibold">
                    {language === 'ar' ? 'الاسم الظاهر' : 'Display name'}
                  </label>
                  <Input
                    size="md"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder={language === 'ar' ? 'اسمك' : 'Your Name'}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="eyebrow font-semibold">
                    {language === 'ar' ? 'اسم المستخدم' : 'Username'}
                  </label>
                  <Input
                    size="md"
                    type="text"
                    // `block`: the library wraps the icon in an inline span, so an
                    // inline svg sits on the text baseline and renders low.
                    leftIcon={
                      <SFSymbol name="person.crop.circle" className="block w-4 h-4 text-ink-faint" />
                    }
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={language === 'ar' ? 'اسم المستخدم' : 'username'}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="eyebrow font-semibold">
                    {language === 'ar' ? 'النبذة التعريفية' : 'Bio'}
                  </label>
                  <span className="text-2xs font-mono text-ink-faint">
                    {bio.length} / 160
                  </span>
                </div>
                <Textarea
                  rows={3}
                  maxLength={160}
                  autoResize
                  glass
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder={language === 'ar' ? 'نبذة قصيرة عنك...' : 'A short bio about yourself...'}
                />
              </div>

              <div className="space-y-2">
                <label className="eyebrow font-semibold">
                  {language === 'ar' ? 'الأنواع الموسيقية' : 'Genres'}
                </label>
                <div className="flex flex-wrap gap-2">
                  {user.genres.map((g) => (
                    <Badge
                      key={g}
                      variant="secondary"
                      onClick={() => {
                        log.debug('Removing genre', { genre: g });
                        removeGenre(g);
                      }}
                      className="cursor-pointer flex items-center gap-1.5 px-3 py-1 text-xs"
                    >
                      {g}
                      <SFSymbol name="xmark" className="w-2.5 h-2.5 opacity-60 hover:opacity-100 shrink-0" strokeWidth={2.5} />
                    </Badge>
                  ))}
                </div>
                <div className="flex gap-2 pt-2">
                  <Input
                    size="sm"
                    type="text"
                    value={newGenre}
                    onChange={(e) => setNewGenre(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (newGenre.trim()) {
                          log.debug('Adding genre (enter)', { genre: newGenre.trim() });
                          addGenre(newGenre.trim());
                          setNewGenre('');
                        }
                      }
                    }}
                    placeholder={language === 'ar' ? 'أضف نوعاً جديداً...' : 'Add new genre...'}
                    className="grow"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      if (newGenre.trim()) {
                        log.debug('Adding genre (button)', { genre: newGenre.trim() });
                        addGenre(newGenre.trim());
                        setNewGenre('');
                      }
                    }}
                  >
                    {language === 'ar' ? '+ إضافة' : '+ Add'}
                  </Button>
                </div>
              </div>
            </div>

            <div className="flex justify-between items-center pt-2">
              {user.guest ? (
                cloudAvailable ? (
                  <button
                    type="button"
                    onClick={() => {
                      log.debug('Sign in (profile tab, guest)');
                      startSignIn();
                    }}
                    className="text-xs text-link hover:underline cursor-pointer"
                  >
                    {language === 'ar' ? 'تسجيل الدخول أو إنشاء حساب' : 'Sign in or create an account'}
                  </button>
                ) : <span />
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    log.debug('Sign out (profile tab)');
                    signOut();
                  }}
                  className="text-xs text-red-500 hover:underline cursor-pointer"
                >
                  {language === 'ar' ? 'تسجيل الخروج من الحساب' : 'Sign out of account'}
                </button>
              )}
              <div className="flex gap-3">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setCurrentView('profile')}
                >
                  {language === 'ar' ? 'إلغاء' : 'Cancel'}
                </Button>
                <Button type="submit" variant="primary">
                  {language === 'ar' ? 'حفظ التغييرات' : 'Save changes'}
                </Button>
              </div>
            </div>
          </form>
    </>
  );
};
