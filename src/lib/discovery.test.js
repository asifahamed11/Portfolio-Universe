import { describe, it, expect } from 'vitest';
import { buildDirectory } from './directory.js';
import { discoveryParams, discoveryUrl, searchKey, orderedTags, matchesQuery } from './discovery.js';

describe('public directory', () => {
  const item = {name: 'Unknown', role: 'Full Stack Developer', url: 'https://a.example', is_portfolio: true,
    tech_stack: ['C++', 'C#', 'Java', 'Node.js'] };
  it('normalizes stack aliases without erasing programming language punctuation', () => {
    for (const value of ['Fullstack', 'Full-stack', 'NodeJS', 'Node JS']) {
      expect(matchesQuery(item, searchKey(value))).toBe(true);
    }
    expect(searchKey('C#')).not.toBe(searchKey('C++'));
    expect(searchKey('.NET')).not.toBe(searchKey('NET'));
    expect(orderedTags(item.tech_stack, 'nodejs')[0]).toBe('Node.js');
  });
  it('excludes paused, private, rejected and unreviewed entries', () => {
    const rows = buildDirectory([item, {...item, listing_paused: true},
      {...item, is_portfolio: false}, {...item, is_portfolio: undefined},
      {...item, __private_submission_review_id: 'test'}]);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('a.example');
  });
  it('uses evidence beyond visit counts for curation', () => {
    const rows = buildDirectory([{...item, views: 2},
      {...item, url: 'https://b.example', views: 1, portfolio_score: 9}]);
    expect(rows[0].url).toBe('https://b.example');
  });
  it('restores public filters and preserves unrelated URL state', () => {
    const state = {query:'C++', role:'frontend', sort:'views', page:2, hire:true};
    const url = discoveryUrl('https://a.example/?ref=1#main', state);
    expect(discoveryParams(url)).toEqual(state);
    expect(url.hash).toBe('#main');
    expect(url.searchParams.get('ref')).toBe('1');
    expect(discoveryParams('https://a.example/?page=-5').page).toBe(1);
  });
});
