/* =========================================================
   version.js — the deployed build stamp, and the ONLY place
   to bump a version. The running app re-fetches this very
   file in the background and, when the two stop matching,
   tells you a new version is waiting. Loaded first.
   ========================================================= */
"use strict";

const APP_BUILD = {
  version: "2026.12.23-2",
  notes: "Ledger no longer repeats its locked-year line in a job's agent log while job.json can't be stamped. Previously the log got that line at every check until the stamp went in. Now a re-sent work order that a locked tax year keeps out of your record gets the line once, and Ledger remembers that in this browser. Ledger also leaves alone an agent log it can't read at that moment; before, its line could replace the log. Your record, the notice in Settings and the format of job.json are as before.",
};
