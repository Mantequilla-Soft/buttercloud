import { QuotaModel } from '../db/models/Quota.js';
import { UserModel } from '../db/models/User.js';
import { BucketModel } from '../db/models/Bucket.js';

// Sets every bucket on a plan to the plan's saved storage limit. The limit is read
// from the plan rather than taken from the caller, and read again afterwards: if
// another edit landed meanwhile this repeats, so overlapping edits always leave the
// buckets on the limit that was saved last. Returns how many buckets changed.
export async function syncBucketQuotas(plan) {
  let quota = await QuotaModel.findByPlan(plan);
  for (let attempt = 0; quota && attempt < 10; attempt++) {
    const applied = quota.limits.storage_gb;
    const userIds = await UserModel.idsByPlan(plan);
    const updated = await BucketModel.setQuotaForUsers(userIds, Math.floor(applied * 1024 ** 3));
    quota = await QuotaModel.findByPlan(plan);
    if (!quota || quota.limits.storage_gb === applied) return updated;
  }
  throw new Error(`Could not apply the storage limit of plan "${plan}" to its buckets`);
}
