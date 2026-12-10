/**
 * nimc Envs
 *
 * Server-side service used by more than one route module.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { createClientAsync } from 'soap';
import { normalizeNin } from './customerIdentity.js';

const PROVIDER_NAME = 'NIMC eNVS';
const DEFAULT_TIMEOUT_MS = 12_000;
const MAX_TIMEOUT_MS = 30_000;

export class NimcEnvsError extends Error {
  constructor(code, message, statusCode = 502) {
    super(message);
    this.name = 'NimcEnvsError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function isAllowedServiceUrl(value, allowHttpOverVpn) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.username || url.password) return false;
    return url.protocol === 'https:' || (allowHttpOverVpn && url.protocol === 'http:');
  } catch {
    return false;
  }
}

function readConfig(env) {
  const enabled = env.NIMC_ENVS_ENABLED === 'true';
  const authorized = env.NIMC_ENVS_AUTHORIZED === 'true';
  const allowHttpOverVpn = env.NIMC_ENVS_ALLOW_HTTP_OVER_VPN === 'true';
  const wsdlUrl = String(env.NIMC_ENVS_WSDL_URL || '').trim();
  const endpoint = String(env.NIMC_ENVS_ENDPOINT || '').trim();
  const username = String(env.NIMC_ENVS_USERNAME || '').trim();
  const password = String(env.NIMC_ENVS_PASSWORD || '');
  const orgId = String(env.NIMC_ENVS_ORG_ID || '').trim();
  const allowedHosts = new Set(String(env.NIMC_ENVS_ALLOWED_HOSTS || '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean));
  const timeoutValue = Number(env.NIMC_ENVS_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(timeoutValue) && timeoutValue > 0
    ? Math.min(Math.max(Math.round(timeoutValue), 1_000), MAX_TIMEOUT_MS)
    : DEFAULT_TIMEOUT_MS;

  let note = '';
  if (!enabled) {
    note = 'NIMC eNVS verification is disabled on the backend.';
  } else if (!authorized) {
    note = 'Written NIMC authorization has not been confirmed in the backend configuration.';
  } else {
    const missing = [];
    if (!wsdlUrl) missing.push('NIMC_ENVS_WSDL_URL');
    if (!endpoint) missing.push('NIMC_ENVS_ENDPOINT');
    if (!username) missing.push('NIMC_ENVS_USERNAME');
    if (!password) missing.push('NIMC_ENVS_PASSWORD');
    if (!orgId) missing.push('NIMC_ENVS_ORG_ID');
    if (!allowedHosts.size) missing.push('NIMC_ENVS_ALLOWED_HOSTS');

    if (missing.length) {
      note = `NIMC eNVS configuration is incomplete (${missing.join(', ')}). No request will be sent.`;
    } else if (!isAllowedServiceUrl(wsdlUrl, allowHttpOverVpn) || !isAllowedServiceUrl(endpoint, allowHttpOverVpn)) {
      note = allowHttpOverVpn
        ? 'The NIMC WSDL and service endpoint must use HTTPS or the explicitly approved private-VPN HTTP transport.'
        : 'The NIMC WSDL and service endpoint must use HTTPS. Private-VPN HTTP requires an explicit backend override.';
    } else {
      const wsdlHost = new URL(wsdlUrl).hostname.toLowerCase();
      const endpointHost = new URL(endpoint).hostname.toLowerCase();
      if (!allowedHosts.has(wsdlHost) || !allowedHosts.has(endpointHost)) {
        note = 'The NIMC WSDL and endpoint hosts must both be listed in NIMC_ENVS_ALLOWED_HOSTS.';
      }
    }
  }

  const available = enabled && authorized && !note;
  return {
    available,
    note,
    wsdlUrl,
    endpoint,
    username,
    password,
    orgId,
    timeoutMs
  };
}

export function getNimcEnvsStatus(env = process.env) {
  const config = readConfig(env);
  return {
    provider: PROVIDER_NAME,
    available: config.available,
    note: config.note || 'NIMC eNVS is configured. Verification requests require fresh customer consent.'
  };
}

function localName(key) {
  return String(key).split(':').at(-1).replace(/[^a-z\d]/gi, '').toLowerCase();
}

function findDeepValue(value, names) {
  if (!value || typeof value !== 'object') return undefined;
  const wanted = new Set(names.map((name) => localName(name)));
  const entries = Array.isArray(value) ? value.entries() : Object.entries(value);
  const objectEntries = [...entries];
  for (const [key, nested] of objectEntries) {
    if (typeof key === 'string' && wanted.has(localName(key))) return nested;
  }
  for (const [, nested] of objectEntries) {
    const result = findDeepValue(nested, names);
    if (result !== undefined) return result;
  }
  return undefined;
}

function firstScalar(value) {
  if (Array.isArray(value)) return firstScalar(value[0]);
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  if (value && typeof value === 'object' && typeof value._ === 'string') return value._.trim();
  return '';
}

function extractLoginString(loginResult) {
  for (const name of ['loginString', 'tokenStringx', 'token']) {
    const token = firstScalar(findDeepValue(loginResult, [name]));
    if (token) return token;
  }
  return '';
}

function isDataRecord(value) {
  return Boolean(value && typeof value === 'object' && Object.keys(value).some((key) => !key.startsWith('$')));
}

function classifySearchResponse(searchResult, requestedNin) {
  const response = findDeepValue(searchResult, ['return']) ?? searchResult;
  const data = findDeepValue(response, ['data']);
  const records = Array.isArray(data) ? data : isDataRecord(data) ? [data] : [];
  const returnedNins = records
    .map((record) => normalizeNin(firstScalar(findDeepValue(record, ['nin']))))
    .filter((value) => /^\d{11}$/.test(value));

  if (returnedNins.includes(requestedNin)) {
    return { outcome: 'match', verificationStatus: 'verified' };
  }
  if (returnedNins.length) {
    return { outcome: 'mismatch', verificationStatus: 'mismatch' };
  }
  return { outcome: 'inconclusive', verificationStatus: 'inconclusive' };
}

async function callSoapOperation(client, name, args, timeoutMs) {
  const operation = client[`${name}Async`];
  if (typeof operation !== 'function') {
    throw new NimcEnvsError('invalid_service_description', 'The configured NIMC WSDL does not expose the required eNVS operation.');
  }
  const response = await operation.call(client, args, { timeout: timeoutMs });
  return Array.isArray(response) ? response[0] : response;
}

export async function verifyNinWithNimc(value, {
  env = process.env,
  soapClientFactory = createClientAsync
} = {}) {
  const nin = normalizeNin(value);
  if (!/^\d{11}$/.test(nin)) {
    throw new NimcEnvsError('invalid_nin', 'A valid 11-digit NIN is required.', 400);
  }

  const config = readConfig(env);
  if (!config.available) {
    throw new NimcEnvsError('not_configured', config.note || 'NIMC eNVS is not configured.', 503);
  }

  try {
    const client = await soapClientFactory(config.wsdlUrl, {
      endpoint: config.endpoint,
      disableCache: true,
      wsdl_options: { timeout: config.timeoutMs }
    });
    if (typeof client.setEndpoint === 'function') client.setEndpoint(config.endpoint);

    // eNVS v1.0 requires a fresh login token for subsequent calls. The PDF
    // specifies the loginString returned by createToken as the search token.
    const login = await callSoapOperation(client, 'createToken', {
      username: config.username,
      password: config.password,
      orgid: config.orgId
    }, config.timeoutMs);
    const token = extractLoginString(login);
    if (!token) {
      throw new NimcEnvsError('authentication_failed', 'NIMC eNVS did not return a usable session token.');
    }

    const search = await callSoapOperation(client, 'searchByNIN', { token, nin }, config.timeoutMs);
    return {
      provider: PROVIDER_NAME,
      ...classifySearchResponse(search, nin)
    };
  } catch (error) {
    if (error instanceof NimcEnvsError) throw error;
    // SOAP errors can include request/response XML. Never pass them to logs or
    // clients because the XML may contain credentials, a session token, or NIN.
    throw new NimcEnvsError('provider_unavailable', 'NIMC eNVS could not be reached or did not return a valid response.');
  }
}
