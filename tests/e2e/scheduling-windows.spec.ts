import { readFile } from "node:fs/promises";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { MODE_TARGETS } from "../../lib/observing-modes.js";
import {
  TEST_CALL,
  createCallForProposals,
  createObservation,
  createProgram,
  createProposal,
  createTarget,
  gmosNorthLongSlit,
  observationScheduling as observationSchedulingQuery,
  setObservationWorkflowState,
  setSchedulingConstraints,
} from "../../lib/odb-operations.js";
import { executeFirstStep, serviceJwt } from "../support/execution.js";
import { typeInto } from "../support/inputs.js";
import { eventually, type OdbClient } from "../support/odb.js";
import * as ui from "../support/selectors.js";
import { StandardSession, loadStandardUser, type StandardUser } from "../support/standard-users.js";

/**
 * The Scheduling tile (`SchedulingWindowsTile.scala`): the timing window editor, the scheduling
 * mode, import and export, read-only observations, and the Scheduling tab that edits a group of
 * observations at once. Each path is a row of the inventory in
 * `.scratch/explore-e2e-timing-windows/paths.md`, and every UI action is read back from the ODB.
 */

const pi = loadStandardUser("TEST_PI");
const staff = loadStandardUser("TEST_STAFF");
const polling = { timeoutMs: 60_000, intervalMs: 1_000 };
const year = Number(TEST_CALL.semester.slice(0, 4));

interface Window {
  inclusion: "INCLUDE" | "EXCLUDE";
  startUtc: string;
  end:
    | { atUtc: string }
    | { after: { hours: number }; repeat: { period: { hours: number }; times: number | null } | null }
    | null;
}

interface SchedulingConstraints {
  tooActivation: string;
  schedulingMode: string;
  timingWindows: Window[];
}

type Id = { id: string };

const at = (w: Window | undefined) => (w?.end && "atUtc" in w.end ? w.end.atUtc : undefined);
const after = (w: Window | undefined) => (w?.end && "after" in w.end ? w.end : undefined);
const sameInstant = (a: string | undefined, b: string) => a !== undefined && Date.parse(a) === Date.parse(b);
const startsAt = (iso: string) => (w: Window) => sameInstant(w.startUtc, iso);

function reader(odb: OdbClient, observationId: string) {
  const read = async () =>
    (await odb.run<{ observation: { schedulingConstraints: SchedulingConstraints } }>(
      observationSchedulingQuery({ observationId }),
    )).observation.schedulingConstraints;
  const holds = async <T>(description: string, check: (s: SchedulingConstraints) => T | undefined | false) => {
    let last: SchedulingConstraints | undefined;
    try {
      return await eventually(
        `the ODB to hold ${description}`,
        async () => check((last = await read())) || undefined,
        polling,
      );
    } catch (error) {
      throw new Error(`${(error as Error).message}; last read: ${JSON.stringify(last)}`);
    }
  };
  return { read, holds };
}

async function seedObservation(
  odb: OdbClient,
  programId: string,
  subtitle: string,
  { executable = false } = {},
): Promise<string> {
  const target = await odb.run<{ createTarget: { target: Id } }>(
    executable ? createTarget({ programId, target: MODE_TARGETS.optical }) : createTarget({ programId, name: subtitle }),
  );
  const created = await odb.run<{ createObservation: { observation: Id } }>(
    createObservation({
      programId,
      targetIds: [target.createTarget.target.id],
      subtitle,
      ...(executable ? { observingMode: gmosNorthLongSlit() } : {}),
    }),
  );
  return created.createObservation.observation.id;
}

async function seedProgram(odb: OdbClient, name: string): Promise<string> {
  const program = await odb.run<{ createProgram: { program: Id } }>(
    createProgram({ name: `gpp-tests ${name} ${Date.now()}` }),
  );
  return program.createProgram.program.id;
}

async function setWindows(odb: OdbClient, observationIds: string[], schedulingConstraints: Record<string, unknown>): Promise<void> {
  await odb.run(setSchedulingConstraints({ observationIds, schedulingConstraints }));
}

async function openAs(browser: Browser, user: StandardUser, path: string): Promise<Page> {
  const context = await browser.newContext();
  await new StandardSession(user).inject(context);
  const page = await context.newPage();
  await page.goto(path);
  return page;
}

/** Waits for the Scheduling tile to render, whichever state it is in. */
async function tileReady(page: Page): Promise<void> {
  await expect(ui.timingWindowsHeading(page)).toBeVisible({ timeout: 120_000 });
}

/** Sets the hour and minute of an open date picker through its time field. */
async function setPickerTime(page: Page, pickerId: string, time: string): Promise<void> {
  await page.locator(`#${pickerId}`).click();
  const field = ui.pickerTimeInput(page);
  await field.click();
  await field.press("ControlOrMeta+a");
  await field.pressSequentially(time);
  await field.press("Enter");
  await page.keyboard.press("Escape");
}

/**
 * Fills a whole "yyyy-MM-dd HH:mm" value into a date picker's text field at once. Typed key by
 * key, the picker commits the date alone at midnight and re-renders over the time still coming.
 */
async function typeDate(page: Page, pickerId: string, value: string): Promise<void> {
  const field = page.locator(`#${pickerId}`);
  await field.click();
  await field.fill(value);
  await field.press("Enter");
  await page.keyboard.press("Escape");
}

test("the window editor sends every field of a timing window to the ODB", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();

  const { programId, observationId } = await test.step("seed: one observation, no windows", async () => {
    const programId = await seedProgram(odb, "timing window editor");
    return { programId, observationId: await seedObservation(odb, programId, "editor") };
  });
  const { holds } = reader(odb, observationId);
  const page = await openAs(browser, pi!, `/${programId}/observation/${observationId}`);
  const first = (s: SchedulingConstraints) => s.timingWindows[0];

  try {
    await tileReady(page);

    await test.step("A1: the empty state's button adds an open-ended include window starting now", async () => {
      const before = Date.now();
      await ui.addFirstTimingWindowButton(page).click();
      await expect(ui.timingWindowsHeading(page)).toContainText("Windows (1)");
      await holds("one include window starting now, with no end", (s) => {
        const w = first(s);
        return (
          s.timingWindows.length === 1 &&
          w?.inclusion === "INCLUDE" &&
          w.end === null &&
          Math.abs(Date.parse(w.startUtc) - before) < 5 * 60_000
        );
      });
    });

    await test.step("B1: Exclude and Include each reach the ODB", async () => {
      await ui.labelFor(page, "exclude-option").click();
      await holds("an exclude window", (s) => first(s)?.inclusion === "EXCLUDE");
      await ui.labelFor(page, "include-option").click();
      await holds("an include window again", (s) => first(s)?.inclusion === "INCLUDE");
    });

    await test.step("B2: a typed From date-time reaches the ODB", async () => {
      await typeDate(page, "from-time-picker", `${year}-03-10 10:00`);
      await holds("a start of 10:00 on March 10", (s) => sameInstant(first(s)?.startUtc, `${year}-03-10T10:00:00Z`));
    });

    await test.step("B3: Through ends the window one hour after its start", async () => {
      await ui.labelFor(page, "through-option").click();
      await holds("an end at 11:00", (s) => sameInstant(at(first(s)), `${year}-03-10T11:00:00Z`));
    });

    await test.step("B4: a new Through time reaches the ODB", async () => {
      await setPickerTime(page, "through-time-picker", "15:30");
      await holds("an end at 15:30", (s) => sameInstant(at(first(s)), `${year}-03-10T15:30:00Z`));
    });

    await test.step("B13: a start after the end is refused with a toast, and nothing is saved", async () => {
      await setPickerTime(page, "from-time-picker", "16:00");
      await expect(page.getByText("Invalid timing window(s), changes not saved")).toBeVisible();
      const s = await reader(odb, observationId).read();
      expect(sameInstant(first(s)?.startUtc, `${year}-03-10T10:00:00Z`), JSON.stringify(s)).toBe(true);
      await expect(page.locator("#from-time-picker"), "the refused start is put back").toHaveValue(`${year}-03-10 10:00`);

      await setPickerTime(page, "from-time-picker", "12:00");
      await holds("a start of 12:00", (s) => sameInstant(first(s)?.startUtc, `${year}-03-10T12:00:00Z`));
      await expect(page.getByText("Invalid timing window(s), changes not saved")).toBeHidden();
    });

    await test.step("B5: Forever removes the end", async () => {
      await ui.labelFor(page, "forever-option").click();
      await holds("no end", (s) => first(s)?.end === null);
    });

    await test.step("B6, B7: For lasts two days, then the typed duration", async () => {
      await ui.labelFor(page, "for").click();
      await holds("a 48 hour window", (s) => Number(after(first(s))?.after.hours) === 48 && after(first(s))?.repeat === null);
      await typeInto(ui.formInput(page, "for-duration"), "12:00");
      await holds("a 12 hour window", (s) => Number(after(first(s))?.after.hours) === 12);
    });

    await test.step("B8, B10: Repeat starts at the duration plus 12 hours, then takes a typed period", async () => {
      await ui.checkboxInput(page, "repeat-with-period").check({ force: true });
      await holds("a 24 hour period repeating forever", (s) => {
        const repeat = after(first(s))?.repeat;
        return Number(repeat?.period.hours) === 24 && repeat?.times === null;
      });
      await typeInto(ui.repeatPeriodInput(page), "36:00:00");
      await holds("a 36 hour period", (s) => Number(after(first(s))?.repeat?.period.hours) === 36);
    });

    await test.step("B11, B12: N times starts at 1, takes a count, and Forever clears it", async () => {
      await page.locator("#repeat-n-times").check({ force: true });
      await holds("one repetition", (s) => after(first(s))?.repeat?.times === 1);
      await typeInto(ui.formInput(page, "repeat-n-times-value"), "3");
      await holds("three repetitions", (s) => after(first(s))?.repeat?.times === 3);
      await ui.labelFor(page, "repeat-forever-option").click();
      await holds("repetitions without a count", (s) => {
        const repeat = after(first(s))?.repeat;
        return repeat !== undefined && repeat !== null && repeat.times === null;
      });
    });

    await test.step("B9: unchecking Repeat removes the repetition", async () => {
      await ui.checkboxInput(page, "repeat-with-period").uncheck({ force: true });
      await holds("no repetition", (s) => after(first(s))?.repeat === null);
    });

    const planned = startsAt(`${year}-03-10T12:00:00Z`);

    await test.step("A2, A4: the header button adds a second window, and the editor follows the selected row", async () => {
      await ui.addTimingWindowButton(page).click();
      await expect(ui.timingWindowsHeading(page)).toContainText("Windows (2)");
      await ui.labelFor(page, "exclude-option").click();
      await holds("the new window excluded, the first one untouched", (s) => {
        const added = s.timingWindows.find((w) => !planned(w));
        const kept = s.timingWindows.find(planned);
        return s.timingWindows.length === 2 && added?.inclusion === "EXCLUDE" && kept?.inclusion === "INCLUDE";
      });

      await ui.timingWindowRows(page).filter({ hasText: `${year}-Mar-10` }).click();
      await expect(ui.formInput(page, "for-duration")).toBeVisible();
    });

    await test.step("H1: undo and redo replay the last edit in the ODB", async () => {
      await ui.undoButton(page).click();
      await holds("the new window back to include", (s) => s.timingWindows.every((w) => w.inclusion === "INCLUDE"));
      await ui.redoButton(page).click();
      await holds("the new window excluded again", (s) => s.timingWindows.some((w) => w.inclusion === "EXCLUDE"));
    });

    await test.step("B14: deleting every window leaves the empty state", async () => {
      await ui.timingWindowDelete(ui.timingWindowRows(page).first()).click();
      await expect(ui.timingWindowRows(page)).toHaveCount(1);
      await ui.timingWindowDelete(ui.timingWindowRows(page).first()).click();
      await expect(ui.addFirstTimingWindowButton(page)).toBeVisible();
      await holds("no timing windows", (s) => s.timingWindows.length === 0);
    });
  } finally {
    await page.context().close();
  }
});

test("deleting a row removes the window shown in that row", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();

  const { programId, observationId } = await test.step("seed: three windows, stored out of start order", async () => {
    const programId = await seedProgram(odb, "timing window delete");
    const observationId = await seedObservation(odb, programId, "delete");
    const window = (month: string) => ({ inclusion: "INCLUDE", startUtc: `${year}-${month}-01 10:00:00`, end: null });
    await setWindows(odb, [observationId], { timingWindows: [window("05"), window("01"), window("03")] });
    return { programId, observationId };
  });
  const { holds } = reader(odb, observationId);
  const page = await openAs(browser, pi!, `/${programId}/observation/${observationId}`);

  try {
    await tileReady(page);
    await expect(ui.timingWindowRows(page)).toHaveCount(3);

    await test.step("B15: the middle row is the March window, and March is the one deleted", async () => {
      const middle = ui.timingWindowRows(page).nth(1);
      await expect(middle).toContainText(`${year}-Mar-01`);
      await ui.timingWindowDelete(middle).click();
      await holds("January and May left", (s) =>
        s.timingWindows.length === 2 &&
        s.timingWindows.some(startsAt(`${year}-01-01T10:00:00Z`)) &&
        s.timingWindows.some(startsAt(`${year}-05-01T10:00:00Z`)),
      );
    });
  } finally {
    await page.context().close();
  }
});

test("the scheduling mode reaches the ODB, and a rapid ToO locks it", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();

  const { programId, observationId, tooId } = await test.step("seed: a plain observation and a rapid ToO", async () => {
    const programId = await seedProgram(odb, "scheduling mode");
    const observationId = await seedObservation(odb, programId, "mode");
    const tooId = await seedObservation(odb, programId, "rapid too");
    await setWindows(odb, [tooId], { tooActivation: "RAPID" });
    return { programId, observationId, tooId };
  });
  const page = await openAs(browser, pi!, `/${programId}/observation/${observationId}`);
  const dropdown = ui.dropdownRoot(page, "observation-scheduling-mode");

  try {
    await tileReady(page);

    await test.step("C1: every mode in the dropdown reaches the ODB", async () => {
      const { read, holds } = reader(odb, observationId);
      const seen = new Set([(await read()).schedulingMode]);
      await dropdown.click();
      const labels = (await ui.dropdownItems(page).allInnerTexts()).map((l) => l.trim());
      await page.keyboard.press("Escape");
      expect(labels).toHaveLength(3);

      for (const label of labels) {
        const shown = (await ui.dropdownLabel(dropdown).innerText()).trim();
        if (label === shown) continue;
        const before = (await read()).schedulingMode;
        await dropdown.click();
        await ui.dropdownItems(page).filter({ hasText: label }).click();
        await expect(ui.dropdownLabel(dropdown)).toHaveText(label);
        seen.add(await holds(`a mode other than ${before}`, (s) => s.schedulingMode !== before && s.schedulingMode));
      }
      expect([...seen].sort()).toEqual(["NO_SPLITTING", "UNCONSTRAINED", "UNINTERRUPTIBLE"]);
    });

    await test.step("C2: a rapid ToO shows the mode fixed at Uninterruptible", async () => {
      await page.goto(`/${programId}/observation/${tooId}`);
      await tileReady(page);
      await expect(dropdown).toHaveClass(/p-disabled/);
      const s = await reader(odb, tooId).read();
      expect(s.schedulingMode).toBe("UNINTERRUPTIBLE");
    });
  } finally {
    await page.context().close();
  }
});

test("imported timing windows are previewed, then added to or replace the existing ones", async ({ browser }) => {
  test.skip(!pi || !staff, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();

  const { programId, observationId } = await test.step("seed: a proposal on a call, so the program has an active period", async () => {
    const call = await new StandardSession(staff!)
      .client()
      .run<{ createCallForProposals: { callForProposals: Id } }>(createCallForProposals());
    const programId = await seedProgram(odb, "timing window import");
    await odb.run(createProposal({ programId, callId: call.createCallForProposals.callForProposals.id }));
    return { programId, observationId: await seedObservation(odb, programId, "import") };
  });
  const { holds, read } = reader(odb, observationId);
  const page = await openAs(browser, pi!, `/${programId}/observation/${observationId}`);
  const dialog = ui.importDialog(page);

  const fixedEnd = `include ${year}-03-01 10:00:00 ${year}-03-01 12:00:00`;
  const open = async (text: string) => {
    await ui.importTimingWindowsButton(page).click();
    await expect(dialog).toBeVisible();
    await ui.importText(page).fill(text);
  };

  try {
    await tileReady(page);

    await test.step("D10: lines with errors are listed by line, and nothing can be imported", async () => {
      await open(
        [
          `include ${year}-01-01 10:00:00 1h 3`,
          `bogus ${year}-01-01 10:00:00 1h`,
          `include ${year}-13-01 10:00:00 1h`,
        ].join("\n"),
      );
      await expect(dialog).toContainText("3 errors found; nothing will be imported until they are fixed.");
      await expect(ui.importErrorItems(page)).toHaveText([/^Line 1: /, /^Line 2: Unknown Type 'bogus'/, /^Line 3: Invalid Start/]);
      await expect(ui.importConfirm(page)).toBeDisabled();
      await ui.importCancel(page).click();
    });

    await test.step("D9, D1: only exclude windows are warned about, and Cancel imports nothing", async () => {
      await open(`exclude ${year}-01-01 10:00:00 1h`);
      await expect(dialog).toContainText("These are all exclude windows, so no time will be available.");
      await ui.importCancel(page).click();
      await expect(dialog).toBeHidden();
      await ui.importTimingWindowsButton(page).click();
      await expect(ui.importText(page)).toHaveValue("");
      await ui.importCancel(page).click();
      expect((await read()).timingWindows).toEqual([]);
    });

    await test.step("D2, D8, D13: a fixed end, a repeat count, an Until date, a duplicate and an infinite repeat", async () => {
      await open(
        [
          fixedEnd,
          `include ${year}-03-02 10:00:00 2h 3 1d`,
          `include ${year}-03-03 10:00:00 2h ${year}-03-05 1d`,
          fixedEnd,
          `include ${year}-03-04 10:00:00 2h infinite 7d`,
        ].join("\n"),
      );
      await expect(ui.importPreviewRows(page)).toHaveCount(5);
      await expect(ui.importPreviewRows(page).nth(3)).toContainText("Same as line 1, imported once");
      await expect(ui.importPreviewRows(page).nth(4)).toContainText(/\d+ before \d{4}-\d{2}-\d{2}/);
      await ui.importConfirm(page).click();
      await expect(dialog).toBeHidden();

      await holds("the four distinct windows, Until converted to a count", (s) => {
        const on = (day: string) => s.timingWindows.find(startsAt(`${year}-03-${day}T10:00:00Z`));
        const repeat = (day: string) => after(on(day))?.repeat;
        return (
          s.timingWindows.length === 4 &&
          sameInstant(at(on("01")), `${year}-03-01T12:00:00Z`) &&
          Number(repeat("02")?.period.hours) === 24 && repeat("02")?.times === 3 &&
          Number(repeat("03")?.period.hours) === 24 && repeat("03")?.times === 2 &&
          Number(repeat("04")?.period.hours) === 168 && repeat("04")?.times === null
        );
      });
    });

    await test.step("D5: Add keeps the existing windows and skips the ones already defined", async () => {
      await open([fixedEnd, `include ${year}-04-01 10:00:00 1h`].join("\n"));
      await expect(ui.importPreviewRows(page).first()).toContainText("Already defined");
      await ui.importAdd(page).click();
      await holds("five windows, April added", (s) =>
        s.timingWindows.length === 5 && Number(after(s.timingWindows.find(startsAt(`${year}-04-01T10:00:00Z`)))?.after.hours) === 1,
      );
    });

    await test.step("D7: importing only windows already defined has nothing to add", async () => {
      await open(fixedEnd);
      await expect(dialog).toContainText("Every imported window is already defined: there is nothing to add.");
      await expect(ui.importAdd(page)).toBeDisabled();
      await ui.importCancel(page).click();
    });

    await test.step("D6: Replace leaves only the imported windows", async () => {
      await open([`exclude ${year}-05-01 10:00:00 1h`, `include ${year}-05-02 10:00:00 1h`].join("\n"));
      await ui.importReplace(page).click();
      await holds("exactly the two May windows", (s) =>
        s.timingWindows.length === 2 &&
        s.timingWindows.find(startsAt(`${year}-05-01T10:00:00Z`))?.inclusion === "EXCLUDE" &&
        s.timingWindows.find(startsAt(`${year}-05-02T10:00:00Z`))?.inclusion === "INCLUDE",
      );
    });
  } finally {
    await page.context().close();
  }
});

test("timing windows import from a CSV file, and a file over 1 MB is refused", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();

  const { programId, observationId } = await test.step("seed: one observation, no windows", async () => {
    const programId = await seedProgram(odb, "timing window file");
    return { programId, observationId: await seedObservation(odb, programId, "file") };
  });
  const { holds } = reader(odb, observationId);
  const page = await openAs(browser, pi!, `/${programId}/observation/${observationId}`);

  try {
    await tileReady(page);
    await ui.importTimingWindowsButton(page).click();

    await test.step("D11: a file over 1 MB is refused before it is read", async () => {
      await ui.importFileInput(page).setInputFiles({
        name: "huge.tw",
        mimeType: "text/plain",
        buffer: Buffer.alloc(1024 * 1024 + 1, "a"),
      });
      await expect(ui.importDialog(page)).toContainText("The input is larger than 1 MB");
      await expect(ui.importConfirm(page)).toBeDisabled();
    });

    await test.step("D3, D4: a CSV file with a header fills the text and imports", async () => {
      const csv = [
        "Type,Start,End/Duration,Repeat,Period",
        `include,${year}-06-01 10:00:00,1h,,`,
        `exclude,${year}-06-02 10:00:00,${year}-06-02 11:00:00,,`,
      ].join("\n");
      await ui.importFileInput(page).setInputFiles({ name: "windows.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
      await expect(ui.importText(page)).toHaveValue(csv);
      await expect(ui.importDialog(page)).not.toContainText("larger than 1 MB");
      await ui.importConfirm(page).click();
      await holds("the CSV's two windows", (s) => {
        const include = s.timingWindows.find(startsAt(`${year}-06-01T10:00:00Z`));
        const exclude = s.timingWindows.find(startsAt(`${year}-06-02T10:00:00Z`));
        return (
          s.timingWindows.length === 2 &&
          include?.inclusion === "INCLUDE" && Number(after(include)?.after.hours) === 1 &&
          exclude?.inclusion === "EXCLUDE" && sameInstant(at(exclude), `${year}-06-02T11:00:00Z`)
        );
      });
    });
  } finally {
    await page.context().close();
  }
});

test("timing windows export to a file and the clipboard, and import back unchanged", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();

  const { programId, sourceId, targetId } = await test.step("seed: two windows on one observation, none on another", async () => {
    const programId = await seedProgram(odb, "timing window export");
    const sourceId = await seedObservation(odb, programId, "export source");
    const targetId = await seedObservation(odb, programId, "export target");
    await setWindows(odb, [sourceId], {
      timingWindows: [
        { inclusion: "INCLUDE", startUtc: `${year}-03-01 10:00:00`, end: { atUtc: `${year}-03-02 10:00:00` } },
        {
          inclusion: "EXCLUDE",
          startUtc: `${year}-04-01 10:00:00`,
          end: { after: { hours: 2 }, repeat: { period: { hours: 24 }, times: 3 } },
        },
      ],
    });
    return { programId, sourceId, targetId };
  });
  const page = await openAs(browser, pi!, `/${programId}/observation/${targetId}`);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);

  const download = async (label: string) => {
    await ui.exportTimingWindowsButton(page).click();
    const [file] = await Promise.all([page.waitForEvent("download"), ui.exportMenuItem(page, label).click()]);
    return { name: file.suggestedFilename(), text: await readFile(await file.path(), "utf8") };
  };

  try {
    await tileReady(page);

    await test.step("E1: Export is disabled without windows", async () => {
      await expect(ui.exportTimingWindowsButton(page)).toBeDisabled();
    });

    await page.goto(`/${programId}/observation/${sourceId}`);
    await tileReady(page);
    await expect(ui.timingWindowRows(page)).toHaveCount(2);

    const text = await test.step("E2: Download as Text names the file after the observation", async () => {
      const file = await download("Download as Text (.tw)");
      expect(file.name).toBe(`${sourceId}.tw`);
      expect(file.text.trim().split("\n").filter((l) => !l.startsWith("#"))).not.toHaveLength(0);
      return file.text;
    });

    await test.step("E3: Download as CSV", async () => {
      const file = await download("Download as CSV (.csv)");
      expect(file.name).toBe(`${sourceId}.csv`);
      expect(file.text).toContain(",");
    });

    await test.step("E4: Copy as Text puts the same text on the clipboard", async () => {
      await ui.exportTimingWindowsButton(page).click();
      await ui.exportMenuItem(page, "Copy as Text").click();
      await expect(page.getByText("Timing windows copied to the clipboard as Text")).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
    });

    await test.step("E6: the exported text imports into the other observation unchanged", async () => {
      await page.goto(`/${programId}/observation/${targetId}`);
      await tileReady(page);
      await ui.importTimingWindowsButton(page).click();
      await ui.importText(page).fill(text);
      await ui.importConfirm(page).click();
      const source = (await reader(odb, sourceId).read()).timingWindows;
      await reader(odb, targetId).holds("the source's windows", (s) =>
        JSON.stringify(s.timingWindows) === JSON.stringify(source),
      );
    });
  } finally {
    await page.context().close();
  }
});

test("an executed observation's timing windows are read-only for its PI, and the ODB refuses staff edits", async ({ browser }) => {
  test.skip(!pi || !staff, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  test.skip(!serviceJwt, "ODB_SERVICE_JWT is not set — source stack/.env.generated");
  test.setTimeout(8 * 60 * 1000);
  const odb = new StandardSession(pi!).client();

  const { programId, observationId } = await test.step("seed: a PI's observation with one window and one executed step", async () => {
    const programId = await seedProgram(odb, "timing window read-only");
    const observationId = await seedObservation(odb, programId, "executed", { executable: true });
    await setWindows(odb, [observationId], {
      timingWindows: [{ inclusion: "INCLUDE", startUtc: `${year}-03-01 10:00:00`, end: null }],
    });
    await executeFirstStep(observationId);
    return { programId, observationId };
  });
  const path = `/${programId}/observation/${observationId}`;

  await test.step("F1: the PI sees the window, but no way to change it", async () => {
    const page = await openAs(browser, pi!, path);
    try {
      await tileReady(page);
      await expect(ui.timingWindowRows(page)).toHaveCount(1);
      await expect(ui.addTimingWindowButton(page)).toHaveCount(0);
      await expect(ui.importTimingWindowsButton(page)).toHaveCount(0);
      await expect(ui.timingWindowDelete(ui.timingWindowRows(page).first())).toHaveCount(0);
      await ui.timingWindowRows(page).first().click();
      await expect(ui.labelFor(page, "exclude-option")).toHaveCount(0);
      await expect(ui.exportTimingWindowsButton(page)).toBeEnabled();
    } finally {
      await page.context().close();
    }
  });

  // Explore leaves the tile editable for staff (`ObsTabTiles.scala`, executionIsReadonly), but
  // the ODB refuses the write while the observation is ONGOING. The divergence is the finding.
  await test.step("F2: staff get an editable tile, and the ODB refuses the edit", async () => {
    const page = await openAs(browser, staff!, path);
    try {
      await tileReady(page);
      await ui.addTimingWindowButton(page).click();
      await expect(page.getByText(/ineligible for this operation due to its workflow state/).first()).toBeVisible();
      const s = await reader(new StandardSession(staff!).client(), observationId).read();
      expect(s.timingWindows).toHaveLength(1);
    } finally {
      await page.context().close();
    }
  });
});

test("the Scheduling tab edits every uncompleted observation of a group", async ({ browser }) => {
  test.skip(!pi || !staff, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  test.skip(!serviceJwt, "ODB_SERVICE_JWT is not set — source stack/.env.generated");
  test.setTimeout(8 * 60 * 1000);
  const odb = new StandardSession(pi!).client();

  const seeded = await test.step("seed: two plain observations, a completed one, and one with a window", async () => {
    const programId = await seedProgram(odb, "scheduling tab");
    const plain = [await seedObservation(odb, programId, "plain 1"), await seedObservation(odb, programId, "plain 2")];
    const completed = await seedObservation(odb, programId, "completed", { executable: true });
    const windowed = await seedObservation(odb, programId, "windowed");
    await setWindows(odb, [windowed], {
      timingWindows: [{ inclusion: "INCLUDE", startUtc: `${year}-03-01 10:00:00`, end: null }],
    });
    await executeFirstStep(completed);
    await new StandardSession(staff!)
      .client()
      .run(setObservationWorkflowState({ observationId: completed, state: "COMPLETED" }));
    return { programId, plain, completed };
  });
  const page = await openAs(browser, pi!, `/${seeded.programId}/scheduling`);

  try {
    await test.step("G1: observations are grouped by identical scheduling constraints", async () => {
      await expect(ui.schedulingGroups(page)).toHaveCount(2, { timeout: 120_000 });
      await expect(ui.schedulingGroups(page).filter({ hasText: "3 Obs" })).toContainText("No scheduling windows");
      await expect(ui.schedulingGroups(page).filter({ hasText: "1 Obs" })).toContainText(`${year}-Mar-01`);
    });

    await test.step("G2, G3: a window added to the group reaches every uncompleted observation", async () => {
      await ui.schedulingGroups(page).filter({ hasText: "3 Obs" }).click();
      await expect(ui.sharedEditWarning(page)).toHaveText(
        "Some of the current observations are completed. Only uncompleted observations will be modified.",
      );
      await ui.addFirstTimingWindowButton(page).click();
      for (const id of seeded.plain) {
        await reader(odb, id).holds(`a window on ${id}`, (s) => s.timingWindows.length === 1);
      }
      expect((await reader(odb, seeded.completed).read()).timingWindows).toEqual([]);
    });
  } finally {
    await page.context().close();
  }
});
