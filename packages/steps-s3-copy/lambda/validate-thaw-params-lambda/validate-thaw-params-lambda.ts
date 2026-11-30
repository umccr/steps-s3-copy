type ThawParams = {
  glacierFlexibleRetrievalThawSpeed?: string;
  glacierDeepArchiveThawSpeed?: string;
  intelligentTieringArchiveThawSpeed?: string;
  intelligentTieringDeepArchiveThawSpeed?: string;
  thawCheckIntervalSeconds?: number;
  thawMaxChecks?: number;
};

type Event = {
  invokeArguments?: {
    thawParams?: ThawParams;
    [k: string]: unknown;
  };
  invokeSettings?: Record<string, unknown>;
};

// Limit for the number of thaw checks. Every check adds events to the Step Functions
// execution history (25,000 events max). The state machine run time limits the total wait.
const MAX_CHECKS = 1000;
const FLEXIBLE_ALLOWED = new Set(["Bulk", "Standard", "Expedited"]);
const DEEP_ALLOWED = new Set(["Bulk", "Standard"]);

class InvalidThawParamsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidThawParamsError";
  }
}

function assertAllowed(
  fieldName: keyof ThawParams,
  value: string | undefined,
  allowed: Set<string>,
) {
  if (value === undefined) return;
  if (!allowed.has(value)) {
    throw new InvalidThawParamsError(
      `Invalid thaw params: ${String(fieldName)}="${value}". Allowed: ${[
        ...allowed,
      ].join("|")}`,
    );
  }
}

function assertWholeNumber(
  fieldName: keyof ThawParams,
  value: number,
  max?: number,
) {
  if (
    !Number.isInteger(value) ||
    value < 1 ||
    (max !== undefined && value > max)
  ) {
    throw new InvalidThawParamsError(
      `Invalid thaw params: ${String(
        fieldName,
      )}=${value}. Must be a whole number from 1${
        max !== undefined ? ` to ${max}` : ""
      }`,
    );
  }
}
export const handler = async (event: Event) => {
  const thawParams = event.invokeArguments?.thawParams ?? {};

  assertAllowed(
    "glacierFlexibleRetrievalThawSpeed",
    thawParams.glacierFlexibleRetrievalThawSpeed,
    FLEXIBLE_ALLOWED,
  );
  assertAllowed(
    "intelligentTieringArchiveThawSpeed",
    thawParams.intelligentTieringArchiveThawSpeed,
    FLEXIBLE_ALLOWED,
  );

  assertAllowed(
    "glacierDeepArchiveThawSpeed",
    thawParams.glacierDeepArchiveThawSpeed,
    DEEP_ALLOWED,
  );
  assertAllowed(
    "intelligentTieringDeepArchiveThawSpeed",
    thawParams.intelligentTieringDeepArchiveThawSpeed,
    DEEP_ALLOWED,
  );

  // the two thaw check overrides only make sense together
  const { thawCheckIntervalSeconds, thawMaxChecks } = thawParams;
  if (
    (thawCheckIntervalSeconds === undefined) !==
    (thawMaxChecks === undefined)
  ) {
    throw new InvalidThawParamsError(
      "Invalid thaw params: thawCheckIntervalSeconds and thawMaxChecks must be set together",
    );
  }
  if (thawCheckIntervalSeconds !== undefined && thawMaxChecks !== undefined) {
    assertWholeNumber("thawCheckIntervalSeconds", thawCheckIntervalSeconds);
    assertWholeNumber("thawMaxChecks", thawMaxChecks, MAX_CHECKS);
  }
  // pass-through unchanged payload (keeps the workflow contract stable)
  return event;
};
