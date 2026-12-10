/**
 * nimc Envs (test)
 *
 * Server-side service used by more than one route module.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getNimcEnvsStatus, verifyNinWithNimc } from './nimcEnvs.js';

const approvedTestConfig = {
  NIMC_ENVS_ENABLED: 'true',
  NIMC_ENVS_AUTHORIZED: 'true',
  NIMC_ENVS_WSDL_URL: 'https://nvs.example.test/eNVS?wsdl',
  NIMC_ENVS_ENDPOINT: 'https://nvs.example.test/eNVS',
  NIMC_ENVS_USERNAME: 'synthetic-test-user',
  NIMC_ENVS_PASSWORD: 'synthetic-test-password',
  NIMC_ENVS_ORG_ID: 'synthetic-org',
  NIMC_ENVS_ALLOWED_HOSTS: 'nvs.example.test',
  NIMC_ENVS_TIMEOUT_MS: '4000'
};

test('NIMC eNVS is fail-closed until enabled, approved and fully configured', () => {
  assert.equal(getNimcEnvsStatus({}).available, false);
  assert.match(getNimcEnvsStatus({}).note, /disabled/i);

  const unauthorized = getNimcEnvsStatus({
    ...approvedTestConfig,
    NIMC_ENVS_AUTHORIZED: 'false'
  });
  assert.equal(unauthorized.available, false);
  assert.match(unauthorized.note, /authorization/i);

  const incomplete = getNimcEnvsStatus({
    ...approvedTestConfig,
    NIMC_ENVS_PASSWORD: ''
  });
  assert.equal(incomplete.available, false);
  assert.match(incomplete.note, /NIMC_ENVS_PASSWORD/);

  const insecure = getNimcEnvsStatus({
    ...approvedTestConfig,
    NIMC_ENVS_ENDPOINT: 'http://nvs.example.test/eNVS'
  });
  assert.equal(insecure.available, false);
  assert.match(insecure.note, /HTTPS/);

  const unapprovedHost = getNimcEnvsStatus({
    ...approvedTestConfig,
    NIMC_ENVS_ENDPOINT: 'https://other.example.test/eNVS'
  });
  assert.equal(unapprovedHost.available, false);
  assert.match(unapprovedHost.note, /NIMC_ENVS_ALLOWED_HOSTS/);

  const privateVpnHttp = getNimcEnvsStatus({
    ...approvedTestConfig,
    NIMC_ENVS_WSDL_URL: 'http://nvs.internal.test/eNVS?wsdl',
    NIMC_ENVS_ENDPOINT: 'http://nvs.internal.test/eNVS',
    NIMC_ENVS_ALLOWED_HOSTS: 'nvs.internal.test',
    NIMC_ENVS_ALLOW_HTTP_OVER_VPN: 'true'
  });
  assert.equal(privateVpnHttp.available, true);

  assert.equal(insecure.note.includes(approvedTestConfig.NIMC_ENVS_PASSWORD), false);
});

test('eNVS uses createToken loginString, searches only by the stored NIN, and marks only an exact returned match verified', async () => {
  let loginArgs;
  let searchArgs;
  let requestedWsdl;
  let requestedEndpoint;
  let loginTimeout;
  let searchTimeout;
  const result = await verifyNinWithNimc('012-345 67890', {
    env: approvedTestConfig,
    soapClientFactory: async (wsdlUrl, options) => {
      requestedWsdl = wsdlUrl;
      assert.equal(options.endpoint, approvedTestConfig.NIMC_ENVS_ENDPOINT);
      return {
        setEndpoint(endpoint) { requestedEndpoint = endpoint; },
        async createTokenAsync(args, callOptions) {
          loginArgs = args;
          loginTimeout = callOptions.timeout;
          return [{ createTokenResult: { return: { loginString: 'synthetic-opaque-token' } } }];
        },
        async searchByNINAsync(args, callOptions) {
          searchArgs = args;
          searchTimeout = callOptions.timeout;
          return [{ searchByNINResult: { return: {
            data: [{ nin: '01234567890', surname: 'Synthetic Person', birthdate: '1990-01-01' }],
            returnMessage: 'synthetic response'
          } } }];
        }
      };
    }
  });

  assert.equal(requestedWsdl, approvedTestConfig.NIMC_ENVS_WSDL_URL);
  assert.equal(requestedEndpoint, approvedTestConfig.NIMC_ENVS_ENDPOINT);
  assert.deepEqual(loginArgs, {
    username: approvedTestConfig.NIMC_ENVS_USERNAME,
    password: approvedTestConfig.NIMC_ENVS_PASSWORD,
    orgid: approvedTestConfig.NIMC_ENVS_ORG_ID
  });
  assert.deepEqual(searchArgs, { token: 'synthetic-opaque-token', nin: '01234567890' });
  assert.equal(loginTimeout, 4000);
  assert.equal(searchTimeout, 4000);
  assert.deepEqual(result, {
    provider: 'NIMC eNVS',
    outcome: 'match',
    verificationStatus: 'verified'
  });
  assert.equal(JSON.stringify(result).includes('Synthetic Person'), false);
  assert.equal(JSON.stringify(result).includes('synthetic-opaque-token'), false);
});

test('eNVS never marks missing or mismatched returned NIN data verified', async (t) => {
  const cases = [
    {
      name: 'mismatched returned NIN',
      data: [{ nin: '99999999999', surname: 'Synthetic Person' }],
      expected: { outcome: 'mismatch', verificationStatus: 'mismatch' }
    },
    {
      name: 'demographic data without a comparable NIN',
      data: [{ surname: 'Synthetic Person' }],
      expected: { outcome: 'inconclusive', verificationStatus: 'inconclusive' }
    },
    {
      name: 'empty response',
      data: [],
      expected: { outcome: 'inconclusive', verificationStatus: 'inconclusive' }
    }
  ];

  for (const item of cases) {
    await t.test(item.name, async () => {
      const result = await verifyNinWithNimc('01234567890', {
        env: approvedTestConfig,
        soapClientFactory: async () => ({
          async createTokenAsync() { return [{ return: { loginString: 'synthetic-token' } }]; },
          async searchByNINAsync() { return [{ return: { data: item.data, returnMessage: 'synthetic' } }]; }
        })
      });
      assert.equal(result.outcome, item.expected.outcome);
      assert.equal(result.verificationStatus, item.expected.verificationStatus);
      assert.notEqual(result.verificationStatus, 'verified');
    });
  }
});

test('disabled eNVS does not create a SOAP client or make a provider request', async () => {
  let called = false;
  await assert.rejects(
    verifyNinWithNimc('01234567890', {
      env: { ...approvedTestConfig, NIMC_ENVS_ENABLED: 'false' },
      soapClientFactory: async () => { called = true; throw new Error('must not be called'); }
    }),
    (error) => error.code === 'not_configured' && error.statusCode === 503
  );
  assert.equal(called, false);
});

test('SOAP errors are sanitized and never echo the NIN or credentials', async () => {
  const sensitiveDetail = `provider fault for 01234567890 using ${approvedTestConfig.NIMC_ENVS_PASSWORD}`;
  await assert.rejects(
    verifyNinWithNimc('01234567890', {
      env: approvedTestConfig,
      soapClientFactory: async () => ({
        async createTokenAsync() { throw new Error(sensitiveDetail); }
      })
    }),
    (error) => {
      assert.equal(error.code, 'provider_unavailable');
      assert.equal(error.message.includes('01234567890'), false);
      assert.equal(error.message.includes(approvedTestConfig.NIMC_ENVS_PASSWORD), false);
      return true;
    }
  );
});
