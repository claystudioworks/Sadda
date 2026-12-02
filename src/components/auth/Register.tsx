import React, { useState } from 'react';
import { useUser } from '../../context/UserContext';
import { createLogger } from '../../utils/logger';
import { AuthLayout } from './AuthLayout';
import { openExternalUrl } from '../../utils/tauriBackend';
import { SADDA_WEB_URL } from '../../services/saddaCloud';
import { Button, Input, Checkbox } from '@pikoloo/darwin-ui';

const log = createLogger('Register');

export const Register: React.FC = () => {
  const { register, setAuthStep, authError, authBusy, clearAuthError } = useUser();
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [agreed, setAgreed] = useState(false);

  const getPasswordStrength = () => {
    if (!password) return 0;
    if (password.length > 8 && /[0-9!@#$%^&*]/.test(password)) return 4;
    if (password.length >= 6) return 2;
    return 1;
  };

  const strength = getPasswordStrength();

  const isUsernameValid = username.trim().length >= 3;
  const isUsernameError = username.length > 0 && !isUsernameValid;

  const isEmailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const isEmailError = email.length > 0 && !isEmailValid;

  const isPasswordValid = strength >= 2;
  const isPasswordError = password.length > 0 && !isPasswordValid;
  const canSubmit = Boolean(username.trim() && isEmailValid && isPasswordValid && agreed && !authBusy);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    log.info('Register submitted');
    register(username, email, password);
  };

  return (
    <AuthLayout>
      <div className="text-center space-y-2">
        <h1 className="text-3xl font-special">Create your account</h1>
        <p className="text-sm text-ink-muted">A few details and you're in.</p>
      </div>

      <div className="card-surface auth-card">
        <Button
          type="button"
          variant="destructive"
          size="lg"
          onClick={() => { log.debug('Navigate: register-lastfm'); setAuthStep('register-lastfm'); }}
          className="w-full !bg-[#D51007] hover:!bg-[#b30d06]"
        >
          Sign up with Last.fm
        </Button>

        <div className="flex items-center gap-3">
          <div className="h-px flex-1 bg-line"></div>
          <span className="eyebrow">or use email</span>
          <div className="h-px flex-1 bg-line"></div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5 text-start">
            <label className="eyebrow">Username</label>
            <Input
              size="lg"
              placeholder="username"
              value={username}
              onChange={e => { clearAuthError(); setUsername(e.target.value); }}
              error={isUsernameError}
              success={isUsernameValid}
              required
              autoFocus
            />
          </div>

          <div className="space-y-1.5 text-start">
            <label className="eyebrow">Email</label>
            <Input
              type="email"
              size="lg"
              placeholder="you@example.com"
              value={email}
              onChange={e => { clearAuthError(); setEmail(e.target.value); }}
              error={isEmailError}
              success={isEmailValid}
              required
            />
          </div>

          <div className="space-y-1.5 text-start">
            <label className="eyebrow">Password</label>
            <Input
              type="password"
              size="lg"
              placeholder="At least 6 characters"
              value={password}
              onChange={e => { clearAuthError(); setPassword(e.target.value); }}
              error={isPasswordError}
              success={isPasswordValid}
              required
            />
            <div className="flex gap-1 pt-1">
              <div className={`h-1 flex-1 rounded-full transition ${strength >= 1 ? 'bg-ink' : 'bg-line'}`}></div>
              <div className={`h-1 flex-1 rounded-full transition ${strength >= 2 ? 'bg-ink' : 'bg-line'}`}></div>
              <div className={`h-1 flex-1 rounded-full transition ${strength >= 3 ? 'bg-ink' : 'bg-line'}`}></div>
              <div className={`h-1 flex-1 rounded-full transition ${strength >= 4 ? 'bg-ink' : 'bg-line'}`}></div>
            </div>
            <p className="text-xs text-ink-faint">
              {strength >= 4 ? 'Strong password' : 'Add numbers or symbols to make it stronger'}
            </p>
          </div>

          <div className="flex items-start gap-2 pt-1 text-start">
            <Checkbox
              checked={agreed}
              onChange={setAgreed}
              required
            />
            <span className="text-sm select-none text-ink-muted">
              <span onClick={() => setAgreed(!agreed)} className="cursor-pointer">I agree to the</span>{' '}
              <button
                type="button"
                onClick={() => { void openExternalUrl(`${SADDA_WEB_URL}/terms`); }}
                className="underline underline-offset-2 hover:text-ink cursor-pointer font-medium"
              >
                Terms
              </button>{' '}and{' '}
              <button
                type="button"
                onClick={() => { void openExternalUrl(`${SADDA_WEB_URL}/privacy`); }}
                className="underline underline-offset-2 hover:text-ink cursor-pointer font-medium"
              >
                Privacy Policy
              </button>
            </span>
          </div>

          <Button type="submit" variant="primary" size="lg" className="w-full font-semibold" disabled={!canSubmit} title={!agreed ? 'Please accept the Terms and Privacy Policy' : undefined}>
            {authBusy ? 'Creating account…' : 'Create account'}
          </Button>

          {authError && (
            <p
              className={`text-xs text-center pt-1 ${authError === 'check_email' ? 'text-ink-muted' : 'text-danger'}`}
            >
              {authError === 'check_email'
                ? `Almost there! Check ${email.trim()} for a verification link, then sign in.`
                : authError}
            </p>
          )}
        </form>
      </div>

      <p className="text-center text-sm text-ink-muted">
        Already have an account?{' '}
        <button
          onClick={() => { log.debug('Navigate: signin'); setAuthStep('signin'); }}
          className="text-link hover:underline font-medium cursor-pointer"
        >
          Sign in
        </button>
      </p>
    </AuthLayout>
  );
};
