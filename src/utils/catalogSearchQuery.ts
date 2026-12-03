export type SearchFilter = { field: 'artist' | 'album' | 'track' | 'genre' | 'year' | 'label' | 'tag'; value: string };

export function parseCatalogQuery(query: string) {
  const filters: SearchFilter[] = [];
  const text = query.replace(/(?:^|\s)(artist|album|track|genre|year|label|tag):(?:"([^"]+)"|([^"\s]+))/gi, (_, field, quoted, word) => {
    filters.push({ field: field.toLowerCase(), value: (quoted ?? word).trim() });
    return ' ';
  }).trim();
  const invalid = /(?:^|\s)(artist|album|track|genre|year|label|tag):/i.test(text)
    || filters.some(({ field, value }) => !value || (field === 'year' && !/^\d{4}(?:-\d{4})?$/.test(value)) || (field === 'tag' && value.toLowerCase() !== 'new'));
  return { text, filters, invalid };
}

export function matchesCatalogFilters(filters: SearchFilter[], item: {
  artist?: string; album?: string; track?: string; year?: string; genre?: string; label?: string; releasedAt?: string;
}, now = Date.now()) {
  return filters.every(({ field, value }) => {
    if (field === 'tag') {
      const age = now - Date.parse(item.releasedAt ?? '');
      return age >= 0 && age <= 14 * 86400000;
    }
    const candidate = item[field];
    if (!candidate) return false;
    if (field === 'year') {
      const [start, end = start] = value.split('-').map(Number);
      return Number(candidate.slice(0, 4)) >= start && Number(candidate.slice(0, 4)) <= end;
    }
    return candidate.toLocaleLowerCase().includes(value.toLocaleLowerCase());
  });
}
