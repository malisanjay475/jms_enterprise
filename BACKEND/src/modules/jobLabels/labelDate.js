'use strict';

/**
 * Put the production (DPR) date of a print job on its labels, as DD-MM-YYYY. Done when the
 * job is taken for printing, so labels queued before v1.295.0 get it too.
 * jobs: rows with `labels` and `dpr_date` as YYYY-MM-DD text (dpr_date::text).
 */
function datedJobs(jobs) {
  for (const j of jobs) {
    const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(String(j.dpr_date || ''));
    if (m && Array.isArray(j.labels)) j.labels = j.labels.map((l) => ({ ...l, label_date: `${m[3]}-${m[2]}-${m[1]}` }));
  }
  return jobs;
}

module.exports = { datedJobs };
