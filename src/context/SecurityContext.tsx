import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { verifyAppAccess, AppAccessResult } from '../services/securityService';
import { startRemoteFlagSync } from '../services/remoteFlags';
import { useUser } from './UserContext';
import { createLogger } from '../utils/logger';

const log = createLogger('SecurityContext');

interface SecurityContextType {
  isAccessBlocked: boolean;
  accessResult: AppAccessResult | null;
  isChecking: boolean;
  checkAccess: () => Promise<void>;
}

const SecurityContext = createContext<SecurityContextType | null>(null);

export const SecurityProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useUser();
  const [accessResult, setAccessResult] = useState<AppAccessResult | null>(null);
  const [isChecking, setIsChecking] = useState(true);

  const checkAccess = useCallback(async () => {
    setIsChecking(true);
    try {
      const result = await verifyAppAccess(user?.id ? { id: user.id, email: user.email } : null);
      setAccessResult(result);
      if (!result.allowed) {
        log.warn('Access blocked for current session', { result });
      }
    } catch (e) {
      log.warn('Security check failed with exception', e);
    } finally {
      setIsChecking(false);
    }
  }, [user?.id, user?.email]);

  // Initial check on mount and on user auth change
  useEffect(() => {
    checkAccess();
  }, [checkAccess]);

  // Per-source remote kill switches (app_config.disabled_sources).
  useEffect(() => {
    startRemoteFlagSync();
  }, []);

  // Periodic heartbeat re-validation every 5 minutes to detect remote revocations
  useEffect(() => {
    const interval = setInterval(() => {
      checkAccess();
    }, 5 * 60 * 1000);
    return () => clearInterval(interval);
  }, [checkAccess]);

  const isAccessBlocked = accessResult !== null && !accessResult.allowed;

  return (
    <SecurityContext.Provider
      value={{
        isAccessBlocked,
        accessResult,
        isChecking,
        checkAccess,
      }}
    >
      {children}
    </SecurityContext.Provider>
  );
};

export const useSecurity = (): SecurityContextType => {
  const context = useContext(SecurityContext);
  if (!context) {
    throw new Error('useSecurity must be used within a SecurityProvider');
  }
  return context;
};
