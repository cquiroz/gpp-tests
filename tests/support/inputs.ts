import { expect, type Locator, type Page } from "@playwright/test";
import * as ui from "./selectors.js";

/** Picks an option other than the one shown and returns its label. */
export async function pickAnotherOption(page: Page, dropdown: Locator): Promise<string> {
  const shown = (await ui.dropdownLabel(dropdown).innerText()).trim();
  await dropdown.click();
  const other = ui.dropdownItems(page).filter({ hasNotText: shown }).last();
  const picked = (await other.innerText()).trim();
  await other.click();
  await expect(ui.dropdownLabel(dropdown)).toHaveText(picked);
  return picked;
}

/**
 * Real keystrokes over a selected value. Explore's fields run an input mask (Inputmask),
 * which `fill` bypasses: it sets the value in one go and the mask can rewrite it.
 */
export async function typeInto(field: Locator, value: string): Promise<void> {
  await field.click();
  await field.press("ControlOrMeta+a");
  await field.pressSequentially(value);
  await field.press("Tab");
}
