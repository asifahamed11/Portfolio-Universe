export const PAGE_SIZE = 40;

// Normalize known development terms only. Keep punctuation in C++, C# and .NET.
export function searchKey(value) {
  return value.toLowerCase().trim()
    .replace(/\b(full|front|back)[\s-]*(stack|end)\b/g, '$1$2')
    .replace(/\b(node|react|next|vue|express|angular|nuxt|nest)[.\s-]*js\b/g, '$1js')
    .replace(/\s+/g, ' ');
}

export function matchesQuery(item, query) {
  return !query || [item.name, item.role, ...item.tech_stack]
    .some(value => searchKey(value).includes(query));
}

export function orderedTags(tags, query) {
  if (!query) return tags;
  const matches = tag => searchKey(tag).includes(query);
  return [...tags.filter(matches), ...tags.filter(tag => !matches(tag))];
}

export function discoveryParams(url) {
  const p = new URL(url).searchParams;
  const page = Number(p.get('page'));
  return {
    query: p.get('q') || '',
    role: p.get('role') || 'all',
    sort: p.get('sort') || 'curated',
    hire: p.get('hire') === '1',
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  };
}

export function discoveryUrl(url, { query, role, sort, hire, page }) {
  const target = new URL(url);
  const fields = { q: query.trim(), role: role !== 'all' && role,
    sort: sort !== 'curated' && sort, hire: hire && '1', page: page > 1 && String(page) };
  for (const [key, value] of Object.entries(fields)) {
    if (value) target.searchParams.set(key, value);
    else target.searchParams.delete(key);
  }
  return target;
}
