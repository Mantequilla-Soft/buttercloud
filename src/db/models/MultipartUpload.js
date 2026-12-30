import { ObjectId } from 'mongodb';
import { multipartUploads } from '../index.js';

// One row per in-progress chunked dashboard upload. The storage backend knows the
// upload too, but not who started it or how big it was declared to be — this is
// what ties an upload to its owner and lets each part's size be checked against
// the size the quota was checked for at initiation. Clients address uploads by
// this row's _id, never the storage node's upload_id: those can be long enough
// (MinIO's run ~140 chars) to exceed Fastify's 100-char path-param limit, at
// which point the route silently stops matching and the S3 catch-all answers.
export class MultipartUploadModel {
  static async create(data) {
    const doc = {
      _id: new ObjectId(),
      upload_id: data.upload_id,
      user_id: new ObjectId(data.user_id),
      bucket_id: new ObjectId(data.bucket_id),
      bucket_name: data.bucket_name,
      key: data.key,
      size: data.size,
      part_size: data.part_size,
      content_type: data.content_type,
      created_at: new Date(),
      last_activity_at: new Date(),
    };
    await multipartUploads().insertOne(doc);
    return doc;
  }

  static async findForUser(id, userId) {
    if (!ObjectId.isValid(id)) return null;
    return multipartUploads().findOne({ _id: new ObjectId(id), user_id: new ObjectId(userId) });
  }

  // Uploads with no part received since `date`. A slow 50 GB upload can run past a
  // day, so idleness, not age, is what marks one as abandoned. Rows written before
  // last_activity_at existed fall back to created_at.
  static async listIdleSince(date) {
    return multipartUploads().find({
      $or: [
        { last_activity_at: { $lt: date } },
        { last_activity_at: { $exists: false }, created_at: { $lt: date } },
      ],
    }).toArray();
  }

  static async touch(id) {
    await multipartUploads().updateOne({ _id: new ObjectId(id) }, { $set: { last_activity_at: new Date() } });
  }

  // Bytes declared by this bucket's uploads still in progress. Uploads holding a
  // reservation (see BucketModel.reserveUsage) are already counted in its usage.
  static async pendingBytes(bucket) {
    const reserved = Object.keys(bucket.reservations || {}).map(id => new ObjectId(id));
    const [row] = await multipartUploads().aggregate([
      { $match: { bucket_id: bucket._id, _id: { $nin: reserved } } },
      { $group: { _id: null, total: { $sum: '$size' } } },
    ]).toArray();
    return row ? row.total : 0;
  }

  // Completing, cancelling and sweeping each take this claim first, so only one of
  // them works on an upload at a time. Returns the current row, or null if another
  // request holds the claim.
  static async claim(id) {
    return multipartUploads().findOneAndUpdate(
      { _id: new ObjectId(id), completing: { $ne: true } },
      { $set: { completing: true, last_activity_at: new Date() } },
      { returnDocument: 'after' }
    );
  }

  // The sweep's claim: also takes over one left behind by a process that died, but
  // only if the upload is still idle.
  static async claimIdle(id, date) {
    return multipartUploads().findOneAndUpdate(
      {
        _id: new ObjectId(id),
        $or: [
          { last_activity_at: { $lt: date } },
          { last_activity_at: { $exists: false }, created_at: { $lt: date } },
        ],
      },
      { $set: { completing: true, last_activity_at: new Date() } },
      { returnDocument: 'after' }
    );
  }

  // `lastActivityAt` puts the idle clock back, so the next sweep retries.
  static async releaseClaim(id, lastActivityAt) {
    await multipartUploads().updateOne({ _id: new ObjectId(id) }, {
      $unset: { completing: '' },
      ...(lastActivityAt && { $set: { last_activity_at: lastActivityAt } }),
    });
  }

  // Set before asking storage to assemble the object: from then on the object may
  // exist even if the request appeared to fail.
  static async markAssemblyAttempted(id) {
    await multipartUploads().updateOne({ _id: new ObjectId(id) }, { $set: { assembly_attempted: true } });
  }

  static async delete(id) {
    await multipartUploads().deleteOne({ _id: new ObjectId(id) });
  }
}
