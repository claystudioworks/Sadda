import React, { useState } from 'react';
import { useUser } from '../../context/UserContext';
import { createLogger } from '../../utils/logger';
import { AuthLayout } from './AuthLayout';
import { Button, Input } from '@pikoloo/darwin-ui';

const log = createLogger('SetUsername');

export const SetUsername: React.FC = () => {
  const { user, confirmLastFmDetails, authError, authBusy } = useUser();
  const [username, setUsername] = useState(user.lastfmUsername || 'user');
  const [email, setEmail] = useState(`${user.lastfmUsername || 'user'}@lastfm.import`);
  const [password, setPassword] = useState('');

  const isUsernameValid = username.trim().length >= 3;
  const isUsernameError = username.length > 0 && !isUsernameValid;

  const isEmailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const isEmailError = email.length > 0 && !isEmailValid;

  const isPasswordValid = password.length === 0 || password.length >= 6;
  const isPasswordError = password.length > 0 && password.length < 6;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !email.trim() || authBusy) return;
    if (password && password.length < 6) return;
    log.debug('Confirm details submitted', { username, email, hasPassword: Boolean(password) });
    void confirmLastFmDetails(username, email, password || undefined);
  };

  const getInitials = (name: string) => {
    return name.slice(0, 2).toUpperCase() || 'US';
  };

  return (
    <AuthLayout>
      <div className="text-center space-y-2">
        <span className="badge border-0 mb-2 bg-surface-prompt text-primary">▸ Imported from Last.fm</span>
        <h1 className="text-3xl font-special">Confirm your details</h1>
        <p className="text-sm text-ink-muted">We pulled this from Last.fm — feel free to change anything.</p>
      </div>

      <div className="card-surface auth-card">
        <div className="flex justify-center">
          <div className="avatar placeholder">
            <div className="w-20 rounded-full ring ring-offset-2 flex items-center justify-center font-semibold text-ink bg-surface-hover border-line">
              <span>{getInitials(username)}</span>
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 text-start">
          <div className="space-y-1.5">
            <label className="eyebrow">Username</label>
            <Input
              size="lg"
              placeholder="username"
              value={username}
              onChange={e => setUsername(e.target.value)}
              error={isUsernameError}
              success={isUsernameValid}
              required
              autoFocus
            />
          </div>

          <div className="space-y-1.5">
            <label className="eyebrow">Email</label>
            <Input
              type="email"
              size="lg"
              placeholder="you@example.com"
              value={email}
              onChange={e => setEmail(e.target.value)}
              error={isEmailError}
              success={isEmailValid}
              required
            />
          </div>

          <div className="space-y-1.5">
            <label className="eyebrow">Set a Sadda password (optional, min 6 characters)</label>
            <Input
              type="password"
              size="lg"
              placeholder="For sign-in without Last.fm — saved to your Sadda account"
              value={password}
              onChange={e => setPassword(e.target.value)}
              error={isPasswordError}
              success={password.length >= 6}
            />
            {isPasswordError && (
              <p className="text-xs text-danger">Password must be at least 6 characters, or leave it empty.</p>
            )}
          </div>

          <Button type="submit" variant="primary" size="lg" className="w-full font-semibold" disabled={authBusy}>
            {authBusy ? 'Saving…' : 'Continue'}
          </Button>

          {authError && authError !== 'check_email' && (
            <p className="text-xs text-center text-danger">{authError}</p>
          )}
          {authError === 'check_email' && (
            <p className="text-xs text-center text-ink-muted">Check {email.trim()} for a verification link, then sign in.</p>
          )}
        </form>
      </div>
    </AuthLayout>
  );
};
