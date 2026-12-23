# Anstett Consulting, LLC — Books & Tax Organizer

A purpose-built, local-first accounting and tax-tracking web app for a forensic engineering PLLC.
Think: lightweight QuickBooks + TurboTax organizer + IRS-grade mileage log + invoice tracker +
forensic engineering work-order tracker — in one fast, mobile-friendly static app.

> **Disclaimer:** This app is for bookkeeping, record organization, audit-readiness, and tax
> planning support only. It does not provide legal, accounting, or tax advice, and does not
> guarantee IRS acceptance of any deduction, position, or filing treatment. Confirm all final
> tax decisions with a qualified CPA or tax professional.

## Run it

No build, no install, no backend, no login:

- **Simplest:** double-click `index.html` (works from `file://`).
- **Local server (recommended for receipt attachments on some browsers):**
  `python -m http.server 8741` in this folder, then open http://localhost:8741
- **Deploy:** upload the folder to any static host (GitHub Pages, Netlify, Cloudflare Pages, S3).

> Data is stored **per browser, per address**. If you switch between `file://` and `localhost`,
> each has its own data — use JSON export/import to move it.

## Install on your phone (PWA)

The app is a Progressive Web App (`manifest.webmanifest` + `sw.js`): host it anywhere over
HTTPS, open the URL on your phone, and add it to the home screen — it then launches full-screen
like a native app and works offline. The service worker caches the whole app when it installs
and is network-first, so new deploys are picked up automatically on the next online launch — but
it waits only four seconds for the page: on a weak signal at a loss site the app starts from its
cached copy instead of a blank screen, and offers the update once it can reach the server. The
cached copy is always one complete build: a new version replaces it only after every file has
downloaded, so a download that breaks off half-way can't leave new and old files mixed.

1. **Host it** — e.g. GitHub Pages: push this folder to a repo, enable Pages
   (Settings → Pages → deploy from branch). Netlify/Cloudflare Pages also work.
2. **iPhone:** open the URL in Safari → Share → **Add to Home Screen**.
   **Android:** open in Chrome → menu → **Add to Home screen / Install app**.
3. **Updates:** push new code to the host; the installed app fetches fresh files the next time
   it opens with a connection. Your data is untouched (it lives on the phone, not in the code).
4. **Data lives per device.** Move data between desktop and phone with
   Settings → **Export JSON backup** (includes receipt attachments) → import on the other device.

## Automatic phone ↔ desktop sync

**Settings → ☁️ Phone & desktop sync.** All devices stay on the same books automatically —
work orders, expenses, receipts (attachments included), everything. Data is stored in a
**private GitHub repository** (`tax-app-data`) that only your account can see; it also acts
as an off-device backup with full history (every sync is a git commit).

- **Setup (once per device):** create one fine-grained GitHub token (the Settings card walks
  you through it — token scoped to just the data repo, Contents read/write), then paste it
  into Settings on each device and hit *Turn on sync*.
- **When it syncs:** on app open, about a second after every change, when the app regains
  focus/network, and on a 20-second check while open. That check is one tiny request ("has the
  repo moved?"); the books are downloaded and merged only when something actually changed on
  either side, or every five minutes as a safety net. Tap the ☁️ in the mobile top bar to force one.
- **How conflicts resolve:** merged per record — the newest edit of each work order/expense/etc.
  wins; deletions on one device propagate to the others (tombstones). Nothing is ever
  overwritten wholesale. A contractor's payments are merged one by one, so a payment recorded
  on the phone and another recorded on the computer are both kept (a corrected payment keeps
  its correction, a deleted one stays deleted).
- **Settings:** the device that saved Settings last wins. A new install's blank profile never
  does: a device turning sync on for the first time takes the synced profile, keeping only the
  changes made on it since (say, one tax assumption) when they're newer.
- **What isn't a Settings save:** marking a Tax Savings idea, ticking the year-end checklist and
  exporting a backup each travel on their own, so none of them can out-vote a Settings change
  still waiting on the other device. The Tax Savings plan edited last wins; each checklist item
  follows its newest tick or untick (an untick reaches the other device too); and the later of
  the two last-backup dates is kept, so the backup reminder clears on both.
- **Safety rails:** sync refuses to write to a public repo, and the token is stored only on
  the device (never in JSON backups or the synced data). A new or reset device that joins takes
  the repo's business profile rather than overwriting it with blank defaults; turning sync on
  with demo data loaded asks first; an expired token pauses sync (one notice, not a stream).
- **Restore and erase with sync on:** *Restore from backup* makes the restored records the
  newest copy, so the sync that follows keeps them (records added since the backup stay).
  *Clear ALL data* erases this device only and turns sync off here — your other devices and the
  repo keep their copy.

## First run

You'll be offered **demo data** — realistic sample work orders, invoices, expenses, and trips
(with intentional documentation gaps so you can see the alerts and readiness scores in action).
Clear it anytime: **Settings → Clear ALL data**, then start fresh.

## What's inside

| Section | What it does |
|---|---|
| **Dashboard** | YTD income/expenses/net, **pending fees from work orders not yet invoiced**, **work not paid (losses)**, tax reserve estimates, **tax-saving ideas still open**, invoice aging, readiness scores, "what needs attention" — every tile and every item is tappable and **opens its list filtered to exactly the records it counts** (tap *Pending Fees* and you see only the jobs awaiting an invoice), including **side-by-side duplicate review** (compare both copies, delete the extra, or keep both) and **one-tap payment-record completion** for invoices marked paid without a date/method |
| **Work Orders** | Full forensic-engineering job tracker (claim/policy/CAT, insured, loss location, scope, fees, remittance) with **one-tap status changes** (tap the status badge in the list, or the status pipeline in the job detail — dates like report-submitted/invoice/payment are stamped automatically), **📉 Mark as loss** for work that can't be invoiced or won't be paid (see below), due-date alerts, quick actions (add mileage/expense/receipt, create invoice, duplicate, export summary), **🧭 Directions** on every job (copies the loss address and opens Google Maps ready to drive), **mileage reimbursable per-mile or as a flat fee** (flows into invoices automatically), a per-job **Travel Deduction — IRS mileage or expenses** (asked the moment a job comes in, and again when it's paid if still unanswered; see below), filters that **stay set when you change a job's status**, and **hands-free status flow** — marking an invoice Sent moves the job to Invoiced; a paid invoice or matching income entry closes it — plus **📄 Import FCGA PDF**: drop an FCGA "Engineer Work Order Form" PDF and every field is parsed into a pre-filled work order (see below) |
| **Clients** | Rates, terms, W-9/1099 flags, profitability, average payment time, 1099 reconciliation status |
| **Invoices** | Flat/hourly billing + mileage & expense reimbursements, aging, partial payments, printable invoice, income reconciliation. **💵 Record payment** (also what opens when you mark an invoice or its job paid) asks for **the day the money reached you**, says which tax year that makes it, and logs the income; the method starts as ACH / Direct Deposit. **↩︎ Not paid after all** takes a payment back. It then **asks whether the job's travel counts as IRS mileage (the home-office round trip is logged for you) or as expenses** if the job hasn't said yet |
| **Income** | All money in, **counted in the year it was received** (see below), 1099 tracking, **state sourcing** (which state's return each dollar belongs on — see below), and the **1099 Reconciliation tool** (compare 1099s received vs. recorded income) |
| **Expenses** | Schedule C-style categories, business purpose, **receipt upload right on the expense form** (📷 Take photo / 📁 Choose file with preview) plus **one-tap 📎 Attach on every expense row/card** — no need to open the form; attached receipts open in a viewer from the list; business-use %, reimbursable tracking, CPA-review flags; and **expenses the Crew files in `CYxx\Receipts` are logged by Ledger with the receipt attached** (see below) |
| **Mileage** | Field-optimized **⚡ Quick trip** logging, **automatic round trips on paid jobs you count as IRS mileage** (badged “Auto” — distance routed from your home base to the loss location), odometer support, the IRS rate by trip date (**2026 has two: 72.5¢ through June, 76¢ from July 1** — applied automatically unless you set your own rate), substantiation score, CSV log export |
| **Receipts** | Attach photos/PDFs (stored locally in IndexedDB) or reference cloud/paper locations; missing-receipt report |
| **Income Map** | Where the money comes from: every job's loss location on a map, sized by **income received** or by **number of claims**, for one year or all of them, with a ranked list by county or city (see below) |
| **Assets** | Equipment purchases flagged for depreciation / Section 179 CPA review |
| **Home Office** | Square footage, simplified/actual-method inputs, CPA notes, and the house's **utility bills** (electric, gas, water, internet) with a month-by-month coverage grid and the office's share — organizer only; the bills never enter expenses |
| **Contractors** | Payments, W-9 status, automatic 1099-NEC flagging at the year's threshold (payments mirror into expenses). Tap a payment to correct or delete it: its expense entry is corrected or deleted with it |
| **Taxes** | Quarterly estimated payment tracker with due dates, configurable reserve percentages, year-end checklist, **year lock** |
| **Tax Savings** | Every legal way to lower this year's taxable income that fits your books — ranked by what it's worth, each with the authority, the paperwork that makes it hold up, and the line not to cross (see below) |
| **Reports** | 20+ printable reports incl. the **CPA Year-End Packet** and **IRS Audit-Readiness Packet** (Print → Save as PDF) |
| **Audit Trail** | Field-level before/after history of every create/edit/delete |
| **Settings** | Business profile (incl. office state + default field-work split), tax assumptions, mileage rates by year, JSON backup/restore, integrity check, duplicate review, paid-invoice payment-info completion, work-state backfill, mileage backfill for paid jobs, and the **app version + update check** |

## Income counts in the year it's received

You file on the cash basis, so an invoice is not income until it's paid, and it belongs to the
calendar year the money reached you — not the year the job was done or billed.

- **Billed in December, paid in January** is next year's income. Until it's paid it is in no year's
  totals at all; it shows as *owed*.
- **Record payment** is the one place to do it, from the invoice or from the job. Enter the day the
  money reached you and it says *Counts as 2027 income* before you save. The invoice, the job and
  the income entry all take that date. A day that hasn't come yet is refused.
- **Part-payments** each count in the year they arrived. Anything above what the invoice billed is
  logged as a bonus.
- **Marking a job Paid or Closed** asks for the payment if none is on the books yet, so "paid" always
  has its income behind it. Taking *Paid* back off asks whether the money came in at all, and takes
  what didn't back out of your income. An income entry typed for a job or an invoice marks it paid;
  deleting the entry asks whether the invoice is unpaid again.
- **One deposit for several jobs**, already in your Income list as one entry? Untick *Log it as
  income* when you record each payment (or tap **Already in my income**). The invoice is paid, and
  the money isn't counted twice.
- **Changed a payment date?** The income entry moves with it, across New Year included. If the two
  ever disagree about the year, the invoice asks which day is right.
- **What needs a look** is on the dashboard: paid invoices and paid jobs with no income logged, income
  on an invoice that isn't marked paid, the same payment logged twice, and income dated in the future
  (left out of every total until its day comes).

### The new year

On January 1 every page moves to the new tax year by itself, also when the app has been open on
your phone since December (it waits until you've finished typing). Last year stays one tap away in
the year menu, and the dashboard lists what's **still to finish** in it. The Taxes page reminds you
of last year's Q4 estimated payment until it's logged, and invoice numbers start again at
`INV-2027-001`.

**Locking** last year freezes what was earned and spent in it, but not the work still under way: a
December job can still be inspected, invoiced and paid (or marked as a loss) in January, and the
money counts in the new year.

### Work you did but won't be paid for

**📉 Mark as loss** on the job (also the *Loss* status, and *Write off* on an invoice) records the
date, the amount that never came in, and why. The job then stops asking for an invoice, an open
invoice is written off, and it's listed under **Work not paid** for that year on the dashboard, in
Reports, and in the CPA packet. **↩︎ Not a loss after all**, or picking another status, undoes it and
the invoice is owed again. A payment that turns up later is recorded as usual: in full it clears the
loss, and part of it makes the loss that much smaller. It works the other way too: delete or lower
that income entry and the amount goes back into the loss.

It doesn't lower your taxes: on the cash basis the fee was never income, so there is nothing to
deduct for it (Treas. Reg. §1.166-1(e)). The job's own costs — miles, supplies — still count.

### Duplicates

The duplicate check compares date, amount and vendor or client, but **two records for different P
numbers are never called duplicates**, however alike they are: one carrier often pays the same fee
for two jobs on the same day. Reports of the same job number twice, and entries that match with no job
to tell them apart, still come up side by side in **Settings → Data health**. Deleting one of a pair
moves whatever was linked to it onto the one you keep, along with a payment or a billing mark only the
deleted one had. If the one you keep can't take those over because its tax year is locked, nothing is
deleted and the app says so. Deleting an extra income entry that its invoice was counting asks whether
the invoice is still paid, as deleting it on the Income page does.

## Income Map

**Money → 🗺️ Income Map** puts every job on a map at its loss location, so you can see where the
work, and the money, comes from. Switch between **Income** (money received) and **Claims** (jobs
assigned), between the tax year in view and all years, and narrow it to one job type or one client.

- **Circles** are jobs: a bigger circle is more. Jobs close together share one until you zoom in.
- **Shaded counties**: every county (or independent city) with work in it is outlined and shaded,
  stronger where there is more. Point at one for its total; tap it for its jobs.
- **Distance rings** around your office 🏠 (Settings → Home base, or the business address) show
  how far out the work is. The ring button on the map turns them off.
- The sentence above the map says where most of it comes from. The list beside it ranks the
  counties and cities with each one's share, jobs, average per job and distance from the office,
  and marks the areas that together make more than half.
- **How far the work is** adds it up by straight-line distance from the office, not miles driven.
- The arrows button fills the screen with the map; **Done** or Esc brings the page back.

Jobs that can't be placed are listed underneath with their amounts, so the map and your income
always add up; an office address that can't be found is listed there too, since without it there
are no rings. **Look for it again** retries them. Placing carries on in the background, one address
a second: start it, go and do something else, and it is done when you come back.

The map works from the keyboard as well: arrow keys move it, plus and minus zoom, 0 shows every
job, Enter on a circle opens its jobs and Esc closes them.

To place a job, only its loss address goes to a free OpenStreetMap address lookup: OpenStreetMap's
own, or Photon (run by komoot on the same map data) when that one isn't answering. The mileage tool
uses the same lookups. The spot that comes back, never the address, then goes to the U.S. Census
Bureau's public map service, which answers with the county and its outline. Each address is looked
up once. Spots and outlines stay on the device; they aren't synced or backed up. The map pictures
come from OpenStreetMap too (it is asked for the part of the map you are looking at), so the page
needs a connection. A lookup that gets no answer is given up after a few seconds and tried again
later; it never counts against the address.

## Tax Savings — legal ways to lower taxable income

**Tax & Assets → 💡 Tax Savings** (also the *Tax-Saving Ideas* dashboard tile). The page reads
your books — profit so far, expense categories with nothing logged, jobs with no mileage, the
home-office record, equipment, reimbursed expenses, jobs not yet invoiced — plus a short **tax
profile** (bracket, filing status, age, retirement plan, health coverage, children, spouse) and
lists what applies to you, biggest saving first.

- **Three tiers, so you always know how hard a position is being pushed.** *Standard* — routine,
  rarely questioned when documented. *Assertive* — clearly allowed, often missed, commonly looked
  at: the paperwork is what wins. *Aggressive* — defensible, with real audit exposure; it holds
  only if the facts and records are in place, and wants your CPA's sign-off first.
- **Each idea shows** what it's worth at your rates (a real saving, a deferral to next year, or
  "confirm it's already claimed"), what in your books triggered it, how to do it, **what makes it
  hold up** on examination, **where the line is** (what would make it disallowed, penalised or
  fraud), the authority (Code sections, regulations, IRS notices, cases), and the deadline with
  days left. Mark each *Done*, *Planning it* or *Not for me*; the choices sync, and a mark made
  on the phone isn't undone by a Settings change saved on the computer (or the other way round).
- **What's in it:** solo 401(k) / SEP / cash-balance plan, HSA, health-premium deduction, the 20%
  business-income deduction as an *engineering* practice, an S-corporation break-even computed
  net of everything it costs, business taxes and loan interest on Schedule C, multi-state
  credits, home office, every-mile mileage, per-diem meals, full equipment write-offs, December
  timing moves, hiring your children, a spouse medical plan, client-reimbursed expenses that
  aren't being deducted, and the everyday deductions with nothing logged.
- **Protect what you're already claiming** lists the substantiation gaps in the same year —
  missing receipts and purposes, incomplete trips — each opening the exact records.
- **How far can a position be pushed?** A plain-language panel on the penalty standards
  (reasonable basis → substantial authority → more likely than not), what records win an audit,
  the never-do list, and the popular moves that don't work for a single-member LLC.
- **🖨️ CPA discussion sheet** prints the open ideas with their numbers, authority and a
  tick-box for your CPA.

The dollar limits live in one table per tax year at the top of `js/taxideas.js` (2025, 2026 and
2027 are in; add each new year when the IRS publishes it). The law and figures were checked against
primary sources in November and December 2026 for a single-member Virginia PLLC filing Schedule C.
In January, with little of the new year on the books, the projection starts from last year's profit.
Estimates
are planning numbers from your profile, not a tax calculation — and none of it is tax advice.

## FCGA work order import

**Work Orders → 📄 Import FCGA PDF** (also in the quick-add ➕ menu):

- Drop or pick the FCGA work order PDF. Parsing happens **entirely in the browser** —
  nothing is uploaded anywhere (uses the browser's built-in `DecompressionStream`).
- All form fields are extracted: project number (becomes `P#xxxxx`), dates, claim/policy,
  carrier + carrier contact, insured info, loss location, scope, fee ("Flat Fee 2 $1300.00" →
  $1,300 flat fee), mileage authorization ("Yes, not to exceed 145 miles… ($102)"), and
  remittance instructions.
- The standard work-order form opens **pre-filled for review** — nothing saves until you hit Add.
- The client is auto-set to **FCG Associates (FCGA)** (created on first import). A P number that's
  already on file asks before it's added again; a new P number on a claim you've worked before is a
  new job. After saving, the **original PDF is attached** to the job's documents for your audit trail.
- Scanned or copy-protected PDF? Use the **paste-text fallback** in the same dialog
  (open the PDF, Ctrl+A, Ctrl+C, paste).

## Ledger — work-order and expense inbox (intake agent)

**Settings → 📥 Ledger**. Ledger is the Tax App's part of the FCGA agent crew. Choose your `Work Orders` folder once on the desktop,
in Chrome or Edge. If the browser asks, pick *Allow on every visit*.

The intake agent files each FCGA work-order email into `Work Orders\CYxx\P#xxxxx_…\` and
writes a `job.json` there with this app's work-order field names. Whenever the app opens
or comes back into focus (and every 5 minutes while it's open), it scans the current and
previous year's folders, including `Complete`, `Peer Review Pending` and `Working`. Only one
scan runs at a time, even with the app open in two windows, so nothing is logged twice:

- **Matching is by project number (P#) only.** FCGA opens a new P# for every assignment,
  including a supplement or a second or third report on a claim it has worked before, so a
  new P# on a claim you already have is always its own work order. The claim number is never
  used to match. A P# found in two job folders is left alone (and flagged once) until there
  is one.
- **Two work orders under one P#:** when you enter a second work order under a job's own
  project number (a `P#xxxxx - Supplemental` for more work on it), the job folder stays with
  the job's own work order: the one whose Work Order # is just the P#. If none is, or more
  than one is, it is one Ledger has already filed (among those, one filed with this job's
  folder before one filed with another job's), then the one numbered exactly `P#xxxxx`, then
  the one entered first. FCGA's changes, the work-order PDF, the `job.json` stamp and the
  Crew's expenses for that P# go to that work order, and the other one is not changed. (If
  you rename the job's own work order, say to `P#xxxxx - Roof`, and later enter another one
  numbered `P#xxxxx`, the folder goes to the new one.) Before build 2026.12.23-1 the folder
  went to whichever came first in the list, as a rule the work order entered last.
- **New project number:** adds the work order as *New*, sets FCGA as the client, fills in
  your office state, field-work split and PE number, and attaches the work-order PDF. The
  app then asks how you'll get to that job — **IRS mileage or expenses** (its own question,
  put at the next quiet moment; nothing about it is written back into `job.json`).
- **FCGA re-sent the work order:** applies the changed fields (e.g. mileage No → Yes) only
  where your record still has the old value. Anything you edited yourself is left alone,
  and the job's Internal Notes lists the conflict for you to review. The new PDF is
  attached too. When it was re-sent more than once since the last look, every change counts,
  not just the last one. With two work orders under one P#, the changes go to the job's own.
- **Re-sent, but your record can't take the changes because its tax year is locked** (the
  job is *Paid*, *Closed* or a *Loss* in a locked year, say, or has a payment logged in one):
  nothing is applied, the new PDF is not attached yet, and your record stays as it is. Each
  check lists the job in **Settings → Ledger** with the reason. The year to unlock on the
  Taxes page is the job's own: the year of its invoice date, or of the date it was assigned
  when it has no invoice date. (If the job has no invoice date and the re-send itself moves
  the date assigned into a locked year, that year has to be unlocked too.) The next check
  then takes the re-sent work order in.
  - The job's agent log gets one line saying the changes were not applied, and after it
    `job.json` gets its `trackerLogged` stamp, which here says only that Ledger has seen the
    re-sent work order, not that your record took it.
  - The line goes in once for each re-sent PDF that Ledger finds with `job.json` unstamped.
    Ledger keeps a list in this browser (project number and the PDF's hash) of the ones it
    has noted, so a `job.json` that can't be stamped (another program has it open, say) is
    tried again at every check without the line going in again. (In builds 2026.12.21-1 to
    2026.12.23-1 the line went in again at every such check.)
  - The stamp goes into `job.json` only if the file still reads as it did when that check
    began. One that another program has changed in the meantime is stamped at the next check.
    A change that lands in the instant between Ledger's second look and its own write can
    still be lost.
  - If the log can't be read or written at that moment, the line and the stamp both wait for
    a later check. Until then the Crew's status check can list the job as not yet in the Tax
    App.
  - While `job.json` is still unstamped, the line can go in once more where that list is not
    there to stop it: in another browser or browser profile; after the browser's stored data
    for the app is cleared; each time the app is opened in a browser that won't keep the
    list; at the first check after updating, for a re-send an earlier build had already
    logged; and if the app is closed in the instant between writing the line and noting it.
    A window still running build 2026.12.21-1, 2026.12.22-1 or 2026.12.23-1 goes on adding
    the line at each of its checks until `job.json` is stamped.
  - If FCGA sends again a PDF identical to one still on Ledger's list for that job,
    `job.json` is stamped and no new line goes in.
  - If another agent's write later drops Ledger's line from the log, Ledger does not put it
    back. A stamp dropped with it is restored; a new line goes in only where Ledger's list
    is not there to stop it.
- **You deleted the job in the app:** it stays deleted. **Settings → Ledger** lists it with an
  **Add it back** button; it also comes back if FCGA re-sends the work order. If another work
  order still carries its P#, the job folder goes with that one instead, and the job is not
  listed.
- **Something it can't take** (a locked year, a P# in two folders, an expense file with a mistake)
  is listed with the reason in **Settings → Ledger** until it's sorted out.
- **A sync under way goes first**, so a job already entered on the phone isn't added a second time.
- **Afterwards:** stamps `pipeline.trackerLogged` and `pipeline.trackerWO` (the record it
  logged the job under) in `job.json`, so the agents can confirm the tracker is current and
  the job went in under its own P#. (A re-sent work order that a locked tax year kept out of
  your record is stamped too, once Ledger has put its line in the agent log; see above.)
  Whenever Ledger files a folder (a new job, a re-sent work order, a work order tied to the
  folder for the first time), `trackerWO` is the Work Order # of the work order the folder
  went with.
- **A stamp under the wrong work order:** if `trackerWO` names another work order under the
  job's P# (as it does where one had taken the job's folder over; see *Two work orders under
  one P#*), Ledger puts the right one there at the next check at which it can write
  `job.json`. When that is all it has to do for the job, it leaves `trackerLogged` as it was
  and adds a line to the agent log; when the job's own work order is also brought up to date
  at that check (FCGA's changes or the work-order PDF had gone to the other one), the job is
  stamped and logged as after any re-sent work order, with the time of that check. If you
  have since deleted or renamed the work order the stamp names (or it reads an earlier number
  of the job's own), the stamp is put right the same way when the job's own work order is
  numbered exactly `P#xxxxx`; when it is not, it can stay until FCGA re-sends the work order.
  A stamp that already reads `P#xxxxx` is not corrected this way, so after you delete a job's
  own work order `job.json` can go on reading `P#xxxxx` until FCGA re-sends the work order.
- **Job moved:** when Patti moves a job folder, the record's `jobFolder` follows it.
- **Agent log:** adds a line to the job's `00_Agent Log.md`, so the job folder shows what
  Ledger did alongside the other agents. Ledger writes the log back whole with its line
  added. A log it can't read at that moment (it looks twice) is left as it is, and that line
  is not written, then or later (only the locked-year line above, for a `job.json` that has
  no stamp yet, is tried again). A new log is started only where the second look finds none,
  and not over a file that Ledger finds holding something; a log that is there and empty (or
  holds only white space) gets its heading. A line another agent adds, or a log another
  agent starts or writes afresh, in the moment between Ledger's last look and its write is
  still lost. (Up to and including build 2026.12.23-1 any failed read counted as no log yet,
  and Ledger's line could then replace what the other agents had written.)
- **Scanned already:** nothing happens, apart from following a moved folder, clearing repeated
  *FCGA revision* lines out of the job's Internal Notes, stamping a `job.json` that has no
  `trackerLogged`, and correcting a stamp as described above. Records carry `intakeKey` (the
  PDF's hash) and `jobFolder`.

### Expenses the Crew files

The same scan logs expenses. The Crew saves the receipt into `Work Orders\CYxx\Receipts\`
(this year's or last year's) and writes a `<anything>.expense.json` beside it:

```json
{
  "schema": "ledger-expense/1",
  "intakeKey": "walmart-order-1234567-12345678",
  "receipt": "Monitor.pdf",
  "projectNumber": "",
  "expense": {
    "date": "2026-09-15", "vendor": "Walmart.com", "amount": 1200.00,
    "paymentMethod": "Credit Card", "category": "Computer Equipment",
    "subcategory": "Ultrawide monitor", "businessPurpose": "…",
    "sourceRef": "Card ending 0000 · Walmart order #1234567-12345678", "notes": "…"
  }
}
```

- **Fields:** `expense` uses this app's expense field names — `date` (YYYY-MM-DD), `vendor`,
  `amount`, `category` (one of the app's categories, exactly) are required; `paymentMethod`,
  `subcategory`, `businessPurpose`, `sourceRef`, `receiptRef`, `receiptStatus`,
  `businessUsePct`, `deductible`, `reimbursable`, `reimbursed`, `notes`, `auditNotes` and
  `cpaReview` are optional, and anything missing gets the expense form's default (deductible,
  100% business use, receipt *Missing*).
- **Receipt:** `receipt` names a file in the same folder; it is attached and the receipt
  status set to *Attached*. If the file isn't there yet, the expense waits for it. Leave
  `receipt` out when there isn't one, and the expense goes in as *No receipt*.
- **Job:** `projectNumber` (optional) links the expense to that work order, e.g. parking on
  an inspection. With two work orders under one P#, it goes to the job's own; change it in
  the app if it belongs to the other.
- **Afterwards:** writes `"ledger": { "loggedAt", "expenseId" }` into the file. A stamped
  file is never read again, and an expense with the same `intakeKey` is never added twice,
  even if the stamp couldn't be written. The expense carries `intakeKey` and `intakeFile`.
- **Can't take it:** a file with a missing or unknown field, no `"schema"`, or a date in a
  locked tax year is reported once in the Ledger toast (and again whenever you tap
  **Settings → Ledger → Check now**), and left as it is until it's fixed.

### Utility bills the Crew files

The house's utility bills are the home office's operating cost, so they go in the **Home Office**
section's utility-bill log, never in expenses: they're indirect costs that the office's share of the
house applies to (Form 8829, the CPA's call), and logging them as expenses would count them twice and
at 100%. The Crew saves each bill into `Work Orders\CYxx\Receipts\Home Office\` and writes a
`<anything>.office.json` beside it; the same scan logs it:

```json
{
  "schema": "ledger-office-bill/1",
  "intakeKey": "dominion-bill-2026-10-05",
  "accountId": "dominion", "kind": "bill", "cycle": "2026-10",
  "receipt": "2026-10-05 Dominion Energy - electric bill.pdf",
  "bill": {
    "date": "2026-10-05", "utility": "Dominion Energy", "service": "Electric", "amount": 150.00,
    "billMonth": "2026-10", "dueDate": "2026-10-28", "account": "ending 0000",
    "property": "…", "paymentNote": "Paid Oct 5, 2026: …", "sourceRef": "…", "notes": "…"
  }
}
```

- **Fields:** `bill` uses the utility-bill form's field names. `date` (YYYY-MM-DD), `utility`,
  `amount` and `service` (one of Electric, Natural Gas, Water & Sewer, Internet, Trash & Recycling,
  Other) are required; `billMonth` (YYYY-MM, the month the bill is for — a bill logged from its
  payment confirmation pays the month before), `dueDate`, `account`, `property`, `paymentNote`,
  `sourceRef`, `receiptRef`, `receiptStatus`, `notes`, `auditNotes` and `cpaReview` are optional.
  `accountId`, `kind` and `cycle` are the Crew's own bookkeeping and are ignored here.
- **Bill copy, afterwards, can't take it:** exactly as for expenses — `receipt` is attached (the
  bill waits until it's there), the file is stamped `"ledger": { "loggedAt", "billId" }`, a bill
  with the same `intakeKey` is never added twice, and a file with a missing or unknown field is
  reported in the Ledger toast and left alone.

The Home Office page shows the year's bills by service, which months each utility's bills cover (a
red dash is a month with no bill yet), and the office's share at the office-to-home square footage.
Add a bill that didn't come through the Crew with **＋ Add Utility Bill**. The Home office summary
report and the CPA packet list them.

Your phone gets the records through normal sync. The inbox only runs on the computer that
holds the folder.

## Which state was the work performed in?

A forensic job is rarely done in one place: the inspection happens on site (often out of state)
while the research, analysis, and report write-up happen at the office. The app tracks that split
so the CPA can decide which state returns to file.

- **Settings → Business profile**: set your **office / admin state** (where the desk work happens)
  and the **default field-work split** — the share of a job's fee sourced to the inspection state.
- **Work Orders → Where the Work Was Performed**: each job carries a **field / inspection state**,
  an **office state**, and its own split %. FCGA PDF imports fill the field state from the
  loss-location address automatically; on a manual entry, tap **📍 Use the loss-location state**.
- **Income** inherits the split from its linked work order (directly, or through the linked
  invoice) — nothing extra to type. Any single payment can override it on the income form.
- **Reports → 📍 Income by state**: summary per state plus a payment-by-payment detail showing
  the field/office dollars and where each split came from. Also section 3 of the CPA Year-End
  Packet. CSV export included.
- Already have jobs entered? **Settings → Data health → "Set work states from loss locations"**
  backfills them from the addresses in one tap (review afterwards — it reads the address only).
- Income that can't be sourced yet is flagged on the dashboard, badged in the income list, and
  called out in the report. The split is a record of *where the work was performed*; final state
  sourcing, filing thresholds, nexus, and credits for taxes paid to other states are the CPA's call.

## State-specific PE numbers

**Settings → Business profile → PE numbers by state**: one row per license (e.g. `VA — 0402068317`).
Work-order forms show them as a labeled dropdown, and PDF imports pick the form's PE number
(or match the loss-location state if the form has none).

## IRS mileage or expenses — asked per job, and directions are one tap away

**🧭 Directions** sits on every work order — on the list cards, in the table, and in the job
detail. Tapping it copies the loss location to the clipboard *and* opens Google Maps with that
address already loaded as the destination, so you can start driving (the copy is there in case
you'd rather paste it somewhere else).

**Every job is asked how its travel counts the moment it comes in** — when you add it on the
form, import the FCGA PDF, when Ledger files it from the intake agent, or when it syncs in from
your other device — and again when it's paid if it still hasn't said. You get one question:
**🚗 IRS mileage**, **💳 Expenses**, or **No travel**. Each work order remembers the answer
(**Travel Deduction** on the form — set it there and you won't be asked; leave it on *Not decided
yet — ask me* and you will). Jobs that arrive in the background (Ledger on the desktop, a sync on
the phone) are asked at the next quiet moment, never over a form you're filling in; each device
remembers which jobs it has asked about, and the jobs already on the books when this build
arrived aren't sprung on you all at once — they wait on the dashboard list.

- **🚗 IRS mileage** — you drive your own vehicle. Once the job is paid, the app routes your
  **home base → loss location** round trip and writes it into the mileage log, dated to the
  inspection, with the purpose, client, and work order filled in. Jobs where the client covers mileage are marked
  reimbursable and reimbursed (the paid invoice settled it). Nothing is logged twice: a job that
  already has a trip linked is left alone.
- **💳 Expenses** — you don't drive your own vehicle: rental car and its fuel, flight,
  rideshare. No mileage is logged; a travel expense form opens pre-filled for the job so you can
  enter what getting there actually cost. The job is flagged until at least one expense is linked.
  Creating an invoice for such a job (or a no-travel job) leaves the mileage line alone instead of
  routing a round trip you didn't drive — fill it in yourself if the client still owes mileage.
- **No travel** — desk-only work (document review and the like). Nothing is logged.
- **Either way, parking, tolls, lodging and meals go in as expenses on the job.** IRS mileage
  covers only the running costs of your own vehicle — so with IRS mileage, don't also log that
  vehicle's gas or repairs.
- **Decide later** keeps the job on the dashboard's *Jobs to decide: IRS mileage or expenses?* list —
  tap it to answer every waiting job in one dialog. The job's own page asks too.
- **Changed your mind?** Switch the job's Travel Deduction on the form. Moving to Expenses or No
  travel offers to remove the auto-logged trip, so the drive isn't deducted twice; moving to IRS
  mileage on a paid job logs the trip.
- For a vehicle you own, the IRS generally expects one method (standard mileage or actual costs)
  for the whole year — the choice here is per job so trips in rental cars or on planes are counted
  right. Confirm with your CPA.
- A job counted as expenses or no travel that still carries an **auto-logged** trip (say, one a
  device on an older build logged) is flagged in red, so the drive isn't deducted twice.

Routing details:

- Every trip starts at **Settings → Home base** when it's a full street address, otherwise at
  your **Business address**. With neither, nothing is auto-logged — a label like "Home office"
  can't be routed (it once geocoded to a spot 1,334.8 miles away). An auto-logged route over 500
  miles each way is refused rather than logged; check the addresses (Settings → Data health
  lists the jobs), or add a trip that long by hand if you really drove it. **📍 Calculate** in a
  trip form asks before using a route that long; on an invoice it's refused (type the amount).
- **🚗 Add mileage** on a job dates the trip to its inspection; the form still lets you change it.
- Distances come from free OpenStreetMap services (an address lookup + OSRM routing, no API key,
  one lookup a second). When OpenStreetMap's own address lookup isn't answering, the app asks
  Photon instead (komoot's free lookup on the same map data), and only takes an answer on the
  street and in the town or ZIP you typed. When a street number isn't on the map it falls back to
  the street, then the town, and says so in the trip notes — check those.
- Auto-logged trips carry an **Auto** badge in the mileage list. Review them and correct the
  miles wherever you actually took a different route — they're an estimate, not a GPS track.
- Paid jobs set to IRS mileage whose trip never got logged (synced in from the other device, or
  the address couldn't be routed) are caught up automatically on launch. To re-run it by hand (or
  retry addresses that failed), use **Settings → Data health → 🚗 Log mileage for paid jobs**.

## Filters stay put

Search, filters, and sort on every list (Work Orders, Invoices, Income, Expenses, Mileage, …)
survive whatever you do on the page — change a work order's status from a filtered list and the
filter is still set, and the page keeps your place instead of jumping to the top. They also
survive switching pages and the *Sync & refresh* update, for as long as the app stays open.
While filters are on, the record count reads *3 of 7 records* (so a record you just saved that
the filters hide isn't a mystery); when they hide everything, the list says so; **✕ Clear**
resets them. Links that take you somewhere to look at specific records — a dashboard tile, a
"needs attention" line, a Tax Savings button — drop whatever filter was left from earlier and
set the one that shows exactly those records ("Create invoice" opens the list unfiltered, so the
new invoice is in view).

Long lists draw 200 rows at a time (**Show 200 more** / **Show all** at the bottom); the count,
search, filters and sort always cover every record.

## Searching on the phone

Every list's search box keeps the keyboard you're on: typing redraws only the results, never
the box itself, so an iPhone no longer flips back to letters after each digit, and letters show
up as you type instead of a beat later. While the search box has focus on a touch screen, a
**number row (0–9 and ⌫) sits just above the on-screen keyboard** — like a navigation app's
keypad — so a work order or claim number goes in without switching keyboards. It isn't shown on
the desktop.

## Shipping an update

`js/version.js` holds the build stamp, and it's the only place to bump it:

```js
const APP_BUILD = { version: "2026.12.23-2", notes: "What changed." };
```

Bump it, then `git push` — that's the deploy. Every open copy of the app re-fetches that file in
the background (on a timer, when you switch back to it, and when it comes back online). When the
deployed stamp stops matching the running one, a banner offers **Sync & refresh**: it pushes this
device's records, clears the caches, and reloads onto the new code (if part of the download
fails on a weak signal it says so and stays on the working version). The banner disappears as soon
as the app is up to date, and confirms with “✓ Updated to …”. **Settings → App version** shows what
you're running and checks on demand. The stamp is also how the service worker knows its offline
copy is out of date — so bump it with every deploy.

## Data & backups

- Auto-saves to `localStorage` after every change ("Saved…" indicator in the sidebar).
- Receipt images/PDFs are resized and stored in IndexedDB.
- **Settings → Export JSON backup** downloads everything (including attachments). Store copies
  off this machine. Restore validates the file and requires typed confirmation.
- Versioned schema (`schemaVersion`) so future updates can migrate old backups.

## Tech

Vanilla HTML/CSS/JS. Zero dependencies. Hand-rolled SVG charts. Schema-driven forms and lists
(`js/schemas.js` defines every entity; `js/ui.js` renders forms/tables/cards from those schemas).

```
index.html
css/styles.css        design system, light/dark, responsive, print styles
js/version.js         the deployed build stamp — bump this on every deploy
js/utils.js           helpers (dates, money, CSV, diff, geocoding/routing, clipboard)
js/schemas.js         entity fields, categories, statuses, Schedule C mapping
js/store.js           persistence, CRUD + audit trail, tax math, backup, IndexedDB
js/charts.js          SVG bar/line/donut/score-ring/gauge charts
js/ui.js              modals, toasts, form builder, list views
js/alerts.js          attention engine + CPA/audit/health scores
js/taxideas.js        Tax Savings engine: per-year limits, tax profile, the ideas
js/update.js          “new version is ready” banner (polls js/version.js)
js/demo.js            sample data
js/views/*.js         one file per section
js/app.js             router, nav, quick-add, theme
```

## Yearly maintenance

The pages move to the new year by themselves (see *The new year*); this is what still needs a person.

1. Each January: check the new **IRS standard mileage rate** (irs.gov, usually out in late
   December). Until a year's rate is in, its trips are figured at the latest one known, and the app
   says so; enter it in Settings, or add the year to `IRS_MILEAGE` in `js/store.js`. A year the IRS
   changes mid-year gets a second rate "from Jul 1". The Tax Savings page flags a rate that doesn't match.
2. Each November: add the new year's limits to `LIMITS` in `js/taxideas.js`, and the Form 1099-NEC
   threshold to `SCHEMA.nec1099Threshold` in `js/schemas.js` if it changed ($600 through 2025,
   $2,000 for 2026, $2,100 for 2027).
3. Review reserve percentages with your CPA.
4. At year-end: run the checklist on the Taxes page → export the **CPA packet** → export a
   **JSON backup** → **lock the year**.
