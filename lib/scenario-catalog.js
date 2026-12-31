// The scenario parity catalog: the single list of test scenarios, and which suite covers
// each — the Playwright e2e journey (`tests/e2e/`), the k6 GraphQL suites (`k6/`), or both.
//
// The invariant this file exists to hold: **every scenario runs on both sides unless its
// entry says why it cannot.** Payload parity is already by construction (both suites import
// every document from `lib/odb-operations.js`); this catalog closes the coverage layer, where
// the correspondence used to live only in matching names ("scenario 2: create a program" ↔
// "create-program") that nothing enforced.
//
// Enforcement is two-sided and runs in `npm run check` / CI:
//   - `lib/scenario-catalog.test.js` proves the k6 side: the scenario names used in `k6/`
//     equal the catalog's k6 set exactly. The names stay string literals in the k6 sources
//     on purpose — they are Grafana series labels, and dashboards and the threshold ledger
//     reference them greppably — so the test enforces the correspondence instead of an import.
//   - `tools/verify-parity.js` proves the e2e side against `playwright test --list`: every
//     spec title has an entry here, and every expected title has a spec.
//
// So adding a scenario to either suite without deciding about the other is a red check, and
// the fix is stated in the failure: add the counterpart, or record here why it is one-sided.

/**
 * @typedef {object} Scenario
 * @property {string} key Canonical name. For both-sided scenarios it is the k6 series name.
 * @property {string[] | null} e2e The Playwright spec titles this scenario appears as, with
 *   any identity suffix (` [pi]`, ` [staff]`) stripped — one scenario can run under several
 *   identities and several login mechanics. `null`: no e2e coverage.
 * @property {string | null} k6 The k6 scenario name (the `scenario` metric tag and Grafana
 *   series label). `null`: no GraphQL-level coverage.
 * @property {string} [reason] Required when either side is `null`: why the scenario is
 *   one-sided. This is where "the divergence is the finding" gets recorded.
 */

import { OBSERVING_MODES, modeTestTitle } from "./observing-modes.js";

/** @type {Scenario[]} */
export const SCENARIOS = [
  {
    key: "login",
    e2e: [
      "scenario 1: login as guest",
      "scenario 1: login by injected session",
    ],
    k6: "login",
  },
  {
    key: "create-program",
    e2e: ["scenario 2: create a program"],
    k6: "create-program",
  },
  {
    key: "create-observation",
    e2e: ["scenario 3: create an observation with a target and configuration"],
    k6: "create-observation",
  },
  {
    key: "edit-observation",
    e2e: ["scenario 4: edit the subtitle and read it back after a reload"],
    k6: "edit-observation",
  },
  {
    key: "read-mix",
    e2e: null,
    k6: "read-mix",
    reason:
      "The same reads happen in the e2e run implicitly — Explore itself issues them when a " +
      "program opens (spec §5). The named scenario exists so k6 can weight and measure them " +
      "as the dominant read in the load model (spec §6).",
  },
  {
    key: "calculated-results",
    e2e: null,
    k6: "calculated-results",
    reason:
      "The e2e counterpart is a step inside scenario 3 ('calculated results appear'), which " +
      "polls until obscalc reports READY. At the GraphQL layer only answerability is checked, " +
      "with sequence_unavailable tolerated — see the comment on calculatedResultsScenario in " +
      "k6/lib/scenarios.js.",
  },
  {
    // Staff open the call (ticket 017). In k6 it is the regression suite's one call and the
    // surge script's setup(); the e2e spec also asserts the PI is refused.
    key: "proposal-call",
    e2e: ["scenario 1: staff opens a call for proposals"],
    k6: "proposal-call",
  },
  {
    // Program, PI details, abstract, a defined observation, the proposal — everything the ODB
    // requires before a submission except the attachments (k6/lib/proposals.js).
    key: "proposal-create",
    e2e: ["scenario 2: the PI's proposal is written against that call"],
    k6: "proposal-create",
  },
  {
    key: "proposal-validation",
    e2e: [
      "scenario 3: Explore shows the proposal, and refuses to submit it incomplete",
    ],
    k6: null,
    reason:
      "Inherently one-sided: it asserts Explore's own validation exceeding the ODB's (the " +
      "disabled Submit button naming the missing attachments — tests/COVERAGE.md). There is " +
      "no API-level analogue by definition.",
  },
  {
    // The upload leg of a submission (ticket 028). On the browser side it happens inside
    // scenario 4 below, with the same two files from lib/attachments.js; a separate e2e
    // title would only upload the fixture a second time.
    key: "proposal-attachments",
    e2e: null,
    k6: "proposal-attachments",
    reason:
      "Covered in e2e as a step of proposal-submit (scenario 4 uploads both attachments " +
      "before submitting); the REST request is shared through lib/attachments.js.",
  },
  {
    // Submit and read back the minted reference. The e2e scenario also asserts the refusal
    // without attachments and the submission email; k6 asserts the submission took, which is
    // what the surge measures at a rate (k6/proposals.js).
    key: "proposal-submit",
    e2e: [
      "scenario 4: the ODB refuses to submit without attachments, then submits and retracts once both are uploaded",
    ],
    k6: "proposal-submit",
  },
  {
    // Retract and edit: the first half of the deadline churn (ticket 017).
    key: "proposal-retract",
    e2e: null,
    k6: "proposal-retract",
    reason:
      "Covered in e2e as the last step of proposal-submit (scenario 4 retracts by API) and " +
      "by proposal-submit-ui (Explore's Retract button); k6 names it so the churn half of " +
      "the proposal loop has its own series.",
  },
  {
    key: "proposal-submit-ui",
    e2e: ["scenario 5: Explore's own Submit and Retract buttons drive the same lifecycle"],
    k6: null,
    reason:
      "Inherently one-sided: it asserts that Explore's buttons (ProposalSubmissionBar.scala) " +
      "issue the mutation scenario 4 already proved by API, and swap places as the status " +
      "changes.",
  },
  {
    // One e2e test per mode against one k6 scenario whose per-mode checks carry the mode key
    // (ticket 030). The two layers deliberately build different observations — k6 from the
    // fixture table, the browser from Explore's defaults — see lib/observing-modes.js.
    key: "observing-modes",
    e2e: OBSERVING_MODES.map(modeTestTitle),
    k6: "observing-modes",
  },
  {
    // The ODB traffic one Observe server instance produces while executing a sequence, as the
    // service identity: the surge run's time-critical class (ticket 021).
    key: "execution",
    e2e: null,
    k6: "execution",
    reason:
      "Observation execution has no browser counterpart by design: driving the real Observe " +
      "application is out of scope (wayfinder/map-gpp-tests.md), and the execution VU " +
      "reproduces its ODB call order and transport split instead (k6/lib/execution.js).",
  },
  {
    // A PI's open Explore tab: eight live subscriptions on one program over graphql-transport-ws,
    // measured for round trip and socket responsiveness (ticket 022).
    key: "explore-tab",
    e2e: null,
    k6: "explore-tab",
    reason:
      "The browser suite holds these subscriptions implicitly whenever Explore is open; the " +
      "named k6 scenario exists to hold a population of them and measure the socket " +
      "(k6/lib/subscribers.js).",
  },
  {
    // A staff member's Observe browser with one observation loaded: three subscriptions.
    key: "observe-browser",
    e2e: null,
    k6: "observe-browser",
    reason:
      "Driving the real Observe application is out of scope (wayfinder/map-gpp-tests.md); the " +
      "subscriber VU holds the subscriptions its browser would (k6/lib/subscribers.js).",
  },
  {
    // A reference label in the URL opens the page it names (Routing.scala's resolver routes).
    // The browser spec covers program and observation references; the proposal reference,
    // which only a submission mints, is a step at the end of proposals.spec.ts scenario 5.
    // k6 runs the ODB half: staff mint the reference, both labels resolve to the ids.
    key: "resolve-reference",
    e2e: ["program and observation references in the URL open the page they name"],
    k6: "resolve-reference",
  },
  {
    // The top-bar role dropdown (RoleSwitch.scala) for a user holding two SSO roles. Both
    // layers assert the same visibility change: another PI's program is out of sight on the
    // pi role and reads back on the staff role, after SSO's set-role rotated the session.
    key: "role-switch",
    e2e: ["a user holding two roles switches from PI to staff in the top bar"],
    k6: "role-switch",
  },
  {
    key: "standard-user-smoke",
    e2e: ["a fabricated standard PI drives Explore via cookie injection"],
    k6: null,
    reason:
      "An auth-mechanics smoke for browser cookie injection " +
      "(research/orcid-auth-testing-strategy.md). The GraphQL layer's login is a token " +
      "fetch, already covered by the 'login' scenario.",
  },
  {
    key: "keyboard-shortcuts",
    e2e: ["keyboard shortcuts drive the tabs, the obs tree, copy and paste, the units and the help"],
    k6: null,
    reason:
      "Inherently one-sided: the bindings in Explore's shortcuts.scala over routes and " +
      "mutations other scenarios already cover by API (the paste is the ODB's " +
      "cloneObservation, the units a Hasura preference).",
  },
  {
    key: "getting-started-guide",
    e2e: [
      "the Getting Started guide opens from the top bar, and User Preferences hides and restores the button",
    ],
    k6: null,
    reason:
      "Inherently one-sided: a help page the browser fetches from GitHub and a Hasura " +
      "preference only Explore reads (TopBar.scala); nothing reaches the ODB.",
  },
  {
    key: "undo-redo",
    e2e: ["undo and redo move the ODB copy of a constraint and of a target name"],
    k6: null,
    reason:
      "Inherently one-sided: the undo stack lives in the browser (UndoContext.scala); what " +
      "it replays are updateObservations and updateTargets, which the k6 journey already sends.",
  },
  {
    key: "landing-branch",
    e2e: ["the landing without a program id creates one for a guest and offers the dialog to a PI"],
    k6: null,
    reason:
      "Inherently one-sided: the branch is Explore's routing on the programs query " +
      "(ExploreLayout.scala); the query and createProgram are covered by API elsewhere.",
  },
  {
    key: "layout-preferences",
    e2e: [
      "tile layouts, a minimized tile and the summary table's state persist through Hasura, and Reset Tile Layouts clears them",
    ],
    k6: null,
    reason:
      "Inherently one-sided: grid and table state written to Hasura by the browser and read " +
      "only by Explore; nothing reaches the ODB.",
  },
  {
    key: "daytime-calibration",
    e2e: ["staff add a daytime calibration from the obs tree and edit its instrument and sets"],
    k6: null,
    reason:
      "Inherently one-sided: a staff-only button and the Daytime Calibration tile; the " +
      "mutations they send are plain createObservation/updateObservations.",
  },
  {
    key: "sequence-copy",
    e2e: [
      "duplicating an executed observation asks which steps to copy, and each choice clones accordingly",
    ],
    k6: null,
    reason:
      "Inherently one-sided: the dialog is Explore's; the clone is cloneObservation with a " +
      "sequence mode, and the execution behind it is the k6 execution VU's own path.",
  },
  {
    key: "observation-lifecycle",
    e2e: [
      "an observation can be duplicated, deactivated, reactivated and deleted from its card",
    ],
    k6: null,
    reason:
      "Inherently one-sided: the card's buttons, the state dropdown and the delete " +
      "confirmation are Explore's; the mutations behind them (cloneObservation, " +
      "setObservationWorkflowState, a DELETED existence) carry no load question of their own.",
  },
  {
    key: "constraints",
    e2e: ["constraints edited in Explore reach the ODB"],
    k6: null,
    reason:
      "Inherently one-sided: the tile is Explore's; underneath is plain updateObservations " +
      "with a constraint set, which the regular k6 mix already edits.",
  },
  {
    key: "scheduling-windows",
    e2e: [
      "the window editor sends every field of a timing window to the ODB",
      "deleting a row removes the window shown in that row",
      "the scheduling mode reaches the ODB, and a rapid ToO locks it",
      "imported timing windows are previewed, then added to or replace the existing ones",
      "timing windows import from a CSV file, and a file over 1 MB is refused",
      "timing windows export to a file and the clipboard, and import back unchanged",
      "an executed observation's timing windows are read-only for its PI, and the ODB refuses staff edits",
      "the Scheduling tab edits every uncompleted observation of a group",
    ],
    k6: null,
    reason:
      "Inherently one-sided: the editor, import parsing, export and the read-only rules are " +
      "Explore's; every path ends in one updateObservations with scheduling constraints, which " +
      "the regular k6 mix already edits.",
  },
  {
    key: "time-accounting",
    e2e: [
      "the Program tab's time tables show the award, the prepared estimate and the used time the ODB holds",
    ],
    k6: null,
    reason:
      "Inherently one-sided: two read-only tables over program fields; the award, the " +
      "estimate and the charge are seeded through the API and are the reference.",
  },
  {
    key: "multi-tab",
    e2e: ["an edit in one Explore shows up in another on the same program without a reload"],
    k6: null,
    reason:
      "Inherently one-sided: two browser contexts over the ODB subscriptions the k6 " +
      "subscription VU already holds open.",
  },  {
    // The browser edits SCORPIO long slit through Explore's panel; k6 asserts the ODB rules
    // that panel relies on (paired channels, time and count only, offsets times repeats).
    key: "scorpio-long-slit",
    e2e: [
      "SCORPIO long slit: signal-to-noise requirements keep Accept disabled",
      "SCORPIO long slit: slit, repeats and exposures reach the ODB",
      "SCORPIO long slit: spatial offsets reach the ODB",
      "SCORPIO long slit: copying and reverting the mode",
      "SCORPIO long slit: a read-only CoI cannot edit",
    ],
    k6: "scorpio-long-slit",
  },
  {
    key: "imaging-offsets",
    e2e: [
      "imaging offsets: the default pattern, round-up and exposures per offset",
      "imaging offsets: round-up on an interleaved variant",
      "imaging offsets: each generator type of a segment",
      "imaging offsets: an API random count survives an edit",
      "imaging offsets: adding, locking, counting and removing segments",
      "imaging offsets: moving and duplicating segments",
      "imaging offsets: rows write the generator of the all segment first",
      "imaging offsets: a pattern whose segments share a generator is summarized",
      "imaging offsets: the summary of an explicit shared generator",
      "imaging offsets: an API sky bracket edits as rows",
      "imaging offsets: the positions plot agrees with the ODB's sequence",
      "imaging offsets: too many positions disable the plot",
      "imaging offsets: switching variant and reverting keep the pattern",
      "imaging offsets: leaving MOS pre-imaging starts from the default pattern",
      "imaging offsets: Flamingos 2 imaging uses the same editor",
      "imaging offsets: GNIRS imaging uses the same editor",
      "imaging offsets: SCORPIO imaging uses the same editor",
      "imaging offsets: a read-only CoI cannot edit the pattern",
    ],
    k6: null,
    reason:
      "One-sided for now: what is under test is Explore's segment editor (SegmentRows.scala: " +
      "row locks, seeding, generator order, the summary, the plot). The ODB rules it relies on " +
      "(one all segment, an object segment, the 10000-position cap) would make a k6 " +
      "`imaging-pattern` scenario; the e2e already reads the cap back from the ODB.",
  },
  {
    key: "gmos-long-slit",
    e2e: [
      "GMOS long slit: edit states and instrument fields",
      "GMOS long slit: detector, acquisition and Revert Customizations",
      "GMOS long slit: Revert Customizations keeps the exposure time and a preset",
      "GMOS long slit: exposure time",
      "GMOS long slit: spatial offsets",
      "GMOS long slit: copying and reverting the mode",
      "GMOS long slit: reverting a materialized sequence asks first",
      "GMOS long slit: staff see engineering filters and N&S slits",
      "GMOS long slit: staff can pick the pinhole",
      "GMOS long slit: the central wavelength in micrometres",
      "GMOS long slit: nod & shuffle positions and settings",
      "GMOS long slit: nod & shuffle times follow the exposure",
      "GMOS long slit: copying a mode sets or clears nod & shuffle",
      "GMOS long slit: a read-only CoI cannot edit",
      "GMOS long slit: an executed observation",
      "GMOS long slit: GMOS South",
    ],
    k6: null,
    reason:
      "One-sided for now: what is under test is Explore's GMOS form (edit states, field " +
      "locks, what each control sends, the nod & shuffle links). The ODB rules it meets (one " +
      "dither per exposure, the pinhole for staff only, N&S defaults) would make a k6 " +
      "`gmos-long-slit` scenario; the GMOS pick itself is already in `observing-modes`.",
  },
];

/**
 * Strips the identity suffix `defineJourney` appends to scenario titles (` [pi]`,
 * ` [staff]`), so titles compare against the catalog's canonical form.
 *
 * @param {string} title
 * @returns {string}
 */
export function stripIdentitySuffix(title) {
  return title.replace(/\s\[[^\]]+\]$/, "");
}

/** Every e2e title the catalog expects a spec for. */
export function expectedE2eTitles() {
  return SCENARIOS.flatMap((s) => s.e2e ?? []);
}

/** Every k6 scenario name the catalog expects the k6 sources to use. */
export function expectedK6Names() {
  return SCENARIOS.flatMap((s) => (s.k6 ? [s.k6] : []));
}

/**
 * Internal-consistency problems with the catalog itself. Empty means valid; the unit test
 * and `tools/verify-parity.js` both refuse a catalog with problems.
 *
 * @returns {string[]}
 */
export function catalogProblems() {
  const problems = [];
  const seen = { key: new Set(), e2e: new Set(), k6: new Set() };

  for (const s of SCENARIOS) {
    if (seen.key.has(s.key)) problems.push(`duplicate key: ${s.key}`);
    seen.key.add(s.key);

    if (s.e2e === null && s.k6 === null) {
      problems.push(`${s.key}: covered by neither suite — delete it or cover it`);
    }
    if (s.e2e !== null && s.e2e.length === 0) {
      problems.push(`${s.key}: e2e must be null or a non-empty list of titles`);
    }
    if ((s.e2e === null || s.k6 === null) && !s.reason) {
      problems.push(`${s.key}: one-sided but carries no reason`);
    }

    for (const title of s.e2e ?? []) {
      if (seen.e2e.has(title)) problems.push(`duplicate e2e title: ${title}`);
      seen.e2e.add(title);
      if (title !== stripIdentitySuffix(title)) {
        problems.push(`${s.key}: e2e title carries an identity suffix: ${title}`);
      }
    }
    if (s.k6) {
      if (seen.k6.has(s.k6)) problems.push(`duplicate k6 name: ${s.k6}`);
      seen.k6.add(s.k6);
    }
  }

  return problems;
}
