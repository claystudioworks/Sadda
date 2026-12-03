import { queryOptions } from '@tanstack/react-query';
import { TauriBackendService } from '../utils/tauriBackend';

// The startup prompt and update dialog ask for the same release metadata.
export const appUpdateQuery = queryOptions({
  queryKey: ['app', 'update-check'],
  queryFn: () => TauriBackendService.checkAppUpdate(),
  staleTime: 60_000,
});
