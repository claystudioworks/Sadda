# Frontend query cache

The app has one TanStack Query client in `src/services/queryClient.ts`, mounted in `src/main.tsx`. Keep the provider adapters and their fallback order in services. Put reusable query options next to the read operation so React views (`useQuery`, `useInfiniteQuery`) and imperative callers (`fetchQuery`, `prefetchQuery`) use the same key and share in-flight work.

- **Key by identity.** Include the source ID and other inputs that change a result (country, period, page, or seed, for example). Use `accountQueryKey(user.id, …)` for private, connected-provider, or local-library results, and include the provider login if it can change independently. The previous app account's queries are removed on account switch. Never use a token or password as a key or query result.
- **Persist selectively.** `persistedQueryOptions` restores timestamped public catalog snapshots. The original timestamp determines freshness; a background refresh does not block cached content. Use `isComplete` when a provider can fall back to incomplete data. Account-scoped queries are not persisted.
- **Use transient queries for one-off reads.** `fetchTransientQuery` gives imports, submitted links, local lyrics and similar reads an opaque per-request key and zero retention. Project credential fields to presence/status before returning query data. Read raw credentials directly in the auth or transport layer.
- **Refresh after writes.** Invalidate the affected query keys after a successful write. Use `removeQueries` when a result must no longer be accessible, such as on provider disconnect. The default does not retry or refetch on focus or reconnect; views can offer explicit retry.
- **Pass cancellation through where possible.** Browser requests can honor `AbortSignal`. Cancellation and timeouts discard late query results, but cannot interrupt a Tauri invocation already running.

Query manages frontend reads at feature boundaries, including catalog and search, playlists and library hydration/sync reads, lyrics provider reads, native artwork requests, settings, update checks, and remote configuration. Provider fallbacks can still make several underlying requests inside one query. Decoded artwork and lyric sheets keep their specialized bounded/durable storage; library writes keep their existing disk and sync rules.

Playback commands and stream provisioning, raw credential and session management, downloads, realtime subscriptions, browser-managed assets, and synchronous storage are not read queries. They retain their existing lifecycles.
