---
name: explore-e2e
description: Write Playwright e2e specs that cover every path of one Explore feature, derived from Explore's source. Use when asked to test, cover, or write e2e scenarios for an Explore feature, tile, dialog or area.
---

# Explore e2e: every path of one feature

A **path** is one distinct route a user can take through the feature: a branch in Explore's
code that changes what the user sees or what reaches the ODB or Hasura. The job is a
**path inventory** that accounts for every branch, approved by the user, then one spec that
proves each approved path end to end.

The suite's ground rules live in `tests/COVERAGE.md` ("Ground rules for new specs"). Read them
first; this skill adds the method, not the rules.

## 1. Pin the feature

Find the feature's row in `tests/COVERAGE.md` and any spec that already touches it
(`rg -l` over `tests/e2e/`). Existing steps are paths already covered; extend that spec
rather than starting a second one for the same area.

Done when you can name the COVERAGE row, the target spec file, and the feature's entry
component in Explore (the tile, dialog or panel the user opens).

## 2. Bring source and stack up to date

The stack proxies Explore live from explore-dev, which builds lucuma-apps `main`. Read source
from the lucuma-apps clone at `../explore`, on `main`; Explore itself is under
`../explore/explore/`:

```sh
git -C ../explore status -sb
git -C ../explore pull --ff-only
```

If the tree is dirty or git refuses, stop and ask the user; never discard their work. A stale
source tree yields paths Explore no longer has, and misses its testids.

Run `npm run stack:refresh` so the running Explore, ODB and ITC match each other.

## 3. Map every path

Start at the entry component and follow every child component, callback and mutation it
reaches. Branches hide in:

- **Who is looking**: role checks (guest, PI, staff, the `TEST_DUAL` persona), program
  ownership, read-only vs editable views.
- **State of the data**: program type and proposal status, observation workflow state,
  whether a sequence is materialized or executed, empty vs populated lists.
- **Rendering conditions**: `.when`, `Option`/`Pot` matches, `disabled` props, tooltips that
  explain a disabled control.
- **Input**: validation (`InputValid*` and `ValidSplitEpi` validators, form errors), units, input masks, the boundary
  values each field accepts and refuses.
- **What gets sent**: each ODB mutation the feature issues (the `*Queries.scala` and
  `.graphql` files), each Hasura preference it writes, undo entries it records.
- **Failure**: refusals from the ODB, toasts, fallbacks, cancel buttons.
- **Other entrances**: keyboard shortcuts (`shortcuts.scala`), deep links, other tiles that
  edit the same data.

Settle a branch you cannot read conclusively by driving the running stack with a throwaway
probe spec, then move it out of `tests/e2e/` into the scratchpad (a hook blocks `rm`).

Record each path in `.scratch/explore-e2e-<feature>/paths.md`, one row per path:

| Path | Persona | Seed (via GraphQL) | UI action | Observable outcome | Read-back | Testid | Verdict |
|---|---|---|---|---|---|---|---|

**Verdict** is one of: `test`, `merged into <path>` (same code, same outcome), or
`excluded: <reason>` (blocked upstream, needs an upload the stack lacks, dead code). Cite the
Scala file and line for every row.

Done when every branch in every file you reached has a row. A file you opened and left without
rows is a file not yet mapped.

## 4. Checkpoint with the user

Show the inventory table and the excluded reasons, then wait. The user prunes, adds, and
reorders; record their decisions in `paths.md`. Write no spec code before approval.

## 5. Write the spec

- **Seed through GraphQL, act through the UI, assert through read-back.** Every path ends
  reading the ODB (`OdbClient.run`) or Hasura (`tests/support/prefs.ts`) and comparing to
  the value read before the action, polled with `eventually` from `tests/support/odb.ts`.
  The UI showing the change is not enough.
- New GraphQL documents go in `lib/odb-operations.js`, shared with k6.
- Selectors go in `tests/support/selectors.ts` and locate by `data-testid`.
- **Adding testability to Explore is encouraged.** When an element has no testid, or a path
  needs state the UI does not expose, propose the change in `../explore`: a
  `testId := "explore-<area>-<element>"` (`explore.utils.testId`), a stable element id, or a
  `data-*` attribute carrying state. Make it on a branch there and show the user the diff;
  the user opens the pull request. The stack serves Explore's `main`, so until the change is
  deployed, use the narrowest stable locator, mark it in the selector's comment, and list it
  in `paths.md` as an upstream ask (see wayfinder ticket 031). Prove the new ids against a
  local bundle before handing over: build it (`sbt explore_app/buildJsModule`, then
  `pnpm explore build`, inside `nix develop` in `../explore`), recreate only Caddy with
  `CADDYFILE=./caddy/Caddyfile.bundle EXPLORE_BUNDLE_DIR=<explore>/explore/heroku/static`
  (source `stack/.env.generated` first), run the spec with the fallbacks removed, then
  recreate Caddy without those variables.
- Fill a date picker's text field in one go (`fill`): typed key by key, it commits the date at
  midnight and re-renders over the time still being typed.
- One `test` per seed, one `test.step` per path, so a failure names the path.
- A spec that writes preferences logs in as its own persona
  (`stack/scripts/create-standard-users.sh`): two Explores on one user overwrite each other.
- Explore's dropdown labels change; pick "an option other than the one shown"
  (`pickAnotherOption` in `tests/support/inputs.ts`) unless the label is the behavior under test.
- Explore's numeric fields run an input mask that `fill` bypasses; type with real keystrokes
  (`typeInto` in `tests/support/inputs.ts`).
- Where Explore and the ODB disagree on a rule, assert what each actually does and record the
  divergence in COVERAGE.md. The divergence is the finding.

Then add every new test title to `lib/scenario-catalog.js` (a k6 counterpart, or the reason
it is one-sided) and update the COVERAGE row: status, spec file, and what "covered" stops
short of.

## 6. Prove it

```sh
npx playwright test tests/e2e/<area>.spec.ts --retries=0
npm run check
```

Done when every approved path passes with retries off, twice in a row, and `npm run check` is
green. A pass that needed a retry is a flaky path: fix the wait, not the timeout. If a
failure is Explore's bug rather than the test's, report it to the user with the path row and
the trace; do not weaken the assertion to pass.
