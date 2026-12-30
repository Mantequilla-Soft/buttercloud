import * as Minio from 'minio';
import { BucketModel } from '../db/models/Bucket.js';
import { StorageNodeModel } from '../db/models/StorageNode.js';
import { config } from '../config.js';
import { resolveNodeCredentials } from './nodeCredentials.js';
import { nodeAgent } from './nodeEndpoint.js';

export function getMinioClient(node) {
  const endpoint = node ? node.endpoint : config.minio.internalEndpoint;
  const url = new URL(endpoint);
  const { accessKey, secretKey } = resolveNodeCredentials(node);
  return new Minio.Client({
    endPoint: url.hostname,
    port: parseInt(url.port) || (url.protocol === 'https:' ? 443 : 80),
    useSSL: url.protocol === 'https:',
    accessKey,
    secretKey,
    // Every bucket here is created with 'us-east-1' (see createBucketInMinIO /
    // migration.js) — setting it explicitly skips the SDK's own getBucketRegion()
    // network round-trip on every call, including presignedGetObject.
    region: 'us-east-1',
    transportAgent: nodeAgent(endpoint),
  });
}

async function getBucketAndNode(bucketName) {
  const bucket = await BucketModel.findByName(bucketName);
  if (!bucket) {
    const err = new Error('Bucket not found');
    err.statusCode = 404;
    throw err;
  }
  const node = await StorageNodeModel.findById(bucket.node_id.toString());
  if (!node) {
    const err = new Error('Storage node not found');
    err.statusCode = 500;
    throw err;
  }
  return { bucket, node, client: getMinioClient(node) };
}

export async function createBucketInMinIO(bucketName, node) {
  const client = getMinioClient(node);
  const exists = await client.bucketExists(bucketName);
  if (!exists) {
    await client.makeBucket(bucketName, 'us-east-1');
  }
}

export const LIST_PAGE_SIZE = 200;
export const LIST_MAX_PAGE_SIZE = 1000;

// One page of a folder: up to `limit` entries (files and sub-folders together), plus
// `next_token` for the next page, or null on the last one. Listing a whole folder at
// once never finishes on big buckets.
export async function listFiles(bucketName, prefix = '', { limit = LIST_PAGE_SIZE, token = '' } = {}) {
  const { client } = await getBucketAndNode(bucketName);

  const result = await client.listObjectsV2Query(bucketName, prefix, token, '/', limit, '');

  const files = [];
  const folders = [];
  for (const obj of result.objects) {
    if (obj.prefix) {
      folders.push({
        kind: 'folder',
        key: obj.prefix,
        name: obj.prefix.slice(prefix.length).replace(/\/$/, ''),
      });
    } else if (obj.name && !obj.name.endsWith('/')) {
      // Skip zero-byte folder marker objects (key ends with /)
      files.push({
        kind: 'file',
        key: obj.name,
        name: obj.name.split('/').pop(),
        size: obj.size,
        modified: obj.lastModified,
      });
    }
  }

  const truncated = result.isTruncated === true || result.isTruncated === 'true';
  return {
    files,
    folders,
    next_token: truncated && result.nextContinuationToken ? String(result.nextContinuationToken) : null,
  };
}

export async function downloadFile(bucketName, key) {
  const { client } = await getBucketAndNode(bucketName);

  const stat = await client.statObject(bucketName, key);
  const stream = await client.getObject(bucketName, key);

  return {
    stream,
    size: stat.size,
    contentType: stat.metaData?.['content-type'] || 'application/octet-stream',
  };
}

// `data` is a Buffer or a Readable stream — the minio SDK handles either, and for
// a stream with no known size (the dashboard's multipart upload path) it transparently
// does a chunked multipart upload instead of requiring the whole thing in memory first.
export async function uploadFile(bucketName, key, data, contentType) {
  const { client } = await getBucketAndNode(bucketName);

  await client.putObject(bucketName, key, data, {
    'Content-Type': contentType || 'application/octet-stream',
  });

  // Only meaningful when `data` is a Buffer — a stream's size isn't known here;
  // callers streaming a file track the actual byte count themselves as it flows.
  return { key, size: Buffer.isBuffer(data) ? data.length : undefined };
}

// ─── Chunked uploads ──────────────────────────────────────────────────────────
// The dashboard uploads large files part by part (see the /api/v1/files/multipart
// routes) because Cloudflare in front of the API rejects any single request body
// over 100 MB. These wrap the minio SDK's multipart calls. Note the SDK is
// inconsistent about escaping: listParts/completeMultipartUpload escape the
// uploadId themselves, uploadPart/abortMultipartUpload drop it into the query
// string raw — so those two get it pre-escaped here.

export async function startMultipartUpload(bucketName, key, contentType) {
  const { client } = await getBucketAndNode(bucketName);
  return client.initiateNewMultipartUpload(bucketName, key, {
    'Content-Type': contentType || 'application/octet-stream',
  });
}

// `data` must be a Buffer: the SDK needs the full body up front to set
// Content-Length (and, against an http storage node, to sign its sha256).
export async function uploadMultipartPart(bucketName, key, uploadId, partNumber, data) {
  const { client } = await getBucketAndNode(bucketName);
  const { etag } = await client.uploadPart(
    { bucketName, objectName: key, uploadID: encodeURIComponent(uploadId), partNumber, headers: {} },
    data
  );
  return etag;
}

export async function listMultipartParts(bucketName, key, uploadId) {
  const { client } = await getBucketAndNode(bucketName);
  return client.listParts(bucketName, key, uploadId); // [{ part, etag, size }]
}

export async function completeMultipartUpload(bucketName, key, uploadId, parts) {
  const { client } = await getBucketAndNode(bucketName);
  await client.completeMultipartUpload(bucketName, key, uploadId, parts);
}

export async function abortMultipartUpload(bucketName, key, uploadId) {
  const { client } = await getBucketAndNode(bucketName);
  await client.abortMultipartUpload(bucketName, key, encodeURIComponent(uploadId));
}

// Size and etag of a stored object, or null if storage says there isn't one. Unlike
// statFile, any other failure throws: "couldn't ask" must not read as "not there".
export async function findStoredObject(bucketName, key) {
  const { client } = await getBucketAndNode(bucketName);
  try {
    const { size, etag } = await client.statObject(bucketName, key);
    return { size, etag };
  } catch (err) {
    if (err.code === 'NotFound' || err.code === 'NoSuchKey') return null;
    throw err;
  }
}

export async function statFile(bucketName, key) {
  const { client } = await getBucketAndNode(bucketName);
  try {
    const stat = await client.statObject(bucketName, key);
    return { size: stat.size, contentType: stat.metaData?.['content-type'] };
  } catch {
    return null;
  }
}

export async function deleteFile(bucketName, key) {
  const { client } = await getBucketAndNode(bucketName);
  await client.removeObject(bucketName, key);
  return { deleted: true };
}
