export const PRIVATE_REVIEW_MARKER = '__private_submission_review_id';
export const APPROVAL_MARKER = '__private_approved_url';

// Only the trusted checkpoint can grant approval, based on a prior completed
// review of this same URL. The public client cannot set these admin fields.
export function applyModeratorDecision(record, submission) {
  delete record[APPROVAL_MARKER];
  const prior = submission.reviewRecord;
  if (!record.ai_processed || !record.is_portfolio ||
      prior?.ai_processed !== true || prior.is_portfolio !== true ||
      prior.url !== record.url || submission.url !== record.url) return;
  if (submission.rejectedUrl === record.url) record.is_portfolio = false;
  else if (submission.approvedUrl === record.url) record[APPROVAL_MARKER] = record.url;
}

export function approvedReview(record) {
  return record.ai_processed === true && record.is_portfolio === true &&
    typeof record.url === 'string' && Boolean(record.url) && record[APPROVAL_MARKER] === record.url;
}

const MAX_REVIEW_RECORD_BYTES = 200 * 1024;

export function markPrivateSubmissionRecord(record, submissionId) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new TypeError('A portfolio record is required.');
  }
  if (typeof submissionId !== 'string' || !submissionId) {
    throw new TypeError('A submission document id is required.');
  }
  record[PRIVATE_REVIEW_MARKER] = submissionId;
  return record;
}

export function toPrivateReviewRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new TypeError('A portfolio record is required.');
  }

  const reviewRecord = structuredClone(record);
  delete reviewRecord[PRIVATE_REVIEW_MARKER];
  delete reviewRecord[APPROVAL_MARKER];
  const serialized = JSON.stringify(reviewRecord);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_REVIEW_RECORD_BYTES) {
    throw new Error('A private submission review record exceeded the size limit.');
  }
  return reviewRecord;
}

/**
 * Remove private review candidates from a snapshot that may be committed.
 * Successfully reviewed portfolios are retained, but their internal marker is
 * always removed. Unmarked upstream/history records are preserved.
 */
export function buildPublicPortfolioSnapshot(records) {
  if (!Array.isArray(records)) {
    throw new TypeError('Portfolio records must be an array.');
  }

  const publicRecords = [];
  for (const record of records) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new TypeError('Every portfolio record must be an object.');
    }

    const snapshot = structuredClone(record);
    const isPrivateReview = typeof snapshot[PRIVATE_REVIEW_MARKER] === 'string'
      && snapshot[PRIVATE_REVIEW_MARKER].length > 0;
    delete snapshot[PRIVATE_REVIEW_MARKER];
    delete snapshot[APPROVAL_MARKER];

    if (
      isPrivateReview
      && !approvedReview(record)
    ) {
      continue;
    }
    publicRecords.push(snapshot);
  }
  return publicRecords;
}
