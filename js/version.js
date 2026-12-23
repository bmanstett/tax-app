/* =========================================================
   version.js — the deployed build stamp, and the ONLY place
   to bump a version. The running app re-fetches this very
   file in the background and, when the two stop matching,
   tells you a new version is waiting. Loaded first.
   ========================================================= */
"use strict";

const APP_BUILD = {
  version: "2026.12.23-1",
  notes: "Ledger keeps a job folder with the job's own work order. When you add a second work order under the same Project # (a Supplemental, say), the folder, its work-order PDF, FCGA's changes, the Crew's expenses and the job.json stamp no longer move to it just because it is the newer one: a work order whose number is just the P# comes first. A folder stamped under a supplemental that is still on file is put right at the next check. Importing a work order that is already on file names one whose number is just the P# before one that only shares its Project #, and the delete message says where the job folder goes.",
};
