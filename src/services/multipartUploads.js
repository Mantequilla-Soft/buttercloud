import { BucketModel } from '../db/models/Bucket.js';
import { MultipartUploadModel } from '../db/models/MultipartUpload.js';
import { UsageMetricModel } from '../db/models/UsageMetric.js';
import { trackUsageAsync } from './usage.js';
import { abortMultipartUpload, findStoredObject, listMultipartParts } from './files.js';

// Settling chunked uploads. A failed "assemble" request doesn't say whether the
// object was stored, so quota is refunded only once storage confirms it wasn't.
// Every function here expects the caller to hold the upload's claim.

async function storedOrGone(upload) {
  const object = await findStoredObject(upload.bucket_name, upload.key);
  // An assembled object's etag ends in its part count, which tells it apart from an
  // unrelated file already at the same key.
  const partCount = Math.ceil(upload.size / upload.part_size);
  const isThisUpload = object?.size === upload.size && String(object.etag).replaceAll('"', '').endsWith(`-${partCount}`);
  return isThisUpload ? 'stored' : 'gone';
}

// 'pending': storage still holds the parts, unassembled. 'stored': the object exists.
// 'gone': neither. Throws if storage can't be asked.
export async function uploadOutcome(upload) {
  try {
    await listMultipartParts(upload.bucket_name, upload.key, upload.upload_id);
    return 'pending';
  } catch (err) {
    if (err.code !== 'NoSuchUpload') throw err;
  }
  return storedOrGone(upload);
}

export async function refundUpload(upload) {
  await BucketModel.refundReservation(upload.bucket_id.toString(), upload._id.toString(), upload.size);
}

// The object is in the bucket: keep it charged, exactly once, and drop the record.
// The reservation outlives the record so a crash part-way can't charge it twice.
export async function finishStoredUpload(upload) {
  const id = upload._id.toString();
  const bucketId = upload.bucket_id.toString();
  await BucketModel.ensureReserved(bucketId, id, upload.size);
  await MultipartUploadModel.delete(id);
  await BucketModel.settleReservation(bucketId, id);
  trackUsageAsync(() => UsageMetricModel.incrementUpload(upload.user_id.toString(), new Date(), upload.size));
}

// Cancels an upload and refunds what it reserved, unless it turns out to have been
// stored. Returns 'stored' or 'aborted'.
export async function discardUpload(upload) {
  let outcome = upload.assembly_attempted ? await uploadOutcome(upload) : 'pending';
  if (outcome === 'pending') {
    try {
      await abortMultipartUpload(upload.bucket_name, upload.key, upload.upload_id);
    } catch (err) {
      if (err.code !== 'NoSuchUpload') throw err;
      if (upload.assembly_attempted) outcome = await storedOrGone(upload);
    }
  }
  if (outcome === 'stored') {
    await finishStoredUpload(upload);
    return 'stored';
  }
  await refundUpload(upload);
  await MultipartUploadModel.delete(upload._id.toString());
  return 'aborted';
}

// Parts of an upload that's never completed or aborted (tab closed, laptop slept)
// and has received no part for a day sit on the storage node taking space without
// showing up in the bucket listing or anyone's usage. Run periodically from
// startServer. A record is only dropped once the storage node confirms what became
// of the upload, so an unreachable node just means it's retried on the next sweep.
export async function abortStaleMultipartUploads(maxIdleMs = 24 * 60 * 60 * 1000) {
  const idleSince = new Date(Date.now() - maxIdleMs);
  let aborted = 0;
  for (const stale of await MultipartUploadModel.listIdleSince(idleSince)) {
    const id = stale._id.toString();
    const upload = await MultipartUploadModel.claimIdle(id, idleSince);
    if (!upload) continue; // became active again
    try {
      if (await discardUpload(upload) === 'aborted') aborted++;
    } catch (err) {
      console.warn(`Failed to abort stale upload ${upload.upload_id}:`, err.message);
      await MultipartUploadModel.releaseClaim(id, stale.last_activity_at || stale.created_at);
    }
  }
  return aborted;
}
