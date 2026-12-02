import React, { useState } from 'react';
import { useUser } from '../../context/UserContext';
import { createLogger } from '../../utils/logger';
import { AuthLayout } from './AuthLayout';
import { Button, Input } from '@pikoloo/darwin-ui';

const log = createLogger('ForgotPassword');

export const ForgotPassword: React.FC = () => {
  const { setAuthStep, forgotPassword, authError, authBusy, clearAuthError } = useUser();
  const [email, setEmail] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const isEmailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const isEmailError = email.length > 0 && !isEmailValid;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !isEmailValid || authBusy) return;
    log.debug('Reset link requested', { email });
    forgotPassword(email).then((ok) => {
      if (ok) setSubmitted(true);
    });
  };

  return (
    <AuthLayout>
      <div className="text-center space-y-2">
        <h1 className="text-3xl font-special">Reset your password</h1>
        <p className="text-sm text-ink-muted">Enter your email and we'll send a reset link.</p>
      </div>

      <div className="card-surface auth-card">
        {submitted ? (
          <div className="space-y-4 text-center">
            <p className="text-sm font-medium text-ink">Check your inbox</p>
            <p className="text-xs text-ink-muted">
              Check <strong>{email.trim()}</strong> for a reset link.
            </p>
            <Button
              variant="primary"
              size="lg"
              onClick={() => { log.debug('Navigate: signin'); setAuthStep('signin'); }}
              className="w-full font-semibold mt-4"
            >
              Return to sign in
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4 text-start">
            <div className="space-y-1.5">
              <label className="eyebrow">Email address</label>
              <Input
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

            <Button type="submit" variant="primary" size="lg" className="w-full font-semibold" disabled={authBusy}>
              {authBusy ? 'Sending…' : 'Send reset link'}
            </Button>

            {authError && authError !== 'reset_sent' && (
              <p className="text-xs text-center pt-1 text-danger">
                {authError}
              </p>
            )}
          </form>
        )}
      </div>

      <p className="text-center text-sm">
        <button
          onClick={() => setAuthStep('signin')}
          className="text-link hover:underline font-medium cursor-pointer"
        >
          ← Back to sign in
        </button>
      </p>
    </AuthLayout>
  );
};
