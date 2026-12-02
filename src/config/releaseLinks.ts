/** Optional public repository for source, release, and update links. */
const repository = (import.meta.env.VITE_SADDA_RELEASE_REPOSITORY || '').trim();
const validRepository = /^[\w.-]+\/[\w.-]+$/.test(repository) ? repository : '';

export const sourceUrl = validRepository ? `https://github.com/${validRepository}` : '';
export const releasesUrl = sourceUrl ? `${sourceUrl}/releases/latest` : '';
