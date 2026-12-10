import { type Browser, type Page, expect, test } from "@playwright/test";
import {
  addProgramUser,
  createObservation,
  createProgram,
  createTarget,
  linkUser,
  observationScorpio,
  scorpioScience,
  setScorpioLongSlit,
} from "../../lib/odb-operations.js";
import { MODE_TARGETS, SCORPIO_EXPOSURE } from "../../lib/observing-modes.js";
import { pickAnotherOption, typeInto } from "../support/inputs.js";
import { type OdbClient, eventually } from "../support/odb.js";
import * as ui from "../support/selectors.js";
import { StandardSession, type StandardUser, loadStandardUser } from "../support/standard-users.js";

/**
 * SCORPIO long slit in Explore's Configuration tile (`ScorpioLongSlitConfigPanel.scala`), as a
 * PI. Every path of the inventory in `.scratch/explore-e2e-scorpio/paths.md` that is not
 * excluded there; picking the mode from the modes table is `observing-modes.spec.ts`.
 *
 * Seeded through GraphQL, edited through the panel, read back from the ODB. SCORPIO has no
 * ITC: the ODB copies the requirements' exposure into the four channels and refuses
 * signal-to-noise, and g/r and i/z share a detector controller, so each pair holds one value.
 */

const pi = loadStandardUser("TEST_PI");
const coi = loadStandardUser("TEST_COI");
const polling = { timeoutMs: 60_000, intervalMs: 1_000 };
/** How long to wait before concluding that Explore sent nothing. */
const QUIET_MS = 3_000;

interface Etm {
  timeAndCount: { time: { seconds: number }; count: number; at: { nanometers: number } } | null;
}
interface AlongSlit {
  q: { arcseconds: number };
  guiding: "ENABLED" | "DISABLED";
}
interface SlitConfigs {
  offsetMode: string;
  alongSlit: AlongSlit[] | null;
}
interface Scorpio {
  fpu: string;
  repeats: number;
  g: Etm;
  r: Etm;
  i: Etm;
  z: Etm;
  defaultTelescopeConfigs: SlitConfigs;
  explicitTelescopeConfigs: SlitConfigs | null;
}
interface ModeRead {
  observation: { observingMode: { mode: string; scorpioLongSlit: Scorpio | null } | null };
}

const requirements = (exposureTimeMode: unknown) => ({
  exposureTimeMode,
  spectroscopy: { wavelength: { nanometers: 700 }, resolution: 1000, focalPlane: "SINGLE_SLIT" },
});

const tc = (etm: Etm) => [Number(etm.timeAndCount?.time.seconds), etm.timeAndCount?.count];
const qs = (configs: SlitConfigs | null) => configs?.alongSlit?.map((c) => Number(c.q.arcseconds));

/** `0.36"` in Explore is `LONG_SLIT_0_36` in the ODB. */
const fpuOf = (label: string) => `LONG_SLIT_${label.replace(/"/g, "").replace(".", "_")}`;

async function seedProgram(odb: OdbClient, label: string) {
  const program = await odb.run<{ createProgram: { program: { id: string } } }>(
    createProgram({ name: `gpp-tests scorpio ${label} ${Date.now()}` }),
  );
  const programId = program.createProgram.program.id;
  const target = await odb.run<{ createTarget: { target: { id: string } } }>(
    createTarget({ programId, target: MODE_TARGETS.optical }),
  );
  return { programId, targetId: target.createTarget.target.id };
}

async function seedObservation(
  odb: OdbClient,
  programId: string,
  targetId: string,
  opts: { observingMode?: Record<string, unknown> | null; scienceRequirements?: Record<string, unknown> } = {},
): Promise<string> {
  const created = await odb.run<{ createObservation: { observation: { id: string } } }>(
    createObservation({
      programId,
      targetIds: [targetId],
      subtitle: "scorpio",
      observingMode:
        opts.observingMode === undefined
          ? { scorpioLongSlit: { fpu: "LONG_SLIT_1_08" } }
          : (opts.observingMode ?? undefined),
      scienceRequirements: opts.scienceRequirements ?? requirements(SCORPIO_EXPOSURE),
    }),
  );
  return created.createObservation.observation.id;
}

function reader(odb: OdbClient, observationId: string) {
  const read = async () => (await odb.run<ModeRead>(observationScorpio({ observationId }))).observation;
  const holds = async <T>(description: string, check: (s: Scorpio) => T | undefined | false) => {
    let last: unknown;
    try {
      return await eventually(
        `the ODB to hold ${description}`,
        async () => {
          const mode = (last = (await read()).observingMode)?.scorpioLongSlit;
          return mode ? check(mode) || undefined : undefined;
        },
        polling,
      );
    } catch (error) {
      throw new Error(`${(error as Error).message}; last read: ${JSON.stringify(last)}`);
    }
  };
  const mode = async () => {
    const m = (await read()).observingMode?.scorpioLongSlit;
    expect(m, "a SCORPIO long slit mode").toBeTruthy();
    return m!;
  };
  return { read, holds, mode };
}

async function openObservation(browser: Browser, user: StandardUser, programId: string, observationId: string) {
  const context = await browser.newContext();
  await new StandardSession(user).inject(context);
  const page = await context.newPage();
  await page.goto(`/${programId}/observation/${observationId}`);
  // Two Explores booting at once can trip Explore's 4 s limit on its static data files
  // ("There was an error initializing Explore"); its own advice is to reload.
  const bootError = page.getByText("There was an error initializing Explore");
  const tile = page.locator(".explore-configuration-tile-body");
  await expect(bootError.or(tile).first()).toBeVisible({ timeout: 120_000 });
  if (await bootError.isVisible()) {
    console.warn(`Explore failed to boot (${await page.locator("body").innerText()}); reloading once`);
    await page.reload();
  }
  return { context, page };
}

async function waitForPanel(page: Page) {
  await expect(ui.scorpioRepeats(page)).toBeVisible({ timeout: 120_000 });
}

test.describe.configure({ mode: "parallel" });

test("SCORPIO long slit: signal-to-noise requirements keep Accept disabled", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: signal-to-noise requirements, no mode", async () => {
    const { programId, targetId } = await seedProgram(odb, "s/n");
    const observationId = await seedObservation(odb, programId, targetId, {
      observingMode: null,
      scienceRequirements: requirements({ signalToNoise: { value: 100, at: { nanometers: 700 } } }),
    });
    return { programId, observationId };
  });
  const { read } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  try {
    await test.step("A2: a SCORPIO row cannot be accepted with signal-to-noise", async () => {
      await expect(ui.configModeDropdown(page)).toBeVisible({ timeout: 120_000 });
      await ui.configInstrumentDropdown(page).click();
      await ui.dropdownOption(page, "SCORPIO").click();
      await ui.configModeRows(page, "Scorpio", "single_slit").first().click();
      // The blocker is the visitor instruments' one: ConfigSelection.isVisitor means "no ITC".
      await expect(page.getByText("Use Time and Count mode for Visitor instruments.")).toBeVisible();
      await expect(ui.configAcceptButton(page)).toBeDisabled();
      expect((await read()).observingMode, "nothing reached the ODB").toBeNull();
    });
  } finally {
    await context.close();
  }
});

test("SCORPIO long slit: slit, repeats and exposures reach the ODB", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: one SCORPIO long slit observation", async () => {
    const { programId, targetId } = await seedProgram(odb, "fields");
    return { programId, observationId: await seedObservation(odb, programId, targetId) };
  });
  const { holds, mode } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  try {
    await waitForPanel(page);

    await test.step("B1: the FPU dropdown", async () => {
      const picked = await pickAnotherOption(page, ui.scorpioFpu(page));
      await holds(`fpu ${fpuOf(picked)}`, (m) => m.fpu === fpuOf(picked));
      await expect(page.getByText(`SCORPIO Longslit ${picked}`).first()).toBeVisible();
    });

    await test.step("C1: g's exposure time sets g and r, nothing else", async () => {
      await expect(ui.scorpioExposureModeDropdowns(page), "time and count is forced").toHaveCount(0);
      await typeInto(ui.scorpioExposureTime(page, "g"), "45");
      const m = await holds("g and r at 45 s", (m) => tc(m.r)[0] === 45 && m);
      expect([tc(m.g), tc(m.r), tc(m.i), tc(m.z)]).toEqual([[45, 2], [45, 2], [30, 2], [30, 2]]);
      expect(Number(m.g.timeAndCount!.at.nanometers), "λ from the requirements").toBe(700);
      await expect(ui.scorpioExposureTime(page, "r")).toHaveValue(/^45/);
    });

    await test.step("C2: r's count sets g and r", async () => {
      await typeInto(ui.scorpioExposureCount(page, "r"), "5");
      const m = await holds("g and r × 5", (m) => tc(m.g)[1] === 5 && m);
      expect([tc(m.g), tc(m.r), tc(m.i), tc(m.z)]).toEqual([[45, 5], [45, 5], [30, 2], [30, 2]]);
    });

    await test.step("C3: i's time and z's count set i and z, not g and r", async () => {
      await typeInto(ui.scorpioExposureTime(page, "i"), "60");
      await typeInto(ui.scorpioExposureCount(page, "z"), "3");
      const m = await holds("i and z at 60 s × 3", (m) => tc(m.i)[1] === 3 && tc(m.z)[0] === 60 && m);
      expect([tc(m.g), tc(m.r), tc(m.i), tc(m.z)]).toEqual([[45, 5], [45, 5], [60, 3], [60, 3]]);
    });

    await test.step("C4: a fractional exposure time", async () => {
      await typeInto(ui.scorpioExposureTime(page, "g"), "1.25");
      await holds("g and r at 1.25 s", (m) => tc(m.g)[0] === 1.25 && tc(m.r)[0] === 1.25);
    });

    await test.step("C5: clearing an exposure time sends nothing", async () => {
      const field = ui.scorpioExposureTime(page, "g");
      await ui.clearButtonOf(page, field).click();
      await expect(field).toHaveValue("");
      await page.waitForTimeout(QUIET_MS);
      expect(tc((await mode()).g), "g untouched").toEqual([1.25, 5]);
      await typeInto(field, "30");
      await holds("g and r back at 30 s", (m) => tc(m.g)[0] === 30 && tc(m.r)[0] === 30);
    });

    await test.step("B2: repeats, the timeline and the sequence follow", async () => {
      await typeInto(ui.scorpioRepeats(page), "3");
      await holds("3 repeats", (m) => m.repeats === 3);
      await expect(ui.scorpioTimelineCaption(page)).toContainText("3 repeats");
      // E1: four default offsets, three passes, science only and no ITC.
      const steps = await eventually(
        "12 science steps",
        async () => {
          const data = await odb.run(scorpioScience({ observationId }));
          const science = data.executionConfig?.scorpio?.science;
          if (!science) return undefined;
          const count =
            science.nextAtom.steps.length +
            science.possibleFuture.reduce((n: number, a: { steps: unknown[] }) => n + a.steps.length, 0);
          return count === 12 ? count : undefined;
        },
        polling,
      );
      await expect(ui.sequenceSteps(page)).toHaveCount(steps, { timeout: 60_000 });
    });

    await test.step("B3: zero repeats is refused before it reaches the ODB", async () => {
      await typeInto(ui.scorpioRepeats(page), "0");
      await page.waitForTimeout(QUIET_MS);
      expect((await mode()).repeats).toBe(3);
    });

    await test.step("E6: undo and redo the repeats", async () => {
      await page.reload();
      await waitForPanel(page);
      await typeInto(ui.scorpioRepeats(page), "4");
      await holds("4 repeats", (m) => m.repeats === 4);
      await ui.undoButton(page).click();
      await holds("3 repeats after undo", (m) => m.repeats === 3);
      await ui.redoButton(page).click();
      await holds("4 repeats after redo", (m) => m.repeats === 4);
    });
  } finally {
    await context.close();
  }
});

test("SCORPIO long slit: spatial offsets reach the ODB", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: one SCORPIO long slit observation", async () => {
    const { programId, targetId } = await seedProgram(odb, "offsets");
    return { programId, observationId: await seedObservation(odb, programId, targetId) };
  });
  const { holds, mode } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  try {
    await waitForPanel(page);
    const defaults = qs((await mode()).defaultTelescopeConfigs);
    expect(defaults, "the ODB's documented default").toEqual([0, -15, 15, 0]);

    await test.step("D2: editing an offset makes it custom", async () => {
      await expect(ui.offsetP(page, 1), "p is fixed along the slit").toBeDisabled();
      await typeInto(ui.offsetQ(page, 1), "5");
      await holds("q = 5 on row 2", (m) => qs(m.explicitTelescopeConfigs)?.[1] === 5);
      await expect(ui.dropdownLabel(ui.offsetPresetDropdown(page))).toHaveText("Custom");
      await expect(ui.revertCustomizationsButton(page)).toBeVisible();
      await expect(ui.revertConfigurationButton(page)).toHaveCount(0);
    });

    // SCORPIO has a single preset, "Nod along slit", which is also the ODB's default.
    await test.step("D1: picking the preset is not a customization", async () => {
      await ui.offsetPresetDropdown(page).click();
      await expect(ui.dropdownItems(page)).toHaveCount(1);
      await ui.dropdownItems(page).first().click();
      await holds("the preset's offsets", (m) => {
        const effective = qs(m.explicitTelescopeConfigs ?? m.defaultTelescopeConfigs);
        return JSON.stringify(effective) === JSON.stringify(defaults);
      });
      await expect(ui.revertConfigurationButton(page)).toBeVisible();
      await expect(ui.revertCustomizationsButton(page)).toHaveCount(0);
    });

    let count = 0;
    await test.step("D3: add an offset", async () => {
      count = qs((await mode()).explicitTelescopeConfigs)!.length;
      await ui.offsetAdd(page).click();
      await holds(`${count + 1} offsets`, (m) => qs(m.explicitTelescopeConfigs)?.length === count + 1);
      await expect(ui.scorpioTimelineCaption(page)).toContainText(`Block of ${count + 1} steps`);
    });

    await test.step("D4: remove an offset; the first cannot be removed", async () => {
      await expect(ui.offsetRemove(page, 0)).toBeDisabled();
      await ui.offsetRemove(page, 1).click();
      await holds(`${count} offsets`, (m) => qs(m.explicitTelescopeConfigs)?.length === count);
    });

    await test.step("D5: toggle guiding", async () => {
      await ui.offsetGuidingToggle(page, 1).click();
      await holds("row 2 unguided", (m) => m.explicitTelescopeConfigs?.alongSlit?.[1]?.guiding === "DISABLED");
    });

    await test.step("D6: the header's customized mark restores the defaults", async () => {
      await ui.offsetsCustomizedAddon(page).click();
      await holds("no explicit offsets", (m) => m.explicitTelescopeConfigs === null);
      await expect(ui.offsetQ(page, 1)).toHaveValue(/-15/);
    });

    await test.step("D7: Revert Customizations restores the defaults", async () => {
      await typeInto(ui.offsetQ(page, 1), "7");
      await holds("q = 7 on row 2", (m) => qs(m.explicitTelescopeConfigs)?.[1] === 7);
      await ui.revertCustomizationsButton(page).click();
      await holds("no explicit offsets", (m) => m.explicitTelescopeConfigs === null);
    });
  } finally {
    await context.close();
  }
});

test("SCORPIO long slit: copying and reverting the mode", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: a customized source and a default target", async () => {
    const { programId, targetId } = await seedProgram(odb, "copy");
    const source = await seedObservation(odb, programId, targetId);
    await odb.run(
      setScorpioLongSlit({
        observationId: source,
        scorpioLongSlit: {
          fpu: "LONG_SLIT_0_54",
          repeats: 3,
          g: { timeAndCount: { time: { seconds: 45 }, count: 5, at: { nanometers: 700 } } },
          r: { timeAndCount: { time: { seconds: 45 }, count: 5, at: { nanometers: 700 } } },
          explicitTelescopeConfigs: {
            alongSlit: [
              { q: { arcseconds: 0 }, guiding: "ENABLED" },
              { q: { arcseconds: 5 }, guiding: "ENABLED" },
            ],
          },
        },
      }),
    );
    return { programId, observationId: await seedObservation(odb, programId, targetId) };
  });
  const { read, holds } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  try {
    await waitForPanel(page);

    await test.step("A4: choose the source's mode in the title", async () => {
      await ui.configTitleModeSelector(page).click();
      await ui.configTitleModeOptions(page).filter({ hasText: "3 repeats" }).click();
      const m = await holds("the source's slit, repeats and exposures", (m) => m.repeats === 3 && m);
      expect(m.fpu).toBe("LONG_SLIT_0_54");
      expect([tc(m.g), tc(m.r), tc(m.i), tc(m.z)]).toEqual([[45, 5], [45, 5], [30, 2], [30, 2]]);
      // Finding: ObservingModeSummary.toInput carries no telescope configs, so the copy keeps
      // the target's (default) offsets rather than the source's custom ones.
      expect(m.explicitTelescopeConfigs, "custom offsets are not copied").toBeNull();
    });

    await test.step("A6: Revert Configuration drops the mode", async () => {
      await ui.revertConfigurationButton(page).click();
      await eventually("no observing mode", async () => ((await read()).observingMode === null) || undefined, polling);
      await expect(ui.configModeDropdown(page)).toBeVisible();
    });

    await test.step("A5: clearing the title's mode drops it too", async () => {
      await ui.configTitleModeSelector(page).click();
      await ui.configTitleModeOptions(page).filter({ hasText: "3 repeats" }).click();
      await holds("the copied mode", (m) => m.repeats === 3);
      await ui.configTitleModeSelector(page).locator(".p-dropdown-clear-icon").click();
      await eventually("no observing mode", async () => ((await read()).observingMode === null) || undefined, polling);
    });
  } finally {
    await context.close();
  }
});

test("SCORPIO long slit: a read-only CoI cannot edit", async ({ browser }) => {
  test.skip(!pi || !coi, "needs TEST_PI and TEST_COI — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const coiOdb = new StandardSession(coi!).client();
  const { programId, observationId } = await test.step("seed: TEST_COI as a read-only CoI", async () => {
    const { programId, targetId } = await seedProgram(odb, "read-only");
    const observationId = await seedObservation(odb, programId, targetId);
    // The ODB refuses to link a user it has never seen; any call by the user introduces it.
    await coiOdb.run(observationScorpio({ observationId }));
    const added = await odb.run<{ addProgramUser: { programUser: { id: string } } }>(
      addProgramUser({ programId, role: "COI_RO" }),
    );
    await odb.run(linkUser({ programUserId: added.addProgramUser.programUser.id, userId: coi!.userId }));
    return { programId, observationId };
  });
  const { mode } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, coi!, programId, observationId);
  try {
    await test.step("F1: every control is disabled, the buttons are gone", async () => {
      await waitForPanel(page);
      const inputs = [
        ui.scorpioRepeats(page),
        ...(["g", "r", "i", "z"] as const).flatMap((c) => [
          ui.scorpioExposureTime(page, c),
          ui.scorpioExposureCount(page, c),
        ]),
        ui.offsetQ(page, 1),
      ];
      for (const input of inputs) await expect(input).toBeDisabled();
      await expect(ui.scorpioFpu(page)).toHaveClass(/p-disabled/);
      await expect(ui.offsetPresetDropdown(page)).toHaveClass(/p-disabled/);
      await expect(ui.offsetAdd(page)).toBeDisabled();
      await expect(ui.revertConfigurationButton(page)).toHaveCount(0);
      await expect(ui.configTitleModeSelector(page)).toHaveCount(0);
    });

    await test.step("F1: the ODB ignores the CoI's edit", async () => {
      const data = await coiOdb.run<{ updateObservations: { observations: unknown[] } }>(
        setScorpioLongSlit({ observationId, scorpioLongSlit: { repeats: 3 } }),
      );
      // Divergence worth knowing: no error, just nothing updated.
      expect(data.updateObservations.observations).toEqual([]);
      expect((await mode()).repeats).toBe(1);
    });
  } finally {
    await context.close();
  }
});

test("SCORPIO imaging: shown as not editable", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: one SCORPIO imaging observation", async () => {
    const { programId, targetId } = await seedProgram(odb, "imaging");
    const observationId = await seedObservation(odb, programId, targetId, {
      observingMode: { scorpioImaging: {} },
      scienceRequirements: { exposureTimeMode: SCORPIO_EXPOSURE, imaging: { minimumFov: null } },
    });
    return { programId, observationId };
  });
  const { read } = reader(odb, observationId);
  expect((await read()).observingMode?.mode).toBe("SCORPIO_IMAGING");
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  try {
    await test.step("E5: the tile says it cannot edit SCORPIO imaging yet", async () => {
      await expect(page.getByText("SCORPIO Imaging configuration cannot be edited in Explore yet.")).toBeVisible({
        timeout: 120_000,
      });
    });
  } finally {
    await context.close();
  }
});
