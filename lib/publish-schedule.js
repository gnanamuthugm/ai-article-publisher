/**
 * Shared publish schedule helpers (used by Next.js API routes AND Node scripts).
 *
 * LinkedIn cadence: every 4 days, anchored on 2027-01-01 (IST).
 *   -> Jan 1, Jan 5, Jan 9, ... Jan 29, Feb 2, Feb 6, ... (true every-4-days,
 *      does NOT reset at month boundaries like the old `0 2 *\/4 * *` cron).
 *
 * Instagram cadence: daily, 3 slots (handled by data/instagram-plan.json).
 *
 * NOTE: keep this file dependency-free CommonJS so both the Next.js bundle and
 * the plain `node scripts/*.js` scripts can use it.
 */

'use strict';

var IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
var DAY_MS = 24 * 60 * 60 * 1000;
/** 2027-01-01 (IST) is a LinkedIn publish day (day number 0). */
var LINKEDIN_ANCHOR_UTC = Date.UTC(2027, 0, 1);
var LINKEDIN_INTERVAL_DAYS = 4;

/** Today's date in IST as YYYY-MM-DD. */
function getISTDate(now) {
  var base = now ? new Date(now) : new Date();
  return new Date(base.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function isDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  var parts = value.split('-').map(Number);
  var d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return d.getUTCFullYear() === parts[0] && d.getUTCMonth() === parts[1] - 1 && d.getUTCDate() === parts[2];
}

/** Whole days between two YYYY-MM-DD dates (b - a). */
function diffDays(a, b) {
  var pa = a.split('-').map(Number);
  var pb = b.split('-').map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / DAY_MS);
}

/** Day number relative to the LinkedIn anchor (2027-01-01 = 0). */
function linkedInDayNumber(dateIST) {
  var p = dateIST.split('-').map(Number);
  return Math.round((Date.UTC(p[0], p[1] - 1, p[2]) - LINKEDIN_ANCHOR_UTC) / DAY_MS);
}

/** True when the given IST date is a LinkedIn (article + approval call) day. */
function isLinkedInDay(dateIST) {
  if (!isDateString(dateIST)) return false;
  var n = linkedInDayNumber(dateIST);
  return ((n % LINKEDIN_INTERVAL_DAYS) + LINKEDIN_INTERVAL_DAYS) % LINKEDIN_INTERVAL_DAYS === 0;
}

/** Add (or subtract) days to a YYYY-MM-DD date string. */
function addDays(dateIST, days) {
  var p = dateIST.split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + days)).toISOString().slice(0, 10);
}

/** Next LinkedIn day on or after dateIST. */
function nextLinkedInDay(dateIST) {
  var d = dateIST;
  for (var i = 0; i < LINKEDIN_INTERVAL_DAYS; i++) {
    if (isLinkedInDay(d)) return d;
    d = addDays(d, 1);
  }
  return d;
}

module.exports = {
  IST_OFFSET_MS: IST_OFFSET_MS,
  LINKEDIN_ANCHOR_UTC: LINKEDIN_ANCHOR_UTC,
  LINKEDIN_INTERVAL_DAYS: LINKEDIN_INTERVAL_DAYS,
  getISTDate: getISTDate,
  isDateString: isDateString,
  diffDays: diffDays,
  linkedInDayNumber: linkedInDayNumber,
  isLinkedInDay: isLinkedInDay,
  addDays: addDays,
  nextLinkedInDay: nextLinkedInDay,
};
