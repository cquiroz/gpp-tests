import { type Browser, type Page, expect, test } from "@playwright/test";
import {
  addProgramUser,
  createObservation,
  createProgram,
  createTarget,
  gmosScienceWavelengths,
  linkUser,
  observationExecution,
  observationGmosLongSlit,
  replaceGmosNorthScience,
  setGmosLongSlit,
} from "../../lib/odb-operations.js";
import { MODE_TARGETS } from "../../lib/observing-modes.js";
import { executeFirstStep, serviceJwt } from "../support/execution.js";
import { pickAnotherOption, typeInto } from "../support/inputs.js";
import { type OdbClient, eventually } from "../support/odb.js";
import { globalPreferences } from "../support/prefs.js";
import * as ui from "../support/selectors.js";
import { StandardSession, type StandardUser, loadStandardUser } from "../support/standard-users.js";

/**
 * GMOS long slit in Explore's Configuration tile (`GmosSpectroscopyPanel.scala`, shared by
 * `GmosNorthLongSlitPanel` and `GmosSouthLongSlitPanel`). Every approved path of
 * `.scratch/explore-e2e-gmos-long-slit/paths.md`, step titles named by its ids; picking the
 * mode from the modes table is `observing-modes.spec.ts`.
 *
 * Seeded through GraphQL, edited through the panel, read back from the ODB. North and South
 * render one form, so every path runs on North and J1 proves the South wiring once.
 */

const pi = loadStandardUser("TEST_PI");
const staff = loadStandardUser("TEST_STAFF");
const coi = loadStandardUser("TEST_COI");
const unitsUser = loadStandardUser("TEST_GMOS");
const polling = { timeoutMs: 60_000, intervalMs: 1_000 };
/** How long to wait before concluding that Explore sent nothing. */
const QUIET_MS = 3_000;

type Site = "North" | "South";
interface Etm {
  signalToNoise: { value: number; at: { nanometers: number } } | null;
  timeAndCount: { time: { seconds: number }; count: number; at: { nanometers: number } } | null;
}
interface Spec {
  offset: { p: { arcseconds: number }; q: { arcseconds: number } };
  guiding: string;
}
interface SlitConfigs {
  offsetMode: string;
  alongSlit: { q: { arcseconds: number }; guiding: string }[] | null;
  toSky: Spec[] | null;
}
interface NodAndShuffle {
  explicitTelescopeConfigA: Spec | null;
  defaultTelescopeConfigA: Spec;
  explicitTelescopeConfigB: Spec | null;
  defaultTelescopeConfigB: Spec;
  explicitUseElectronicOffsetting: boolean | null;
  explicitShuffleOffset: number | null;
  defaultShuffleOffset: number;
  timePerPosition: { seconds: number };
  explicitTimePerPosition: { seconds: number } | null;
  shuffleCycles: number;
  explicitShuffleCycles: number | null;
}
interface Gmos {
  grating: string;
  initialGrating: string;
  filter: string | null;
  initialFilter: string | null;
  fpu: string;
  initialFpu: string;
  centralWavelength: { nanometers: number };
  initialCentralWavelength: { nanometers: number };
  exposureTimeMode: Etm;
  explicitXBin: string | null;
  defaultXBin: string;
  explicitYBin: string | null;
  defaultYBin: string;
  explicitAmpReadMode: string | null;
  defaultAmpReadMode: string;
  explicitAmpGain: string | null;
  defaultAmpGain: string;
  explicitRoi: string | null;
  defaultRoi: string;
  explicitWavelengthDithers: { nanometers: number }[] | null;
  defaultTelescopeConfigs: SlitConfigs;
  explicitTelescopeConfigs: SlitConfigs | null;
  acquisition: {
    explicitFilter: string | null;
    defaultFilter: string;
    explicitRoi: string | null;
    defaultRoi: string;
    exposureTimeMode: Etm;
  };
  nodAndShuffle: NodAndShuffle | null;
}
type ModeRead = { observingMode: Record<string, unknown> & { mode: string } } | null;

const BASE = { grating: "R831_G5302", fpu: "LONG_SLIT_0_50", centralWavelength: { nanometers: 700 } };
const NS_BASE = { ...BASE, fpu: "NS_LONG_SLIT_0_50", nodAndShuffle: {} };
const SOUTH_BASE = { grating: "R400_G5325", fpu: "LONG_SLIT_0_50", centralWavelength: { nanometers: 700 } };
const TIME_AND_COUNT = { timeAndCount: { time: { seconds: 60 }, count: 2, at: { nanometers: 700 } } };

const tc = (etm: Etm) => [Number(etm.timeAndCount?.time.seconds), etm.timeAndCount?.count];
const nm = (list: { nanometers: number }[] | null) => list?.map((d) => Number(d.nanometers)) ?? null;
const q = (spec: Spec | null) => (spec ? Number(spec.offset.q.arcseconds) : null);
const seconds = (t: { seconds: number } | null) => (t ? Number(t.seconds) : null);

async function seedProgram(odb: OdbClient, label: string) {
  const program = await odb.run<{ createProgram: { program: { id: string } } }>(
    createProgram({ name: `gpp-tests gmos ${label} ${Date.now()}` }),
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
  observingMode: Record<string, unknown> = { gmosNorthLongSlit: BASE },
): Promise<string> {
  const created = await odb.run<{ createObservation: { observation: { id: string } } }>(
    createObservation({
      programId,
      targetIds: [targetId],
      subtitle: "gmos long slit",
      observingMode,
      scienceRequirements: {
        exposureTimeMode: TIME_AND_COUNT,
        spectroscopy: { wavelength: { nanometers: 700 }, resolution: 1000, focalPlane: "SINGLE_SLIT" },
      },
    }),
  );
  return created.createObservation.observation.id;
}

function reader(odb: OdbClient, observationId: string, site: Site = "North") {
  const field = `gmos${site}LongSlit`;
  const read = async () =>
    (await odb.run<{ observation: ModeRead }>(observationGmosLongSlit({ observationId, site }))).observation!;
  const holds = async <T>(description: string, check: (g: Gmos) => T | undefined | false) => {
    let last: unknown;
    try {
      return await eventually(
        `the ODB to hold ${description}`,
        async () => {
          const mode = (last = (await read()).observingMode)?.[field] as Gmos | undefined;
          return mode ? check(mode) || undefined : undefined;
        },
        polling,
      );
    } catch (error) {
      throw new Error(`${(error as Error).message}; last read: ${JSON.stringify(last)}`);
    }
  };
  const mode = async () => {
    const m = (await read()).observingMode?.[field] as Gmos | undefined;
    expect(m, `a GMOS ${site} long slit mode`).toBeTruthy();
    return m!;
  };
  /** The mode after a pause, to prove that Explore sent nothing. */
  const quiet = async (page: Page) => {
    await page.waitForTimeout(QUIET_MS);
    return mode();
  };
  return { read, holds, mode, quiet };
}

async function openObservation(
  browser: Browser,
  user: StandardUser,
  programId: string,
  observationId: string,
  beforeGoto?: (page: Page) => void,
) {
  const context = await browser.newContext();
  await new StandardSession(user).inject(context);
  const page = await context.newPage();
  beforeGoto?.(page);
  await page.goto(`/${programId}/observation/${observationId}`);
  // Several Explores booting at once can trip Explore's 4 s limit on its static data files
  // ("There was an error initializing Explore"); its own advice is to reload.
  const bootError = page.getByText("There was an error initializing Explore");
  const tile = page.locator(".explore-configuration-tile-body");
  for (let attempt = 1; ; attempt++) {
    await expect(bootError.or(tile).first()).toBeVisible({ timeout: 120_000 });
    if (!(await bootError.isVisible())) break;
    if (attempt === 3) throw new Error(`Explore failed to boot 3 times: ${await page.locator("body").innerText()}`);
    console.warn(`Explore failed to boot (${await page.locator("body").innerText()}); reloading`);
    await page.reload();
  }
  await waitForPanel(page);
  return { context, page };
}

async function waitForPanel(page: Page) {
  await expect(ui.gmosInput(page, "grating")).toBeAttached({ timeout: 120_000 });
}

async function advancedEdit(page: Page) {
  await ui.customizeButton(page).click();
  await ui.advancedCustomizationButton(page).click();
  await expect(ui.gmosInput(page, "grating")).toBeEnabled();
}

async function expandPanel(page: Page, title: string) {
  const panel = ui.configPanel(page, title);
  if (await panel.locator(".p-panel-content").isHidden()) await ui.panelToggler(panel).click();
}

/** The labels of an open dropdown's options, then closes it. */
async function optionsOf(page: Page, id: ui.GmosDropdownId): Promise<string[]> {
  await ui.gmosDropdown(page, id).click();
  const items = ui.dropdownItems(page).filter({ visible: true });
  await expect(items.first()).toBeVisible();
  const labels = (await items.allInnerTexts()).map((s) => s.trim());
  await page.keyboard.press("Escape");
  await expect(items).toHaveCount(0);
  return labels;
}

async function pickOption(page: Page, id: ui.GmosDropdownId, label: string | RegExp) {
  await ui.gmosDropdown(page, id).click();
  const exact = typeof label === "string" ? new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) : label;
  await ui.dropdownItems(page).filter({ visible: true }).filter({ hasText: exact }).first().click();
}

const INSTRUMENT_FIELDS = [
  "grating",
  "filter",
  "fpu",
  "central-wavelength",
  "dithers",
  "explicitXBin",
  "explicitYBin",
  "explicitReadMode",
  "explicitRoi",
];

test.describe.configure({ mode: "parallel" });

test("GMOS long slit: edit states and instrument fields", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: one GMOS North long slit observation", async () => {
    const { programId, targetId } = await seedProgram(odb, "fields");
    return { programId, observationId: await seedObservation(odb, programId, targetId) };
  });
  const { holds, mode, quiet } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  try {
    await test.step("A1: View locks the instrument fields, not the exposure or the offsets", async () => {
      for (const id of INSTRUMENT_FIELDS) await expect(ui.gmosInput(page, id), id).toBeDisabled();
      await expect(ui.gmosInput(page, "gmosSpectroscopyExposureTime")).toBeEnabled();
      await expect(ui.offsetQ(page, 1)).toBeEnabled();
      await expect(ui.customizeButton(page)).toBeVisible();
      await expect(ui.advancedCustomizationButton(page)).toHaveCount(0);
    });

    await test.step("A2: Customize unlocks the wavelength and the dithers only", async () => {
      await ui.customizeButton(page).click();
      await expect(ui.gmosInput(page, "central-wavelength")).toBeEnabled();
      await expect(ui.gmosInput(page, "dithers")).toBeEnabled();
      for (const id of ["grating", "filter", "fpu", "explicitXBin", "explicitRoi"])
        await expect(ui.gmosInput(page, id), id).toBeDisabled();
      await expect(ui.advancedCustomizationButton(page)).toBeVisible();
    });

    await test.step("A3: Advanced Customization unlocks the rest", async () => {
      await ui.advancedCustomizationButton(page).click();
      for (const id of INSTRUMENT_FIELDS) await expect(ui.gmosInput(page, id), id).toBeEnabled();
    });

    await test.step("B1: the grating", async () => {
      await pickAnotherOption(page, ui.gmosDropdown(page, "grating"));
      const m = await holds("another grating", (m) => m.grating !== BASE.grating && m);
      expect(m.initialGrating, "the initial grating stays").toBe(BASE.grating);
      await expect(ui.customizedAddon(page, "grating")).toBeVisible();
    });

    await test.step("B4: no engineering filter for a PI", async () => {
      const labels = await optionsOf(page, "filter");
      expect(labels.length).toBeGreaterThan(0);
      expect(labels.filter((l) => /Hart/.test(l)), "Hartmann filters are engineering").toEqual([]);
    });

    await test.step("B2: pick a filter", async () => {
      await pickOption(page, "filter", "r");
      await holds("filter r'", (m) => m.filter === "R_PRIME");
    });

    await test.step("B3: clear the filter", async () => {
      await ui.gmosDropdown(page, "filter").locator(".p-dropdown-clear-icon").click();
      await holds("no filter", (m) => m.filter === null);
    });

    await test.step("B6: long slit widths only", async () => {
      const labels = await optionsOf(page, "fpu");
      expect(labels.length).toBeGreaterThan(1);
      expect(labels.filter((l) => /N&S|NS|IFU|Pinhole|MOS/i.test(l)), "no other FPU type").toEqual([]);
    });

    await test.step("B7: another slit width", async () => {
      await pickAnotherOption(page, ui.gmosDropdown(page, "fpu"));
      const m = await holds("another long slit", (m) => m.fpu !== BASE.fpu && m);
      expect(m.fpu).toMatch(/^LONG_SLIT_/);
      expect(m.initialFpu).toBe(BASE.fpu);
    });

    await test.step("B9: the central wavelength in nm", async () => {
      await typeInto(ui.gmosInput(page, "central-wavelength"), "750");
      const m = await holds("750 nm", (m) => Number(m.centralWavelength.nanometers) === 750 && m);
      expect(Number(m.initialCentralWavelength.nanometers)).toBe(700);
    });

    await test.step("B10: a wavelength outside the grating's range", async () => {
      // Neither Explore (format only) nor the ODB checks the grating's range: both accept it.
      await typeInto(ui.gmosInput(page, "central-wavelength"), "2000");
      await holds("2000 nm", (m) => Number(m.centralWavelength.nanometers) === 2000);
      await typeInto(ui.gmosInput(page, "central-wavelength"), "750");
      await holds("750 nm again", (m) => Number(m.centralWavelength.nanometers) === 750);
    });

    await test.step("B13: dithers reach the ODB and its science sequence", async () => {
      await typeInto(ui.gmosInput(page, "dithers"), "-5,0,5");
      await holds("dithers -5, 0, 5", (m) => JSON.stringify(nm(m.explicitWavelengthDithers)) === "[-5,0,5]");
      // The ODB takes one dither per exposure: 2 exposures use -5 and 0, never 5.
      const wavelengths = await eventually(
        "science steps at 745 and 750 nm",
        async () => {
          const data = await odb.run(gmosScienceWavelengths({ observationId }));
          const science = data.executionConfig?.gmosNorth?.science;
          if (!science) return undefined;
          const steps = [science.nextAtom, ...science.possibleFuture].flatMap(
            (a: { steps: { instrumentConfig: { gratingConfig: { wavelength: { nanometers: number } } } }[] }) =>
              a.steps.map((s) => Number(s.instrumentConfig.gratingConfig.wavelength.nanometers)),
          );
          const distinct = [...new Set(steps)].sort();
          return JSON.stringify(distinct) === "[745,750]" ? distinct : undefined;
        },
        polling,
      );
      expect(wavelengths).toEqual([745, 750]);
    });

    await test.step("B14: a dither outside the mode's range is refused", async () => {
      await typeInto(ui.gmosInput(page, "dithers"), "500");
      expect(nm((await quiet(page)).explicitWavelengthDithers)).toEqual([-5, 0, 5]);
    });

    await test.step("B15: the mask drops empty entries", async () => {
      await typeInto(ui.gmosInput(page, "dithers"), "5,,");
      await holds("dithers [5]", (m) => JSON.stringify(nm(m.explicitWavelengthDithers)) === "[5]");
      await expect(ui.gmosInput(page, "dithers")).toHaveValue("5.0");
    });

    await test.step("B16: clearing the dithers restores the default", async () => {
      await typeInto(ui.gmosInput(page, "dithers"), "-5,0,5");
      await ui.clearButtonOf(page, ui.gmosInput(page, "dithers")).click();
      await holds("no explicit dithers", (m) => m.explicitWavelengthDithers === null);
      expect((await mode()).centralWavelength.nanometers).toBeDefined();
    });
  } finally {
    await context.close();
  }
});

test("GMOS long slit: detector, acquisition and Revert Customizations", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: one GMOS North long slit observation", async () => {
    const { programId, targetId } = await seedProgram(odb, "detector");
    return { programId, observationId: await seedObservation(odb, programId, targetId) };
  });
  const { holds, mode } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  try {
    await test.step("F1: the acquisition ROI and filter are locked outside Advanced", async () => {
      await expandPanel(page, "Acquisition");
      await expect(ui.gmosInput(page, "acq-explicit-roi")).toBeDisabled();
      await expect(ui.gmosInput(page, "acq-explicit-filter")).toBeDisabled();
      // The acquisition exposure follows only the permissions (GmosLongSlitPanel.scala:76).
      await expect(ui.gmosInput(page, "gmosAcqSignalToNoise")).toBeEnabled();
    });

    await advancedEdit(page);

    await test.step("C1, C2: binning", async () => {
      await pickAnotherOption(page, ui.gmosDropdown(page, "explicitXBin"));
      await pickAnotherOption(page, ui.gmosDropdown(page, "explicitYBin"));
      await holds(
        "explicit binning off the defaults",
        (m) => m.explicitXBin && m.explicitXBin !== m.defaultXBin && m.explicitYBin && m.explicitYBin !== m.defaultYBin,
      );
    });

    await test.step("C3: read mode and gain go together", async () => {
      await pickAnotherOption(page, ui.gmosDropdown(page, "explicitReadMode"));
      const m = await holds("an explicit read mode and gain", (m) => m.explicitAmpReadMode !== null && m.explicitAmpGain !== null && m);
      expect([m.explicitAmpReadMode, m.explicitAmpGain]).not.toEqual([m.defaultAmpReadMode, m.defaultAmpGain]);
    });

    let pickedRoi: string | null = null;
    await test.step("C4: ROI", async () => {
      await pickAnotherOption(page, ui.gmosDropdown(page, "explicitRoi"));
      pickedRoi = await holds("an explicit ROI", (m) => m.explicitRoi !== m.defaultRoi && m.explicitRoi);
    });

    await test.step("C5: picking the default ROI again", async () => {
      await pickOption(page, "explicitRoi", "Full Frame");
      // The field's view maps the default back to no explicit value (`withDefault`).
      await holds("no explicit ROI", (m) => m.explicitRoi === null && pickedRoi !== null);
      await expect(ui.customizedAddon(page, "explicitRoi"), "not customized").toHaveCount(0);
    });

    await test.step("C6: the field's ⚠ reverts it", async () => {
      await ui.customizedAddon(page, "explicitXBin").click();
      await holds("no explicit X binning", (m) => m.explicitXBin === null);
    });

    await test.step("F2: acquisition ROI", async () => {
      await pickAnotherOption(page, ui.gmosDropdown(page, "acq-explicit-roi"));
      await holds("an explicit acquisition ROI", (m) => m.acquisition.explicitRoi !== null);
    });

    await test.step("F3: acquisition filters are g, r and i only", async () => {
      const labels = await optionsOf(page, "acq-explicit-filter");
      expect(labels.sort()).toEqual(["g", "i", "r"]);
      await pickAnotherOption(page, ui.gmosDropdown(page, "acq-explicit-filter"));
      await holds("an explicit acquisition filter", (m) => m.acquisition.explicitFilter !== null);
    });

    await test.step("F4: acquisition time, count forced to 1", async () => {
      await pickOption(page, "gmosAcqExposureMode", "Time & Count");
      await expect(ui.gmosInput(page, "gmosAcqExposureCount")).toHaveCount(0);
      await typeInto(ui.gmosInput(page, "gmosAcqExposureTime"), "10");
      const m = await holds("a 10 s acquisition", (m) => tc(m.acquisition.exposureTimeMode)[0] === 10 && m);
      expect(tc(m.acquisition.exposureTimeMode)).toEqual([10, 1]);
    });

    await test.step("G2: Revert Customizations resets the instrument fields", async () => {
      await pickAnotherOption(page, ui.gmosDropdown(page, "grating"));
      await typeInto(ui.gmosInput(page, "central-wavelength"), "760");
      await typeInto(ui.gmosInput(page, "dithers"), "-3,3");
      await pickOption(page, "explicitRoi", "Central Spectrum");
      await holds(
        "every customization",
        (m) =>
          m.grating !== m.initialGrating &&
          Number(m.centralWavelength.nanometers) === 760 &&
          m.explicitWavelengthDithers &&
          m.explicitRoi === "CENTRAL_SPECTRUM",
      );
      await ui.revertCustomizationsButton(page).click();
      const m = await holds("the reverted mode", (m) => m.grating === m.initialGrating && m.explicitRoi === null && m);
      expect(m.filter).toBe(m.initialFilter);
      expect(m.fpu).toBe(m.initialFpu);
      expect(Number(m.centralWavelength.nanometers)).toBe(700);
      expect([m.explicitXBin, m.explicitYBin, m.explicitAmpReadMode, m.explicitAmpGain]).toEqual([null, null, null, null]);
      expect(m.explicitWavelengthDithers).toBeNull();
      expect([m.acquisition.explicitRoi, m.acquisition.explicitFilter]).toEqual([null, null]);
      expect(tc(m.acquisition.exposureTimeMode), "the acquisition exposure stays").toEqual([10, 1]);
      // A4: back to View.
      for (const id of INSTRUMENT_FIELDS) await expect(ui.gmosInput(page, id), id).toBeDisabled();
      await expect(ui.revertCustomizationsButton(page)).toHaveCount(0);
      await expect(ui.revertConfigurationButton(page)).toBeVisible();
    });

    await test.step("J2: undo and redo a grating change", async () => {
      await page.reload();
      await waitForPanel(page);
      await advancedEdit(page);
      const original = (await mode()).grating;
      await pickAnotherOption(page, ui.gmosDropdown(page, "grating"));
      const changed = await holds("another grating", (m) => m.grating !== original && m.grating);
      await ui.undoButton(page).click();
      await holds("the grating after undo", (m) => m.grating === original);
      await ui.redoButton(page).click();
      await holds("the grating after redo", (m) => m.grating === changed);
    });
  } finally {
    await context.close();
  }
});

// Explore bug: in about 1 run in 5, Revert Customizations writes the whole mode from a copy
// that lacks the latest exposure time or preset edit the ODB already holds
// (GmosNorthLongSlitPanel.scala:105). Intermittent, so test.fail would flake too.
test("GMOS long slit: Revert Customizations keeps the exposure time and a preset", async ({ browser }) => {
  test.fixme(true, "Explore bug: Revert sometimes sends a stale exposure time or preset");
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: one GMOS North long slit observation", async () => {
    const { programId, targetId } = await seedProgram(odb, "revert keeps");
    return { programId, observationId: await seedObservation(odb, programId, targetId) };
  });
  const { holds } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  try {
    await test.step("G2: the exposure time and a chosen preset survive the revert", async () => {
      await advancedEdit(page);
      await pickAnotherOption(page, ui.gmosDropdown(page, "grating"));
      await typeInto(ui.gmosInput(page, "gmosSpectroscopyExposureTime"), "90");
      await ui.offsetPresetDropdown(page).click();
      await ui.dropdownItems(page).filter({ hasText: "No Offsets" }).click();
      const before = await holds(
        "the customizations",
        (m) =>
          m.grating !== m.initialGrating &&
          tc(m.exposureTimeMode)[0] === 90 &&
          m.explicitTelescopeConfigs?.offsetMode !== undefined &&
          m,
      );
      await ui.revertCustomizationsButton(page).click();
      const m = await holds("the reverted mode", (m) => m.grating === m.initialGrating && m);
      // Not reset by Revert Customizations (ObservingMode.scala:334-352).
      expect(tc(m.exposureTimeMode), "the exposure time stays").toEqual([90, 2]);
      expect(m.explicitTelescopeConfigs, "the preset stays").toEqual(before.explicitTelescopeConfigs);
    });
  } finally {
    await context.close();
  }
});

test("GMOS long slit: exposure time", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: one GMOS North long slit observation", async () => {
    const { programId, targetId } = await seedProgram(odb, "exposure");
    return { programId, observationId: await seedObservation(odb, programId, targetId) };
  });
  const { holds, quiet } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  const time = ui.gmosInput(page, "gmosSpectroscopyExposureTime");
  try {
    await test.step("D1: time", async () => {
      await typeInto(time, "120");
      const m = await holds("120 s × 2", (m) => tc(m.exposureTimeMode)[0] === 120 && m);
      expect(tc(m.exposureTimeMode)).toEqual([120, 2]);
      expect(Number(m.exposureTimeMode.timeAndCount!.at.nanometers)).toBe(700);
    });

    await test.step("D2: count", async () => {
      await typeInto(ui.gmosInput(page, "gmosSpectroscopyExposureCount"), "4");
      await holds("120 s × 4", (m) => JSON.stringify(tc(m.exposureTimeMode)) === "[120,4]");
    });

    await test.step("D3: whole seconds only", async () => {
      await typeInto(time, "1.5");
      await expect(time).toHaveValue("15");
      await holds("15 s", (m) => tc(m.exposureTimeMode)[0] === 15);
    });

    await test.step("D4: below the 1 s minimum is refused", async () => {
      await typeInto(time, "0");
      expect(tc((await quiet(page)).exposureTimeMode)).toEqual([15, 4]);
    });

    await test.step("D5: above 1200 s is sent, with a warning", async () => {
      await typeInto(time, "1500");
      await holds("1500 s", (m) => tc(m.exposureTimeMode)[0] === 1500);
      await expect(page.locator(".p-inputgroup").filter({ has: time })).toHaveClass(/explore-warning-input/);
    });

    await test.step("D8: clearing the time sends nothing", async () => {
      await ui.clearButtonOf(page, time).click();
      await expect(time).toHaveValue("");
      expect(tc((await quiet(page)).exposureTimeMode)).toEqual([1500, 4]);
      await typeInto(time, "60");
      await holds("60 s", (m) => tc(m.exposureTimeMode)[0] === 60);
    });

    await test.step("D6: switch to signal to noise", async () => {
      await pickOption(page, "gmosSpectroscopyExposureMode", "Signal / Noise");
      await typeInto(ui.gmosInput(page, "gmosSpectroscopySignalToNoise"), "50");
      const m = await holds("S/N 50", (m) => Number(m.exposureTimeMode.signalToNoise?.value) === 50 && m);
      expect(Number(m.exposureTimeMode.signalToNoise!.at.nanometers), "the at carried over").toBe(700);
    });

    await test.step("D9: the at wavelength", async () => {
      await typeInto(ui.gmosInput(page, "gmosSpectroscopySignalToNoiseAt"), "650");
      await holds("S/N at 650 nm", (m) => Number(m.exposureTimeMode.signalToNoise?.at.nanometers) === 650);
    });

    await test.step("D7: back to time and count", async () => {
      await pickOption(page, "gmosSpectroscopyExposureMode", "Time & Count");
      // The switch sends the time and count Explore still holds, with its own at, not S/N's.
      const m = await holds("time and count again", (m) => m.exposureTimeMode.timeAndCount && m);
      expect(tc(m.exposureTimeMode)).toEqual([60, 4]);
      expect(Number(m.exposureTimeMode.timeAndCount!.at.nanometers)).toBe(700);
      await typeInto(time, "45");
      const after = await holds("45 s × 4", (m) => tc(m.exposureTimeMode)[0] === 45 && m);
      expect(tc(after.exposureTimeMode)).toEqual([45, 4]);
      expect(Number(after.exposureTimeMode.timeAndCount!.at.nanometers), "time and count kept its own at").toBe(700);
    });
  } finally {
    await context.close();
  }
});

test("GMOS long slit: spatial offsets", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: one GMOS North long slit observation", async () => {
    const { programId, targetId } = await seedProgram(odb, "offsets");
    return { programId, observationId: await seedObservation(odb, programId, targetId) };
  });
  const { holds } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  try {
    await test.step("E2: editing a q in View makes the offsets custom", async () => {
      await typeInto(ui.offsetQ(page, 1), "5");
      await holds("q = 5 on row 2", (m) => Number(m.explicitTelescopeConfigs?.alongSlit?.[1]?.q.arcseconds) === 5);
      await expect(ui.dropdownLabel(ui.offsetPresetDropdown(page))).toHaveText("Custom");
      await expect(ui.revertCustomizationsButton(page)).toBeVisible();
    });

    await test.step("E1: a preset is not a customization", async () => {
      await ui.offsetPresetDropdown(page).click();
      await ui.dropdownItems(page).filter({ hasText: "No Offsets" }).click();
      // "No Offsets" is one sky-style position at the base: NOD_TO_SKY with (0, 0).
      const m = await holds("the No Offsets preset", (m) => m.explicitTelescopeConfigs?.offsetMode === "NOD_TO_SKY" && m);
      expect(m.explicitTelescopeConfigs!.toSky).toHaveLength(1);
      await expect(ui.revertConfigurationButton(page)).toBeVisible();
      await expect(ui.revertCustomizationsButton(page)).toHaveCount(0);
    });
  } finally {
    await context.close();
  }
});

test("GMOS long slit: copying and reverting the mode", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: a customized source and a default target", async () => {
    const { programId, targetId } = await seedProgram(odb, "copy");
    const source = await seedObservation(odb, programId, targetId, {
      gmosNorthLongSlit: { ...BASE, grating: "R400_G5310" },
    });
    await odb.run(
      setGmosLongSlit({
        observationId: source,
        mode: {
          explicitXBin: "FOUR",
          explicitRoi: "CENTRAL_SPECTRUM",
          explicitWavelengthDithers: [{ nanometers: -3 }, { nanometers: 3 }],
          explicitTelescopeConfigs: { alongSlit: [{ q: { arcseconds: 0 }, guiding: "ENABLED" }] },
          acquisition: { explicitRoi: "FULL_CCD2" },
        },
      }),
    );
    return { programId, observationId: await seedObservation(odb, programId, targetId) };
  });
  const { read, holds } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  const noMode = () =>
    eventually("no observing mode", async () => ((await read()).observingMode === null) || undefined, polling);
  try {
    await test.step("G1: Revert Configuration drops the mode", async () => {
      await ui.revertConfigurationButton(page).click();
      await noMode();
      await expect(ui.configModeDropdown(page)).toBeVisible();
    });

    await test.step("G5: choose the source's mode in the title", async () => {
      await ui.configTitleModeSelector(page).click();
      await ui.configTitleModeOptions(page).filter({ hasText: "R400" }).click();
      const m = await holds("the source's grating", (m) => m.grating === "R400_G5310" && m);
      expect(m.explicitRoi, "the ROI is part of the summary").toBe("CENTRAL_SPECTRUM");
      // Finding: ObservingModeSummary.toInput carries neither binning, dithers, offsets nor
      // the acquisition, so the copy gets the ODB's defaults for them.
      expect(m.explicitXBin, "binning is not copied").toBeNull();
      expect(m.explicitWavelengthDithers, "dithers are not copied").toBeNull();
      expect(m.explicitTelescopeConfigs, "offsets are not copied").toBeNull();
      expect(m.acquisition.explicitRoi, "the acquisition is not copied").toBeNull();
    });
  } finally {
    await context.close();
  }
});

test("GMOS long slit: reverting a materialized sequence asks first", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: a hand-edited science sequence", async () => {
    const { programId, targetId } = await seedProgram(odb, "materialized");
    const observationId = await seedObservation(odb, programId, targetId);
    await odb.run(replaceGmosNorthScience({ observationId }));
    return { programId, observationId };
  });
  const { read } = reader(odb, observationId);
  const materialized = async () =>
    (await odb.run(observationExecution({ observationId }))).observation.execution.scienceSequenceIsMaterialized;
  expect(await materialized()).toBe(true);
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  try {
    await test.step("G4: answering no keeps the mode and the sequence", async () => {
      await ui.revertConfigurationButton(page).click();
      await expect(page.getByText("This will delete the customized sequence")).toBeVisible();
      await page.getByRole("button", { name: "No", exact: true }).click();
      await page.waitForTimeout(QUIET_MS);
      expect((await read()).observingMode?.mode).toBe("GMOS_NORTH_LONG_SLIT");
      expect(await materialized()).toBe(true);
    });

    await test.step("G3: Yes, continue deletes the sequence, then reverts", async () => {
      await ui.revertConfigurationButton(page).click();
      await ui.confirmContinueButton(page).click();
      await eventually("no observing mode", async () => ((await read()).observingMode === null) || undefined, polling);
      expect(await materialized()).toBe(false);
    });
  } finally {
    await context.close();
  }
});

test("GMOS long slit: staff see engineering filters and N&S slits", async ({ browser }) => {
  test.skip(!pi || !staff, "needs TEST_PI and TEST_STAFF — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId, nsObservationId } = await test.step("seed: a plain and an N&S observation", async () => {
    const { programId, targetId } = await seedProgram(odb, "staff");
    return {
      programId,
      observationId: await seedObservation(odb, programId, targetId),
      nsObservationId: await seedObservation(odb, programId, targetId, { gmosNorthLongSlit: NS_BASE }),
    };
  });
  const { holds } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, staff!, programId, observationId);
  try {
    await advancedEdit(page);

    await test.step("B5: engineering filters are offered to staff", async () => {
      await pickOption(page, "filter", "r+HartA");
      await holds("the Hartmann A filter", (m) => m.filter === "HARTMANN_A_R_PRIME");
    });

    await test.step("H2: with N&S the FPUs are N&S slits, no pinhole even for staff", async () => {
      await page.goto(`/${programId}/observation/${nsObservationId}`);
      await waitForPanel(page);
      await advancedEdit(page);
      const labels = await optionsOf(page, "fpu");
      expect(labels.length).toBeGreaterThan(1);
      expect(labels.filter((l) => !/N&S|NS/.test(l)), "N&S slits only").toEqual([]);
    });
  } finally {
    await context.close();
  }
});

// Explore offers staff the pinhole, then lucuma-core's AGS rejects it while rendering
// ("FPU must be a long-slit or N&S, got: Left(Pinhole)", AgsParams.scala:368) and the page goes
// blank; nothing reaches the ODB, which accepts the pinhole from staff. Flips when fixed.
test("GMOS long slit: staff can pick the pinhole", async ({ browser }) => {
  test.skip(!pi || !staff, "needs TEST_PI and TEST_STAFF — run stack/scripts/create-standard-users.sh");
  test.fail(true, "Explore crashes on the pinhole (lucuma-core AgsParams)");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: one GMOS North long slit observation", async () => {
    const { programId, targetId } = await seedProgram(odb, "pinhole");
    return { programId, observationId: await seedObservation(odb, programId, targetId) };
  });
  const { holds } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, staff!, programId, observationId);
  try {
    await advancedEdit(page);

    await test.step("B8: staff get the pinhole", async () => {
      const labels = await optionsOf(page, "fpu");
      expect(labels.filter((l) => /Pinhole/.test(l)), `the staff FPU list: ${labels.join(", ")}`).toHaveLength(1);
      await pickOption(page, "fpu", /Pinhole/);
      await expect(ui.dropdownLabel(ui.gmosDropdown(page, "fpu"))).toContainText("Pinhole");
      await holds("the pinhole", (m) => m.fpu === "PINHOLE");
    });
  } finally {
    await context.close();
  }
});

test("GMOS long slit: the central wavelength in micrometres", async ({ browser }) => {
  test.skip(!unitsUser, "needs TEST_GMOS — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(unitsUser!).client();
  const { programId, observationId } = await test.step("seed: one GMOS North long slit observation", async () => {
    const { programId, targetId } = await seedProgram(odb, "units");
    return { programId, observationId: await seedObservation(odb, programId, targetId) };
  });
  const { holds } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, unitsUser!, programId, observationId);
  const stored = async () => (await globalPreferences(unitsUser!.userId))?.wavelengthUnits ?? "NANOMETERS";
  const cycleTo = async (tag: string) => {
    for (let i = 0; i < 3 && (await stored()) !== tag; i++) {
      await page.locator("body").press("w");
      await page.waitForTimeout(1_000);
    }
    await eventually(`Hasura to hold ${tag}`, async () => ((await stored()) === tag) || undefined, polling);
  };
  try {
    await test.step("B11: µm in, nm in the ODB", async () => {
      await cycleTo("MICROMETERS");
      await ui.customizeButton(page).click();
      const field = ui.gmosInput(page, "central-wavelength");
      await expect(field).toHaveValue(/^0\.7/);
      await typeInto(field, "0.75");
      await holds("750 nm", (m) => Number(m.centralWavelength.nanometers) === 750);
    });
  } finally {
    await cycleTo("NANOMETERS").catch((e) => console.warn(`could not restore the units: ${e}`));
    await context.close();
  }
});

test("GMOS long slit: nod & shuffle positions and settings", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId, plainId } = await test.step("seed: an N&S and a plain observation", async () => {
    const { programId, targetId } = await seedProgram(odb, "n&s");
    return {
      programId,
      observationId: await seedObservation(odb, programId, targetId, { gmosNorthLongSlit: NS_BASE }),
      plainId: await seedObservation(odb, programId, targetId),
    };
  });
  const { holds, quiet } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  const ns = (m: Gmos) => m.nodAndShuffle!;
  try {
    await test.step("H1: the section shows only with N&S", async () => {
      await expect(ui.configPanel(page, "Nod & Shuffle")).toBeVisible();
      await page.goto(`/${programId}/observation/${plainId}`);
      await waitForPanel(page);
      await expect(ui.configPanel(page, "Nod & Shuffle")).toHaveCount(0);
      await page.goto(`/${programId}/observation/${observationId}`);
      await waitForPanel(page);
      await expandPanel(page, "Nod & Shuffle");
    });

    await test.step("H3: a nod preset is not a customization", async () => {
      await pickOption(page, "nod-and-shuffle-preset", /extended/i);
      const m = await holds("the extended nod", (m) => ns(m).explicitTelescopeConfigB && m);
      expect(Math.abs(q(ns(m).explicitTelescopeConfigB)!)).toBeGreaterThan(Math.abs(q(ns(m).defaultTelescopeConfigB)!));
      await expect(ui.revertConfigurationButton(page)).toBeVisible();
    });

    await test.step("H5: electronic offsetting", async () => {
      await ui.electronicOffsettingBox(page).click();
      await holds("electronic offsetting", (m) => ns(m).explicitUseElectronicOffsetting === true);
    });

    await test.step("H6: shuffle offset; zero is refused", async () => {
      await typeInto(ui.gmosInput(page, "nod-and-shuffle-offset"), "1600");
      await holds("1600 rows", (m) => ns(m).explicitShuffleOffset === 1600);
      await typeInto(ui.gmosInput(page, "nod-and-shuffle-offset"), "0");
      expect(ns(await quiet(page)).explicitShuffleOffset).toBe(1600);
    });

    await test.step("H12: Revert Customizations keeps the nod preset", async () => {
      const before = await holds("the preset positions", (m) => ns(m).explicitTelescopeConfigB && m);
      await ui.revertCustomizationsButton(page).click();
      const m = await holds("the reverted settings", (m) => ns(m).explicitShuffleOffset === null && m);
      expect(ns(m).explicitUseElectronicOffsetting).toBeNull();
      expect(q(ns(m).explicitTelescopeConfigB), "the preset stays").toBe(q(ns(before).explicitTelescopeConfigB));
      await pickOption(page, "nod-and-shuffle-preset", /compact/i);
      await holds("the default nod", (m) => ns(m).explicitTelescopeConfigB === null);
    });

    await test.step("H4: a hand-edited nod position, and its ⚠", async () => {
      await typeInto(ui.gmosInput(page, "nod-and-shuffle-b-0-q"), "7");
      await holds("B at q = 7", (m) => q(ns(m).explicitTelescopeConfigB) === 7);
      await expect(ui.revertCustomizationsButton(page)).toBeVisible();
      await ui.configPanel(page, "Nod & Shuffle").locator(".fa-layers").first().click();
      await holds("the default positions", (m) => ns(m).explicitTelescopeConfigB === null && ns(m).explicitTelescopeConfigA === null);
    });
  } finally {
    await context.close();
  }
});

test("GMOS long slit: nod & shuffle times follow the exposure", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: an N&S observation, 60 s × 2", async () => {
    const { programId, targetId } = await seedProgram(odb, "n&s times");
    return { programId, observationId: await seedObservation(odb, programId, targetId, { gmosNorthLongSlit: NS_BASE }) };
  });
  const { holds } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  const ns = (m: Gmos) => m.nodAndShuffle!;
  const step = (m: Gmos) => 2 * seconds(ns(m).timePerPosition)! * ns(m).shuffleCycles;
  try {
    await expandPanel(page, "Nod & Shuffle");

    await test.step("H7, H11: time per position sets the step time", async () => {
      await typeInto(ui.gmosInput(page, "nod-and-shuffle-time-per-position"), "40");
      const m = await holds("40 s per position", (m) => seconds(ns(m).explicitTimePerPosition) === 40 && m);
      expect(tc(m.exposureTimeMode)[0], "exposure = 2 × 40 s × cycles").toBe(step(m));
      await expect(ui.nodAndShuffleStep(page)).toHaveText(`${step(m)}.00 s (${ns(m).shuffleCycles} × 40.00 s × 2)`);
    });

    await test.step("H8: cycles set the step time", async () => {
      await typeInto(ui.gmosInput(page, "nod-and-shuffle-cycles"), "3");
      const m = await holds("3 cycles", (m) => ns(m).explicitShuffleCycles === 3 && m);
      expect(tc(m.exposureTimeMode)[0]).toBe(step(m));
      expect(step(m)).toBe(240);
    });

    await test.step("H9: the exposure time drives N&S", async () => {
      await typeInto(ui.gmosInput(page, "gmosSpectroscopyExposureTime"), "101");
      const m = await holds("a 101 s step asked", (m) => tc(m.exposureTimeMode)[0] === 101 && m);
      expect([ns(m).explicitTimePerPosition, ns(m).explicitShuffleCycles], "explicit times cleared").toEqual([null, null]);
      console.log(`H9: 101 s gives ${ns(m).shuffleCycles} × ${seconds(ns(m).timePerPosition)} s × 2 = ${step(m)} s`);
      expect(step(m), "N&S rounds the step").not.toBe(101);
      await expect(page.getByText(/\(Adjusted from 101(\.00)? s\)/)).toBeVisible();
    });

    await test.step("H10: with signal to noise the times are not linked", async () => {
      await pickOption(page, "gmosSpectroscopyExposureMode", "Signal / Noise");
      await typeInto(ui.gmosInput(page, "gmosSpectroscopySignalToNoise"), "50");
      await holds("S/N 50", (m) => Number(m.exposureTimeMode.signalToNoise?.value) === 50);
      await typeInto(ui.gmosInput(page, "nod-and-shuffle-time-per-position"), "20");
      const m = await holds("20 s per position", (m) => seconds(ns(m).explicitTimePerPosition) === 20 && m);
      expect(Number(m.exposureTimeMode.signalToNoise?.value), "the exposure is untouched").toBe(50);
    });
  } finally {
    await context.close();
  }
});

test("GMOS long slit: copying a mode sets or clears nod & shuffle", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, nsId, plainId } = await test.step("seed: an N&S source with 3 cycles and a plain obs", async () => {
    const { programId, targetId } = await seedProgram(odb, "n&s copy");
    const nsId = await seedObservation(odb, programId, targetId, { gmosNorthLongSlit: NS_BASE });
    await odb.run(setGmosLongSlit({ observationId: nsId, mode: { nodAndShuffle: { explicitShuffleCycles: 3 } } }));
    const plainId = await seedObservation(odb, programId, targetId, {
      gmosNorthLongSlit: { ...BASE, grating: "B480_G5309" },
    });
    // The first copy turns plainId into N&S, so the plain source for the second copy is its own.
    await seedObservation(odb, programId, targetId, { gmosNorthLongSlit: { ...BASE, grating: "B480_G5309" } });
    return { programId, nsId, plainId };
  });
  const plain = reader(odb, plainId);
  const nsObs = reader(odb, nsId);
  const { context, page } = await openObservation(browser, pi!, programId, plainId);
  try {
    await test.step("H13: copying the N&S mode switches N&S on", async () => {
      await ui.configTitleModeSelector(page).click();
      await ui.configTitleModeOptions(page).filter({ hasText: /R831/ }).click();
      const m = await plain.holds("N&S copied", (m) => m.nodAndShuffle && m);
      expect(m.fpu).toBe("NS_LONG_SLIT_0_50");
      expect(m.nodAndShuffle!.explicitShuffleCycles).toBe(3);
      // A time and count step sets the time per position, so none is sent (ObservingModeSummary.scala:111).
      expect(m.nodAndShuffle!.explicitTimePerPosition).toBeNull();
    });

    await test.step("H13: copying a plain mode switches N&S off", async () => {
      await page.goto(`/${programId}/observation/${nsId}`);
      await waitForPanel(page);
      await ui.configTitleModeSelector(page).click();
      await ui.configTitleModeOptions(page).filter({ hasText: /B480/ }).click();
      await nsObs.holds("no N&S", (m) => m.grating === "B480_G5309" && m.nodAndShuffle === null);
    });
  } finally {
    await context.close();
  }
});

test("GMOS long slit: a read-only CoI cannot edit", async ({ browser }) => {
  test.skip(!pi || !coi, "needs TEST_PI and TEST_COI — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const coiOdb = new StandardSession(coi!).client();
  const { programId, observationId } = await test.step("seed: TEST_COI as a read-only CoI", async () => {
    const { programId, targetId } = await seedProgram(odb, "read-only");
    const observationId = await seedObservation(odb, programId, targetId, { gmosNorthLongSlit: NS_BASE });
    // The ODB refuses to link a user it has never seen; any call by the user introduces it.
    await coiOdb.run(observationGmosLongSlit({ observationId }));
    const added = await odb.run<{ addProgramUser: { programUser: { id: string } } }>(
      addProgramUser({ programId, role: "COI_RO" }),
    );
    await odb.run(linkUser({ programUserId: added.addProgramUser.programUser.id, userId: coi!.userId }));
    return { programId, observationId };
  });
  const { mode } = reader(odb, observationId);
  const { context, page } = await openObservation(browser, coi!, programId, observationId);
  try {
    await test.step("I1: every control is disabled, the buttons are gone", async () => {
      await expandPanel(page, "Nod & Shuffle");
      await expandPanel(page, "Acquisition");
      const ids = [
        ...INSTRUMENT_FIELDS,
        "gmosSpectroscopyExposureTime",
        "acq-explicit-roi",
        "nod-and-shuffle-offset",
        "nod-and-shuffle-cycles",
        "nod-and-shuffle-b-0-q",
      ];
      for (const id of ids) await expect(ui.gmosInput(page, id), id).toBeDisabled();
      await expect(ui.offsetQ(page, 1)).toBeDisabled();
      await expect(ui.customizeButton(page)).toHaveCount(0);
      await expect(ui.revertConfigurationButton(page)).toHaveCount(0);
      await expect(ui.configTitleModeSelector(page)).toHaveCount(0);
    });

    await test.step("I1: the ODB ignores the CoI's edit", async () => {
      const data = await coiOdb.run<{ updateObservations: { observations: unknown[] } }>(
        setGmosLongSlit({ observationId, mode: { explicitRoi: "CENTRAL_SPECTRUM" } }),
      );
      expect(data.updateObservations.observations).toEqual([]);
      expect((await mode()).explicitRoi).toBeNull();
    });
  } finally {
    await context.close();
  }
});

test("GMOS long slit: an executed observation", async ({ browser }) => {
  test.skip(!pi || !staff, "needs TEST_PI and TEST_STAFF — run stack/scripts/create-standard-users.sh");
  test.skip(!serviceJwt, "ODB_SERVICE_JWT is not set — source stack/.env.generated");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: one acquisition step executed", async () => {
    const { programId, targetId } = await seedProgram(odb, "executed");
    const observationId = await seedObservation(odb, programId, targetId, { gmosNorthLongSlit: NS_BASE });
    await executeFirstStep(observationId);
    return { programId, observationId };
  });
  const { holds } = reader(odb, observationId);

  await test.step("I2: the PI sees it read-only", async () => {
    const { context, page } = await openObservation(browser, pi!, programId, observationId);
    try {
      await expect(ui.gmosInput(page, "gmosSpectroscopyExposureTime")).toBeDisabled();
      await expect(ui.offsetQ(page, 1)).toBeDisabled();
      await expect(ui.customizeButton(page)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  await test.step("I3: staff may edit only the acquisition once it started", async () => {
    const { context, page } = await openObservation(browser, staff!, programId, observationId);
    try {
      for (const id of ["grating", "central-wavelength", "gmosSpectroscopyExposureTime"])
        await expect(ui.gmosInput(page, id), id).toBeDisabled();
      await expect(ui.customizeButton(page)).toHaveCount(0);
      await expect(ui.offsetQ(page, 1), "offsets are locked").toBeDisabled();
      await expandPanel(page, "Nod & Shuffle");
      await expect(ui.gmosInput(page, "nod-and-shuffle-offset"), "N&S is locked").toBeDisabled();
      await expandPanel(page, "Acquisition");
      await pickAnotherOption(page, ui.gmosDropdown(page, "acq-explicit-roi"));
      await holds("an explicit acquisition ROI", (m) => m.acquisition.explicitRoi !== null);
    } finally {
      await context.close();
    }
  });
});

test("GMOS long slit: GMOS South", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const { programId, observationId } = await test.step("seed: one GMOS South long slit observation", async () => {
    const { programId, targetId } = await seedProgram(odb, "south");
    return {
      programId,
      observationId: await seedObservation(odb, programId, targetId, { gmosSouthLongSlit: SOUTH_BASE }),
    };
  });
  const { holds } = reader(odb, observationId, "South");
  const { context, page } = await openObservation(browser, pi!, programId, observationId);
  try {
    await test.step("J1: the South input reaches the ODB", async () => {
      await advancedEdit(page);
      await pickAnotherOption(page, ui.gmosDropdown(page, "grating"));
      await holds("another South grating", (m) => m.grating !== SOUTH_BASE.grating);
      await typeInto(ui.gmosInput(page, "dithers"), "-4,0,4");
      await holds("dithers -4, 0, 4", (m) => JSON.stringify(nm(m.explicitWavelengthDithers)) === "[-4,0,4]");
    });
  } finally {
    await context.close();
  }
});
