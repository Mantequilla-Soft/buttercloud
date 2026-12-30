import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { config } from '../src/config.js';
import { assertPathInBucket } from '../src/gateway/proxy.js';
import { validateNodeEndpoint, isNonPublicAddress, nodeAgent } from '../src/services/nodeEndpoint.js';

describe('assertPathInBucket', () => {
  const ok = p => expect(() => assertPathInBucket(p, 'my-bucket')).not.toThrow();
  const bad = p => expect(() => assertPathInBucket(p, 'my-bucket')).toThrow();

  it('allows normal bucket and object paths', () => {
    ok('/my-bucket');
    ok('/my-bucket/');
    ok('/my-bucket/video/480p/index.m3u8');
    ok('/my-bucket/a..b/file..ts?uploadId=1');
  });

  it('rejects dot-segment traversal, raw and encoded', () => {
    bad('/my-bucket/../api/v0/config/show');
    bad('/my-bucket/%2e%2e/api/v0/version');
    bad('/my-bucket/%2E%2E/api/v0/version');
    bad('/my-bucket/.%2e/api/v0/version');
    bad('/my-bucket/..%2fapi/v0/version');
    bad('/my-bucket\\..\\api/v0/version');
    bad('/my-bucket/./x');
  });

  it('rejects paths outside the bucket', () => {
    bad('/other-bucket/key');
    bad('/api/v0/version');
    bad('my-bucket/key');
    bad('/my-bucket-evil/key');
  });

  it('rejects malformed percent-encoding', () => {
    bad('/my-bucket/%E0%A4%A');
  });
});

// Pin the allowlist inputs so local MINIO_INTERNAL_ENDPOINT / STORAGE_NODE_PRIVATE_ENDPOINTS
// settings can't change the results.
function isolateEndpointConfig() {
  const savedEnv = process.env.STORAGE_NODE_PRIVATE_ENDPOINTS;
  const savedInternal = config.minio.internalEndpoint;
  beforeEach(() => {
    delete process.env.STORAGE_NODE_PRIVATE_ENDPOINTS;
    config.minio.internalEndpoint = 'http://localhost:9000';
  });
  afterEach(() => {
    if (savedEnv === undefined) delete process.env.STORAGE_NODE_PRIVATE_ENDPOINTS;
    else process.env.STORAGE_NODE_PRIVATE_ENDPOINTS = savedEnv;
    config.minio.internalEndpoint = savedInternal;
  });
}

describe('validateNodeEndpoint', () => {
  isolateEndpointConfig();

  it('accepts a public https origin', async () => {
    expect(await validateNodeEndpoint('https://93.184.216.34')).toBeNull();
    expect(await validateNodeEndpoint('https://93.184.216.34:3900/')).toBeNull();
  });

  it('rejects loopback, private and metadata addresses', async () => {
    for (const e of [
      'http://127.0.0.1:5001', 'http://[::1]:5001', 'http://10.0.0.5:9000',
      'http://192.168.1.2', 'http://169.254.169.254', 'http://[::ffff:127.0.0.1]:5001',
      'http://0.0.0.0:5001', 'http://localhost:5001',
    ]) {
      expect(await validateNodeEndpoint(e), e).toMatch(/private or loopback|does not resolve/);
    }
  });

  it('allows the default MinIO endpoint and explicitly allowlisted private origins', async () => {
    expect(await validateNodeEndpoint('http://localhost:9000')).toBeNull(); // config default
    process.env.STORAGE_NODE_PRIVATE_ENDPOINTS = 'http://10.0.0.5:3900, http://127.0.0.1:3900';
    expect(await validateNodeEndpoint('http://10.0.0.5:3900')).toBeNull();
    expect(await validateNodeEndpoint('http://127.0.0.1:3900')).toBeNull();
    expect(await validateNodeEndpoint('http://127.0.0.1:5001')).not.toBeNull();
  });

  it('rejects non-http schemes, credentials, paths and junk', async () => {
    for (const e of [
      'ftp://93.184.216.34', 'file:///etc/passwd', 'https://u:p@93.184.216.34',
      'https://93.184.216.34/api/v0', 'https://93.184.216.34/?x=1', 'not a url', '', null, { $ne: null },
    ]) {
      expect(await validateNodeEndpoint(e), String(e)).not.toBeNull();
    }
  });

  it('classifies addresses', () => {
    expect(isNonPublicAddress('8.8.8.8')).toBe(false);
    expect(isNonPublicAddress('2606:4700::1111')).toBe(false);
    expect(isNonPublicAddress('172.16.0.1')).toBe(true);
    expect(isNonPublicAddress('100.64.0.1')).toBe(true);
    expect(isNonPublicAddress('fd00::1')).toBe(true);
    expect(isNonPublicAddress('fe80::1')).toBe(true);
  });
});

describe('nodeAgent (connect-time guard)', () => {
  isolateEndpointConfig();
  const lookup = (agent, host, options = {}) =>
    new Promise(resolve => agent.options.lookup(host, options, (err, address) => resolve({ err, address })));

  it('uses the default agent for allowlisted origins', () => {
    expect(nodeAgent('http://localhost:9000')).toBeUndefined();
    process.env.STORAGE_NODE_PRIVATE_ENDPOINTS = 'http://10.0.0.5:3900';
    expect(nodeAgent('http://10.0.0.5:3900')).toBeUndefined();
  });

  it('refuses non-public IP literals, which skip DNS lookup', () => {
    for (const e of ['http://127.0.0.1:5001', 'http://[::1]:9000', 'http://169.254.169.254', 'http://[::ffff:7f00:1]:5001']) {
      expect(() => nodeAgent(e), e).toThrow(/not public/);
    }
    expect(nodeAgent('https://93.184.216.34')).toBeUndefined();
  });

  it('gives hostnames an agent whose lookup refuses non-public addresses', async () => {
    const agent = nodeAgent('http://localhost:5001'); // not allowlisted: wrong port
    expect(agent).toBeDefined();
    const single = await lookup(agent, 'localhost');
    expect(single.err?.code).toBe('ENODEPRIVATE');
    const all = await lookup(agent, 'localhost', { all: true });
    expect(all.err?.code).toBe('ENODEPRIVATE');
    expect(nodeAgent('https://storage.example.com')).not.toBe(agent); // https gets its own agent
  });
});
