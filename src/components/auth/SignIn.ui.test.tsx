import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('../../context/UserContext', () => ({
  useUser: () => ({
    signIn: vi.fn(),
    setAuthStep: vi.fn(),
    authError: null,
    authBusy: false,
    clearAuthError: vi.fn(),
    enterGuestMode: vi.fn(),
  }),
}));
vi.mock('./AuthLayout', () => ({
  AuthLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
// darwin-ui's barrel imports CSS at module scope, which Node cannot parse in
// the jsdom pool. The primitives under test forward standard input props, so
// a minimal stand-in keeps this a test of SignIn's own markup.
vi.mock('@pikoloo/darwin-ui', () => ({
  Button: (props: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...props} />,
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
}));

import { SignIn } from './SignIn';

describe('SignIn form labels', () => {
  afterEach(cleanup);

  it('programmatically associates the email and password labels', () => {
    render(<SignIn />);
    // getByLabelText resolves only when label[for] <-> input[id] match.
    expect(screen.getByLabelText('Email')).toHaveProperty('type', 'email');
    expect(screen.getByLabelText('Password')).toHaveProperty('type', 'password');
  });
});
