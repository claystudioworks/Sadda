import React, { createContext, useContext, useEffect, useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import { accountQueryKey } from '../services/queryClient';
import { verifyAppAccess, AppAccessResult } from '../services/securityService';
import { applyDisabledSources, remoteFlagsQuery } from '../services/remoteFlags';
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
  const access = useQuery({
    queryKey: accountQueryKey(user.id, 'access-check'),
    queryFn: () => verifyAppAccess({ id: user.id, email: user.email }),
    staleTime: 0,
    refetchInterval: 5 * 60_000,
    refetchIntervalInBackground: true,
  });
  const { refetch } = access;
  const checkAccess = useCallback(async () => { await refetch(); }, [refetch]);
  const accessResult = access.data ?? null;
  const isChecking = access.isFetching;
  useEffect(() => {
    if (access.error) log.warn('Security check failed with exception', access.error);
  }, [access.error]);

  const flags = useQuery(remoteFlagsQuery());
  useEffect(() => {
    // On failure Query retains the previous successful value and we keep the disk fallback.
    if (flags.data) applyDisabledSources(flags.data);
  }, [flags.data, flags.dataUpdatedAt]);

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
