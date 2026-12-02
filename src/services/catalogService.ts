/** Sadda catalog service — barrel over services/catalog/*. Keep all existing import paths working. */
export type { CatalogArtistDetails, CatalogAlbumItem, CatalogAlbumDetails, CatalogChartData } from './catalog/core';
export { fetchWithTimeout, withTimeout, getCatalogBaseUrl, setCatalogBaseUrl, checkCatalogBackendHealth, normalizeLastFmImageUrl, scrobbleToCatalog } from './catalog/core';
export { fetchRealArtistBio, resolveHighResArtistImage, getCatalogArtistBio, getCatalogArtistAlbums, artistIdentityMatches, fetchFullArtistPageData } from './catalog/artist';
export { resolveHighResAlbumImage, getCatalogAlbumDetails, fetchFullAlbumPageData } from './catalog/album';
export { resolveTrackCover, resolveTrackMetadata, enrichTracksWithArtwork, fetchFullTrackPageData } from './catalog/track';
export { searchYouTubeMusicWeb, searchCatalogMusic } from './catalog/search';
export { getCatalogTopCharts } from './catalog/charts';
