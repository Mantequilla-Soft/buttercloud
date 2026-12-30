import { ObjectId } from 'mongodb';
import { buckets } from '../index.js';

export class BucketModel {
  static async create(data) {
    const bucket = {
      _id: new ObjectId(),
      user_id: new ObjectId(data.user_id),
      bucket_name: data.bucket_name,
      node_id: new ObjectId(data.node_id),
      quota_bytes: data.quota_bytes,
      current_usage_bytes: 0,
      // Unsigned GET/HEAD on objects allowed (admin-only, see gateway/publicRead.js)
      public_read: false,
      created_at: new Date(),
      updated_at: new Date(),
      metadata: {
        region: data.region || 'default',
        replication_enabled: false,
        backup_policy: 'none',
      },
      deleted_at: null,
    };

    await buckets().insertOne(bucket);
    return bucket;
  }

  static async findByName(bucketName) {
    return buckets().findOne({ bucket_name: bucketName, deleted_at: null });
  }

  static async findById(bucketId) {
    return buckets().findOne({ _id: new ObjectId(bucketId), deleted_at: null });
  }

  static async findByUserId(userId) {
    return buckets().findOne({ user_id: new ObjectId(userId), deleted_at: null });
  }

  static async findByNodeId(nodeId, limit = 100, offset = 0) {
    const query = { node_id: new ObjectId(nodeId), deleted_at: null };
    const total = await buckets().countDocuments(query);
    const items = await buckets()
      .find(query)
      .skip(offset)
      .limit(limit)
      .toArray();

    return { items, total };
  }

  // Used when a plan's storage limit changes — quota_bytes is otherwise only set
  // at bucket creation, so existing buckets would keep the old cap.
  static async setQuotaForUsers(userIds, quotaBytes) {
    if (userIds.length === 0) return 0;
    const result = await buckets().updateMany(
      { user_id: { $in: userIds }, deleted_at: null },
      { $set: { quota_bytes: quotaBytes, updated_at: new Date() } }
    );
    return result.modifiedCount;
  }

  static async update(bucketId, data) {
    const result = await buckets().findOneAndUpdate(
      { _id: new ObjectId(bucketId) },
      {
        $set: {
          ...data,
          updated_at: new Date(),
        },
      },
      { returnDocument: 'after' }
    );
    return result;
  }

  // Adds bytes to usage only if the result stays within quota, in one atomic update,
  // so concurrent uploads can't each pass a separate read-then-check. The same
  // update records which upload the bytes belong to, so they can be refunded exactly
  // once even if the process dies in between. Returns whether they were reserved.
  static async reserveUsage(bucketId, uploadId, bytes) {
    const res = await buckets().updateOne(
      {
        _id: new ObjectId(bucketId),
        deleted_at: null,
        [`reservations.${uploadId}`]: { $exists: false },
        $expr: { $lte: [{ $add: [{ $ifNull: ['$current_usage_bytes', 0] }, bytes] }, '$quota_bytes'] },
      },
      { $inc: { current_usage_bytes: bytes }, $set: { [`reservations.${uploadId}`]: bytes, updated_at: new Date() } }
    );
    return res.modifiedCount === 1;
  }

  // For an object that is already stored: charges it if no reservation did, whatever
  // the quota says.
  static async ensureReserved(bucketId, uploadId, bytes) {
    await buckets().updateOne(
      { _id: new ObjectId(bucketId), [`reservations.${uploadId}`]: { $exists: false } },
      { $inc: { current_usage_bytes: bytes }, $set: { [`reservations.${uploadId}`]: bytes, updated_at: new Date() } }
    );
  }

  // Gives an upload's reserved bytes back. Does nothing if it holds none.
  static async refundReservation(bucketId, uploadId, bytes) {
    await buckets().updateOne(
      { _id: new ObjectId(bucketId), [`reservations.${uploadId}`]: { $exists: true } },
      { $inc: { current_usage_bytes: -bytes }, $unset: { [`reservations.${uploadId}`]: '' }, $set: { updated_at: new Date() } }
    );
  }

  // Turns a reservation into ordinary usage: the bytes stay counted.
  static async settleReservation(bucketId, uploadId) {
    await buckets().updateOne({ _id: new ObjectId(bucketId) }, { $unset: { [`reservations.${uploadId}`]: '' } });
  }

  static async incrementUsage(bucketId, bytes) {
    return buckets().updateOne(
      { _id: new ObjectId(bucketId) },
      {
        $inc: { current_usage_bytes: bytes },
        $set: { updated_at: new Date() },
      }
    );
  }

  static async setUsage(bucketId, bytes) {
    return buckets().updateOne(
      { _id: new ObjectId(bucketId) },
      {
        $set: {
          current_usage_bytes: bytes,
          updated_at: new Date(),
        },
      }
    );
  }

  static async softDelete(bucketId) {
    return BucketModel.update(bucketId, { deleted_at: new Date() });
  }

  static async checkQuotaAvailable(bucketId, bytesNeeded) {
    const bucket = await BucketModel.findById(bucketId);
    if (!bucket) return false;

    const available = bucket.quota_bytes - bucket.current_usage_bytes;
    return available >= bytesNeeded;
  }
}
