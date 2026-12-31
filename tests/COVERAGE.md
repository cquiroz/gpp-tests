# Explore coverage map

What the e2e suite covers per Explore functional area, and in what order the gaps get
closed. This file is the input to every "what test do we write next" decision — new specs
land as one file per area (`tests/e2e/<area>.spec.ts`), self-seeding through GraphQL and
using the UI only for the behavior under test.

**Status** — `covered`: the daily journey or an area spec exercises it; `partial`: touched
incidentally, no dedicated assertions; `none`: untested.
**Priority** — `P0`: belongs in the daily regression run; `P1`: full-suite (planned weekly / on
demand — the weekly workflow is decided in ticket 010, not yet built); `P2`: blocked or deferred (blocker noted). Priorities below are proposals —
reorder from real usage knowledge.

| Area | What it includes | Status | Where | Priority |
|---|---|---|---|---|
| Session & login | Guest login, injected standard sessions (pi/staff), logged-in shell renders | covered | `journey.spec.ts`, `journey-pi.spec.ts`, `journey-staff.spec.ts`, `standard-user.spec.ts` | P0 |
| Role switch | The top-bar role dropdown for a user holding two SSO roles: `set-role` rotates the session, and what the user can see changes | covered (pi → staff; another PI's program out of sight, then listed, in the dialog and by read-back through the rotated cookie) | `role-switch.spec.ts`; k6 `role-switch`. Needs the `TEST_DUAL` persona from `create-standard-users.sh` | P1 |
| Deep links | A reference label in the URL opens the page it names: program, observation, proposal; unknown labels toast and fall back | covered (program and observation references, minted as an engineering program because the ODB formats a science reference only for an accepted proposal; the proposal reference as a step of `proposals.spec.ts` scenario 5) | `deep-links.spec.ts`, `proposals.spec.ts`; k6 `resolve-reference` | P1 |
| Keyboard shortcuts | `shortcuts.scala`: tab keys, `j`/`k`/`s` in the obs tree, `y`/`p` copy and paste, `w` wavelength units, F1 / `?` help | covered (all of them, with the pasted clone read back from the ODB and the units read back from Hasura after a reload). `?` is dead upstream: react-hotkeys-hook 5 matches on the key code, so Explore's `shift+?` never fires and its `shift+slash` twin is unhandled | `keyboard-shortcuts.spec.ts` | P1 |
| Getting Started guide | The top-bar button opens the help sidebar on `getting-started.md`; User Preferences hides and restores the button | covered (both, the preference read back from Hasura and across a reload; the guide text comes from GitHub, so not hermetic) | `getting-started.spec.ts` | P1 |
| Undo / redo | The toolbar's undo and redo over the program's single edit stack (`UNDO.md`) | covered (a constraint dropdown and the target name, each undone and redone with the ODB read back after every step; Explore binds no key for it, the buttons are the only path) | `undo-redo.spec.ts` | P1 |
| Landing branch | No program in the URL: a user who sees no program gets one auto-created and lands on its obs tree, one who sees some gets the Proposals & Programs dialog | covered (both branches, the guest's new program read back from the ODB) | `landing.spec.ts` | P1 |
| Daytime calibration | The staff-only obs tree button and the Daytime Calibration tile: instrument and calibration sets | covered (the button's absence for a PI; the created observation, one set and an instrument switch, each read back from the ODB) | `daytime-calibration.spec.ts` | P1 |
| Sequence copy dialog | Duplicating an observation with a materialized sequence: generate new, pending steps, all steps | covered (an executed observation seeded through the service role; Cancel, Copy all steps and Generate new, the clone's execution flags read back) | `sequence-copy.spec.ts` | P1 |
| Time award and time accounting | The Program tab's Time Award and Time Accounting tables | covered (the award by `setAllocations`, the prepared estimate from obscalc, used time by a staff correction, every cell checked against the ODB; a visit's own seconds only count inside the site's night) | `time-accounting.spec.ts` | P1 |
| Multi-tab consistency | Two Explore contexts on one program | covered (a constraint, a target name and a new observation, each appearing in the watching context without a reload) | `multi-tab.spec.ts` | P1 |
| Program management | Create, select, list in Proposals & Programs dialog | covered | `journey.spec.ts` scenario 2 | P0 |
| Program details | Name/subtitle edits, notes, program-level views | none (the subtitle edit is written but skipped) | `journey.spec.ts` scenario 4 — skipped pending the obs-badge testids, wayfinder ticket 032 | P1 |
| Observations: lifecycle | Create, clone, delete, activate/deactivate | covered | `journey.spec.ts` scenario 3 (create); `observation-lifecycle.spec.ts` (clone, deactivate/reactivate, delete) | P0 |
| Targets: manual sidereal | Empty sidereal target, coordinate entry | partial (created via UI, coordinates set via API) | `journey.spec.ts` scenario 3 | P1 |
| Targets: catalog search | Simbad name search in the Add Target dialog | none | — | P1 (spec §12 item) |
| Targets: editing | Magnitudes, proper motion, radial velocity, SED | none | — | P1 |
| Instrument configuration | Mode selection in the basic configuration panel, per observing mode | covered for the mode picker: every single-target mode plus visitor/exchange, as a regular PI, taking Explore's defaults. MOS deferred — a custom mask is an upload (ticket 028). Per-field editing: GMOS long slit and SCORPIO long slit have rows of their own, the other modes none | `observing-modes.spec.ts` (ticket 030) | P0 |
| SCORPIO long slit | `ScorpioLongSlitConfigPanel.scala`: FPU, repeats, the paired g/r and i/z exposures, spatial offsets (preset, edit, add, remove, guiding, both reverts), copying an existing mode, Revert Configuration, the read-only view, the block timeline and the sequence | covered (every path of the inventory in `.scratch/explore-e2e-scorpio/paths.md` but the excluded ones, each read back from the ODB; k6 asserts the ODB's own rules). Not covered: the ODB's schema-level refusals of `VIS_IR` and zero repeats (HTTP 422, outside k6's error budget), the slit overlay on the sky image, executed SCORPIO observations (the ODB records no SCORPIO visit yet), SCORPIO imaging (Explore's editor is new since 2026-12-11). Found: picking SCORPIO in the modes table leaves the Sequence tile on "ITC is not applicable for this observing mode" until a reload (fixed in lucuma-apps, live on explore-dev 2026-12-11); copying an existing SCORPIO mode drops its custom offsets; the signal-to-noise blocker calls SCORPIO a "Visitor instrument"; the ODB answers a read-only CoI's edit with an empty list, not an error | `scorpio-long-slit.spec.ts`, `observing-modes.spec.ts` (the pick); k6 `scorpio-long-slit` | P1 |
| Imaging offsets | `ImagingPatternEditor.scala`, `SegmentRows.scala`, `OffsetsButton.scala` in GMOS, Flamingos 2, GNIRS and SCORPIO imaging: the offset pattern as one row per segment (purpose, generator type and settings, count, guiding, move, duplicate, remove, add), the row locks, client seeds, round-up, exposures per offset, the summary of a pattern whose segments share a generator, the positions plot, variant switches, leaving MOS pre-imaging, reverting customizations, the read-only view | covered (all 44 paths of `.scratch/explore-e2e-imaging-offsets/paths.md` but the excluded ones, each read back from the ODB, 64-bit ODB seeds compared on the raw response; the plot's counts checked against the ODB's own sequence and its 10000-position cap against the ODB's). Not covered: help pages, plot colours, Copy variant JSON (development builds only), Flamingos 2 calibrations, pre-imaging offsets 1-4, what round-up does to the sequence, the ODB's refusals of malformed patterns (a k6 candidate). Found: k6's `ProgramGroupsDelta` subscription asked for `Group.minimumRequired`/`ordered`, which the ODB dropped (fixed 2026-12-28; `verify:operations` replays no subscription, so nothing flagged it); reading the pattern of every imaging mode in one query costs ~800 ms and, polled, drove Postgres backends past the container's 2 GiB (signal 9), so the read is per mode; `<label for="round-up">` points at the checkbox's wrapper, so clicking the label text does nothing; on a slow server Explore puts a copy of the pattern older than the last save back on screen with nothing typed, and the next edit saves that copy over it (CI, 2026-12-28: p reset from 1 to 0, then q written; a Random generator overwritten by the Explicit one before it). Explore's bug: the spec waits for each save and a pause scaled to the save's latency before the next edit, which hides it | `imaging-offsets.spec.ts` | P1 |
| GMOS long slit | `GmosSpectroscopyPanel.scala` via `GmosNorthLongSlitPanel`/`GmosSouthLongSlitPanel`: the View/Customize/Advanced edit states, grating, filter, FPU, central wavelength (nm and µm), λ dithers, binning, read mode and gain, ROI, the exposure time mode, spatial offset presets, the acquisition panel, nod & shuffle (presets, positions, electronic offsetting, shuffle offset, time per position and cycles linked to the exposure), both reverts, copying an existing mode, the materialized-sequence confirmation, staff-only filters and FPUs, the read-only CoI, an executed observation for PI and staff | covered (every path of `.scratch/explore-e2e-gmos-long-slit/paths.md` but the excluded ones, each read back from the ODB, the dithers also against its science sequence). Not covered: ODB-created calibrations, help pages, GMOS South beyond its wiring (same form), what the ITC does with each setting. Found: Explore offers staff the pinhole, then lucuma-core's AGS throws on it while rendering ("FPU must be a long-slit or N&S", `AgsParams.scala:368`) and the page goes blank, so staff cannot pick it (the ODB accepts it from staff; `test.fail`); Revert Customizations keeps the exposure time mode and a chosen offset or nod preset, except that in about 1 run in 5 it sends the whole mode from a stale copy and undoes the latest exposure time or preset edit the ODB already holds (those two checks live in a `test.fixme` test until Explore fixes it); copying an existing mode carries no binning, dithers, offsets or acquisition; neither Explore nor the ODB checks the central wavelength against the grating; the ODB uses one dither per exposure, so 2 exposures never reach the third dither; picking a field's default stores no explicit value; switching the exposure mode back to time and count sends the old time and count at once; the dithers mask turns "5,," into [5]; the ODB accepts nod & shuffle on a regular long slit FPU; on an ongoing observation Explore let staff edit the offsets and nod & shuffle, which the ODB refuses (`GmosLongSlitInput.scala:337-340`), and silently put the old value back; fixed in lucuma-apps #2285, which locks them like the ODB does. The executed-observation test (I2/I3) needs `ODB_SERVICE_JWT` from a shell that sourced the current generated env | `gmos-long-slit.spec.ts` | P0 |
| Calculated results (ITC/obscalc) | Exposure time / S2N appears for a valid config | covered (appearance asserted) for GMOS North long slit, and a time estimate + sequence for every mode | `journey.spec.ts` scenario 3, `observing-modes.spec.ts` | P0 |
| Constraint sets | IQ, cloud extinction, sky background, water vapor, elevation | covered (each condition changed, air mass limits, the switch to hour angle and its limits, all read back from the ODB) | `constraints.spec.ts` | P1 |
| Scheduling tile | Timing windows (editor, delete), scheduling mode and the ToO lock, import (text, CSV, file, Add/Replace, errors), export (files, clipboard), read-only executed observations, the Scheduling tab's group edit | covered (every path of `SchedulingWindowsTile.scala` but the ones excluded in the inventory, each read back from the ODB; drag and paste into a scheduling group belong to Observation groups; the elevation plot's shading is not asserted). Found: the ODB refuses staff edits to an executed observation's windows that Explore offers, and the tile's completed-observation message is unreachable | `scheduling-windows.spec.ts` | P1 |
| Observation groups | Scheduling groups, AND/OR groups, drag into groups | none | — | P1 |
| Attachments | Finder charts, proposal attachments upload/list | partial (the proposal's Science and Team uploads and their read-back, at both layers; finder charts and MOS masks not yet) | `proposals.spec.ts` scenario 4; k6 `proposal-attachments` | P0 — the stack has an object store since ticket 028 (versitygw locally and in CI, the real bucket on AWS); uploads go through the ODB's REST route, built once in `lib/attachments.js` |
| Program users & invitations | Invite, roles, revoke | partial (a PI's partner link is set and read back) | `proposals.spec.ts` scenario 2 | P1 — the unblocker landed (fabricated standard users + session injection); invite/revoke is now ordinary work |
| Proposals | Create, partners/time split, submit | covered (create, splits, UI editor and its validation, the ODB's refusal without attachments, the two uploads, submit with a minted reference, retract — by API and through Explore's own buttons; the submission email is asserted at the stack's Mailgun stand-in; at the GraphQL layer the same lifecycle runs once in the k6 regression and at a rate in `k6/proposals.js`, ticket 017) | `proposals.spec.ts`; k6 `proposal-call`, `proposal-create`, `proposal-attachments`, `proposal-submit`, `proposal-retract` | P1 |
| User preferences persistence | Grid layouts, tile states, table states and global preferences surviving reload (Hasura path) | covered (a tile resize, a minimized tile, the Observations Summary's columns and sort, the Getting Started toggle and the wavelength units, each read back from Hasura and across a reload; Reset Tile Layouts deletes the rows). Until 2026-11-02 nothing had ever persisted in the stack, Hasura v2.44 rejecting every upsert Explore's v2.12 schema sends, so the shell-render proof was hollow | `layout-preferences.spec.ts`, `getting-started.spec.ts`, `keyboard-shortcuts.spec.ts`; `tests/support/prefs.ts` reads the rows | P1 |
| New-user signup | ORCID flow | none | — | P2 (mock-ORCID tier only; the real-ORCID leg stays a manual smoke test by decision — [decision note](../research/orcid-auth-testing-strategy.md)) |

## Proposals: what "covered" means here, and where it stops

`proposals.spec.ts` is the first spec to need two roles at once, and the first where the ODB's
rules and Explore's diverge — worth writing down, because the divergence is the finding:

- **Only staff may open a Call for Proposals**, and a proposal cannot be submitted without one.
  That is why the whole area waited on the fabricated standard users; the spec asserts the
  refusal for a PI as well as the success for staff.
- **The ODB requires** a matching call type, partner splits summing to 100, a Band 3 decision,
  a PI affiliated with a partner, and observations that are *defined* — an empty observation is
  refused with "contains undefined observations". Since 2026-09-10 also **an educational
  status and an affiliation on every investigator** (caught by the nightly as two extra
  errors on scenario 4). All of it is in the fixture, and the observation's workflow state is
  polled rather than assumed.
- **Explore requires more**: title, abstract, category, every investigator's partner, the PI's
  email, splits, defined observations — **and an uploaded Science and Team attachment**
  (`explore/model/Proposal.scala`). The fixture satisfies everything except the attachments,
  so Explore correctly leaves "Submit Proposal" disabled and names the two missing files.
  Scenario 3 asserts exactly that, which is real behaviour rather than a stand-in.
- **Since 2026-09-07 the ODB requires the two attachments as well.** The nightly caught it:
  scenario 4 used to submit and retract through the ODB (status, minted reference, retract)
  and went red with "Science attachment is required" / "Team attachment is required" the day
  the `-dev` ODB adopted Explore's rule. Scenario 4 still asserts that refusal first — exactly
  two errors, naming exactly those files — and then, since ticket 028 gave the stack an object
  store, uploads both through the ODB's REST route (`lib/attachments.js`, the fixture PDF
  under two names), reads them back, submits, checks the minted reference and retracts.
  Scenario 5 repeats the lifecycle through Explore's own Submit and Retract buttons.
- **The ODB emails on submission**, and the mutation fails if the send does (seen as
  `email_send_error` the first time the lifecycle ran again). The stack answers for
  `api.mailgun.net` itself (Caddy, `stack/caddy/Caddyfile`), records every message it is
  handed and delivers nothing; scenario 4 asserts the submission email arrived there, with
  recipients inside the stack's fake domains (`tests/support/mail.ts`). No email can leave.

## Ground rules for new specs

1. One file per area; every spec runs against a fresh guest and seeds its own state via
   `tests/support/odb.ts` — never depend on another spec's leftovers.
2. UI action → GraphQL read-back assertion, same as the journey (spec §5).
3. All selectors live in `tests/support/` — one module per area once an area has more
   than a handful.
4. P0 areas run daily; the full suite is meant to run weekly and via `workflow_dispatch` —
   today only the daily `regression.yml` exists (ticket 010 leftover).
5. An area is `covered` only when its row names the spec file and the spec asserts the
   area's core behavior, not merely renders it.
6. Every spec title needs an entry in [`lib/scenario-catalog.js`](../lib/scenario-catalog.js),
   the machine-checked ledger of e2e ↔ GraphQL scenario parity: point it at a k6 counterpart,
   or record why the scenario is one-sided. `npm run check` enforces both directions
   (`lib/scenario-catalog.test.js` for the k6 side, `npm run verify:parity` for this one), so
   a spec without an entry is a red check, not a review comment.
