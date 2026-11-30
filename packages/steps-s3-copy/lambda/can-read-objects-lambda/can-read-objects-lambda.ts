import {
  HeadObjectCommand,
  RestoreObjectCommand,
  Tier,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import type { BucketDefinition } from "../../src/steps-s3-copy-input";
import { createS3ClientCache } from "../common/s3-client-builder";
import { checkColdStorage, getThawParams } from "../common/constants";
import {
  archiveFamily,
  chooseThawTiming,
  lookupThawTiming,
  type ThawTiming,
} from "../common/thaw-timing";

interface ThawParams {
  glacierFlexibleRetrievalThawDays?: number;
  glacierFlexibleRetrievalThawSpeed?: Tier;

  glacierDeepArchiveThawDays?: number;
  glacierDeepArchiveThawSpeed?: Tier;

  intelligentTieringArchiveThawDays?: number;
  intelligentTieringArchiveThawSpeed?: Tier;

  intelligentTieringDeepArchiveThawDays?: number;
  intelligentTieringDeepArchiveThawSpeed?: Tier;
  // optional overrides for how often and how many times we check for thawing to finish
  thawCheckIntervalSeconds?: number;
  thawMaxChecks?: number;
}

interface ThawObjectsEvent {
  Items: { bucket: string; key: string }[];
  BatchInput: {
    thawParams: ThawParams;
    aggressiveTimes: boolean;
    bucketDefinitions?: Record<string, BucketDefinition>;
  };
  // number of times this step has already run for this batch (set by this lambda)
  ThawPass?: number;
  // how long to wait between checks and how many checks to make. Chosen on the first
  // pass and then carried through the loop unchanged
  ThawWaitSeconds?: number;
  ThawMaxChecks?: number;
}

/**
 * A function to check for the existence of all objects and that they
 * are in the right region. Will initiate restore for any S3 objects that are in storage
 * classes that do not allow immediate access.
 *
 * It attempts to find any objects that need thawing and initiates a restore.
 * And it detects if any of in the process of thawing. It reports how many
 * are in that state in ThawingCount, which the outer Steps uses to decide
 * whether to wait and call this again.
 *
 * @param event
 */
export async function handler(event: ThawObjectsEvent) {
  console.log("canReadObjects()");
  console.log(JSON.stringify(event, null, 2));

  // count of how many of the passed in objects we are thawing
  let isThawing = 0;
  // the check timing of each object that is thawing (used to pick the timing for the batch)
  const thawingTimings: ThawTiming[] = [];
  const thawParams = event.BatchInput.thawParams;

  const getClient = createS3ClientCache(event.BatchInput.bucketDefinitions);

  for (const o of event.Items || []) {
    try {
      const client = await getClient(o.bucket);

      // need to find out if the object is in a "needs restore" or "currently restoring" or "restored" category
      // and also if the sourceBucket is in the correct region
      const headCommand = new HeadObjectCommand({
        Bucket: o.bucket,
        Key: o.key,
      });

      const headResult = await client.send(headCommand);

      const storageClass = headResult.StorageClass ?? "STANDARD";
      const archiveStatus = headResult.ArchiveStatus;
      const isColdStorage = checkColdStorage(storageClass, archiveStatus);

      // true if the object has already been thawed (and is readable right now)
      let alreadyRestored = false;

      if (headResult.Restore) {
        // the object is still being thawed
        if (headResult.Restore.includes('ongoing-request="true"')) {
          isThawing++;
          // we can't tell which tier it was requested with, so use the one we would choose now
          const { retrievalSpeed } = getThawParams(
            storageClass,
            archiveStatus,
            thawParams,
          );
          thawingTimings.push(
            lookupThawTiming(
              archiveFamily(storageClass, archiveStatus),
              retrievalSpeed,
            ),
          );
          continue;
        }

        // otherwise it has been restored (ongoing-request="false", expiry-date="...").
        // It is readable now, but the restored copy may expire before the copy finishes
        // (e.g. thawed days ago). So we fall through and re-issue the restore with the
        // normal thaw days, which resets the expiry. We do not count it as thawing.
        alreadyRestored = true;
      }

      // now deal with the objects we have detected that are in storage classes needing restoring but where it
      // hasn't started yet

      if (isColdStorage) {
        // Default to 1 day and Bulk tier unless overridden in thawParams
        const { retrievalSpeed, restoreWindowDays: days } = getThawParams(
          storageClass,
          archiveStatus,
          thawParams,
        );
        const tier = retrievalSpeed as Tier;
        // DEBUG: Log restore settings chosen
        console.log(
          JSON.stringify({
            msg: "Chosen restore settings",
            bucket: o.bucket,
            key: o.key,
            storageClass: headResult.StorageClass,
            days,
            tier,
          }),
        );

        if (alreadyRestored) {
          // Only extend if the restored copy will expire sooner than a fresh restore
          // with our thaw days would. This avoids pointless requests and never shortens
          // an existing (longer) restore window.
          // Restore header example: ongoing-request="false", expiry-date="Sat, 02 Dec 2023 00:00:00 GMT"
          const expiryMatch = headResult.Restore?.match(
            /expiry-date="([^"]+)"/,
          );
          const expiryMs = expiryMatch ? Date.parse(expiryMatch[1]) : NaN;
          // expiry (in ms) a fresh restore would give: now + days (days * 24h * 60min * 60s * 1000ms)
          const newExpiryMs = Date.now() + days * 24 * 60 * 60 * 1000;

          // if we cannot parse the expiry we extend, to be safe
          if (!Number.isNaN(expiryMs) && expiryMs >= newExpiryMs) {
            console.log(
              JSON.stringify({
                msg: "Already restored with long enough expiry, not extending",
                bucket: o.bucket,
                key: o.key,
                expiry: expiryMatch?.[1],
                days,
              }),
            );
            continue;
          }
        }

        const restoreObjectCommand = new RestoreObjectCommand({
          Bucket: o.bucket,
          Key: o.key,
          RestoreRequest: {
            Days: days,
            GlacierJobParameters: {
              Tier: tier,
            },
          },
        });

        await client.send(restoreObjectCommand);

        // note: if the restore operation itself fails - then above line will throw an exception
        // which means this will not count for "isThawing"
        // which I think is the correct logic - if there is a permanent reason we can't unthaw an object - it will
        // fall throughout of this and the rclone will fail (at which point we will get an error and
        // we can investigate)

        // an extension of an already restored object is readable now, so it must not
        // count as thawing (the loop would wait and extend it again on every pass)
        if (!alreadyRestored) {
          isThawing++;
          thawingTimings.push(
            lookupThawTiming(archiveFamily(storageClass, archiveStatus), tier),
          );
        }
      }
    } catch (e: any) {
      // we actually gobble up any errors here (with just a print)
      // see the top of this method for details

      if (e instanceof S3ServiceException) {
        console.error(`S3 error for ${o.bucket} ${o.key}`);
        console.error(e.message);
        console.error(e.$fault);
        console.error(e.$response);
        console.error(e.$metadata);
      } else {
        console.error(`Generic error for ${o.bucket} ${o.key}`);
        console.error(e);
      }

      throw e;
    }
  }

  if (isThawing > 0) {
    console.log(
      `${isThawing}/${event.Items.length} are in the process of thawing`,
    );
  }

  // The timing is chosen on the first pass (when the restores are requested) and then
  // carried through, so the limit does not shrink as the faster objects finish
  const carriedTiming =
    event.ThawWaitSeconds !== undefined && event.ThawMaxChecks !== undefined
      ? {
          intervalSeconds: event.ThawWaitSeconds,
          maxChecks: event.ThawMaxChecks,
        }
      : undefined;
  const timing = carriedTiming ?? chooseThawTiming(thawParams, thawingTimings);

  // Return original input (so downstream steps get the expected fields) plus
  // the thawing count, the pass number and the loop timing, which the Steps loop reads
  return {
    ...event,
    ThawingCount: isThawing,
    ThawPass: (event.ThawPass ?? 0) + 1,
    ThawWaitSeconds: timing.intervalSeconds,
    ThawMaxChecks: timing.maxChecks,
  };
}
