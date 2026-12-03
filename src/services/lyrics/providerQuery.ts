import { accountQueryKey, fetchTransientQuery, queryClient } from '../queryClient';
import { getStoredAuthUserId } from '../../utils/playlistStorage';
import { LOCAL, type LyricsHit, type LyricsQuery } from './types';
import type { LyricsProvider } from './providers/types';

export async function readLyricsProvider(
  provider: LyricsProvider, query: LyricsQuery, transient = false,
): Promise<LyricsHit[]> {
  const scope = accountQueryKey(getStoredAuthUserId() ?? 'local', 'lyrics', 'provider', provider.name);
  if (transient || provider.name === LOCAL) return fetchTransientQuery(scope, () => provider.search(query));
  const hits = await queryClient.fetchQuery({
    queryKey: [...scope, query],
    queryFn: () => provider.search(query),
    staleTime: ({ state }) => state.data?.length ? 5 * 60_000 : 0,
  });
  // The ranking pipeline reshapes hits in place. Never mutate the shared data.
  return structuredClone(hits);
}
