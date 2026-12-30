import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('axios', () => ({ default: vi.fn() }));
const axios = (await import('axios')).default;
const { headObjectInMinIO } = await import('../src/gateway/proxy.js');
const { BucketModel } = await import('../src/db/models/Bucket.js');
const { StorageNodeModel } = await import('../src/db/models/StorageNode.js');

describe('headObjectInMinIO', () => {
  afterEach(() => vi.restoreAllMocks());

  function stubNode() {
    vi.spyOn(BucketModel, 'findByName').mockResolvedValue({ node_id: 'n1' });
    vi.spyOn(StorageNodeModel, 'findById').mockResolvedValue({ endpoint: 'https://93.184.216.34', access_key: 'a', secret_key: 'b' });
  }

  it('returns the size on 2xx and refuses redirects', async () => {
    stubNode();
    axios.mockResolvedValue({ status: 200, headers: { 'content-length': '1234' } });
    expect(await headObjectInMinIO('b', 'k.mp4')).toBe(1234);
    expect(axios.mock.calls.at(-1)[0].maxRedirects).toBe(0);
  });

  it('returns 0 for non-2xx responses even if they carry a content-length', async () => {
    stubNode();
    for (const status of [302, 404, 500]) {
      axios.mockResolvedValue({ status, headers: { 'content-length': '999999' } });
      expect(await headObjectInMinIO('b', 'k.mp4')).toBe(0);
    }
  });
});
