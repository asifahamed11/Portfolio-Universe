import { sanitizePortfolio } from './utils.js';
import { isPublishablePortfolio } from '../../scripts/portfolio-publication.js';

// Compute one stable ordering at build time for HTML, JSON and the static index.
function rank(item) {
  return Math.min(item.portfolioScore, 10) + 2 * Math.log2(1 + item.views)
    + Number(Boolean(item.summary)) + Number(item.tech_stack.length > 0);
}

/** @param {unknown[]} records */
export function buildDirectory(records) {
  return records.filter(record =>
    record && typeof record === 'object' && isPublishablePortfolio(record)
    && !('__private_submission_review_id' in record)
  ).map((record, index) => sanitizePortfolio(record, index))
    .filter(item => item !== null)
    .sort((a, b) => rank(b) - rank(a) || a.url.localeCompare(b.url, 'en'))
    .map(({ index: _index, ...item }) => item);
}
