import React, { useState } from 'react';
import { useUser } from '../../context/UserContext';
import { createLogger } from '../../utils/logger';
import { AuthLayout } from './AuthLayout';
import { Button, Input } from '@pikoloo/darwin-ui';

const log = createLogger('SignIn');

export const SignIn: React.FC = () => {
  const { signIn, setAuthStep, authError, authBusy, clearAuthError, enterGuestMode } = useUser();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const isEmailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const isEmailError = email.length > 0 && !isEmailValid;

  const isPasswordValid = password.length >= 6;
  const isPasswordError = password.length > 0 && !isPasswordValid;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password || authBusy) return;
    log.info('Sign-in submitted', { email });
    signIn(email, password);
  };

  return (
    <AuthLayout>
      <div className="text-center space-y-2">
        <h1 className="text-3xl font-special">Sign in</h1>
        <p className="text-sm text-ink-muted">Enter your credentials to continue listening.</p>
      </div>

      <div className="card-surface auth-card">
        <div className="space-y-3">
          <Button
            type="button"
            variant="destructive"
            size="lg"
            onClick={() => { log.debug('Social login: Last.fm screen selected'); setAuthStep('register-lastfm'); }}
            className="w-full !bg-[#D51007] hover:!bg-[#b30d06]"
          >
            Continue with Last.fm
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="lg"
            onClick={() => { log.debug('Social signup: Spotify screen selected'); setAuthStep('register-spotify'); }}
            className="w-full !bg-[#1DB954] hover:!bg-[#1aa34a] !text-white !border-0"
          >
            Sign up with Spotify
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="lg"
            onClick={() => { log.debug('Social signup: SoundCloud screen selected'); setAuthStep('register-soundcloud'); }}
            className="w-full !bg-[#ff5500] hover:!bg-[#e04b00] !text-white !border-0"
          >
            Sign up with SoundCloud
          </Button>
        </div>

        <div className="flex items-center gap-3">
          <div className="h-px flex-1 bg-line"></div>
          <span className="eyebrow">or</span>
          <div className="h-px flex-1 bg-line"></div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5 text-start">
            <label htmlFor="signin-email" className="eyebrow">Email</label>
            <Input
              id="signin-email"
              type="email"
              size="lg"
              placeholder="you@example.com"
              value={email}
              onChange={e => { clearAuthError(); setEmail(e.target.value); }}
              error={isEmailError}
              success={isEmailValid}
              required
              autoFocus
            />
          </div>

          <div className="space-y-1.5 text-start">
            <div className="flex items-center justify-between">
              <label htmlFor="signin-password" className="eyebrow">Password</label>
              <button
                type="button"
                onClick={() => { log.debug('Navigate: forgot-password'); setAuthStep('forgot-password'); }}
                className="text-xs text-link hover:underline cursor-pointer font-medium"
              >
                Forgot?
              </button>
            </div>
            <Input
              id="signin-password"
              type="password"
              size="lg"
              placeholder="••••••••"
              value={password}
              onChange={e => { clearAuthError(); setPassword(e.target.value); }}
              error={isPasswordError}
              success={isPasswordValid}
              required
            />
          </div>

          <Button type="submit" variant="primary" size="lg" className="w-full font-semibold" disabled={authBusy}>
            {authBusy ? 'Signing in…' : 'Sign in'}
          </Button>

          {authError && (
            <p className="text-xs text-center pt-1 text-danger">
              {authError}
            </p>
          )}
        </form>
      </div>

      <p className="text-center text-sm text-ink-muted">
        New to Sadda?{' '}
        <button
          onClick={() => { log.debug('Navigate: register'); setAuthStep('register'); }}
          className="text-link hover:underline font-medium cursor-pointer"
        >
          Create an account
        </button>
      </p>
      <p className="text-center text-sm mt-2 text-ink-muted">
        <button
          onClick={() => { log.debug('Entering guest mode'); enterGuestMode(); }}
          className="hover:underline font-medium cursor-pointer"
        >
          Continue as guest — no account needed
        </button>
      </p>
    </AuthLayout>
  );
};
