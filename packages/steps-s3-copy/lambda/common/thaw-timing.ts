import type { ThawTier } from "../../src/steps-s3-copy-input";

/**
 * How often, and how many times, to check whether a batch of objects has finished
 * thawing. The values depend on the archive class of the object and on the retrieval
 * tier it was restored with.
 */
export type ThawTiming = {
  /** seconds to wait between two thaw checks */
  readonly intervalSeconds: number;
  /** the batch fails (ThawTimedOut) if it is still thawing after this many checks */
  readonly maxChecks: number;
};

/**
 * S3 groups the archive classes by how quickly they restore:
 * - FLEXIBLE: Glacier Flexible Retrieval and Intelligent-Tiering Archive Access
 * - DEEP: Glacier Deep Archive and Intelligent-Tiering Deep Archive Access
 */
export type ArchiveFamily = "FLEXIBLE" | "DEEP";

/**
 * Default thaw timing per archive family and tier.
 *
 * Each row covers the documented worst case for the restore plus a margin
 * (AWS S3 docs, "Understanding archive retrieval options":
 * https://docs.aws.amazon.com/AmazonS3/latest/userguide/restoring-objects-retrieval-options.html):
 * - Flexible: Expedited 1-5 min, Standard 3-5 h, Bulk 5-12 h
 * - Deep: Standard within 12 h, Bulk within 48 h (Expedited is not available)
 *
 * Longer restores use longer intervals, as every check costs a few Step Functions
 * state transitions per batch.
 */
export const THAW_TIMING: Record<
  ArchiveFamily,
  Partial<Record<ThawTier, ThawTiming>>
> = {
  FLEXIBLE: {
    // covers 10 minutes
    Expedited: { intervalSeconds: 60, maxChecks: 10 },
    // covers 6 hours
    Standard: { intervalSeconds: 15 * 60, maxChecks: 24 },
    // covers 15 hours
    Bulk: { intervalSeconds: 30 * 60, maxChecks: 30 },
  },
  DEEP: {
    // covers 15 hours
    Standard: { intervalSeconds: 30 * 60, maxChecks: 30 },
    // covers 49 hours
    Bulk: { intervalSeconds: 60 * 60, maxChecks: 50 },
  },
};

/**
 * The timing for the slowest case, used when an object has no entry in the table
 * (for example Expedited on Deep Archive, which S3 does not offer).
 */
export const DEFAULT_THAW_TIMING: ThawTiming = THAW_TIMING.DEEP.Bulk!;

/**
 * Returns the archive family of an S3 object, or undefined if it is not
 * in an archive class that needs thawing.
 */
export function archiveFamily(
  storageClass: string,
  archiveStatus?: string,
): ArchiveFamily | undefined {
  if (storageClass === "GLACIER") return "FLEXIBLE";
  if (storageClass === "DEEP_ARCHIVE") return "DEEP";
  if (storageClass === "INTELLIGENT_TIERING") {
    if (archiveStatus === "ARCHIVE_ACCESS") return "FLEXIBLE";
    if (archiveStatus === "DEEP_ARCHIVE_ACCESS") return "DEEP";
  }
  return undefined;
}

/**
 * Returns the default thaw timing for an archive family and tier.
 */
export function lookupThawTiming(
  family: ArchiveFamily | undefined,
  tier: string,
): ThawTiming {
  if (!family) return DEFAULT_THAW_TIMING;
  return THAW_TIMING[family][tier as ThawTier] ?? DEFAULT_THAW_TIMING;
}

/**
 * Picks the timing for a batch: the entry that waits the longest in total
 * (interval times max checks), so the batch waits for its slowest object.
 * An empty list gives the default (slowest) timing.
 */
export function slowestThawTiming(timings: ThawTiming[]): ThawTiming {
  let slowest: ThawTiming | undefined;
  for (const t of timings) {
    if (
      !slowest ||
      t.intervalSeconds * t.maxChecks >
        slowest.intervalSeconds * slowest.maxChecks
    ) {
      slowest = t;
    }
  }
  return slowest ?? DEFAULT_THAW_TIMING;
}

/**
 * Chooses the timing for a batch. A caller who set both overrides in thawParams
 * gets those values for every batch. Otherwise the batch uses the table
 * value for its slowest object.
 */
export function chooseThawTiming(
  overrides: { thawCheckIntervalSeconds?: number; thawMaxChecks?: number },
  thawingTimings: ThawTiming[],
): ThawTiming {
  if (
    overrides.thawCheckIntervalSeconds !== undefined &&
    overrides.thawMaxChecks !== undefined
  ) {
    return {
      intervalSeconds: overrides.thawCheckIntervalSeconds,
      maxChecks: overrides.thawMaxChecks,
    };
  }
  return slowestThawTiming(thawingTimings);
}
