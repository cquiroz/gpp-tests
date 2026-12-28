import { type Browser, type Locator, type Page, expect, test } from "@playwright/test";
import {
  addProgramUser,
  createObservation,
  createProgram,
  createTarget,
  imagingSequenceOffsets,
  linkUser,
  observationImaging,
} from "../../lib/odb-operations.js";
import { MODE_TARGETS, SCORPIO_EXPOSURE } from "../../lib/observing-modes.js";
import { typeInto } from "../support/inputs.js";
import { type OdbClient, eventually } from "../support/odb.js";
import * as ui from "../support/selectors.js";
import { StandardSession, type StandardUser, loadStandardUser } from "../support/standard-users.js";

/**
 * The imaging offset pattern editor (`ImagingPatternEditor.scala`, `SegmentRows.scala`,
 * `OffsetsButton.scala`) in GMOS, Flamingos 2, GNIRS and SCORPIO imaging. Every path of
 * `.scratch/explore-e2e-imaging-offsets/paths.md`; the step names carry its path ids.
 *
 * Seeded through GraphQL, edited through the rows, read back from the ODB. Explore sends the
 * whole pattern on every edit, so most steps also check what should not have moved.
 */

const pi = loadStandardUser("TEST_PI");
const coi = loadStandardUser("TEST_COI");
const polling = { timeoutMs: 60_000, intervalMs: 2_000 };
/** How long to wait before concluding that Explore sent nothing. */
const QUIET_MS = 3_000;
/** Bounds of the pause after each save, which scales with how long the save took to land. */
const SETTLE_MS = { min: 1_000, max: 6_000 };

interface Offset {
  p: { arcseconds: number };
  q: { arcseconds: number };
}
interface Uniform {
  cornerA: Offset;
  cornerB: Offset;
}

interface Generator {
  generatorType: "NONE" | "ENUMERATED" | "RANDOM" | "SPIRAL" | "UNIFORM" | "FIXED_GRID";
  enumerated: { values: { offset: Offset; guiding: string; purpose: string }[] } | null;
  random: { size: { arcseconds: number }; center: Offset; seed: number | null; count: number | null } | null;
  spiral: { size: { arcseconds: number }; center: Offset; seed: number | null } | null;
  uniform: Uniform | null;
  fixedGrid: { shape: string; stepP: { arcseconds: number }; stepQ: { arcseconds: number }; center: Offset } | null;
}
interface Segment {
  generator: number;
  purpose: "OBJECT" | "SKY";
  count: number | null;
  guiding: "ENABLED" | "DISABLED" | null;
}
interface Pattern {
  generators: Generator[];
  segments: Segment[];
}
interface Variant {
  variantType: string;
  grouped: { order: string; pattern: Pattern; roundUp: boolean; exposuresPerOffset: number } | null;
  interleaved: { pattern: Pattern; roundUp: boolean; exposuresPerOffset: number } | null;
  preImaging: { exposuresPerOffset: number } | null;
}
interface ImagingRead {
  observation: {
    observingMode: {
      mode: string;
      gmosNorthImaging?: { variant: Variant; explicitBin: string | null } | null;
      gmosSouthImaging?: { variant: Variant } | null;
      flamingos2Imaging?: { variant: Variant } | null;
      gnirsImaging?: { variant: Variant } | null;
      scorpioImaging?: { pattern: Pattern; roundUp: boolean } | null;
    } | null;
  };
}

/** The pattern, round-up and exposures per offset of whichever imaging mode is set. */
interface Imaging {
  pattern: Pattern;
  roundUp: boolean;
  exposuresPerOffset: number | null;
  variant: Variant | null;
  explicitBin: string | null;
}

function imagingOf(read: ImagingRead): Imaging | undefined {
  const m = read.observation.observingMode;
  if (!m) return undefined;
  if (m.scorpioImaging) {
    const { pattern, roundUp } = m.scorpioImaging;
    return { pattern, roundUp, exposuresPerOffset: null, variant: null, explicitBin: null };
  }
  const holder = m.gmosNorthImaging ?? m.gmosSouthImaging ?? m.flamingos2Imaging ?? m.gnirsImaging;
  if (!holder) return undefined;
  const v = holder.variant;
  const body = v.grouped ?? v.interleaved;
  const explicitBin = m.gmosNorthImaging?.explicitBin ?? null;
  if (!body) return { pattern: { generators: [], segments: [] }, roundUp: false, exposuresPerOffset: null, variant: v, explicitBin };
  return { pattern: body.pattern, roundUp: body.roundUp, exposuresPerOffset: body.exposuresPerOffset, variant: v, explicitBin };
}

const seg = (m: Imaging, i: number): Segment => m.pattern.segments[i]!;
const genAt = (m: Imaging, j: number): Generator => m.pattern.generators[j]!;
/** The generator segment `i` draws from. */
const gen = (m: Imaging, i: number): Generator => genAt(m, seg(m, i).generator);

/** The seeds of a pattern's random and spiral generators as the ODB wrote them, in order. */
const rawSeeds = (text: string) => [...text.matchAll(/"seed":(\d+|null)/g)].map((m) => m[1]);

const arcsec = (arcseconds: number) => ({ arcseconds });
const offset = (p: number, q: number) => ({ p: arcsec(p), q: arcsec(q) });
const RANDOM_5 = { random: { size: arcsec(5) } };
const FIXED_GRID = { fixedGrid: { shape: "THREE_BY_THREE", stepP: arcsec(10), stepQ: arcsec(10) } };
const UNIFORM_SKY = { uniform: { cornerA: offset(60, 60), cornerB: offset(70, 70) } };

const imagingRequirements = (exposureTimeMode: unknown) => ({
  exposureTimeMode,
  imaging: { broadFilters: true },
});
const SIGNAL_TO_NOISE = { signalToNoise: { value: 50, at: { nanometers: 630 } } };
const timeAndCount = (count: number) => ({
  timeAndCount: { time: { seconds: 30 }, count, at: { nanometers: 630 } },
});

const gmosNorth = (variant: unknown, extra: Record<string, unknown> = {}) => ({
  gmosNorthImaging: { variant, filters: [{ filter: "R_PRIME" }], ...extra },
});
const grouped = (pattern?: unknown, extra: Record<string, unknown> = {}) =>
  gmosNorth({ grouped: { ...(pattern ? { pattern } : {}), ...extra } });

async function seed(
  odb: OdbClient,
  label: string,
  observingMode: Record<string, unknown>,
  opts: { requirements?: Record<string, unknown>; target?: keyof typeof MODE_TARGETS } = {},
) {
  const program = await odb.run<{ createProgram: { program: { id: string } } }>(
    createProgram({ name: `gpp-tests imaging offsets ${label} ${Date.now()}` }),
  );
  const programId = program.createProgram.program.id;
  const target = await odb.run<{ createTarget: { target: { id: string } } }>(
    createTarget({ programId, target: MODE_TARGETS[opts.target ?? "optical"] }),
  );
  const created = await odb.run<{ createObservation: { observation: { id: string } } }>(
    createObservation({
      programId,
      targetIds: [target.createTarget.target.id],
      subtitle: "imaging offsets",
      observingMode,
      scienceRequirements: opts.requirements ?? imagingRequirements(SIGNAL_TO_NOISE),
    }),
  );
  const mode = Object.keys(observingMode)[0]!;
  return { programId, observationId: created.createObservation.observation.id, mode };
}

function reader(odb: OdbClient, { observationId, mode }: { observationId: string; mode: string }) {
  const readText = async () => {
    const { data, text } = await odb.runWithText<ImagingRead>(observationImaging({ observationId, mode }));
    return { imaging: imagingOf(data), text };
  };
  const read = async () => (await readText()).imaging;
  // A slow ODB lets Explore put a copy of the pattern older than the save back on screen,
  // and the next edit then writes that copy over the save (seen on CI, 2026-12-28). Pausing
  // after each save lets the stale copy and the fresh one after it land before the next edit.
  const holds = async <T>(description: string, check: (m: Imaging) => T | undefined | false) => {
    let last: unknown;
    const started = Date.now();
    const holding = async () => {
      const m = (last = await read());
      return m ? check(m) || undefined : undefined;
    };
    try {
      await eventually(`the ODB to hold ${description}`, holding, polling);
      const took = Date.now() - started;
      await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(took, SETTLE_MS.min), SETTLE_MS.max)));
      const settled = await holding();
      if (settled === undefined) throw new Error(`the ODB held ${description}, then lost it`);
      return settled;
    } catch (error) {
      throw new Error(`${(error as Error).message}; last read: ${JSON.stringify(last)}`);
    }
  };
  const current = async () => {
    const m = await read();
    expect(m, "an imaging mode").toBeTruthy();
    return m!;
  };
  /** Nothing reaches the ODB: the value is the same after a quiet spell. */
  const unchanged = async (before: Imaging) => {
    await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
    expect(await current()).toEqual(before);
  };
  return { read, readText, holds, current, unchanged };
}

/** `ready` is what shows once the panel is up: the round-up box, which pre-imaging lacks. */
async function openObservation(
  browser: Browser,
  user: StandardUser,
  programId: string,
  observationId: string,
  ready: (page: Page) => Locator = ui.roundUpBox,
) {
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
  await expect(ready(page)).toBeVisible({ timeout: 120_000 });
  return { context, page };
}

async function pick(page: Page, dropdown: ReturnType<typeof ui.segmentType>, label: string) {
  await dropdown.click();
  await ui.dropdownPanelOption(page, label).click();
  await expect(ui.dropdownLabel(dropdown)).toHaveText(label);
}

async function optionsOf(page: Page, dropdown: ReturnType<typeof ui.segmentType>): Promise<string[]> {
  await dropdown.click();
  const items = ui.dropdownItems(page);
  await expect(items.first()).toBeVisible();
  const labels = (await items.allInnerTexts()).map((s) => s.trim());
  await page.keyboard.press("Escape");
  await expect(items).toHaveCount(0);
  return labels;
}

async function clearField(field: ReturnType<typeof ui.segmentCount>) {
  await field.click();
  await field.press("ControlOrMeta+a");
  await field.press("Backspace");
  await field.press("Tab");
}

async function tooltipOf(page: Page, target: ReturnType<typeof ui.patternPlotButton>): Promise<string> {
  // A disabled button gets no pointer events; PrimeReact's showOnDisabled listens on its wrapper.
  await target.locator("xpath=..").hover();
  const tip = page.locator(".p-tooltip").last();
  await expect(tip).toBeVisible();
  const text = (await tip.innerText()).trim();
  await page.mouse.move(0, 0);
  return text;
}

async function closeDialog(page: Page) {
  await page.keyboard.press("Escape");
  await expect(ui.offsetsDialog(page)).toHaveCount(0);
}

const isClientSeed = (seed: number | null | undefined) =>
  typeof seed === "number" && Number.isSafeInteger(seed) && seed >= 0;

test.describe.configure({ mode: "parallel" });

test("imaging offsets: the default pattern, round-up and exposures per offset", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const seeded = await test.step("seed: GMOS North imaging, default pattern", () =>
    seed(odb, "default", grouped()),
  );
  const { holds, current, unchanged } = reader(odb, seeded);
  const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId);
  try {
    const initial = await test.step("A1: one object row taking every position", async () => {
      await expect(ui.segmentRows(page)).toHaveCount(1);
      await expect(ui.dropdownLabel(ui.segmentPurpose(page, 0))).toHaveText("Object");
      await expect(ui.segmentPurpose(page, 0)).toHaveClass(/p-disabled/);
      await expect(ui.dropdownLabel(ui.segmentType(page, 0))).toHaveText("No Offsets");
      await expect(ui.segmentCount(page, 0)).toHaveValue("");
      await expect(ui.segmentCount(page, 0)).toHaveAttribute("placeholder", "all");
      await expect(ui.segmentSettingsButton(page, 0)).toBeDisabled();
      await expect(ui.segmentsFooter(page)).toContainText("Segment 1 has no count");
      const m = await current();
      expect(m.pattern).toEqual({
        generators: [expect.objectContaining({ generatorType: "NONE" })],
        segments: [{ generator: 0, purpose: "OBJECT", count: null, guiding: "ENABLED" }],
      });
      expect(m.roundUp).toBe(false);
      return m;
    });

    await test.step("P1: the plot button is disabled with no offsets", async () => {
      await expect(ui.patternPlotButton(page)).toBeDisabled();
      expect(await tooltipOf(page, ui.patternPlotButton(page))).toBe("There are no offsets");
    });

    await test.step("B1: round-up on", async () => {
      await ui.roundUpBox(page).click();
      await expect(ui.checkboxInput(page, "round-up")).toBeChecked();
      const m = await holds("roundUp true", (m) => m.roundUp && m);
      expect(m.pattern).toEqual(initial.pattern);
    });

    await test.step("B2: round-up off", async () => {
      await ui.roundUpBox(page).click();
      await expect(ui.checkboxInput(page, "round-up")).not.toBeChecked();
      await holds("roundUp false", (m) => !m.roundUp && m);
    });

    await test.step("E1: exposures per offset", async () => {
      await typeInto(ui.exposuresPerOffset(page), "3");
      const m = await holds("3 exposures per offset", (m) => m.exposuresPerOffset === 3 && m);
      expect(m.pattern).toEqual(initial.pattern);
    });

    await test.step("E2: exposures per offset refuses 0", async () => {
      const before = await current();
      await typeInto(ui.exposuresPerOffset(page), "0");
      await unchanged(before);
    });
  } finally {
    await context.close();
  }
});

test("imaging offsets: round-up on an interleaved variant", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const seeded = await test.step("seed: interleaved variant", () =>
    seed(odb, "interleaved", gmosNorth({ interleaved: {} })),
  );
  const { holds } = reader(odb, seeded);
  const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId);
  try {
    await test.step("B3: round-up on", async () => {
      await expect(ui.dropdownLabel(ui.variantType(page))).toHaveText("Interleaved");
      await ui.roundUpBox(page).click();
      await holds("interleaved roundUp true", (m) => m.variant?.interleaved?.roundUp === true && m);
    });
  } finally {
    await context.close();
  }
});

test("imaging offsets: each generator type of a segment", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const seeded = await test.step("seed: default pattern", () =>
    seed(odb, "types", grouped()),
  );
  const { holds } = reader(odb, seeded);
  const gen0 = (m: Imaging) => gen(m, 0);
  const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId);
  try {
    await test.step("C1: Explicit opens the settings, guiding moves to each offset", async () => {
      await pick(page, ui.segmentType(page, 0), "Explicit");
      await expect(ui.segmentRow(page, 0)).toHaveClass(/explore-offset-segment-row-open/);
      await expect(ui.segmentGuideCell(page, 0)).toHaveText("—");
      await holds("an explicit generator", (m) => gen0(m).generatorType === "ENUMERATED" && seg(m, 0).guiding === null);

      await typeInto(ui.generatorField(page, 0, "0-p"), "1");
      await holds("offset 1 at p 1", (m) => gen0(m).enumerated?.values[0]?.offset.p.arcseconds === 1);
      await typeInto(ui.generatorField(page, 0, "0-q"), "2");
      await holds("offset 1 at (1, 2)", (m) => {
        const v = gen0(m).enumerated?.values[0];
        return v?.offset.p.arcseconds === 1 && v.offset.q.arcseconds === 2;
      });

      await ui.segmentOffsetAdd(page, 0).click();
      await expect(ui.segmentOffsetRows(page, 0)).toHaveCount(2);
      const added = await holds("a second offset, guided", (m) => {
        const second = gen0(m).enumerated?.values[1];
        return gen0(m).enumerated?.values.length === 2 && second?.guiding === "ENABLED" && second;
      });
      expect(added.offset).toEqual(offset(0, 0));

      await ui.segmentOffsetGuiding(page, 0, 1).click();
      await holds("the second offset unguided", (m) => gen0(m).enumerated?.values[1]?.guiding === "DISABLED");

      await ui.segmentOffsetRemove(page, 0, 1).click();
      await expect(ui.segmentOffsetRows(page, 0)).toHaveCount(1);
      await holds("one offset again", (m) => gen0(m).enumerated?.values.length === 1);
    });

    await test.step("C2: Random gets a seed below 2^53 that survives an edit", async () => {
      await pick(page, ui.segmentType(page, 0), "Random");
      await expect(ui.generatorField(page, 0, "random-center-p")).toBeVisible();
      const seeded = await holds("a seeded random generator", (m) => isClientSeed(gen0(m).random?.seed) && gen0(m).random);
      await typeInto(ui.generatorField(page, 0, "random-size"), "7");
      const edited = await holds("size 7", (m) => gen0(m).random?.size.arcseconds === 7 && gen0(m).random);
      expect(edited.seed).toBe(seeded.seed);
    });

    await test.step("C3: Spiral, same seed rule", async () => {
      await pick(page, ui.segmentType(page, 0), "Spiral");
      const seeded = await holds("a seeded spiral generator", (m) => isClientSeed(gen0(m).spiral?.seed) && gen0(m).spiral);
      await typeInto(ui.generatorField(page, 0, "spiral-size"), "8");
      const edited = await holds("size 8", (m) => gen0(m).spiral?.size.arcseconds === 8 && gen0(m).spiral);
      expect(edited.seed).toBe(seeded.seed);
    });

    await test.step("C4: Uniform corners", async () => {
      await pick(page, ui.segmentType(page, 0), "Uniform");
      await holds("a uniform generator", (m) => gen0(m).uniform);
      const corners = [
        ["uniform-corner-a-p", 1, (u: Uniform) => u.cornerA.p],
        ["uniform-corner-a-q", 1, (u: Uniform) => u.cornerA.q],
        ["uniform-corner-b-p", 5, (u: Uniform) => u.cornerB.p],
        ["uniform-corner-b-q", 5, (u: Uniform) => u.cornerB.q],
      ] as const;
      for (const [field, value, angle] of corners) {
        await typeInto(ui.generatorField(page, 0, field), String(value));
        await holds(`${field} at ${value}`, (m) => {
          const u = gen0(m).uniform;
          return u && angle(u).arcseconds === value;
        });
      }
    });

    await test.step("C5: Fixed Grid shape, steps and center", async () => {
      await pick(page, ui.segmentType(page, 0), "Fixed Grid");
      const shape = ui.generatorDropdown(page, 0, "fixed-grid-shape");
      const before = (await ui.dropdownLabel(shape).innerText()).trim();
      await shape.click();
      await ui.dropdownItems(page).filter({ hasNotText: before }).first().click();
      await holds("another grid shape", (m) => gen0(m).fixedGrid?.shape !== "THREE_BY_THREE");
      await typeInto(ui.generatorField(page, 0, "fixed-grid-step-p"), "5");
      await holds("step p 5", (m) => gen0(m).fixedGrid?.stepP.arcseconds === 5);
      await typeInto(ui.generatorField(page, 0, "fixed-grid-step-q"), "6");
      await holds("step q 6", (m) => gen0(m).fixedGrid?.stepQ.arcseconds === 6);
      await typeInto(ui.generatorField(page, 0, "fixed-grid-center-p"), "1");
      await holds("the edited grid", (m) => {
        const g = gen0(m).fixedGrid;
        return g && g.shape !== "THREE_BY_THREE" && g.stepP.arcseconds === 5 && g.stepQ.arcseconds === 6 && g.center.p.arcseconds === 1;
      });
    });

    await test.step("P3: signal-to-noise filters carry the nominal-exposure note", async () => {
      await expect(ui.patternPlotButton(page)).toBeEnabled();
      await ui.patternPlotButton(page).click();
      await expect(ui.offsetsDialog(page)).toContainText(
        "Filters in signal to noise mode are drawn with 10 exposures. The real number comes from the ITC.",
      );
      await closeDialog(page);
    });

    await test.step("C6: back to No Offsets", async () => {
      await pick(page, ui.segmentType(page, 0), "No Offsets");
      await expect(ui.segmentSettingsButton(page, 0)).toBeDisabled();
      await expect(ui.segmentRow(page, 0)).not.toHaveClass(/explore-offset-segment-row-open/);
      await holds("no offsets", (m) => gen0(m).generatorType === "NONE");
    });
  } finally {
    await context.close();
  }
});

test("imaging offsets: an API random count survives an edit", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const seeded = await test.step("seed: random generator with count 4", () =>
    seed(odb, "random count", grouped({
      generators: [{ random: { size: arcsec(5), count: 4 } }],
      segments: [{ generator: 0, purpose: "OBJECT" }],
    })),
  );
  const { holds, readText } = reader(odb, seeded);
  const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId);
  try {
    await test.step("C7: the count and the ODB's seed are kept through a size edit", async () => {
      const before = await readText();
      await ui.segmentSettingsButton(page, 0).click();
      await typeInto(ui.generatorField(page, 0, "random-size"), "6");
      const m = await holds("size 6", (m) => genAt(m, 0).random?.size.arcseconds === 6 && m);
      expect(genAt(m, 0).random?.count).toBe(4);
      expect(rawSeeds((await readText()).text)).toEqual(rawSeeds(before.text));
    });
  } finally {
    await context.close();
  }
});

test("imaging offsets: adding, locking, counting and removing segments", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const seeded = await test.step("seed: default pattern", () =>
    seed(odb, "segments", grouped()),
  );
  const { holds, current, unchanged } = reader(odb, seeded);
  const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId);
  try {
    await test.step("D11: the all segment cannot be duplicated or removed", async () => {
      await expect(ui.segmentAction(page, 0, "duplicate")).toBeDisabled();
      await expect(ui.segmentAction(page, 0, "remove")).toBeDisabled();
    });

    await test.step("D1: Add segment appends an unguided sky fixed grid", async () => {
      await ui.addSegmentButton(page).click();
      await expect(ui.segmentRows(page)).toHaveCount(2);
      await expect(ui.dropdownLabel(ui.segmentPurpose(page, 1))).toHaveText("Sky");
      await expect(ui.dropdownLabel(ui.segmentType(page, 1))).toHaveText("Fixed Grid");
      await expect(ui.segmentCount(page, 1)).toHaveValue("1");
      await expect(ui.segmentRow(page, 1)).toHaveClass(/explore-offset-segment-row-open/);
      const m = await holds("two segments", (m) => m.pattern.segments.length === 2 && m);
      expect(m.pattern.segments).toEqual([
        { generator: 0, purpose: "OBJECT", count: null, guiding: "ENABLED" },
        { generator: 1, purpose: "SKY", count: 1, guiding: "DISABLED" },
      ]);
      expect(genAt(m, 1).fixedGrid).toMatchObject({
        shape: "THREE_BY_THREE",
        stepP: arcsec(10),
        stepQ: arcsec(10),
      });
    });

    await test.step("J1: undo removes the added segment, redo brings it back", async () => {
      await ui.undoButton(page).click();
      await expect(ui.segmentRows(page)).toHaveCount(1);
      await holds("one segment", (m) => m.pattern.segments.length === 1);
      await ui.redoButton(page).click();
      await expect(ui.segmentRows(page)).toHaveCount(2);
      await holds("two segments again", (m) => m.pattern.segments.length === 2);
    });

    await test.step("D2: every purpose is locked while a segment takes all", async () => {
      await expect(ui.segmentPurpose(page, 1)).toHaveClass(/p-disabled/);
      await expect(ui.segmentPurposeCell(page, 1)).toHaveAttribute(
        "title",
        "Give the segment that takes all the positions a count to change this.",
      );
    });

    await test.step("D8: a sky row cannot pick No Offsets, the object row can", async () => {
      expect(await optionsOf(page, ui.segmentType(page, 1))).not.toContain("No Offsets");
      expect(await optionsOf(page, ui.segmentType(page, 0))).toContain("No Offsets");
    });

    await test.step("D3: a count on the object unlocks the other purposes", async () => {
      await typeInto(ui.segmentCount(page, 0), "3");
      await expect(ui.segmentsFooter(page)).toContainText("Repeats in cycles until every filter has its exposures.");
      await expect(ui.segmentPurpose(page, 1)).not.toHaveClass(/p-disabled/);
      await expect(ui.segmentPurpose(page, 0)).toHaveClass(/p-disabled/);
      await expect(ui.segmentPurposeCell(page, 0)).toHaveAttribute("title", "A pattern needs an object segment.");
      await holds("object count 3", (m) => seg(m, 0).count === 3);
    });

    await test.step("D5: other rows refuse a count of 0", async () => {
      const before = await current();
      await typeInto(ui.segmentCount(page, 1), "0");
      await unchanged(before);
    });

    await test.step("D6: sky to object turns guiding on", async () => {
      await pick(page, ui.segmentPurpose(page, 1), "Object");
      await holds("segment 2 a guided object", (m) => {
        const s = seg(m, 1);
        return s.purpose === "OBJECT" && s.guiding === "ENABLED";
      });
    });

    await test.step("D7: the guide toggle", async () => {
      await ui.segmentGuideToggle(page, 1).click();
      await holds("segment 2 unguided", (m) => seg(m, 1).guiding === "DISABLED");
    });

    await test.step("D12: a second object can go, the sole object cannot", async () => {
      await expect(ui.segmentAction(page, 1, "remove")).toBeEnabled();
      await ui.segmentAction(page, 1, "remove").click();
      await expect(ui.segmentRows(page)).toHaveCount(1);
      await expect(ui.segmentAction(page, 0, "remove")).toBeDisabled();
      await holds("one segment", (m) => m.pattern.segments.length === 1 && seg(m, 0).count === 3);
    });

    await test.step("D4: clearing the sole object's count makes it take all again", async () => {
      await clearField(ui.segmentCount(page, 0));
      await expect(ui.segmentsFooter(page)).toContainText("Segment 1 has no count");
      await holds("object count null", (m) => seg(m, 0).count === null);
    });
  } finally {
    await context.close();
  }
});

test("imaging offsets: moving and duplicating segments", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const seeded = await test.step("seed: random object ×3, fixed grid sky ×1", () =>
    seed(odb, "move", grouped({
      generators: [{ random: { size: arcsec(5), seed: 12345 } }, FIXED_GRID],
      segments: [
        { generator: 0, purpose: "OBJECT", count: 3 },
        { generator: 1, purpose: "SKY", count: 1 },
      ],
    })),
  );
  const { holds } = reader(odb, seeded);
  const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId);
  try {
    await test.step("D9: move down, then up", async () => {
      await expect(ui.segmentAction(page, 0, "up")).toBeDisabled();
      await ui.segmentAction(page, 0, "down").click();
      await expect(ui.dropdownLabel(ui.segmentPurpose(page, 0))).toHaveText("Sky");
      await holds("sky first", (m) => m.pattern.segments.map((s) => s.purpose).join() === "SKY,OBJECT");
      await expect(ui.segmentAction(page, 1, "down")).toBeDisabled();
      await ui.segmentAction(page, 1, "up").click();
      await expect(ui.dropdownLabel(ui.segmentPurpose(page, 0))).toHaveText("Object");
      await holds("object first", (m) => m.pattern.segments.map((s) => s.purpose).join() === "OBJECT,SKY");
    });

    await test.step("D10: a duplicate keeps the seed, a new random row gets its own", async () => {
      await ui.segmentAction(page, 0, "duplicate").click();
      await expect(ui.segmentRows(page)).toHaveCount(3);
      await holds("two random objects on seed 12345", (m) =>
        m.pattern.segments.length === 3 && gen(m, 0).random?.seed === 12345 && gen(m, 1).random?.seed === 12345,
      );
      await pick(page, ui.segmentType(page, 2), "Random");
      const m = await holds("a seeded random sky", (m) => isClientSeed(gen(m, 2).random?.seed) && m);
      expect(gen(m, 2).random?.seed).not.toBe(12345);
    });
  } finally {
    await context.close();
  }
});

test("imaging offsets: rows write the generator of the all segment first", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const seeded = await test.step("seed: sky on generator 0, the all object on 1", () =>
    seed(odb, "order", grouped({
      generators: [{ random: { size: arcsec(5), seed: 777 } }, FIXED_GRID],
      segments: [
        { generator: 0, purpose: "SKY", count: 1 },
        { generator: 1, purpose: "OBJECT" },
      ],
    })),
  );
  const { holds } = reader(odb, seeded);
  const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId);
  try {
    await test.step("D13: any row edit reorders the generators", async () => {
      await expect(ui.dropdownLabel(ui.segmentType(page, 0))).toHaveText("Random");
      await expect(ui.dropdownLabel(ui.segmentType(page, 1))).toHaveText("Fixed Grid");
      await ui.segmentGuideToggle(page, 0).click();
      const m = await holds("the sky guided", (m) => seg(m, 0).guiding === "ENABLED" && m);
      expect(m.pattern.generators.map((g) => g.generatorType)).toEqual(["FIXED_GRID", "RANDOM"]);
      expect(m.pattern.segments.map((s) => [s.purpose, s.generator])).toEqual([["SKY", 1], ["OBJECT", 0]]);
      expect(genAt(m, 1).random?.seed).toBe(777);
    });
  } finally {
    await context.close();
  }
});

test("imaging offsets: a pattern whose segments share a generator is summarized", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const seeded = await test.step("seed: object ×3 and sky ×1 on one random generator", () =>
    seed(odb, "shared", grouped({
      generators: [RANDOM_5, {}],
      segments: [
        { generator: 0, purpose: "OBJECT", count: 3 },
        { generator: 0, purpose: "SKY", count: 1 },
      ],
    })),
  );
  const { holds, readText } = reader(odb, seeded);
  const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId);
  try {
    await test.step("F1: summary lines and the API note, no rows", async () => {
      await expect(ui.patternSummaryNote(page)).toHaveText(
        "Segments of this offset pattern share a generator. It can only be edited through the API.",
      );
      await expect(page.getByText("Object × 3 · Random (#0) · Guided", { exact: true })).toBeVisible();
      await expect(page.getByText("Sky × 1 · Random (#0) · Not guided", { exact: true })).toBeVisible();
      await expect(ui.segmentRows(page)).toHaveCount(0);
      await expect(ui.addSegmentButton(page)).toHaveCount(0);
    });

    await test.step("F3: round-up and exposures edit it without touching the pattern", async () => {
      const before = await readText();
      await ui.roundUpBox(page).click();
      await holds("roundUp", (m) => m.roundUp);
      await typeInto(ui.exposuresPerOffset(page), "2");
      const m = await holds("roundUp and 2 exposures", (m) => m.roundUp && m.exposuresPerOffset === 2 && m);
      expect(m.pattern).toEqual(before.imaging!.pattern);
      expect(rawSeeds((await readText()).text)).toEqual(rawSeeds(before.text));
    });
  } finally {
    await context.close();
  }
});

test("imaging offsets: the summary of an explicit shared generator", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const seeded = await test.step("seed: the all object and sky ×1 on one explicit list", () =>
    seed(odb, "shared explicit", grouped({
      generators: [{ enumerated: { values: [{ offset: offset(0, 0), guiding: "ENABLED" }, { offset: offset(5, 5), guiding: "DISABLED" }] } }],
      segments: [
        { generator: 0, purpose: "SKY", count: 1 },
        { generator: 0, purpose: "OBJECT" },
      ],
    })),
  );
  const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId);
  try {
    await test.step("F2: \"all\" and \"guiding per offset\"", async () => {
      await expect(ui.patternSummaryNote(page)).toBeVisible();
      await expect(page.getByText("Sky × 1 · Explicit (#0) · guiding per offset", { exact: true })).toBeVisible();
      await expect(page.getByText("Object all · Explicit (#0) · guiding per offset", { exact: true })).toBeVisible();
    });
  } finally {
    await context.close();
  }
});

test("imaging offsets: an API sky bracket edits as rows", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const seeded = await test.step("seed: sky ×2, object, sky ×2 on three unseeded generators", () =>
    seed(odb, "bracket", grouped({
      generators: [RANDOM_5, RANDOM_5, RANDOM_5],
      segments: [
        { generator: 1, purpose: "SKY", count: 2 },
        { generator: 0, purpose: "OBJECT" },
        { generator: 2, purpose: "SKY", count: 2 },
      ],
    })),
  );
  const { holds, readText } = reader(odb, seeded);
  const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId);
  try {
    await test.step("F4: three rows; editing one keeps every ODB seed", async () => {
      await expect(ui.segmentRows(page)).toHaveCount(3);
      for (const [i, purpose] of ["Sky", "Object", "Sky"].entries()) {
        await expect(ui.dropdownLabel(ui.segmentPurpose(page, i))).toHaveText(purpose);
      }
      const before = await readText();
      await ui.segmentSettingsButton(page, 0).click();
      await typeInto(ui.generatorField(page, 0, "random-size"), "9");
      const m = await holds("the first sky at size 9", (m) => gen(m, 0).random?.size.arcseconds === 9 && m);
      expect(m.pattern.segments.map((s) => s.generator)).toEqual(before.imaging!.pattern.segments.map((s) => s.generator));
      expect(m.pattern.generators.map((g) => g.random?.size.arcseconds)).toEqual([5, 9, 5]);
      expect(rawSeeds((await readText()).text)).toEqual(rawSeeds(before.text));
    });
  } finally {
    await context.close();
  }
});

test("imaging offsets: the positions plot agrees with the ODB's sequence", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const seeded = await test.step("seed: 3×3 grid object, one uniform sky, 9 exposures", () =>
    seed(odb, "plot", grouped({
      generators: [FIXED_GRID, UNIFORM_SKY],
      segments: [
        { generator: 0, purpose: "OBJECT" },
        { generator: 1, purpose: "SKY", count: 1 },
      ],
    }), { requirements: imagingRequirements(timeAndCount(9)) }),
  );
  const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId);
  try {
    await test.step("P2: the dialog counts equal the ODB's distinct offsets", async () => {
      type Steps = { steps: { stepConfig: { stepType: string }; telescopeConfig: { offset: Offset; purpose: string } }[] };
      const science = await eventually("the ODB's sequence", async () => {
        const data = await odb.run<{ executionConfig: { gmosNorth: { science: { nextAtom: Steps | null; possibleFuture: Steps[]; hasMore: boolean } | null } | null } | null }>(
          imagingSequenceOffsets({ observationId: seeded.observationId }),
        ).catch(() => undefined);
        return data?.executionConfig?.gmosNorth?.science ?? undefined;
      }, polling);
      expect(science.hasMore).toBe(false);
      const steps = [science.nextAtom, ...science.possibleFuture]
        .flatMap((a) => a?.steps ?? [])
        .filter((s) => s.stepConfig.stepType === "SCIENCE");
      const distinct = (purpose: string) =>
        new Set(steps.filter((s) => s.telescopeConfig.purpose === purpose).map((s) => `${s.telescopeConfig.offset.p.arcseconds},${s.telescopeConfig.offset.q.arcseconds}`)).size;
      const [odbScience, odbSky] = [distinct("OBJECT"), distinct("SKY")];
      expect([odbScience, odbSky]).toEqual([9, 1]);

      await ui.patternPlotButton(page).click();
      const dialog = ui.offsetsDialog(page);
      await expect(dialog.getByRole("heading", { name: `Science (${odbScience})` })).toBeVisible();
      await expect(dialog.getByRole("heading", { name: `Sky (${odbSky})` })).toBeVisible();
      await expect(dialog).toContainText("Segment 1");
      await expect(dialog).toContainText("Segment 2");
      await expect(dialog).not.toContainText("signal to noise");
      await closeDialog(page);
    });

    await test.step("P4: a row's plot shows only its segment", async () => {
      await ui.segmentPlotButton(page, 1).click();
      const dialog = ui.offsetsDialog(page);
      await expect(dialog).toContainText("Offsets of segment 2");
      await expect(dialog.getByRole("heading", { name: "Sky (1)" })).toBeVisible();
      await expect(dialog.getByRole("heading", { name: /^Science/ })).toHaveCount(0);
      await closeDialog(page);
    });
  } finally {
    await context.close();
  }
});

test("imaging offsets: too many positions disable the plot", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const seeded = await test.step("seed: random object, 20000 exposures", () =>
    seed(odb, "too many", grouped({
      generators: [RANDOM_5],
      segments: [{ generator: 0, purpose: "OBJECT" }],
    }), { requirements: imagingRequirements(timeAndCount(20_000)) }),
  );
  const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId);
  try {
    await test.step("P5: disabled, with the limit in the tooltip; the ODB has the same limit", async () => {
      await expect(ui.patternPlotButton(page)).toBeDisabled();
      expect(await tooltipOf(page, ui.patternPlotButton(page))).toBe("Too many positions to show, the limit is 10000");
      const refusal = await eventually("the ODB to refuse the sequence", async () => {
        try {
          await odb.run(imagingSequenceOffsets({ observationId: seeded.observationId }));
          return undefined;
        } catch (error) {
          const message = String(error);
          return message.includes("offset pattern") ? message : undefined;
        }
      }, polling);
      expect(refusal).toContain("The offset pattern takes more than 10000 positions.");
    });
  } finally {
    await context.close();
  }
});

test("imaging offsets: switching variant and reverting keep the pattern", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const pattern = {
    generators: [FIXED_GRID, UNIFORM_SKY],
    segments: [
      { generator: 0, purpose: "OBJECT" },
      { generator: 1, purpose: "SKY", count: 1 },
    ],
  };
  const seeded = await test.step("seed: two rows, round-up, decreasing order, binning 4", () =>
    seed(odb, "variants", gmosNorth({ grouped: { pattern, roundUp: true, order: "DECREASING" } }, { explicitBin: "FOUR" })),
  );
  const { holds, current } = reader(odb, seeded);
  const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId);
  try {
    const initial = await current();

    await test.step("G1: Grouped → Interleaved keeps pattern and round-up", async () => {
      await pick(page, ui.variantType(page), "Interleaved");
      await expect(ui.dropdownRoot(page, "wavelength-order")).toHaveCount(0);
      await expect(ui.segmentRows(page)).toHaveCount(2);
      const m = await holds("an interleaved variant", (m) => m.variant?.interleaved && m);
      expect(m.pattern).toEqual(initial.pattern);
      expect(m.roundUp).toBe(true);
    });

    await test.step("G2: Interleaved → Grouped keeps them, order INCREASING", async () => {
      await pick(page, ui.variantType(page), "Grouped");
      const m = await holds("a grouped variant", (m) => m.variant?.grouped && m);
      expect(m.variant?.grouped?.order).toBe("INCREASING");
      expect(m.pattern).toEqual(initial.pattern);
      expect(m.roundUp).toBe(true);
    });

    await test.step("G4: reverting the customizations resets binning, leaves the pattern", async () => {
      // A customized mode offers "Revert Customizations"; both buttons run revertCustomizations.
      await ui.revertCustomizationsButton(page).click();
      const m = await holds("no explicit binning", (m) => m.explicitBin === null && m);
      expect(m.pattern).toEqual(initial.pattern);
      expect(m.roundUp).toBe(true);
    });
  } finally {
    await context.close();
  }
});

test("imaging offsets: leaving MOS pre-imaging starts from the default pattern", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const seeded = await test.step("seed: pre-imaging variant", () =>
    seed(odb, "pre-imaging", gmosNorth({ preImaging: { offset1: offset(1, 1) } })),
  );
  const { holds } = reader(odb, seeded);
  const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId, ui.mosPreImagingBox);
  try {
    await test.step("G3: unchecking MOS Pre-imaging", async () => {
      await expect(ui.checkboxInput(page, "mos-pre-imaging")).toBeChecked();
      await ui.mosPreImagingBox(page).click();
      await expect(ui.segmentRows(page)).toHaveCount(1);
      const m = await holds("a grouped variant", (m) => m.variant?.grouped && m);
      expect(m.pattern.segments).toEqual([{ generator: 0, purpose: "OBJECT", count: null, guiding: "ENABLED" }]);
      expect(m.pattern.generators.map((g) => g.generatorType)).toEqual(["NONE"]);
      expect(m.roundUp).toBe(false);
    });
  } finally {
    await context.close();
  }
});

const INSTRUMENTS = [
  {
    path: "H1",
    name: "Flamingos 2",
    observingMode: { flamingos2Imaging: { variant: { grouped: {} }, filters: [{ filter: "H" }] } },
    requirements: imagingRequirements({ signalToNoise: { value: 50, at: { nanometers: 1650 } } }),
    target: "nearIrFaint" as const,
    edit: "add",
  },
  {
    path: "H2",
    name: "GNIRS",
    observingMode: { gnirsImaging: { variant: { grouped: {} }, filters: [{ filter: "K" }], camera: "SHORT_BLUE" } },
    requirements: imagingRequirements({ signalToNoise: { value: 50, at: { nanometers: 2200 } } }),
    target: "nearIr" as const,
    edit: "random",
  },
  {
    path: "H3",
    name: "SCORPIO",
    observingMode: { scorpioImaging: {} },
    requirements: imagingRequirements(SCORPIO_EXPOSURE),
    target: "optical" as const,
    edit: "add",
  },
];

for (const instrument of INSTRUMENTS) {
  test(`imaging offsets: ${instrument.name} imaging uses the same editor`, async ({ browser }) => {
    test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");
    const odb = new StandardSession(pi!).client();
    const seeded = await test.step(`seed: ${instrument.name} imaging`, () =>
      seed(odb, instrument.name, instrument.observingMode, {
        requirements: instrument.requirements,
        target: instrument.target,
      }),
    );
    const { holds } = reader(odb, seeded);
    const { context, page } = await openObservation(browser, pi!, seeded.programId, seeded.observationId);
    try {
      await test.step(`${instrument.path}: a segment edit and round-up reach the ODB`, async () => {
        if (instrument.name === "SCORPIO") await expect(ui.exposuresPerOffset(page)).toHaveCount(0);
        if (instrument.edit === "add") {
          await ui.addSegmentButton(page).click();
          await holds("two segments", (m) => m.pattern.segments.length === 2);
        } else {
          await pick(page, ui.segmentType(page, 0), "Random");
          await holds("a seeded random generator", (m) => isClientSeed(genAt(m, 0).random?.seed));
        }
        await ui.roundUpBox(page).click();
        await holds("roundUp true", (m) => m.roundUp);
      });
    } finally {
      await context.close();
    }
  });
}

test("imaging offsets: a read-only CoI cannot edit the pattern", async ({ browser }) => {
  test.skip(!pi || !coi, "needs TEST_PI and TEST_COI — run stack/scripts/create-standard-users.sh");
  const odb = new StandardSession(pi!).client();
  const coiOdb = new StandardSession(coi!).client();
  const seeded = await test.step("seed: two rows, TEST_COI as a read-only CoI", async () => {
    const created = await seed(odb, "read-only", grouped({
      generators: [FIXED_GRID, UNIFORM_SKY],
      segments: [
        { generator: 0, purpose: "OBJECT" },
        { generator: 1, purpose: "SKY", count: 1 },
      ],
    }));
    // The ODB refuses to link a user it has never seen; any call by the user introduces it.
    await coiOdb.run(observationImaging(created));
    const added = await odb.run<{ addProgramUser: { programUser: { id: string } } }>(
      addProgramUser({ programId: created.programId, role: "COI_RO" }),
    );
    await odb.run(linkUser({ programUserId: added.addProgramUser.programUser.id, userId: coi!.userId }));
    return created;
  });
  const { current, unchanged } = reader(odb, seeded);
  const { context, page } = await openObservation(browser, coi!, seeded.programId, seeded.observationId);
  try {
    await test.step("I1: every control is disabled, the plot still opens", async () => {
      const before = await current();
      for (const i of [0, 1]) {
        await expect(ui.segmentPurpose(page, i)).toHaveClass(/p-disabled/);
        await expect(ui.segmentType(page, i)).toHaveClass(/p-disabled/);
        await expect(ui.segmentCount(page, i)).toBeDisabled();
        for (const action of ["up", "down", "duplicate", "remove"] as const) {
          await expect(ui.segmentAction(page, i, action)).toBeDisabled();
        }
      }
      await expect(ui.addSegmentButton(page)).toBeDisabled();
      await expect(ui.checkboxInput(page, "round-up")).toBeDisabled();
      await expect(ui.exposuresPerOffset(page)).toBeDisabled();
      await ui.patternPlotButton(page).click();
      await expect(ui.offsetsDialog(page).getByRole("heading", { name: /^Science/ })).toBeVisible();
      await closeDialog(page);
      await unchanged(before);
    });
  } finally {
    await context.close();
  }
});
