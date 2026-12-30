import dns from 'node:dns/promises';
import dnsCallback from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { config } from '../config.js';

/**
 * Validate a storage node endpoint before an admin saves it.
 *
 * Every bucket request is proxied to its node's endpoint, signed with real
 * storage credentials, so whoever can set an endpoint can make this server
 * send requests anywhere. In Dec 2026 a hijacked admin account pointed a node
 * at the local IPFS API (127.0.0.1:5001) and used it to open tunnels to
 * internal services. So endpoints must be plain http(s) origins, and any that
 * resolve to loopback, private or link-local addresses must be on an explicit
 * allowlist: the default MinIO (config.minio.internalEndpoint) plus any
 * origins in STORAGE_NODE_PRIVATE_ENDPOINTS (comma-separated).
 *
 * Returns an error message, or null when the endpoint is acceptable.
 */
export async function validateNodeEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint.trim()) return 'endpoint must be a non-empty string';

  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return 'endpoint must be a valid URL';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'endpoint must use http or https';
  if (url.username || url.password) return 'endpoint must not contain credentials';
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) {
    return 'endpoint must be a bare origin (scheme://host[:port]) with no path or query';
  }

  if (privateAllowlist().has(url.origin)) return null;

  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses;
  if (net.isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = (await dns.lookup(host, { all: true })).map(a => a.address);
    } catch {
      return `endpoint host ${host} does not resolve`;
    }
  }

  const blocked = addresses.find(isNonPublicAddress);
  if (blocked) {
    return `endpoint resolves to a private or loopback address (${blocked}); ` +
      'add its origin to STORAGE_NODE_PRIVATE_ENDPOINTS if this node is really meant to be internal';
  }
  return null;
}

// ─── Connect-time guard ───────────────────────────────────────────────────────
// validateNodeEndpoint only runs when an admin saves a node. A hostname that was
// public then can later resolve somewhere internal, so every connection to a node
// repeats the address check on the address it actually connects to.

function guardedLookup(hostname, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  dnsCallback.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const blocked = addresses.find(a => isNonPublicAddress(a.address));
    if (blocked) {
      const error = new Error(`storage node host ${hostname} resolves to a non-public address (${blocked.address})`);
      error.code = 'ENODEPRIVATE';
      return callback(error);
    }
    if (options.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}

const guardedHttpAgent = new http.Agent({ lookup: guardedLookup });
const guardedHttpsAgent = new https.Agent({ lookup: guardedLookup });

/**
 * The agent to use for requests to a storage node, or undefined for the default
 * agent when the origin is allowlisted (the internal MinIO and
 * STORAGE_NODE_PRIVATE_ENDPOINTS). Throws for an IP-literal host that is not
 * public, since Node skips the lookup function for those.
 */
export function nodeAgent(endpoint) {
  const url = new URL(endpoint);
  if (privateAllowlist().has(url.origin)) return undefined;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isNonPublicAddress(host)) {
      const error = new Error(`storage node address ${host} is not public`);
      error.code = 'ENODEPRIVATE';
      throw error;
    }
    return undefined;
  }
  return url.protocol === 'https:' ? guardedHttpsAgent : guardedHttpAgent;
}

/** axios options that route a node request through the guard. */
export function nodeAxiosAgents(endpoint) {
  const agent = nodeAgent(endpoint);
  return agent ? { httpAgent: agent, httpsAgent: agent } : {};
}

function privateAllowlist() {
  const origins = new Set();
  const add = value => {
    try { origins.add(new URL(value.trim()).origin); } catch { /* ignore malformed entries */ }
  };
  if (config.minio?.internalEndpoint) add(config.minio.internalEndpoint);
  for (const entry of (process.env.STORAGE_NODE_PRIVATE_ENDPOINTS || '').split(',')) {
    if (entry.trim()) add(entry);
  }
  return origins;
}

export function isNonPublicAddress(address) {
  let ip = address.toLowerCase();
  // IPv4-mapped IPv6, e.g. ::ffff:127.0.0.1
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) ip = mapped[1];
  // ...and its hex form, which is what WHATWG URL parsing turns it into
  // ([::ffff:127.0.0.1] -> [::ffff:7f00:1]).
  const mappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16), lo = parseInt(mappedHex[2], 16);
    ip = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }

  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 ||                          // "this network"
      a === 10 ||                         // private
      a === 127 ||                        // loopback
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) ||         // link-local / cloud metadata
      (a === 172 && b >= 16 && b <= 31) || // private
      (a === 192 && b === 168) ||         // private
      a >= 224                            // multicast / reserved
    );
  }
  if (net.isIPv6(ip)) {
    return (
      ip === '::' || ip === '::1' ||
      ip.startsWith('fc') || ip.startsWith('fd') || // unique local
      /^fe[89ab]/.test(ip) ||                       // link-local
      ip.startsWith('ff')                           // multicast
    );
  }
  return true; // not an IP at all: refuse
}
