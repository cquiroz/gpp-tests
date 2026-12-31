import type { Locator, Page } from "@playwright/test";

/**
 * Every Explore selector the journey uses, in one file.
 *
 * Explore ships `data-testid` attributes as of lucuma-apps `data-testid-contract`
 * (wayfinder ticket 029): 18 of the 23 ids the ask asked for, written as literals at each
 * element. There is no manifest, no `/testids.json` and no check in lucuma-apps CI — those
 * were declined — so nothing upstream fails when an id is removed; a red run here on a
 * `getByTestId` is the signal.
 *
 * The obs-badge subtitle ids (items 2–6) were not shipped, so those four locators below
 * still read CSS classes; they are used only by the parked scenario 4 of the journey.
 */

/** Login dialog: "Login with ORCID" | "Continue as Guest" (allowGuest = true). */
export const guestLoginButton = (page: Page): Locator =>
  page.getByTestId("ui-login-guest");

/**
 * Proof that the logged-in shell rendered. Both websockets (ODB and prefs) must have
 * connected before Explore renders anything past the spinner, so the obs tree's "Obs"
 * button appearing is also proof the prefs service is reachable.
 */
export const obsTreeAddObservationButton = (page: Page): Locator =>
  page.getByTestId("explore-obs-tree-add-obs");

/**
 * The signed-in identity shown in the toolbar — "Guest User" for guests, the ORCID
 * given/family name for standard users (fabricated ones included). The id locates the
 * element; `name` is still matched, so the assertion remains "this identity is shown",
 * not merely "some name is shown".
 */
export const toolbarUserLabel = (page: Page, name: RegExp): Locator =>
  page.getByTestId("explore-topbar-user").filter({ hasText: name });

/**
 * The toolbar menu holding "Manage Programs". An icon button with no accessible name,
 * addressed positionally until the ids landed; this was the ask's worst case.
 */
export const mainMenuButton = (page: Page): Locator =>
  page.getByTestId("explore-topbar-menu");

/**
 * Opened by {@link mainMenuButton}; siblings are About Explore, Recent Progs, Login, Logout.
 *
 * The one id not read through `getByTestId`: PrimeReact's menu model carries no `data-*`,
 * so lucuma-react added a plain `id` that renders as the `<li id>` (`TopBar.scala`).
 */
export const managePrograms = (page: Page): Locator =>
  page.locator("#explore-menu-manage-programs");

/** The "Proposals & Programs" dialog. */
export const programsDialog = (page: Page): Locator =>
  page.getByTestId("explore-programs-dialog");

/**
 * Either shell Explore can land on after login, as one locator.
 *
 * With no program id in the URL, Explore branches on what the user can see (lucuma-apps
 * `explore/app/.../ExploreLayout.scala`, the `optProgramId.fold` case): a user who can see
 * *no* programs gets one auto-created and is routed to it — the obs tree — while a user who
 * can see some gets the Proposals & Programs popup. Which branch an identity takes is a
 * property of the ODB's contents, not of the kind of user, so any wait for "the shell is
 * up" has to accept both. Both are past the spinner, and Explore renders nothing past it
 * until the ODB *and* prefs websockets connect, so either branch proves the whole stack.
 *
 * The `.first()` disambiguates the union — strict mode fails an `.or()` that resolves to
 * both — rather than picking an element by position.
 */
export const loggedInLanding = (page: Page): Locator =>
  programsDialog(page).or(obsTreeAddObservationButton(page)).first();

/**
 * Footer button of that dialog. Labelled "Proposal", but it calls `createProgram` with
 * SET = null and attaches no proposal (research §1).
 */
export const createProgramButton = (page: Page): Locator =>
  page.getByTestId("explore-programs-create");

/**
 * The dialog row for one program, matched on the entity id the row carries — so the
 * assertion is "this exact program is listed", not "some row appeared". The testid is
 * static and `data-program-id` holds the id, which is how the ask asked for repeated
 * elements so the id list could stay a closed set rather than a pattern.
 */
export const programRow = (page: Page, programId: string): Locator =>
  page
    .getByTestId("explore-programs-row")
    .and(page.locator(`[data-program-id="${programId}"]`));

/**
 * Opens a program and closes the dialog. Creating a program leaves the dialog up — and its
 * modal mask swallows every click behind it — so the journey must come through here before it
 * can touch the observation tree. The current program's own Select is disabled.
 */
export const selectProgramButton = (page: Page, programId: string): Locator =>
  programRow(page, programId).getByTestId("explore-programs-select");

/**
 * Opens the "Add Target" dialog from the target tile.
 *
 * The id is on the `<div>` wrapping the split button, because PrimeReact puts unknown props
 * on the wrapper rather than the button inside it — so the click needs the inner `<button>`.
 * Note `TargetTable.scala` only renders this branch when the target list is *empty*; a
 * scenario adding a second target will need an id Explore does not ship yet (ticket 029).
 */
export const addTargetButton = (page: Page): Locator =>
  page.getByTestId("explore-target-add").locator("button").first();

/**
 * Inside that dialog, alongside a Simbad-backed "Name" search box and "Target of
 * Opportunity". This is the no-catalog path v1 requires: it creates a target immediately with
 * placeholder coordinates, which the journey then overwrites with the fixture (spec §5).
 */
export const emptySiderealTargetItem = (page: Page): Locator =>
  page.getByTestId("explore-target-add-empty-sidereal");

/* ── Top bar: role switch ───────────────────────────────────────────────────────────── */

/**
 * The role dropdown beside the user name (`RoleSwitch.scala`), rendered only when the JWT
 * lists other roles — a single-role user has no dropdown at all, so its presence is itself
 * the assertion that Explore read `otherRoles` from the token. It is a PrimeReact
 * `FormDropdown` with a plain `id`, which PrimeReact puts on the dropdown's read-only
 * `<input>`: its `value` is the current role's name ("PI", "Staff"), which is what
 * {@link roleSwitchValue} reads. The input sits in a hidden-accessible wrapper, so clicks go
 * to the dropdown's root (`data-pc-name="dropdown"`), the element that owns the pointer
 * events; the options open in an overlay, addressed by role and the role's name.
 */
export const roleSwitch = (page: Page): Locator =>
  page.locator('[data-pc-name="dropdown"]:has(#role-selector-switch)');

export const roleSwitchValue = (page: Page): Locator => page.locator("#role-selector-switch");

/** The toast Explore raises when a deep link names a reference the ODB cannot resolve. */
export const unknownReferenceToast = (page: Page): Locator =>
  page.getByText(/reference .* does not exist/i);

/* ── Proposals (tests/COVERAGE.md "Proposals") ──────────────────────────────────────── */

/**
 * Submit and retract, from `ProposalSubmissionBar.scala`. Each is rendered only in the state
 * where it applies — Submit while NOT_SUBMITTED, Retract while SUBMITTED — so asserting that
 * one has replaced the other is a cleaner check of the transition than reading a status label.
 *
 * Submit carries `disabled = … || hasProposalErrors || isDueDeadline || !canSubmit`: a
 * disabled button means the ODB has rejected something about the proposal, not that the click
 * failed. {@link proposalErrors} is where that shows up.
 */
export const submitProposalButton = (page: Page): Locator =>
  page.getByTestId("explore-proposal-submit");

export const retractProposalButton = (page: Page): Locator =>
  page.getByTestId("explore-proposal-retract");

/**
 * Two fields of the proposal editor that *echo what the fixture set through the API* — so
 * asserting them proves the editor rendered and that it is showing this proposal, not merely
 * that some form appeared.
 *
 * Band 3 is a dropdown and its id sits on the PrimeReact wrapper (`modifiers = …`), so the
 * value assertion has to reach the input inside it. Title takes a trailing `TagMod`, which
 * lands on the `<input>` itself, so its id is directly the field.
 */
export const proposalBand3Field = (page: Page): Locator =>
  page.getByTestId("explore-proposal-band3").locator("input");

export const proposalTitleField = (page: Page): Locator =>
  page.getByTestId("explore-proposal-title");

/** The partner-splits editor's heading (`ProposalDetailsTile.scala`, a `<label>`). */
export const proposalPartnersLabel = (page: Page): Locator =>
  page.getByTestId("explore-proposal-partners");

/**
 * The tile listing why a proposal cannot be submitted.
 *
 * The ODB's messages stay matched as text, because the text *is* what the scenario checks;
 * the id only scopes the check to this tile, so the same words elsewhere on the page cannot
 * satisfy it.
 */
export const proposalErrors = (page: Page): Locator =>
  page.getByTestId("explore-proposal-errors");

/* ── Observation configuration (wayfinder ticket 031) ─────────────────────────────────
 *
 * The Configuration tile's mode picker (BasicConfigurationPanel), shown while an observation
 * has no observing mode, and the Sequence tile. Dropdown options are addressed by their
 * display label: they render in a PrimeReact overlay that carries no test ids, and the
 * labels are Explore's `Display` instances, not free copy.
 */

/** The "Mode" dropdown: Spectroscopy, Imaging, Visitor, Keck, Subaru. */
export const configModeDropdown = (page: Page): Locator =>
  page.getByTestId("explore-config-mode");

/** The instrument filter over the modes table ("All" when unset). */
export const configInstrumentDropdown = (page: Page): Locator =>
  page.getByTestId("explore-config-instrument");

/** An option in whichever dropdown overlay is open. */
export const dropdownOption = (page: Page, label: string): Locator =>
  page.getByRole("option", { name: label, exact: true });

/**
 * The enabled rows of the spectroscopy or imaging modes table for one instrument, and for
 * spectroscopy one focal plane (`FocalPlane.tag`: single_slit, ifu). Rows are virtualized,
 * so only the first screenful exists in the DOM — which is all the scenario uses.
 */
export const configModeRows = (
  page: Page,
  instrumentTag: string,
  focalPlane?: string,
): Locator =>
  page.locator(
    `[data-testid="explore-config-row"][data-instrument="${instrumentTag}"]` +
      (focalPlane ? `[data-focal-plane="${focalPlane}"]` : "") +
      ":not([disabled])",
  );

/** "Accept Configuration"; disabled until the ITC has answered for the selected row. */
export const configAcceptButton = (page: Page): Locator =>
  page.getByTestId("explore-config-accept");

/**
 * The visitor editor (AlienVisitorConfigEditor): no field has a default, and Accept stays
 * disabled until all six are set. `site` is a dropdown; the rest are text inputs.
 */
export const visitorField = (
  page: Page,
  field:
    | "site"
    | "name"
    | "central-wavelength"
    | "ags-diameter"
    | "science-fov-diameter"
    | "total-time",
): Locator => page.getByTestId(`explore-visitor-${field}`);

/** "Planned: …" in the Sequence tile title — present only once a time estimate exists. */
export const sequencePlannedTime = (page: Page): Locator =>
  page.getByTestId("explore-sequence-planned");

/** Step rows of the generated sequence (header rows excluded). */
export const sequenceSteps = (page: Page): Locator =>
  page.getByTestId("explore-sequence-step");

/* ── Observation badge: still on CSS classes ───────────────────────────────────────────
 *
 * Items 2–6 of the ask were not shipped, so these four keep the stylesheet handles they
 * always had. They are used only by the journey's scenario 4, which is skipped for that
 * reason (tickets 029 and 032); `obsBadgeAddDescription` is used by nothing at all.
 */

/**
 * The subtitle text on the observation card in the obs tree (ObsBadge).
 *
 * Display only — clicking it does nothing, because the badge as a whole is a navigation link.
 * Editing goes through {@link obsBadgeSubtitleEdit}.
 */
export const obsBadgeSubtitle = (page: Page): Locator =>
  page.locator(".obs-badge-subtitle");

/** Shown in place of the subtitle when an observation has none yet; opens the same editor. */
export const obsBadgeAddDescription = (page: Page): Locator =>
  page.getByRole("button", { name: /add description/i });

/**
 * The pencil button beside an existing subtitle — the only way to reopen the editor. It has
 * no accessible name (icon only) and sits next to a delete button whose class differs by one
 * word, so the class is the handle.
 */
export const obsBadgeSubtitleEdit = (page: Page): Locator =>
  page.locator("button.obs-badge-subtitle-edit");

/**
 * The input the ObsBadge swaps in once its label is clicked.
 *
 * Addressed by class because that is the only stable handle: the element has no accessible
 * name and React gives it a generated id (`_r_9_`).
 */
export const obsBadgeSubtitleInput = (page: Page): Locator =>
  page.locator("input.obs-badge-subtitle-input");

/**
 * The help sidebar (`ExploreLayout.scala`: a PrimeReact Sidebar carrying `explore-help-sidebar`),
 * which `HelpBody.scala` fills with a markdown page the *browser* fetches from
 * raw.githubusercontent.com/gemini-hlsw/explore-help-docs — so a spec that asserts the page's
 * content is not hermetic. The "Getting Started" button shows `getting-started.md`, F1 and `?`
 * show `shortcuts.md`; Escape (the sidebar's default) and the title's own button close it.
 */
export const helpSidebar = (page: Page): Locator => page.locator(".explore-help-sidebar");

/** The fetched page's title, which is how the two help pages tell apart. */
export const helpHeading = (page: Page, title: RegExp): Locator =>
  helpSidebar(page).locator(".markdown-body h1").filter({ hasText: title });

/** The close button in the help's title bar; staff also get an edit link before it. */
export const helpCloseButton = (page: Page): Locator =>
  helpSidebar(page).locator(".explore-help-title button").last();

/** The toolbar's "Getting Started" button (`TopBar.scala`), rendered only while the preference says Shown. */
export const gettingStartedButton = (page: Page): Locator =>
  page.getByRole("button", { name: "Getting Started" });

/**
 * "User Preferences" in the toolbar menu, for standard users only (`TopBar.scala` leaves it
 * out for guests). PrimeReact menu items carry no test id; the label is the handle.
 */
export const userPreferencesMenuItem = (page: Page): Locator =>
  page.getByRole("menuitem", { name: "User Preferences" });

/**
 * The "Show/Hide Getting Started" checkbox of User Preferences. PrimeReact puts the id on the
 * checkbox's wrapper, not on the `<input>`, which is what check and uncheck need.
 */
export const guideButtonToggle = (page: Page): Locator =>
  page.locator('#explore-guide-button input[type="checkbox"]');

/** The highlighted option of the wavelength-units SelectButton in User Preferences. */
export const wavelengthUnitsSelected = (page: Page): Locator =>
  page.locator("#wavelength-units [aria-pressed='true'], #wavelength-units .p-highlight").first();

/** The toast the `y` shortcut raises, naming the copied observation. */
export const copiedObservationToast = (page: Page, observationId: string): Locator =>
  page.getByText(new RegExp(`Copied observation\\(s\\).*${observationId}`));

/**
 * The undo and redo buttons of the obs tree toolbar (`UndoButtons.scala`, one global stack
 * per program, so an edit made in any tile is undone from here). Icon-only PrimeReact
 * buttons with a hover tooltip and no accessible name, hence the positional pair.
 */
export const undoButton = (page: Page): Locator =>
  page.locator(".tree-toolbar .lucuma-ui-buttons-undo button").nth(0);
export const redoButton = (page: Page): Locator =>
  page.locator(".tree-toolbar .lucuma-ui-buttons-undo button").nth(1);

/**
 * A constraint dropdown of the Constraints tile (`ConstraintsPanel.scala`: `image-quality`,
 * `cloud-extinction`, `water-vapor`, `sky-background`). The id sits on PrimeReact's hidden
 * input, which its visible label covers, so the click goes to the dropdown root.
 */
export const constraintDropdown = (page: Page, id: string): Locator =>
  page.locator(`#${id}`).locator("xpath=ancestor::div[contains(@class,'p-dropdown')][1]");
export const dropdownLabel = (dropdown: Locator): Locator => dropdown.locator(".p-dropdown-label");
export const dropdownItems = (page: Page): Locator =>
  page.locator(".p-dropdown-panel .p-dropdown-item");

/** The target name field of the target editor (`SearchForm.scala`, id `search`). */
export const targetNameInput = (page: Page): Locator => page.locator("#search");

/**
 * A grid tile by its title (`Tile.scala`); the tile id is only a React key, so the title
 * text is the handle. Minimize/restore is one button that swaps its icon (`compress` when
 * open, `expand` when minimized); the resize handle is react-resizable's corner.
 */
export const tile = (page: Page, title: RegExp): Locator =>
  page.locator(".react-grid-item").filter({
    has: page.locator(".explore-tile-title-text", { hasText: title }),
  });
export const tileStateButton = (tile: Locator): Locator => tile.locator(".explore-tile-state-button");
export const tileStateIcon = (tile: Locator): Locator => tileStateButton(tile).locator("svg");
export const tileResizeHandle = (tile: Locator): Locator => tile.locator(".react-resizable-handle");

/** The Observations Summary table's "Columns" menu and its per-column checkbox labels. */
export const columnsButton = (page: Page): Locator =>
  page.getByRole("button", { name: "Columns" });
export const columnToggle = (page: Page, columnId: string): Locator =>
  page.locator(`.pl-checkbox-with-label label[for="${columnId}"]`);
export const summaryTableHeader = (page: Page, label: RegExp): Locator =>
  page.locator(".observations-summary-table th").filter({ hasText: label });

/** Footer button of User Preferences that deletes every stored grid layout row. */
export const resetTileLayoutsButton = (page: Page): Locator =>
  page.getByRole("button", { name: "Reset Tile Layouts" });

/** A PrimeReact dropdown by the id of its hidden input, addressed at its clickable root. */
export const dropdownRoot = (page: Page, id: string): Locator =>
  page.locator(`#${id}`).locator("xpath=ancestor::div[contains(@class,'p-dropdown')][1]");

/**
 * Staff-only obs tree button that creates a daytime calibration observation
 * (`ObsTree.scala`, GMOS North by default). Icon only, so the id is the handle.
 */
export const addDaytimeCalibrationButton = (page: Page): Locator =>
  page.getByTestId("explore-obs-tree-add-daytime-cal");

/**
 * The Daytime Calibration tile (`DaytimeConfigurationTile.scala`): the instrument dropdown
 * (`daytime-cal-instrument`), the "calibration set" add button and the per-cell ids of the
 * sets table (`daytime-cal-set-<column>-<row>`, columns `kind`, `count`, `exposure`, ...).
 */
export const daytimeCalInstrument = (page: Page): Locator =>
  dropdownRoot(page, "daytime-cal-instrument");
export const addCalibrationSetButton = (page: Page): Locator =>
  page.getByRole("button", { name: "calibration set" });
export const calibrationSetCell = (page: Page, column: string, row: number): Locator =>
  page.locator(`#daytime-cal-set-${column}-${row}`);

/**
 * An obs tree card by the observation id it shows (`ObsBadge.scala`), and its "Duplicate"
 * button (icon only, tooltip "Duplicate"), the one path that opens the sequence copy dialog.
 */
export const obsBadge = (page: Page, observationId: string): Locator =>
  page.locator(".obs-badge").filter({ hasText: observationId });
export const duplicateObservationButton = (badge: Locator): Locator =>
  badge.locator(".obs-clone-button");

/** The sequence copy dialog (`SequenceCopyDialog.scala`) and its four footer buttons. */
export const sequenceCopyDialog = (page: Page): Locator =>
  page.getByTestId("explore-sequence-copy-dialog");
export const sequenceCopyChoice = (
  page: Page,
  choice: "generate-new" | "pending-steps" | "all-steps" | "cancel",
): Locator => page.getByTestId(`explore-sequence-copy-${choice}`);

/**
 * The Program Details tile's two time tables (`TimeAwardTable.scala`,
 * `TimeAccountingTable.scala`), both plain PrimeTables in document order; rows by label.
 */
export const timeAwardTable = (page: Page): Locator =>
  page.locator(".program-details-tile .program-tab-table").nth(0);
export const timeAccountingTable = (page: Page): Locator =>
  page.locator(".program-details-tile .program-tab-table").nth(1);
export const tableRow = (table: Locator, label: RegExp): Locator =>
  table.locator("tr").filter({ hasText: label });

/* ── Observation lifecycle (obs badge ids) ─────────────────────────────────────────── */

/**
 * The obs tree card of one observation, matched on the id the card carries, so the
 * assertion is "this exact observation is listed".
 */
export const obsBadgeById = (page: Page, observationId: string): Locator =>
  page
    .getByTestId("explore-obs-badge")
    .and(page.locator(`[data-obs-id="${observationId}"]`));

/** Delete opens a confirmation; Duplicate clones at once unless the sequence is materialized. */
export const obsBadgeDelete = (badge: Locator): Locator =>
  badge.getByTestId("explore-obs-badge-delete");
export const obsBadgeDuplicate = (badge: Locator): Locator =>
  badge.getByTestId("explore-obs-badge-duplicate");

/**
 * The workflow state dropdown. The id is on its wrapper span; the label shows the state's
 * name ("Defined", "Inactive"), and only valid transitions are offered as options.
 */
export const obsBadgeState = (badge: Locator): Locator =>
  badge.getByTestId("explore-obs-badge-state");
export const obsBadgeStateLabel = (badge: Locator): Locator =>
  obsBadgeState(badge).locator(".p-dropdown-label");

/** The accept button of the "Observations delete" confirmation (`ObsTree.scala`). */
export const confirmDeleteButton = (page: Page): Locator =>
  page.getByRole("button", { name: "Yes, delete" });

/**
 * An option in the open dropdown overlay only. The state dropdown also renders a hidden
 * native `<select>` whose current option has the same name, which {@link dropdownOption}
 * would match too.
 */
export const dropdownPanelOption = (page: Page, label: string): Locator =>
  page.locator(".p-dropdown-panel").getByRole("option", { name: label, exact: true });

/* ── Constraints and scheduling windows ───────────────────────────────────────────────
 *
 * The Constraints tile's fields carry plain element ids (`ConstraintsPanel.scala`): the
 * four condition dropdowns (see {@link constraintDropdown}), `ertype` for the elevation
 * range type, and `minam`/`maxam` or `minha`/`maxha` for its limits. The Scheduling tile
 * (`SchedulingWindowsTile.scala`) has ids on its editor fields too; the add button, the
 * rows and their delete buttons got test ids with the obs badge ones.
 */

/** A text field by its element id; FormInputTextView puts the id on the `<input>`. */
export const formInput = (page: Page, id: string): Locator => page.locator(`input#${id}`);

/** The label of a radio button or checkbox, which is where a click lands reliably. */
export const labelFor = (page: Page, id: string): Locator => page.locator(`label[for="${id}"]`);

export const addTimingWindowButton = (page: Page): Locator =>
  page.getByTestId("explore-scheduling-add-window");
export const timingWindowRows = (page: Page): Locator =>
  page.getByTestId("explore-scheduling-window-row");
export const timingWindowDelete = (row: Locator): Locator =>
  row.getByTestId("explore-scheduling-window-delete");

/** A PrimeReact checkbox's `<input>`; its id sits on the wrapper, so a `label[for]` click misses. */
export const checkboxInput = (page: Page, id: string): Locator =>
  page.locator(`#${id} input[type="checkbox"]`);

/** The Scheduling tile's empty state shows this button instead of the windows table. */
export const addFirstTimingWindowButton = (page: Page): Locator =>
  page.getByTestId("explore-scheduling-add-first-window");

/** "Windows (N)" above the table; the count is the assertion. */
export const timingWindowsHeading = (page: Page): Locator =>
  page.getByTestId("explore-scheduling-windows-heading");

/** The repeat period field, found by its element id. */
export const repeatPeriodInput = (page: Page): Locator => page.locator("input#repeat-period");

/**
 * The time field inside an open date picker's calendar (`DatePicker24HTime.scala`). Every
 * picker uses the same id, and only the open one renders it. Typing the time is the way past
 * the picker's min/max date, which clamps the day but not the hour.
 */
export const pickerTimeInput = (page: Page): Locator => page.locator("input#obs-time-input");

/** The Import Timing Windows dialog (`TimingWindowsImportDialog.scala`) and its controls. */
export const importTimingWindowsButton = (page: Page): Locator =>
  page.getByTestId("explore-scheduling-import-windows");
export const importDialog = (page: Page): Locator =>
  page.getByRole("dialog", { name: "Import Timing Windows" });
export const importText = (page: Page): Locator => page.getByTestId("explore-scheduling-import-text");
export const importConfirm = (page: Page): Locator =>
  page.getByTestId("explore-scheduling-import-confirm");
export const importAdd = (page: Page): Locator => page.getByTestId("explore-scheduling-import-add");
export const importReplace = (page: Page): Locator =>
  page.getByTestId("explore-scheduling-import-replace");
export const importCancel = (page: Page): Locator =>
  page.getByTestId("explore-scheduling-import-cancel");
/** The hidden file input behind "Read File"; it has an id, no testid. */
export const importFileInput = (page: Page): Locator => page.locator("#timing-windows-import-file");
export const importPreviewRows = (page: Page): Locator =>
  page.getByTestId("explore-scheduling-import-preview-row");
export const importErrorItems = (page: Page): Locator =>
  page.getByTestId("explore-scheduling-import-error");

/** Export opens a popup menu whose items have no testid, so they are found by label. */
export const exportTimingWindowsButton = (page: Page): Locator =>
  page.getByTestId("explore-scheduling-export-windows");
export const exportMenuItem = (page: Page, label: string): Locator =>
  page.getByRole("menuitem", { name: label });

/** The Scheduling tab's groups of observations sharing scheduling constraints. */
export const schedulingGroups = (page: Page): Locator =>
  page.getByTestId("explore-scheduling-group");

/** The warning the tile shows when it edits several observations and some are completed. */
export const sharedEditWarning = (page: Page): Locator =>
  page.getByTestId("explore-scheduling-shared-edit-warning");

/* ── SCORPIO long slit (ScorpioLongSlitConfigPanel.scala) ─────────────────────────────
 *
 * The numeric inputs are found by their stable element ids; everything else by testid.
 * The offsets editor's testids are shared with GNIRS, F2 and IGRINS-2.
 */
export const scorpioFpu = (page: Page): Locator => page.getByTestId("explore-scorpio-fpu");
export const scorpioRepeats = (page: Page): Locator => page.locator("#scorpio-repeats");
export type ScorpioChannel = "g" | "r" | "i" | "z";
export const scorpioExposureTime = (page: Page, channel: ScorpioChannel): Locator =>
  page.locator(`#scorpio-${channel}ExposureTime`);
export const scorpioExposureCount = (page: Page, channel: ScorpioChannel): Locator =>
  page.locator(`#scorpio-${channel}ExposureCount`);
/** The × a clearable field shows while it holds a value. */
export const clearButtonOf = (page: Page, field: Locator): Locator =>
  page.locator(".p-inputgroup").filter({ has: field }).locator(".pl-blended-addon.pi-times");
/** "Exposure Mode": every other mode shows it; SCORPIO forces time and count. */
export const scorpioExposureModeDropdowns = (page: Page): Locator =>
  page.locator("[id^=scorpio-][id$=ExposureMode]");
export const scorpioTimelineCaption = (page: Page): Locator =>
  page.getByTestId("explore-scorpio-timeline-caption");

/** The Spatial Offsets preset dropdown ("Custom" when the pattern matches no preset). */
export const offsetPresetDropdown = (page: Page): Locator =>
  page.getByTestId("explore-offsets-preset");
/** The "customized" diamond next to the preset dropdown; clicking it restores the defaults. */
export const offsetsCustomizedAddon = (page: Page): Locator =>
  page.getByTestId("explore-offsets-customized").locator(".fa-layers");
export const offsetP = (page: Page, row: number): Locator => page.locator(`#explicit-offsets-${row}-p`);
export const offsetQ = (page: Page, row: number): Locator => page.locator(`#explicit-offsets-${row}-q`);
export const offsetRows = (page: Page): Locator => page.getByTestId("explore-offsets-row");
const offsetRow = (page: Page, row: number): Locator =>
  page.locator(`[data-testid="explore-offsets-row"][data-offset-row="${row}"]`);
export const offsetGuidingToggle = (page: Page, row: number): Locator =>
  offsetRow(page, row).getByTestId("explore-offsets-guiding");
export const offsetRemove = (page: Page, row: number): Locator =>
  offsetRow(page, row).getByTestId("explore-offsets-remove");
export const offsetAdd = (page: Page): Locator => page.getByTestId("explore-offsets-add");

export const revertConfigurationButton = (page: Page): Locator =>
  page.getByTestId("explore-config-revert-configuration");
export const revertCustomizationsButton = (page: Page): Locator =>
  page.getByTestId("explore-config-revert-customizations");
/** "Choose existing observing mode..." in the Configuration tile's title. */
export const configTitleModeSelector = (page: Page): Locator =>
  page.getByTestId("explore-config-existing-mode");
export const configTitleModeOptions = (page: Page): Locator =>
  page.locator(".explore-tile-title-config-selector-panel .p-dropdown-item");

/* ── Imaging offset pattern (ImagingPatternEditor.scala) ──────────────────────────────
 *
 * One row per segment, numbered from 0 in the ids (`offset-segment-<i>-purpose/-type/-count`,
 * generator fields `offset-segment-<i>-generator-<field>`) and from 1 on screen. Rows, their
 * buttons, "Add segment" and the summary carry `explore-offset-segment-*` and
 * `explore-imaging-pattern-summary` testids (lucuma-apps #2270); the purpose and guide cells
 * have none and go by position in the row.
 */
export const segmentRows = (page: Page): Locator => page.getByTestId("explore-offset-segment-row");
export const segmentRow = (page: Page, i: number): Locator =>
  segmentRows(page).filter({ has: page.locator(`#offset-segment-${i}-purpose`) });
/** A row's cells: settings, purpose, type, count, guide, buttons, then the open settings. */
const segmentCell = (page: Page, i: number, cell: number): Locator =>
  segmentRow(page, i).locator(":scope > div").nth(cell);
export const segmentPurpose = (page: Page, i: number): Locator =>
  dropdownRoot(page, `offset-segment-${i}-purpose`);
export const segmentPurposeCell = (page: Page, i: number): Locator => segmentCell(page, i, 1);
export const segmentType = (page: Page, i: number): Locator =>
  dropdownRoot(page, `offset-segment-${i}-type`);
export const segmentCount = (page: Page, i: number): Locator =>
  page.locator(`input#offset-segment-${i}-count`);
export const segmentGuideCell = (page: Page, i: number): Locator => segmentCell(page, i, 4);
export const segmentGuideToggle = (page: Page, i: number): Locator =>
  segmentGuideCell(page, i).locator(".p-togglebutton");
/** The "1", "2"… button that opens a row's generator settings. */
export const segmentSettingsButton = (page: Page, i: number): Locator =>
  segmentRow(page, i).getByTestId("explore-offset-segment-settings");
export type SegmentAction = "up" | "down" | "duplicate" | "remove";
/** Icon-only buttons with a hover tooltip and no name; the plot button before them has a testid. */
export const segmentAction = (page: Page, i: number, action: SegmentAction): Locator =>
  segmentRow(page, i).getByTestId(`explore-offset-segment-${action}`);
export const segmentPlotButton = (page: Page, i: number): Locator =>
  segmentRow(page, i).getByTestId("explore-imaging-segment-offsets");
export const generatorField = (page: Page, i: number, field: string): Locator =>
  page.locator(`input#offset-segment-${i}-generator-${field}`);
export const generatorDropdown = (page: Page, i: number, field: string): Locator =>
  dropdownRoot(page, `offset-segment-${i}-generator-${field}`);
/** The explicit offsets list inside an open row, with the `explore-offsets-*` testids. */
export const segmentOffsetRows = (page: Page, i: number): Locator =>
  segmentRow(page, i).getByTestId("explore-offsets-row");
export const segmentOffsetGuiding = (page: Page, i: number, row: number): Locator =>
  segmentRow(page, i)
    .locator(`[data-testid="explore-offsets-row"][data-offset-row="${row}"]`)
    .getByTestId("explore-offsets-guiding");
export const segmentOffsetRemove = (page: Page, i: number, row: number): Locator =>
  segmentRow(page, i)
    .locator(`[data-testid="explore-offsets-row"][data-offset-row="${row}"]`)
    .getByTestId("explore-offsets-remove");
export const segmentOffsetAdd = (page: Page, i: number): Locator =>
  segmentRow(page, i).getByTestId("explore-offsets-add");
export const addSegmentButton = (page: Page): Locator => page.getByTestId("explore-offset-segment-add");
export const segmentsFooter = (page: Page): Locator => page.locator(".explore-offset-segments-footer");
export const patternSummaryNote = (page: Page): Locator =>
  page.getByTestId("explore-imaging-pattern-summary").getByText("Segments of this offset pattern share a generator.");
/** The whole-pattern plot button by the title; the rows' plot buttons have their own testid. */
export const patternPlotButton = (page: Page): Locator => page.getByTestId("explore-imaging-offsets");
export const offsetsDialog = (page: Page): Locator => page.locator(".p-dialog").filter({ hasText: /Offsets/ });
export const roundUpBox = (page: Page): Locator => page.locator("#round-up");
export const exposuresPerOffset = (page: Page): Locator => page.locator("input#exposures-per-offset");
export const variantType = (page: Page): Locator => dropdownRoot(page, "variant-type");
export const mosPreImagingBox = (page: Page): Locator => page.locator("#mos-pre-imaging");

/* ── GMOS long slit (GmosSpectroscopyPanel.scala, shared by North and South) ───────────
 *
 * Fields by their stable element ids; dropdowns at their clickable root. The edit-state
 * buttons, the customized addon and the panel headers have no testid yet (upstream asks in
 * `.scratch/explore-e2e-gmos-long-slit/paths.md`), so they go by text or by class.
 */
export type GmosDropdownId =
  | "grating"
  | "filter"
  | "fpu"
  | "explicitXBin"
  | "explicitYBin"
  | "explicitReadMode"
  | "explicitRoi"
  | "acq-explicit-roi"
  | "acq-explicit-filter"
  | "gmosSpectroscopyExposureMode"
  | "gmosAcqExposureMode"
  | "nod-and-shuffle-preset";
export const gmosDropdown = (page: Page, id: GmosDropdownId): Locator => dropdownRoot(page, id);
export const gmosInput = (page: Page, id: string): Locator => page.locator(`input#${id}`);
export const customizeButton = (page: Page): Locator => page.getByTestId("explore-config-customize");
export const advancedCustomizationButton = (page: Page): Locator =>
  page.getByTestId("explore-config-advanced-customization");
/** The ⚠ a customized field carries; clicking it reverts the field when the user may. */
export const customizedAddon = (page: Page, id: string): Locator =>
  page
    .locator(".p-inputgroup")
    .filter({ has: page.locator(`#${id}`) })
    .getByTestId("explore-config-customized");
const PANEL_HEADER_IDS = {
  Acquisition: "explore-config-acquisition-header",
  "Nod & Shuffle": "explore-config-nod-and-shuffle-header",
} as const;
/** A toggleable panel of the configuration form ("Acquisition", "Nod & Shuffle"). */
export const configPanel = (page: Page, title: string): Locator =>
  page
    .locator(".p-panel")
    .filter({ has: page.getByTestId(PANEL_HEADER_IDS[title as keyof typeof PANEL_HEADER_IDS]) });
export const panelToggler = (panel: Locator): Locator => panel.locator(".p-panel-toggler");
export const nodAndShuffleStep = (page: Page): Locator => page.locator("#nod-and-shuffle-step");
export const electronicOffsettingBox = (page: Page): Locator =>
  page.locator("#nod-and-shuffle-electronic-offsetting");
/** The accept button of Explore's "delete the customized sequence" confirmation. */
export const confirmContinueButton = (page: Page): Locator =>
  page.getByRole("button", { name: "Yes, continue" });
