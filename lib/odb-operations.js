/**
 * The one source of truth for every ODB GraphQL document the suites issue.
 *
 * Shared by the Playwright journey (read-back assertions, spec §5) and the k6 suites
 * (scenario variants + the read mix, spec §5/§6), so a schema change breaks one file.
 * Every document and every variable payload is validated against the vendored
 * `schema/OdbSchema.graphql` in `odb-operations.test.js`, and `tools/verify-operations.js`
 * replays them against a live stack during boot.
 *
 * Pure and dependency-free: k6 imports this module directly.
 *
 * @typedef {{operationName: string, query: string, variables: Record<string, unknown>}} Operation
 */

/**
 * v1 target: hardcoded coordinates, no catalog lookup (spec §5). M1 (the Crab Nebula) is
 * a real, always-resolvable position, which keeps the fixture recognisable in the UI.
 */
export const TEST_TARGET = {
  name: "GPP Test Star (gpp-tests)",
  sidereal: {
    ra: { hms: "05:34:31.940" },
    dec: { dms: "+22:00:52.20" },
    epoch: "J2000.000",
  },
  sourceProfile: {
    point: {
      bandNormalized: {
        sed: { stellarLibrary: "O5_V" },
        // A brightness is what makes the ITC solvable; an empty list yields no results.
        brightnesses: [{ band: "R", value: 15, units: "VEGA_MAGNITUDE" }],
      },
    },
  },
};

/**
 * The proposal fixture.
 *
 * Relative to today rather than hardcoded, and both directions are forced:
 *
 *  - the semester cannot be far future. The ODB refuses one beyond the current year + 1
 *    ("The maximum semester is capped at the current year +1"), so a fixed date would have
 *    worked until it didn't;
 *  - the submission deadline must not have passed, or Explore keeps both Submit and Retract
 *    disabled (`ProposalSubmissionBar.scala`: `isDueDeadline`).
 *
 * Next year's A semester satisfies both whenever the suite runs, and its February-July active
 * period is what a real A semester spans. `US` is an ordinary Gemini partner, and the category
 * is arbitrary but has to be a real `TacCategory`.
 */
const CALL_YEAR = new Date().getUTCFullYear() + 1;

export const TEST_CALL = {
  semester: `${CALL_YEAR}A`,
  activeStart: `${CALL_YEAR}-02-01`,
  activeEnd: `${CALL_YEAR}-07-31`,
  deadline: `${CALL_YEAR}-01-15T00:00:00Z`,
  partner: "US",
  category: "SMALL_BODIES",
  // Requested explicitly rather than derived. Left unset, the ask is the sum of the
  // program's observation estimates — zero for a program with no observations — and Explore
  // keeps "Submit Proposal" disabled while the proposal has errors
  // (ProposalSubmissionBar.scala: `disabled = … || hasProposalErrors || …`). Setting it makes
  // the fixture submittable without also building an observation and waiting on obscalc.
  timeRequestHours: 5,
};

/** Central wavelength shared by the observing mode and the science requirements. */
const CENTRAL_WAVELENGTH = { nanometers: 500 };

/**
 * A minimal, valid GMOS North long-slit configuration (spec §5 scenario 3).
 *
 * No order-blocking filter by default, and that is load-bearing: verified against the live
 * ITC, an r' filter (passband ~550-700 nm) combined with this fixture's 500 nm central
 * wavelength blocks the light entirely, and the ITC rejects the observation with
 * "Insufficient signal at 500.0 nm with this configuration". No brightness or signal-to-noise
 * value rescues it, so the calculated-results assertion — the whole point of scenario 3 —
 * could never pass. Unfiltered also keeps the fixture valid if the wavelength changes.
 *
 * If you do pass a filter, match it to the wavelength: g' for ~500 nm, r' for ~630 nm.
 *
 * @param {{grating?: string, filter?: string, fpu?: string, centralWavelength?: Record<string, number>}} [overrides]
 */
export function gmosNorthLongSlit(overrides = {}) {
  /** @type {Record<string, unknown>} */
  const mode = {
    grating: overrides.grating ?? "R831_G5302",
    fpu: overrides.fpu ?? "LONG_SLIT_0_50",
    centralWavelength: overrides.centralWavelength ?? CENTRAL_WAVELENGTH,
  };
  if (overrides.filter) mode.filter = overrides.filter;
  return { gmosNorthLongSlit: mode };
}

/**
 * Science requirements that give the ITC something to solve: signal-to-noise at the
 * observing wavelength. Without these, `execution.digest` has no sequence to estimate.
 */
export function spectroscopyRequirements() {
  return {
    exposureTimeMode: {
      signalToNoise: { value: 100, at: CENTRAL_WAVELENGTH },
    },
    spectroscopy: {
      wavelength: CENTRAL_WAVELENGTH,
      resolution: 1000,
      focalPlane: "SINGLE_SLIT",
    },
  };
}

// ---------------------------------------------------------------------------
// Mutations (spec §5 scenarios 2–4)
// ---------------------------------------------------------------------------

/**
 * @param {{name?: string}} args
 * @returns {Operation}
 */
export function createProgram({ name }) {
  return {
    operationName: "CreateProgram",
    query: `mutation CreateProgram($input: CreateProgramInput!) {
  createProgram(input: $input) {
    program { id name existence }
  }
}`,
    // Explore's own create button passes SET = null; an empty name would be rejected.
    variables: { input: { SET: name ? { name } : null } },
  };
}

/**
 * The shape `createTarget` sends: a name, a sidereal position and a source profile.
 * @typedef {{name: string, sidereal: {ra: {hms: string}, dec: {dms: string}, epoch: string}, sourceProfile: Record<string, unknown>}} TargetFixture
 */

/**
 * `target` replaces the v1 fixture — the observing-modes scenario passes one per instrument
 * family (`MODE_TARGETS` in observing-modes.js).
 *
 * @param {{programId: string, name?: string, target?: TargetFixture}} args
 * @returns {Operation}
 */
export function createTarget({ programId, name, target = TEST_TARGET }) {
  return {
    operationName: "CreateTarget",
    query: `mutation CreateTarget($input: CreateTargetInput!) {
  createTarget(input: $input) {
    target { id name }
  }
}`,
    variables: {
      input: {
        programId,
        SET: { ...target, name: name ?? target.name },
      },
    },
  };
}

/**
 * Science requirements default to `spectroscopyRequirements()` whenever a mode is given, which
 * suits the v1 GMOS long-slit fixture only; imaging and near-IR modes pass their own. Passing
 * requirements without a mode is what the browser half of the observing-modes scenario does:
 * Explore then offers the modes that satisfy them.
 *
 * @param {{programId: string, targetIds?: string[], subtitle?: string, observingMode?: Record<string, unknown>, scienceRequirements?: Record<string, unknown>}} args
 * @returns {Operation}
 */
export function createObservation({
  programId,
  targetIds,
  subtitle,
  observingMode,
  scienceRequirements,
}) {
  /** @type {Record<string, unknown>} */
  const SET = {};
  if (subtitle) SET.subtitle = subtitle;
  if (targetIds?.length) SET.targetEnvironment = { asterism: targetIds };
  if (observingMode) SET.observingMode = observingMode;
  if (scienceRequirements) SET.scienceRequirements = scienceRequirements;
  else if (observingMode) SET.scienceRequirements = spectroscopyRequirements();

  return {
    operationName: "CreateObservation",
    query: `mutation CreateObservation($input: CreateObservationInput!) {
  createObservation(input: $input) {
    observation { id title subtitle observingMode { mode } }
  }
}`,
    variables: {
      input: {
        programId,
        SET: Object.keys(SET).length > 0 ? SET : null,
      },
    },
  };
}

/**
 * Edit + read-back in one round trip: `updateObservations` echoes the updated rows.
 * @param {{observationId: string, subtitle: string}} args
 * @returns {Operation}
 */
export function updateObservationSubtitle({ observationId, subtitle }) {
  return {
    operationName: "UpdateObservationSubtitle",
    query: `mutation UpdateObservationSubtitle($input: UpdateObservationsInput!) {
  updateObservations(input: $input) {
    observations { id subtitle }
  }
}`,
    variables: {
      input: { SET: { subtitle }, WHERE: { id: { EQ: observationId } } },
    },
  };
}

/**
 * Turn a target created by Explore's "Empty Sidereal Target" action into the v1 fixture:
 * hardcoded coordinates (no Simbad) and a brightness the ITC can work with.
 *
 * @param {{targetId: string}} args
 * @returns {Operation}
 */
export function updateTargetToTestTarget({ targetId }) {
  return {
    operationName: "UpdateTargetToTestTarget",
    query: `mutation UpdateTargetToTestTarget($input: UpdateTargetsInput!) {
  updateTargets(input: $input) {
    targets {
      id
      name
      sidereal { ra { hms } dec { dms } epoch }
    }
  }
}`,
    variables: {
      input: { SET: { ...TEST_TARGET }, WHERE: { id: { EQ: targetId } } },
    },
  };
}

/**
 * Attach an observing mode (and the science requirements it needs) to one observation.
 * @param {{observationId: string, observingMode: Record<string, unknown>}} args
 * @returns {Operation}
 */
export function setObservingMode({ observationId, observingMode }) {
  return {
    operationName: "SetObservingMode",
    query: `mutation SetObservingMode($input: UpdateObservationsInput!) {
  updateObservations(input: $input) {
    observations {
      id
      instrument
      observingMode {
        gmosNorthLongSlit {
          grating
          filter
          fpu
          centralWavelength { nanometers }
        }
      }
    }
  }
}`,
    variables: {
      input: {
        SET: {
          observingMode,
          scienceRequirements: spectroscopyRequirements(),
        },
        WHERE: { id: { EQ: observationId } },
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Reads — named and shaped after the queries Explore actually issues (spec §5)
// ---------------------------------------------------------------------------

/**
 * @param {{offset?: string|null, includeDeleted?: boolean}} args
 * @returns {Operation}
 */
export function programs({ offset = null, includeDeleted = true }) {
  return {
    operationName: "AllPrograms",
    query: `query AllPrograms($OFFSET: ProgramId, $includeDeleted: Boolean!) {
  programs(OFFSET: $OFFSET, includeDeleted: $includeDeleted) {
    matches {
      id
      name
      description
      type
      existence
      proposalStatus
      reference { label }
      pi { user { id } }
    }
    hasMore
  }
}`,
    variables: { OFFSET: offset, includeDeleted },
  };
}

/**
 * @param {{programId: string}} args
 * @returns {Operation}
 */
export function programDetails({ programId }) {
  return {
    operationName: "ProgramDetails",
    query: `query ProgramDetails($programId: ProgramId!) {
  program(programId: $programId) {
    id
    name
    description
    type
    existence
    proposalStatus
    pi { user { id } }
    users { user { id } role }
    reference { label }
  }
}`,
    variables: { programId },
  };
}

/**
 * Gives a program an engineering reference (`G-2026A-ENG-GMOSN-01`), which also gives each
 * of its observations one (`…-0001`). Staff-only. Explore's deep links resolve these labels
 * (`ProgramReferenceResolver.scala`, `ObsReferenceResolver.scala`), so this is the fixture
 * step the deep-links scenario needs; nothing in Explore mints a program reference.
 *
 * Engineering rather than science on purpose: the ODB formats a *science* reference only
 * once the proposal is accepted (`format_program_reference` in lucuma-odb migration V0860:
 * `ptype = 'science' AND proposal_status = 'accepted'`), so a science label would need the
 * whole proposal lifecycle plus a staff acceptance. An engineering reference is minted on the
 * spot from a semester and an instrument, and Explore's router treats every reference type
 * alike.
 * @param {{programId: string, semester: string, instrument?: string}} args
 * @returns {Operation}
 */
export function setProgramReference({ programId, semester, instrument = "GMOS_NORTH" }) {
  return {
    operationName: "SetProgramReference",
    query: `mutation SetProgramReference($input: SetProgramReferenceInput!) {
  setProgramReference(input: $input) {
    reference { label }
  }
}`,
    variables: {
      input: { programId, SET: { engineering: { semester, instrument } } },
    },
  };
}

/**
 * The lookup Explore's `/G-2026A-0001-Q` route performs (`ResolveProgramReference`): the
 * program behind a reference label, or null when there is none.
 * @param {{programReference: string}} args
 * @returns {Operation}
 */
export function programByReference({ programReference }) {
  return {
    operationName: "ProgramByReference",
    query: `query ProgramByReference($programReference: ProgramReferenceLabel!) {
  program(programReference: $programReference) {
    id
    reference { label }
  }
}`,
    variables: { programReference },
  };
}

/**
 * The lookup Explore's `/G-2026A-0001-Q-0001` route performs (`ResolveObsReference`): the
 * observation and its program behind a reference label, or null.
 * @param {{observationReference: string}} args
 * @returns {Operation}
 */
export function observationByReference({ observationReference }) {
  return {
    operationName: "ObservationByReference",
    query: `query ObservationByReference($observationReference: ObservationReferenceLabel!) {
  observation(observationReference: $observationReference) {
    id
    reference { label }
    program { id }
  }
}`,
    variables: { observationReference },
  };
}

/**
 * The heavy one: Explore drains this loop on every program open.
 * @param {{programId: string, offset?: string|null}} args
 * @returns {Operation}
 */
export function observations({ programId, offset = null }) {
  return {
    operationName: "AllProgramObservations",
    query: `query AllProgramObservations($WHERE: WhereObservation, $OFFSET: ObservationId) {
  observations(WHERE: $WHERE, OFFSET: $OFFSET) {
    matches {
      ...observationFields
    }
    hasMore
  }
}

${OBSERVATION_FRAGMENT()}`,
    variables: { WHERE: { program: { id: { EQ: programId } } }, OFFSET: offset },
  };
}

/**
 * Single-observation read-back used after every mutating step of the journey.
 * @param {{observationId: string}} args
 * @returns {Operation}
 */
export function observation({ observationId }) {
  return {
    operationName: "ObservationReadBack",
    query: `query ObservationReadBack($observationId: ObservationId!) {
  observation(observationId: $observationId) {
    ...observationFields
  }
}

${OBSERVATION_FRAGMENT()}`,
    variables: { observationId },
  };
}

/**
 * The ITC/obscalc liveness check (spec §5 scenario 3): the workflow state and the
 * execution digest are produced by the obscalc worker, the ITC results by ITC.
 * `itc: false` drops the ITC results, which the ODB refuses for a mode without an ITC (SCORPIO).
 * @param {{observationId: string, itc?: boolean}} args
 * @returns {Operation}
 */
export function observationCalculated({ observationId, itc = true }) {
  return {
    operationName: "ObservationCalculated",
    query: `query ObservationCalculated($observationId: ObservationId!, $includeItc: Boolean!) {
  observation(observationId: $observationId) {
    id
    workflow {
      calculationState
      value { state }
    }
    execution {
      digest {
        calculationState
        value {
          estimate {
            setupCount
            total { program { seconds } nonCharged { seconds } total { seconds } }
          }
          science { observeClass atomCount }
        }
      }
    }
    itc @include(if: $includeItc) {
      itcType
    }
  }
}`,
    variables: { observationId, includeItc: itc },
  };
}

/**
 * Which observing mode an observation carries, whatever the mode — `mode` is generic, unlike
 * the per-instrument branches of `observingMode`. The observing-modes scenario reads it back
 * after Explore's Accept Configuration, and for visitor/exchange it is the whole assertion.
 *
 * @param {{observationId: string}} args
 * @returns {Operation}
 */
export function observationMode({ observationId }) {
  return {
    operationName: "ObservationMode",
    query: `query ObservationMode($observationId: ObservationId!) {
  observation(observationId: $observationId) {
    id
    instrument
    observingMode { mode instrument }
  }
}`,
    variables: { observationId },
  };
}

const SCORPIO_ETM = "timeAndCount { time { seconds } count at { nanometers } }";
const SLIT_TELESCOPE_CONFIGS = `offsetMode
  alongSlit { q { arcseconds } guiding }
  toSky { offset { p { arcseconds } q { arcseconds } } guiding }`;

const SCORPIO_LONG_SLIT_FIELDS = `fpu
      channelSelection
      repeats
      g { ${SCORPIO_ETM} }
      r { ${SCORPIO_ETM} }
      i { ${SCORPIO_ETM} }
      z { ${SCORPIO_ETM} }
      defaultTelescopeConfigs { ${SLIT_TELESCOPE_CONFIGS} }
      explicitTelescopeConfigs { ${SLIT_TELESCOPE_CONFIGS} }`;

/**
 * A SCORPIO long slit observation's mode, as Explore's configuration panel edits it.
 * @param {{observationId: string}} args
 * @returns {Operation}
 */
export function observationScorpio({ observationId }) {
  return {
    operationName: "ObservationScorpio",
    query: `query ObservationScorpio($observationId: ObservationId!) {
  observation(observationId: $observationId) {
    id
    observingMode {
      mode
      scorpioLongSlit {
      ${SCORPIO_LONG_SLIT_FIELDS}
      }
    }
  }
}`,
    variables: { observationId },
  };
}

/**
 * Edit + read-back of a SCORPIO long slit mode: `scorpioLongSlit` is a `ScorpioLongSlitInput`.
 * The ODB answers an observation the caller may not edit with an empty list, not an error.
 * @param {{observationId: string, scorpioLongSlit: Record<string, unknown>}} args
 * @returns {Operation}
 */
export function setScorpioLongSlit({ observationId, scorpioLongSlit }) {
  return {
    operationName: "SetScorpioLongSlit",
    query: `mutation SetScorpioLongSlit($input: UpdateObservationsInput!) {
  updateObservations(input: $input) {
    observations {
      id
      observingMode {
        mode
        scorpioLongSlit {
        ${SCORPIO_LONG_SLIT_FIELDS}
        }
      }
    }
  }
}`,
    variables: {
      input: {
        SET: { observingMode: { scorpioLongSlit } },
        WHERE: { id: { EQ: observationId } },
      },
    },
  };
}

const OFFSET = "{ p { arcseconds } q { arcseconds } }";
const IMAGING_PATTERN = `pattern {
        generators {
          generatorType
          enumerated { values { offset ${OFFSET} guiding purpose } }
          random { size { arcseconds } center ${OFFSET} seed count }
          spiral { size { arcseconds } center ${OFFSET} seed }
          uniform { cornerA ${OFFSET} cornerB ${OFFSET} }
          fixedGrid { shape stepP { arcseconds } stepQ { arcseconds } center ${OFFSET} }
        }
        segments { generator purpose count guiding }
      }`;
const IMAGING_VARIANT = `variant {
      variantType
      grouped { order ${IMAGING_PATTERN} roundUp exposuresPerOffset }
      interleaved { ${IMAGING_PATTERN} roundUp exposuresPerOffset }
      preImaging { exposuresPerOffset }
    }`;

/** The imaging modes whose Explore panel edits an offset pattern (`ImagingPatternEditor.scala`). */
export const IMAGING_MODES = ["gmosNorthImaging", "gmosSouthImaging", "flamingos2Imaging", "gnirsImaging", "scorpioImaging"];

/**
 * The offset pattern of an imaging observation, for one imaging mode: asking for every mode at
 * once makes the ODB build a query several times larger. Random and spiral seeds are 64-bit: a
 * JSON parser in JavaScript rounds those above 2^53, so compare them on the raw response text.
 * @param {{observationId: string, mode: string}} args one of {@link IMAGING_MODES}
 * @returns {Operation}
 */
export function observationImaging({ observationId, mode }) {
  if (!IMAGING_MODES.includes(mode)) throw new Error(`not an imaging mode: ${mode}`);
  const fields =
    mode === "scorpioImaging"
      ? `${IMAGING_PATTERN} roundUp`
      : `${IMAGING_VARIANT}${mode === "gmosNorthImaging" ? " explicitBin" : ""}`;
  return {
    operationName: "ObservationImaging",
    query: `query ObservationImaging($observationId: ObservationId!) {
  observation(observationId: $observationId) {
    id
    observingMode {
      mode
      ${mode} { ${fields} }
    }
  }
}`,
    variables: { observationId },
  };
}

const OFFSET_STEPS = `steps { stepConfig { stepType } telescopeConfig { offset ${OFFSET} purpose guiding } }`;

/**
 * The offsets of a GMOS North imaging observation's science sequence, as the ODB expands its
 * pattern. Null with a `sequence_unavailable` error until the sequence can be generated.
 * @param {{observationId: string}} args
 * @returns {Operation}
 */
export function imagingSequenceOffsets({ observationId }) {
  return {
    operationName: "ImagingSequenceOffsets",
    query: `query ImagingSequenceOffsets($observationId: ObservationId!) {
  executionConfig(observationId: $observationId, futureLimit: 100) {
    gmosNorth {
      science { nextAtom { ${OFFSET_STEPS} } possibleFuture { ${OFFSET_STEPS} } hasMore }
    }
  }
}`,
    variables: { observationId },
  };
}

/**
 * The number of science steps the ODB generates for a SCORPIO observation.
 * @param {{observationId: string, futureLimit?: number}} args
 * @returns {Operation}
 */
export function scorpioScience({ observationId, futureLimit = 100 }) {
  return {
    operationName: "ScorpioScience",
    query: `query ScorpioScience($observationId: ObservationId!, $futureLimit: NonNegInt!) {
  executionConfig(observationId: $observationId, futureLimit: $futureLimit) {
    instrument
    scorpio {
      science {
        nextAtom { steps { id } }
        possibleFuture { steps { id } }
        hasMore
      }
    }
  }
}`,
    variables: { observationId, futureLimit },
  };
}

const ETM = `signalToNoise { value at { nanometers } }
      timeAndCount { time { seconds } count at { nanometers } }`;
const SPEC_OFFSET = "offset { p { arcseconds } q { arcseconds } } guiding explicitPurpose";

const GMOS_LONG_SLIT_FIELDS = `grating initialGrating
      filter initialFilter
      fpu initialFpu
      centralWavelength { nanometers } initialCentralWavelength { nanometers }
      exposureTimeMode { ${ETM} }
      explicitXBin defaultXBin explicitYBin defaultYBin
      explicitAmpReadMode defaultAmpReadMode explicitAmpGain defaultAmpGain
      explicitRoi defaultRoi
      explicitWavelengthDithers { nanometers } defaultWavelengthDithers { nanometers }
      defaultTelescopeConfigs { ${SLIT_TELESCOPE_CONFIGS} }
      explicitTelescopeConfigs { ${SLIT_TELESCOPE_CONFIGS} }
      acquisition {
        explicitFilter defaultFilter explicitRoi defaultRoi
        exposureTimeMode { ${ETM} }
      }
      nodAndShuffle {
        explicitTelescopeConfigA { ${SPEC_OFFSET} } defaultTelescopeConfigA { ${SPEC_OFFSET} }
        explicitTelescopeConfigB { ${SPEC_OFFSET} } defaultTelescopeConfigB { ${SPEC_OFFSET} }
        explicitUseElectronicOffsetting defaultUseElectronicOffsetting
        explicitShuffleOffset defaultShuffleOffset
        timePerPosition { seconds } explicitTimePerPosition { seconds } defaultTimePerPosition { seconds }
        shuffleCycles explicitShuffleCycles defaultShuffleCycles
      }`;

/** @param {"North" | "South"} site */
const gmosLongSlitField = (site) => `gmos${site}LongSlit`;

/**
 * A GMOS long slit observation's mode, every field Explore's configuration panel edits.
 * @param {{observationId: string, site?: "North" | "South"}} args
 * @returns {Operation}
 */
export function observationGmosLongSlit({ observationId, site = "North" }) {
  return {
    operationName: `ObservationGmos${site}LongSlit`,
    query: `query ObservationGmos${site}LongSlit($observationId: ObservationId!) {
  observation(observationId: $observationId) {
    id
    observingMode {
      mode
      ${gmosLongSlitField(site)} {
      ${GMOS_LONG_SLIT_FIELDS}
      }
    }
  }
}`,
    variables: { observationId },
  };
}

/**
 * Edit of a GMOS long slit mode: `mode` is a `GmosNorthLongSlitInput` or `GmosSouthLongSlitInput`.
 * @param {{observationId: string, site?: "North" | "South", mode: Record<string, unknown>}} args
 * @returns {Operation}
 */
export function setGmosLongSlit({ observationId, site = "North", mode }) {
  return {
    operationName: `SetGmos${site}LongSlit`,
    query: `mutation SetGmos${site}LongSlit($input: UpdateObservationsInput!) {
  updateObservations(input: $input) {
    observations {
      id
      observingMode {
        mode
        ${gmosLongSlitField(site)} {
        ${GMOS_LONG_SLIT_FIELDS}
        }
      }
    }
  }
}`,
    variables: {
      input: {
        SET: { observingMode: { [gmosLongSlitField(site)]: mode } },
        WHERE: { id: { EQ: observationId } },
      },
    },
  };
}

const GMOS_STEP_WAVELENGTH = "steps { instrumentConfig { gratingConfig { wavelength { nanometers } } } }";

/**
 * The grating wavelength of every GMOS science step the ODB generates: the central
 * wavelength plus each dither.
 * @param {{observationId: string, site?: "North" | "South", futureLimit?: number}} args
 * @returns {Operation}
 */
export function gmosScienceWavelengths({ observationId, site = "North", futureLimit = 100 }) {
  return {
    operationName: `Gmos${site}ScienceWavelengths`,
    query: `query Gmos${site}ScienceWavelengths($observationId: ObservationId!, $futureLimit: NonNegInt!) {
  executionConfig(observationId: $observationId, futureLimit: $futureLimit) {
    instrument
    gmos${site} {
      science {
        nextAtom { ${GMOS_STEP_WAVELENGTH} }
        possibleFuture { ${GMOS_STEP_WAVELENGTH} }
        hasMore
      }
    }
  }
}`,
    variables: { observationId, futureLimit },
  };
}

/**
 * Replaces a GMOS North observation's science sequence with one 60 s step, which materializes
 * it: Explore then asks before a configuration change deletes it. A PI may do this until the
 * observation is executed.
 * @param {{observationId: string, nanometers?: number}} args
 * @returns {Operation}
 */
export function replaceGmosNorthScience({ observationId, nanometers = 700 }) {
  return {
    operationName: "ReplaceGmosNorthScience",
    query: `mutation ReplaceGmosNorthScience($input: ReplaceGmosNorthSequenceInput!) {
  replaceGmosNorthSequence(input: $input) {
    sequence { steps { id } }
  }
}`,
    variables: {
      input: {
        observationId,
        sequenceType: "SCIENCE",
        sequence: [
          {
            steps: [
              {
                instrumentConfig: {
                  exposure: { seconds: 60 },
                  readout: { xBin: "ONE", yBin: "TWO", ampCount: "TWELVE", ampGain: "LOW", ampReadMode: "SLOW" },
                  dtax: "ZERO",
                  roi: "FULL_FRAME",
                  gratingConfig: { grating: "R831_G5302", order: "ONE", wavelength: { nanometers } },
                  fpu: { builtin: "LONG_SLIT_0_50" },
                },
                stepConfig: { science: true },
                telescopeConfig: { offset: { p: { arcseconds: 0 }, q: { arcseconds: 0 } }, guiding: "ENABLED" },
                observeClass: "SCIENCE",
              },
            ],
          },
        ],
      },
    },
  };
}

/**
 * Adds an unlinked program user in `role`; {@link linkUser} attaches a real user to it.
 * @param {{programId: string, role: string}} args
 * @returns {Operation}
 */
export function addProgramUser({ programId, role }) {
  return {
    operationName: "AddProgramUser",
    query: `mutation AddProgramUser($input: AddProgramUserInput!) {
  addProgramUser(input: $input) {
    programUser { id role }
  }
}`,
    variables: { input: { programId, role } },
  };
}

/**
 * @param {{programUserId: string, userId: string}} args
 * @returns {Operation}
 */
export function linkUser({ programUserId, userId }) {
  return {
    operationName: "LinkUser",
    query: `mutation LinkUser($input: LinkUserInput!) {
  linkUser(input: $input) {
    user { id role user { id } }
  }
}`,
    variables: { input: { programUserId, userId } },
  };
}

/**
 * @param {{programId: string, offset?: string|null}} args
 * @returns {Operation}
 */
export function targets({ programId, offset = null }) {
  return {
    operationName: "AllProgramTargets",
    query: `query AllProgramTargets($WHERE: WhereTarget, $OFFSET: TargetId) {
  targets(WHERE: $WHERE, OFFSET: $OFFSET) {
    matches {
      id
      name
      existence
      sidereal { ra { hms } dec { dms } epoch }
    }
    hasMore
  }
}`,
    variables: { WHERE: { program: { id: { EQ: programId } } }, OFFSET: offset },
  };
}

/**
 * Shaped after Explore's ObservationSubquery: the point of the read mix is to make the
 * server do the work it does for a real session, not to fetch the smallest possible row.
 */
function OBSERVATION_FRAGMENT() {
  return `fragment observationFields on Observation {
  id
  title
  subtitle
  existence
  instrument
  observationTime
  observationDuration { seconds }
  posAngleConstraint { mode angle { degrees } }
  targetEnvironment {
    asterism {
      id
      name
      sidereal { ra { hms } dec { dms } epoch }
    }
  }
  constraintSet {
    imageQuality
    cloudExtinction
    skyBackground
    waterVapor
    elevationRange {
      airMass { min max }
      hourAngle { minHours maxHours }
    }
  }
  scienceRequirements {
    exposureTimeMode { signalToNoise { value at { nanometers } } }
    spectroscopy { wavelength { nanometers } resolution focalPlane }
  }
  observingMode {
    gmosNorthLongSlit {
      grating
      filter
      fpu
      centralWavelength { nanometers }
    }
  }
}`;
}

/**
 * Proposals (tests/COVERAGE.md "Proposals"). Three things have to line up before the ODB will
 * accept a submission, and they are why this area needed the standard-user work first:
 *
 *  1. a **Call for Proposals** must exist, and only staff may create one
 *     (`createCallForProposals` is documented "Requires staff access");
 *  2. the proposal's type must match the call's — a queue proposal needs a
 *     REGULAR_SEMESTER call;
 *  3. `partnerSplits` must sum to 100 and `considerForBand3` must not be UNSET.
 *
 * @typedef {{semester: string, activeStart: string, activeEnd: string, deadline: string}} CallWindow
 */

/**
 * A Regular Semester call open to a single partner. Staff-only.
 *
 * @param {Partial<CallWindow>} [window]
 * @returns {Operation}
 */
export function createCallForProposals(window = {}) {
  return {
    operationName: "CreateCallForProposals",
    query: `mutation CreateCallForProposals($input: CreateCallForProposalsInput!) {
  createCallForProposals(input: $input) {
    callForProposals { id semester title existence }
  }
}`,
    variables: {
      input: {
        SET: {
          semester: window.semester ?? TEST_CALL.semester,
          activeStart: window.activeStart ?? TEST_CALL.activeStart,
          activeEnd: window.activeEnd ?? TEST_CALL.activeEnd,
          // The type is what a queue proposal has to match; REGULAR_SEMESTER is the
          // ordinary semester call and the only one a plain queue proposal may target.
          gemini: { type: "REGULAR_SEMESTER" },
          partners: [{ geminiPartner: TEST_CALL.partner }],
          // Must be in the future or a submission is refused as past the deadline.
          submissionDeadlineDefault: window.deadline ?? TEST_CALL.deadline,
        },
      },
    },
  };
}

/**
 * A submittable queue proposal: the call, a TAC category, a 100% partner split and a Band 3
 * decision. Anything missing here surfaces at submission time rather than here, so the
 * fixture sets all of it up front.
 *
 * @param {{programId: string, callId: string, partner?: string, category?: string}} args
 * @returns {Operation}
 */
export function createProposal({ programId, callId, partner, category }) {
  return {
    operationName: "CreateProposal",
    query: `mutation CreateProposal($input: CreateProposalInput!) {
  createProposal(input: $input) {
    proposal {
      category
      call { id semester }
      gemini {
        scienceSubtype
        ... on Queue {
          minPercentTime
          considerForBand3
          partnerSplits { partner percent }
        }
      }
    }
  }
}`,
    variables: {
      input: {
        programId,
        SET: {
          category: category ?? TEST_CALL.category,
          callId,
          explicitTimeRequest: { hours: TEST_CALL.timeRequestHours },
          gemini: {
            queue: {
              minPercentTime: 100,
              considerForBand3: "DO_NOT_CONSIDER",
              partnerSplits: [{ partner: partner ?? TEST_CALL.partner, percent: 100 }],
            },
          },
        },
      },
    },
  };
}

/**
 * Give a program an abstract — Explore's proposal validation reads it from the program's
 * `description` and refuses to submit without one ("Abstract is required.",
 * `explore/model/Proposal.scala`).
 *
 * @param {{programId: string, description: string}} args
 * @returns {Operation}
 */
export function setProgramDescription({ programId, description }) {
  return {
    operationName: "SetProgramDescription",
    query: `mutation SetProgramDescription($input: UpdateProgramsInput!) {
  updatePrograms(input: $input) {
    programs { id description }
  }
}`,
    variables: {
      input: {
        SET: { description },
        WHERE: { id: { EQ: programId } },
      },
    },
  };
}

/**
 * An observation's workflow state, with the reasons it is not further along.
 *
 * The ODB refuses a submission whose proposal "contains undefined observations", so a
 * proposal fixture has to wait for its observation to leave `UNDEFINED` — which happens once
 * the observation has a target, a configuration and everything else the ODB validates.
 * `validationErrors` is why this returns more than the state: when it does *not* advance, the
 * messages say what is missing, which is the difference between a five-second fix and an
 * afternoon.
 *
 * @param {{observationId: string}} args
 * @returns {Operation}
 */
export function observationWorkflow({ observationId }) {
  return {
    operationName: "ObservationWorkflow",
    query: `query ObservationWorkflow($observationId: ObservationId!) {
  observation(observationId: $observationId) {
    id
    workflow {
      calculationState
      value {
        state
        validationErrors { code messages }
      }
    }
  }
}`,
    variables: { observationId },
  };
}

const SCHEDULING_CONSTRAINTS_FIELDS = `schedulingConstraints {
      tooActivation
      schedulingMode
      timingWindows {
        inclusion
        startUtc
        end {
          ... on TimingWindowEndAt { atUtc }
          ... on TimingWindowEndAfter {
            after { hours }
            repeat { period { hours } times }
          }
        }
      }
    }`;

/**
 * An observation's constraint set and scheduling constraints, read back after the Constraints
 * and Scheduling tiles edit them. Durations come back in hours so a check can compare them with
 * what the editor shows.
 *
 * @param {{observationId: string}} args
 * @returns {Operation}
 */
export function observationScheduling({ observationId }) {
  return {
    operationName: "ObservationScheduling",
    query: `query ObservationScheduling($observationId: ObservationId!) {
  observation(observationId: $observationId) {
    id
    constraintSet {
      imageQuality
      cloudExtinction
      skyBackground
      waterVapor
      elevationRange {
        airMass { min max }
        hourAngle { minHours maxHours }
      }
    }
    ${SCHEDULING_CONSTRAINTS_FIELDS}
  }
}`,
    variables: { observationId },
  };
}

/**
 * Replace an observation's scheduling constraints: the ToO activation, the scheduling mode and
 * the timing windows, each optional. Windows take `TimingWindowInput`, so `startUtc` and
 * `end.atUtc` are ODB timestamps ("2027-03-10 10:00:00").
 *
 * @param {{observationIds: string[], schedulingConstraints: Record<string, unknown>}} args
 * @returns {Operation}
 */
export function setSchedulingConstraints({ observationIds, schedulingConstraints }) {
  return {
    operationName: "SetSchedulingConstraints",
    query: `mutation SetSchedulingConstraints($input: UpdateObservationsInput!) {
  updateObservations(input: $input) {
    observations {
      id
      ${SCHEDULING_CONSTRAINTS_FIELDS}
    }
  }
}`,
    variables: {
      input: { SET: { schedulingConstraints }, WHERE: { id: { IN: observationIds } } },
    },
  };
}

/**
 * Move an observation to a workflow state. Staff can complete an observation once it has
 * executed (it is then ONGOING).
 *
 * @param {{observationId: string, state: string}} args
 * @returns {Operation}
 */
export function setObservationWorkflowState({ observationId, state }) {
  return {
    operationName: "SetObservationWorkflowState",
    query: `mutation SetObservationWorkflowState($input: SetObservationWorkflowStateInput!) {
  setObservationWorkflowState(input: $input) { state }
}`,
    variables: { input: { observationId, state } },
  };
}

/**
 * Affiliate a program's PI with a Gemini partner.
 *
 * Not cosmetic, and not obvious: Explore derives the call's submission deadline from the PI's
 * partner, and `ProposalSubmissionBar.scala` computes
 * `isDueDeadline = deadline.forall(_ < now)` — where `forall` on an empty Option is **true**.
 * So a PI with no partner has no deadline, which reads as "deadline passed" and leaves both
 * Submit and Retract disabled, with the UI hint "Select PI's partner to show CfP deadline".
 * A fabricated standard user has no partner (`role_ngo` is NULL for a `pi` role), no
 * educational status and no affiliation, and the odb refuses to submit a proposal unless every
 * investigator has all three — the partner since the beginning, the other two since
 * 2026-09-10 ("Every investigator must have an educational status / an affiliation"). A
 * proposal test sets them all in one update so that the only rule left unsatisfied is the
 * one it means to test.
 *
 * @param {{programId: string, partner?: string, educationalStatus?: string, affiliation?: string}} args
 * @returns {Operation}
 */
export function setProgramUserDetails({ programId, partner, educationalStatus, affiliation }) {
  return {
    operationName: "SetProgramUserDetails",
    query: `mutation SetProgramUserDetails($input: UpdateProgramUsersInput!) {
  updateProgramUsers(input: $input) {
    programUsers { id role }
  }
}`,
    variables: {
      input: {
        SET: {
          partnerLink: { geminiPartner: partner ?? TEST_CALL.partner },
          educationalStatus: educationalStatus ?? "PHD",
          affiliation: affiliation ?? "gpp-tests (fabricated investigator)",
        },
        WHERE: {
          program: { id: { EQ: programId } },
          role: { EQ: "PI" },
        },
      },
    },
  };
}

/**
 * The proposal as the UI and the read-backs see it: status, reference and the splits.
 * `reference` is null until a submission assigns one, which is the strongest available
 * evidence that a submit actually took.
 *
 * @param {{programId: string}} args
 * @returns {Operation}
 */
export function proposalDetails({ programId }) {
  return {
    operationName: "ProposalDetails",
    query: `query ProposalDetails($programId: ProgramId!) {
  program(programId: $programId) {
    id
    proposalStatus
    proposal {
      reference { label }
      category
      explicitTimeRequest { hours }
      call { id semester }
      gemini {
        scienceSubtype
        ... on Queue {
          minPercentTime
          considerForBand3
          partnerSplits { partner percent }
        }
      }
    }
  }
}`,
    variables: { programId },
  };
}

/**
 * The attachments a program holds: the read-back after an upload (ticket 028). Uploads
 * themselves are REST, not GraphQL — see `lib/attachments.js`. Same selection as Explore's
 * `ProgramEditAttachments` subscription below.
 *
 * @param {{programId: string}} args
 * @returns {Operation}
 */
export function programAttachments({ programId }) {
  return {
    operationName: "ProgramAttachments",
    query: `query ProgramAttachments($programId: ProgramId!) {
  program(programId: $programId) {
    id
    attachments { id attachmentType fileName fileSize checked }
  }
}`,
    variables: { programId },
  };
}

/**
 * Submit or retract, by API. The spec drives both through Explore's buttons; this is here so
 * a failure can be bisected — if the mutation succeeds and the button does not, the bug is in
 * the UI leg rather than in the fixture.
 *
 * @param {{programId: string, status: "NOT_SUBMITTED"|"SUBMITTED"|"ACCEPTED"|"NOT_ACCEPTED"}} args
 * @returns {Operation}
 */
export function setProposalStatus({ programId, status }) {
  return {
    operationName: "SetProposalStatus",
    query: `mutation SetProposalStatus($input: SetProposalStatusInput!) {
  setProposalStatus(input: $input) {
    program { id proposalStatus }
  }
}`,
    variables: { input: { programId, status } },
  };
}

// ---------------------------------------------------------------------------
// Execution: the ODB traffic one Observe server instance produces (ticket 021)
// ---------------------------------------------------------------------------
//
// Documents mirror `observe/server/src/clue/scala/observe/common/EventsGQL.scala` and
// `ObsQueriesGQL.scala` on gemini-hlsw/lucuma-apps main (2026-10-02): same inputs, same
// selections (named here, where Observe's are anonymous). Service-role only — the execution
// mutations are refused for guests and PIs — so `tools/verify-operations.js` replays them
// under `ODB_SERVICE_JWT` when it has one, and the k6 execution VU is the consumer.
//
// `idempotencyKey` is a fresh UUID per mutation, and the same value also travels in the
// `Idempotency-Key` HTTP header, which is what lets Observe's http4s client retry a timed-out
// mutation without double-recording (OdbCommandsImpl.addIdempotencyKey). Callers mint it, so
// this module stays pure. `clientTime` is the moment the event happened at the telescope, ISO
// 8601; the ODB falls back to its own receipt time when it is omitted.

/**
 * Open a visit for an observation. Observe does this at the first Start after a load, and
 * blocks on it — nothing about the visit can be recorded until the id comes back.
 *
 * @param {{observationId: string, idempotencyKey: string, clientTime?: string}} args
 * @returns {Operation}
 */
export function recordVisit({ observationId, idempotencyKey, clientTime }) {
  return {
    operationName: "RecordVisit",
    query: `mutation RecordVisit($input: RecordVisitInput!) {
  recordVisit(input: $input) {
    visit { id }
  }
}`,
    variables: { input: { observationId, idempotencyKey, clientTime } },
  };
}

/**
 * A sequence-level event: START once per visit, CONTINUE when the next step loads, PAUSE at an
 * acquisition hand-off or a breakpoint, STOP and ABORT off the normal path.
 *
 * @param {{visitId: string, command: "START"|"CONTINUE"|"PAUSE"|"STOP"|"ABORT", idempotencyKey: string, clientTime?: string}} args
 * @returns {Operation}
 */
export function addSequenceEvent({ visitId, command, idempotencyKey, clientTime }) {
  return {
    operationName: "AddSequenceEvent",
    query: `mutation AddSequenceEvent($input: AddSequenceEventInput!) {
  addSequenceEvent(input: $input) {
    event { id recordedTime }
  }
}`,
    variables: { input: { visitId, command, idempotencyKey, clientTime } },
  };
}

/** The six step stages Observe emits for every step, in order. */
export const STEP_STAGES = /** @type {const} */ ([
  "START_STEP",
  "START_CONFIGURE",
  "END_CONFIGURE",
  "START_OBSERVE",
  "END_OBSERVE",
  "END_STEP",
]);

/**
 * A step-stage event. The first one recorded for a step (START_STEP) is what creates the
 * step's execution record, and the ODB refuses `recordDataset` until it exists — Observe
 * waits for that acknowledgement, and nothing else, before recording the dataset.
 *
 * @param {{visitId: string, stepId: string, stepStage: string, idempotencyKey: string, clientTime?: string}} args
 * @returns {Operation}
 */
export function addStepEvent({ visitId, stepId, stepStage, idempotencyKey, clientTime }) {
  return {
    operationName: "AddStepEvent",
    query: `mutation AddStepEvent($input: AddStepEventInput!) {
  addStepEvent(input: $input) {
    event { id }
  }
}`,
    variables: { input: { visitId, stepId, stepStage, idempotencyKey, clientTime } },
  };
}

/**
 * Record the dataset a step is about to expose. Synchronous in Observe: the dataset id is
 * needed for every dataset event, and the reference label goes into the FITS headers.
 *
 * `filename` follows lucuma-core's `Dataset.Filename`: site letter, `uuuuMMdd`, `S`, an index
 * of at least four digits, `.fits` — e.g. `N20261003S0042.fits`. The ODB keeps filenames unique.
 *
 * @param {{visitId: string, stepId: string, filename: string, idempotencyKey: string}} args
 * @returns {Operation}
 */
export function recordDataset({ visitId, stepId, filename, idempotencyKey }) {
  return {
    operationName: "RecordDataset",
    query: `mutation RecordDataset($input: RecordDatasetInput!) {
  recordDataset(input: $input) {
    dataset { id reference { label } }
  }
}`,
    variables: { input: { visitId, stepId, filename, idempotencyKey } },
  };
}

/** The six dataset stages Observe emits for every dataset, in order. */
export const DATASET_STAGES = /** @type {const} */ ([
  "START_EXPOSE",
  "END_EXPOSE",
  "START_READOUT",
  "END_READOUT",
  "START_WRITE",
  "END_WRITE",
]);

/**
 * A dataset-stage event. START_EXPOSE goes out right after `recordDataset`; the other five
 * are sent back-to-back once the exposure ends (ObserveActions.scala).
 *
 * @param {{datasetId: string, datasetStage: string, idempotencyKey: string, clientTime?: string}} args
 * @returns {Operation}
 */
export function addDatasetEvent({ datasetId, datasetStage, idempotencyKey, clientTime }) {
  return {
    operationName: "AddDatasetEvent",
    query: `mutation AddDatasetEvent($input: AddDatasetEventInput!) {
  addDatasetEvent(input: $input) {
    event { id }
  }
}`,
    variables: { input: { datasetId, datasetStage, idempotencyKey, clientTime } },
  };
}

/**
 * The fields of one GMOS step as Observe's `ExecutionConfigSubquery` reads them, minus the
 * fields that only matter to a real instrument. What stays is what sizes the payload:
 * instrument, step and telescope configuration plus the estimate.
 */
const GMOS_STEP_FIELDS = `id
      breakpoint
      observeClass
      estimate { total { seconds } }
      instrumentConfig {
        exposure { seconds }
        readout { xBin yBin ampCount ampGain ampReadMode }
        dtax
        roi
        gratingConfig { grating order wavelength { nanometers } }
        filter
        fpu { builtin customMask { slitWidth } }
        centralWavelength { nanometers }
      }
      stepConfig {
        stepType
        ... on Gcal { continuum arcs filter diffuser shutter }
        ... on SmartGcal { smartGcalType }
      }
      telescopeConfig { offset { p { arcseconds } q { arcseconds } } guiding }`;

const GMOS_SEQUENCE_FIELDS = `nextAtom { id description observeClass steps { ${GMOS_STEP_FIELDS} } }
    possibleFuture { id description observeClass steps { ${GMOS_STEP_FIELDS} } }
    hasMore`;

/**
 * The execution config Observe reads before the first step and again after every step
 * (`ObsExecutionQuery`): the next atom and the possible future of both sequences. Observe
 * reads it over the websocket with `futureLimit: 100`, and the engine stalls until it answers.
 *
 * The ODB returns `null` with a `sequence_unavailable` error while the sequence cannot yet be
 * generated (ITC and obscalc still working), so a fresh observation needs polling.
 *
 * GMOS North and South only, matching the executable seed; other instruments return the
 * `instrument` field and empty branches.
 *
 * @param {{observationId: string, futureLimit?: number}} args
 * @returns {Operation}
 */
export function executionConfig({ observationId, futureLimit = 100 }) {
  return {
    operationName: "ExecutionConfig",
    query: `query ExecutionConfig($observationId: ObservationId!, $futureLimit: NonNegInt!) {
  executionConfig(observationId: $observationId, futureLimit: $futureLimit) {
    instrument
    gmosNorth {
      static { stageMode detector mosPreImaging }
      acquisition { ${GMOS_SEQUENCE_FIELDS} }
      science { ${GMOS_SEQUENCE_FIELDS} }
    }
    gmosSouth {
      static { stageMode detector mosPreImaging }
      acquisition { ${GMOS_SEQUENCE_FIELDS} }
      science { ${GMOS_SEQUENCE_FIELDS} }
    }
  }
}`,
    variables: { observationId, futureLimit },
  };
}

// ---------------------------------------------------------------------------
// Subscriptions: what an open Explore tab and a loaded Observe browser hold (ticket 022)
// ---------------------------------------------------------------------------
//
// Mirrors gemini-hlsw/lucuma-apps main (2026-10-03). Explore's program cache
// (`explore/cache/ProgramCacheController.scala`) opens eight subscriptions for the current
// program: two `programEdit` (details, attachments), `observationEdit`, `targetEdit`,
// `groupEdit`, `configurationRequestEdit`, `programEdit` again for the program list, and
// `obscalcUpdate`. The sequence tile adds `executionEventAdded` (STEP) and `datasetEdit` for the
// selected observation (`queries/common/ObsQueriesGQL.scala`); Observe's browser holds
// `observationEdit` and `datasetEdit` for the loaded one (`observe/queries/ObsQueriesGQL.scala`).
// Selections are shaped after Explore's subqueries, trimmed where they would dwarf the event.
// Sent over graphql-transport-ws by `k6/lib/graphql-ws.js`; never over HTTP.

/**
 * @param {{programId: string}} args
 * @returns {Operation}
 */
export function programEditDetails({ programId }) {
  return {
    operationName: "ProgramEditDetails",
    query: `subscription ProgramEditDetails($input: ProgramEditInput!) {
  programEdit(input: $input) {
    editType
    value {
      id
      name
      description
      type
      existence
      proposalStatus
      pi { user { id } }
      reference { label }
    }
  }
}`,
    variables: { input: { programId } },
  };
}

/**
 * @param {{programId: string}} args
 * @returns {Operation}
 */
export function programEditAttachments({ programId }) {
  return {
    operationName: "ProgramEditAttachments",
    query: `subscription ProgramEditAttachments($input: ProgramEditInput!) {
  programEdit(input: $input) {
    editType
    value {
      id
      attachments { id attachmentType fileName checked fileSize updatedAt }
    }
  }
}`,
    variables: { input: { programId } },
  };
}

/**
 * Explore's program list delta: the third `programEdit` an open tab holds.
 * @param {{programId: string}} args
 * @returns {Operation}
 */
export function programEditInfo({ programId }) {
  return {
    operationName: "ProgramEditInfo",
    query: `subscription ProgramEditInfo($input: ProgramEditInput!) {
  programEdit(input: $input) {
    editType
    value { id name existence proposalStatus type }
  }
}`,
    variables: { input: { programId } },
  };
}

/**
 * Every observation edit in the program, with the observation as Explore reads it. This is the
 * subscription the Explore-tab subscriber measures its round trip on.
 * @param {{programId: string}} args
 * @returns {Operation}
 */
export function programObservationsDelta({ programId }) {
  return {
    operationName: "ProgramObservationsDelta",
    query: `subscription ProgramObservationsDelta($input: ObservationEditInput!) {
  observationEdit(input: $input) {
    editType
    observationId
    value {
      ...observationFields
    }
  }
}

${OBSERVATION_FRAGMENT()}`,
    variables: { input: { programId } },
  };
}

/**
 * @param {{programId: string}} args
 * @returns {Operation}
 */
export function programTargetsDelta({ programId }) {
  return {
    operationName: "ProgramTargetsDelta",
    query: `subscription ProgramTargetsDelta($input: TargetEditInput!) {
  targetEdit(input: $input) {
    editType
    targetId
    value {
      id
      name
      existence
      sidereal { ra { hms } dec { dms } epoch }
    }
  }
}`,
    variables: { input: { programId } },
  };
}

/**
 * @param {{programId: string}} args
 * @returns {Operation}
 */
export function programGroupsDelta({ programId }) {
  return {
    operationName: "ProgramGroupsDelta",
    query: `subscription ProgramGroupsDelta($input: GroupEditInput!) {
  groupEdit(input: $input) {
    editType
    groupId
    value {
      id name parentId parentIndex
      constraints { type ... on AndGroupConstraints { ordered } ... on OrGroupConstraints { minimumRequired } }
    }
  }
}`,
    variables: { input: { programId } },
  };
}

/**
 * @param {{programId: string}} args
 * @returns {Operation}
 */
export function programConfigurationRequestsDelta({ programId }) {
  return {
    operationName: "ProgramConfigurationRequestsDelta",
    query: `subscription ProgramConfigurationRequestsDelta($input: ConfigurationRequestEditInput!) {
  configurationRequestEdit(input: $input) {
    editType
    configurationRequestId
    configurationRequest { id status }
  }
}`,
    variables: { input: { programId } },
  };
}

/**
 * obscalc's results arriving: the subscription that turns Explore's spinners into numbers.
 * @param {{programId: string}} args
 * @returns {Operation}
 */
export function obscalcUpdates({ programId }) {
  return {
    operationName: "ObscalcUpdates",
    query: `subscription ObscalcUpdates($input: ObscalcUpdateInput!) {
  obscalcUpdate(input: $input) {
    editType
    observationId
    oldCalculationState
    newCalculationState
    value {
      id
      workflow { calculationState value { state } }
      execution {
        digest {
          calculationState
          value { estimate { total { total { seconds } } } science { atomCount } }
        }
      }
    }
  }
}`,
    variables: { input: { programId } },
  };
}

/**
 * One observation's edits, as Observe's browser holds it for the loaded observation. The
 * Observe-browser subscriber measures its round trip on this one.
 * @param {{observationId: string}} args
 * @returns {Operation}
 */
export function observationEdits({ observationId }) {
  return {
    operationName: "ObservationEdits",
    query: `subscription ObservationEdits($input: ObservationEditInput!) {
  observationEdit(input: $input) {
    editType
    observationId
    value { id subtitle }
  }
}`,
    variables: { input: { observationId } },
  };
}

/**
 * @param {{observationId: string}} args
 * @returns {Operation}
 */
export function datasetEdits({ observationId }) {
  return {
    operationName: "DatasetEdits",
    query: `subscription DatasetEdits($input: DatasetEditInput!) {
  datasetEdit(input: $input) {
    editType
    datasetId
    value { id filename qaState isWritten }
  }
}`,
    variables: { input: { observationId } },
  };
}

/**
 * Step events for one observation, as the sequence tile follows execution.
 * @param {{observationId: string}} args
 * @returns {Operation}
 */
export function stepEventsAdded({ observationId }) {
  return {
    operationName: "StepEventsAdded",
    query: `subscription StepEventsAdded($input: ExecutionEventAddedInput!) {
  executionEventAdded(input: $input) {
    value {
      id
      eventType
      ... on StepEvent { stepStage step { id } }
    }
  }
}`,
    variables: { input: { observationId, eventType: { EQ: "STEP" } } },
  };
}

/**
 * Read/write classification driving the 60/40 load mix (spec §6) and the separate
 * read/mutation latency thresholds. Subscriptions are their own kind: held open on a socket,
 * never timed as a request (ticket 022).
 * @type {Record<string, "read"|"write"|"subscription">}
 */
export const OPERATION_KIND = {
  CreateProgram: "write",
  CreateTarget: "write",
  CreateObservation: "write",
  UpdateObservationSubtitle: "write",
  UpdateTargetToTestTarget: "write",
  SetObservingMode: "write",
  AllPrograms: "read",
  ProgramDetails: "read",
  AllProgramObservations: "read",
  ObservationReadBack: "read",
  ObservationCalculated: "read",
  ObservationMode: "read",
  ObservationScorpio: "read",
  ObservationImaging: "read",
  ImagingSequenceOffsets: "read",
  ScorpioScience: "read",
  SetScorpioLongSlit: "write",
  ObservationGmosNorthLongSlit: "read",
  ObservationGmosSouthLongSlit: "read",
  SetGmosNorthLongSlit: "write",
  SetGmosSouthLongSlit: "write",
  GmosNorthScienceWavelengths: "read",
  GmosSouthScienceWavelengths: "read",
  ReplaceGmosNorthScience: "write",
  AddProgramUser: "write",
  LinkUser: "write",
  SetProgramReference: "write",
  ProgramByReference: "read",
  ObservationByReference: "read",
  SetAllocations: "write",
  ProgramTimes: "read",
  ObservationExecution: "read",
  ObservationCalibration: "read",
  AddTimeChargeCorrection: "write",
  AllProgramTargets: "read",
  CreateCallForProposals: "write",
  CreateProposal: "write",
  SetProposalStatus: "write",
  ProposalDetails: "read",
  ProgramAttachments: "read",
  SetProgramUserDetails: "write",
  ObservationWorkflow: "read",
  ObservationScheduling: "read",
  SetSchedulingConstraints: "write",
  SetObservationWorkflowState: "write",
  SetProgramDescription: "write",
  RecordVisit: "write",
  AddSequenceEvent: "write",
  AddStepEvent: "write",
  RecordDataset: "write",
  AddDatasetEvent: "write",
  ExecutionConfig: "read",
  ProgramEditDetails: "subscription",
  ProgramEditAttachments: "subscription",
  ProgramEditInfo: "subscription",
  ProgramObservationsDelta: "subscription",
  ProgramTargetsDelta: "subscription",
  ProgramGroupsDelta: "subscription",
  ProgramConfigurationRequestsDelta: "subscription",
  ObscalcUpdates: "subscription",
  ObservationEdits: "subscription",
  DatasetEdits: "subscription",
  StepEventsAdded: "subscription",
};

/**
 * A staff-only award: replaces the program's allocations (time by partner category and band).
 * @param {{programId: string, allocations: {category: string, scienceBand: string, hours: number}[]}} args
 * @returns {Operation}
 */
export function setAllocations({ programId, allocations }) {
  return {
    operationName: "SetAllocations",
    query: `mutation SetAllocations($input: SetAllocationsInput!) {
  setAllocations(input: $input) {
    allocations { category scienceBand duration { hours } }
  }
}`,
    variables: {
      input: {
        programId,
        allocations: allocations.map(({ category, scienceBand, hours }) => ({
          category,
          scienceBand,
          duration: { hours },
        })),
      },
    },
  };
}

/**
 * What Explore's Program Details tile shows as awarded, prepared and used time
 * (`ProgramDetailsSubquery`): the allocations, the banded estimate and the banded charge.
 * @param {{programId: string}} args
 * @returns {Operation}
 */
export function programTimes({ programId }) {
  return {
    operationName: "ProgramTimes",
    query: `query ProgramTimes($programId: ProgramId!) {
  program(programId: $programId) {
    allocations { category scienceBand duration { hours } }
    timeEstimateBanded { calculationState value { band time { program { hours } } } }
    timeCharge { band time { program { seconds } } }
  }
}`,
    variables: { programId },
  };
}

/**
 * The execution flags Explore reads before duplicating an observation
 * (`ExecutionSubquery`): a materialized sequence is what opens the sequence copy dialog.
 * @param {{observationId: string}} args
 * @returns {Operation}
 */
export function observationExecution({ observationId }) {
  return {
    operationName: "ObservationExecution",
    query: `query ObservationExecution($observationId: ObservationId!) {
  observation(observationId: $observationId) {
    id
    execution {
      executionState
      acquisitionSequenceIsMaterialized
      scienceSequenceIsMaterialized
    }
  }
}`,
    variables: { observationId },
  };
}

/**
 * The calibration role and daytime calibration mode of an observation, as the obs tree's
 * "Add daytime calibration" button creates it and the Daytime Calibration tile edits it.
 * @param {{observationId: string}} args
 * @returns {Operation}
 */
export function observationCalibration({ observationId }) {
  return {
    operationName: "ObservationCalibration",
    query: `query ObservationCalibration($observationId: ObservationId!) {
  observation(observationId: $observationId) {
    id
    calibrationRole
    observingMode {
      mode
      daytimeCalibration { instrument calibrationSets { kind count } }
    }
  }
}`,
    variables: { observationId },
  };
}

/**
 * A staff-only time charge correction on a visit (`addTimeChargeCorrection`): the one way to
 * put used time on a program at any hour, since the ODB discounts every second a visit spends
 * outside its site's nautical night.
 * @param {{visitId: string, hours: number, chargeClass?: string, op?: string, comment?: string}} args
 * @returns {Operation}
 */
export function addTimeChargeCorrection({ visitId, hours, chargeClass = "PROGRAM", op = "ADD", comment }) {
  return {
    operationName: "AddTimeChargeCorrection",
    query: `mutation AddTimeChargeCorrection($input: AddTimeChargeCorrectionInput!) {
  addTimeChargeCorrection(input: $input) {
    timeChargeInvoice { finalCharge { program { seconds } } }
  }
}`,
    variables: {
      input: {
        visitId,
        correction: { chargeClass, op, amount: { hours }, comment: comment ?? null },
      },
    },
  };
}
