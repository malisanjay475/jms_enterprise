'use strict';

const fs = require('fs');

/**
 * The server part of what was typed or saved, e.g. "http://192.168.1.20:3000".
 * People paste the page they had open (".../login.html"); with the page kept, every
 * page the app opened was a wrong address and showed the dashboard. '' when not usable.
 */
function serverOriginOf(value) {
  const s = String(value || '').trim();
  if (!/^https?:\/\//i.test(s)) return '';
  try { return new URL(s).origin; } catch (_) { return ''; }
}

/**
 * Up to 1.6.2 every QC label printed left its whole content as a "zoom level" in the
 * app's Preferences file. Removes those entries, keeps everything else. Call it before
 * the app is ready, while Chromium has not read the file yet. Returns how many went.
 */
function removeLabelZoomEntries(file) {
  let prefs;
  try { prefs = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return 0; }
  const groups = prefs && prefs.partition && prefs.partition.per_host_zoom_levels;
  if (!groups || typeof groups !== 'object') return 0;
  let removed = 0;
  for (const hosts of Object.values(groups)) {
    if (!hosts || typeof hosts !== 'object') continue;
    for (const key of Object.keys(hosts)) {
      if (key.startsWith('data:')) { delete hosts[key]; removed++; }
    }
  }
  if (!removed) return 0;
  // write beside it, then swap: a power cut cannot leave half a file
  const tmp = file + '.jms-tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(prefs));
    fs.renameSync(tmp, file);
  } catch (_) {
    try { fs.unlinkSync(tmp); } catch (_e) { /* nothing to remove */ }
    return 0;
  }
  return removed;
}

module.exports = { serverOriginOf, removeLabelZoomEntries };
