/* =========================================================
   version.js — the deployed build stamp, and the ONLY place
   to bump a version. The running app re-fetches this very
   file in the background and, when the two stop matching,
   tells you a new version is waiting. Loaded first.
   ========================================================= */
"use strict";

const APP_BUILD = {
  version: "2026.12.22-1",
  notes: "Address lookups work again through a backup service, so the Income Map and automatic mileage are no longer stalled; addresses typed without commas, town-only addresses and county-road names are found too. The Income Map now shades counties, draws distance rings from your office, filters by job type or client, goes full screen and stays smooth with hundreds of jobs. A contractor payment can be corrected or deleted, a sync keeps the payments both devices recorded, and about thirty smaller faults two full reviews turned up are fixed.",
};
