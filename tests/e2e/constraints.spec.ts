import { expect, test } from "@playwright/test";
import {
  createObservation,
  createProgram,
  createTarget,
  observationScheduling as observationSchedulingQuery,
} from "../../lib/odb-operations.js";
import { pickAnotherOption, typeInto } from "../support/inputs.js";
import { eventually } from "../support/odb.js";
import * as ui from "../support/selectors.js";
import { StandardSession, loadStandardUser } from "../support/standard-users.js";

/**
 * The Constraints tile of one observation, as a PI. Every edit is read back from the ODB
 * (`observationScheduling`), so the check is that Explore sent the change, not only that the
 * field shows it. The Scheduling tile has its own spec, `scheduling-windows.spec.ts`.
 *
 * The condition dropdowns pick whichever option differs from the one shown, as
 * `undo-redo.spec.ts` does, so the test does not depend on Explore's display labels.
 */

const pi = loadStandardUser("TEST_PI");
const polling = { timeoutMs: 60_000, intervalMs: 1_000 };

interface Scheduling {
  constraintSet: {
    imageQuality: string;
    cloudExtinction: string;
    skyBackground: string;
    waterVapor: string;
    elevationRange: {
      airMass: { min: number; max: number } | null;
      hourAngle: { minHours: number; maxHours: number } | null;
    };
  };
}

test("constraints edited in Explore reach the ODB", async ({ browser }) => {
  test.skip(!pi, "no fabricated standard users — run stack/scripts/create-standard-users.sh");

  const odb = new StandardSession(pi!).client();

  const { programId, observationId } = await test.step("seed: one observation on one target", async () => {
    const program = await odb.run<{ createProgram: { program: { id: string } } }>(
      createProgram({ name: `gpp-tests constraints ${Date.now()}` }),
    );
    const programId = program.createProgram.program.id;
    const target = await odb.run<{ createTarget: { target: { id: string } } }>(
      createTarget({ programId, name: "constraints target" }),
    );
    const created = await odb.run<{ createObservation: { observation: { id: string } } }>(
      createObservation({ programId, targetIds: [target.createTarget.target.id], subtitle: "constraints" }),
    );
    return { programId, observationId: created.createObservation.observation.id };
  });

  const read = async () =>
    (await odb.run<{ observation: Scheduling }>(observationSchedulingQuery({ observationId }))).observation;
  const odbHolds = async <T>(description: string, check: (s: Scheduling) => T | undefined) => {
    let last: Scheduling | undefined;
    try {
      return await eventually(`the ODB to hold ${description}`, async () => check((last = await read())), polling);
    } catch (error) {
      throw new Error(`${(error as Error).message}; last read: ${JSON.stringify(last)}`);
    }
  };

  const context = await browser.newContext();
  await new StandardSession(pi!).inject(context);
  const page = await context.newPage();

  try {
    await page.goto(`/${programId}/observation/${observationId}`);
    await expect(ui.constraintDropdown(page, "image-quality")).toBeVisible({ timeout: 120_000 });

    await test.step("each condition dropdown changes its ODB value", async () => {
      const fields = [
        ["image-quality", "imageQuality"],
        ["cloud-extinction", "cloudExtinction"],
        ["water-vapor", "waterVapor"],
        ["sky-background", "skyBackground"],
      ] as const;
      for (const [id, key] of fields) {
        const before = (await read()).constraintSet[key];
        await pickAnotherOption(page, ui.constraintDropdown(page, id));
        await odbHolds(`a new ${key}`, (s) => (s.constraintSet[key] !== before ? true : undefined));
      }
    });

    await test.step("air mass limits typed in reach the ODB", async () => {
      await typeInto(ui.formInput(page, "minam"), "1.2");
      await typeInto(ui.formInput(page, "maxam"), "1.8");
      await odbHolds("air mass 1.2–1.8", (s) => {
        const am = s.constraintSet.elevationRange.airMass;
        return am && Number(am.min) === 1.2 && Number(am.max) === 1.8 ? true : undefined;
      });
    });

    await test.step("switching to hour angle replaces the air mass range", async () => {
      await pickAnotherOption(page, ui.dropdownRoot(page, "ertype"));
      await odbHolds("an hour angle range", (s) =>
        s.constraintSet.elevationRange.hourAngle && !s.constraintSet.elevationRange.airMass ? true : undefined,
      );
      await typeInto(ui.formInput(page, "minha"), "-2");
      await typeInto(ui.formInput(page, "maxha"), "3");
      await odbHolds("hour angle −2 to 3", (s) => {
        const ha = s.constraintSet.elevationRange.hourAngle;
        return ha && Number(ha.minHours) === -2 && Number(ha.maxHours) === 3 ? true : undefined;
      });
    });
  } finally {
    await context.close();
  }
});
