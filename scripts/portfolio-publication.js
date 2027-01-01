import { PRIVATE_REVIEW_MARKER, approvedReview } from './submission-review-state.js';

// Historical records without a verdict remain in the source for reprocessing.
export function isPublishablePortfolio(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return false;
  }

  if (record.listing_paused) return false;
  const hasPrivateReviewMarker = typeof record[PRIVATE_REVIEW_MARKER] === 'string'
    && record[PRIVATE_REVIEW_MARKER].length > 0;
  if (hasPrivateReviewMarker) {
    return approvedReview(record);
  }
  return record.is_portfolio === true;
}

export function filterPublishablePortfolios(records) {
  if (!Array.isArray(records)) {
    throw new TypeError('Portfolio records must be an array.');
  }
  return records.filter(isPublishablePortfolio);
}
