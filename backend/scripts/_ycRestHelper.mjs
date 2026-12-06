/**
 * backend/scripts/_ycRestHelper.mjs
 * Official Yandex Cloud REST API client using Node.js fetch + SA JWT signing.
 * Used as a fallback when `yc` CLI (Go binary) cannot verify proxy TLS certs on Windows.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

function loadServiceAccountKeyFromYcConfig() {
  const cfgPath = path.join(os.homedir(), '.config', 'yandex-cloud', 'config.yaml');
  if (!fs.existsSync(cfgPath)) {
    throw new Error(`Yandex Cloud config not found at ${cfgPath}`);
  }
  const raw = fs.readFileSync(cfgPath, 'utf-8');
  const mKeyId = raw.match(/^\s*id:\s*(\S+)/m);
  const mSaId = raw.match(/^\s*service_account_id:\s*(\S+)/m);
  const mPriv = raw.match(/(-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----)/);
  if (!mKeyId || !mSaId || !mPriv) {
    throw new Error('Could not parse service-account-key (id, service_account_id, private_key) from yc config.yaml');
  }
  const keyId = mKeyId[1].trim();
  const saId = mSaId[1].trim();
  const privateKey =
    mPriv[1]
      .split(/\r?\n/)
      .map((l) => l.trim())
      .join('\n') + '\n';
  return { keyId, saId, privateKey };
}

export async function getYcIamToken() {
  const { keyId, saId, privateKey } = loadServiceAccountKeyFromYcConfig();
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'PS256', kid: keyId })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      aud: 'https://iam.api.cloud.yandex.net/iam/v1/tokens',
      iss: saId,
      iat: now,
      exp: now + 300,
    })
  ).toString('base64url');

  const sign = crypto.createSign('RSA-SHA256');
  sign.update(`${header}.${payload}`);
  const sig = sign
    .sign({
      key: privateKey,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: 32,
    })
    .toString('base64url');

  const res = await fetch('https://iam.api.cloud.yandex.net/iam/v1/tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jwt: `${header}.${payload}.${sig}` }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`IAM token exchange failed (${res.status}): ${text}`);
  }
  const parsed = JSON.parse(text);
  if (!parsed.iamToken) {
    throw new Error('IAM token missing in response');
  }
  return parsed.iamToken;
}

async function ycFetchJson(url, iamToken, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${iamToken}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`YC API ${options.method || 'GET'} ${url} failed (${res.status}): ${text}`);
  }
  return data;
}

export async function waitForOperationRest(iamToken, operationId, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const op = await ycFetchJson(`https://operation.api.cloud.yandex.net/operations/${operationId}`, iamToken);
    if (op.done) {
      if (op.error) {
        throw new Error(`YC operation ${operationId} failed: ${JSON.stringify(op.error)}`);
      }
      return op.response || op;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`YC operation ${operationId} timed out after ${timeoutMs}ms`);
}

export async function getFunctionByNameRest(iamToken, folderId, name) {
  const data = await ycFetchJson(
    `https://serverless-functions.api.cloud.yandex.net/functions/v1/functions?folderId=${encodeURIComponent(folderId)}`,
    iamToken
  );
  const fn = (data.functions || []).find((f) => f.name === name);
  if (!fn) {
    throw new Error(`Cloud Function "${name}" not found in folder ${folderId}`);
  }
  return fn;
}

export async function getApiGatewayByNameRest(iamToken, folderId, name) {
  const data = await ycFetchJson(
    `https://serverless-apigateway.api.cloud.yandex.net/apigateways/v1/apigateways?folderId=${encodeURIComponent(folderId)}`,
    iamToken
  );
  const gw = (data.apiGateways || []).find((g) => g.name === name);
  if (!gw) {
    throw new Error(`API Gateway "${name}" not found in folder ${folderId}`);
  }
  return gw;
}

export async function updateApiGatewaySpecRest(iamToken, apigwId, openapiSpec) {
  const op = await ycFetchJson(
    `https://serverless-apigateway.api.cloud.yandex.net/apigateways/v1/apigateways/${encodeURIComponent(apigwId)}`,
    iamToken,
    {
      method: 'PATCH',
      body: JSON.stringify({
        updateMask: 'openapiSpec',
        openapiSpec,
      }),
    }
  );
  if (op?.id) {
    return await waitForOperationRest(iamToken, op.id);
  }
  return op;
}

export async function resolveLockboxSecretsRest(iamToken, secretId, candidateKeys) {
  if (!secretId) {
    return { secrets: [], boundKeys: new Set() };
  }
  const secretMeta = await ycFetchJson(
    `https://lockbox.api.cloud.yandex.net/lockbox/v1/secrets/${encodeURIComponent(secretId)}`,
    iamToken
  );
  const versionId = secretMeta?.currentVersion?.id || '';
  const availableKeys = new Set(secretMeta?.currentVersion?.payloadEntryKeys || []);
  if (!versionId || availableKeys.size === 0) {
    return { secrets: [], boundKeys: new Set() };
  }

  const secrets = [];
  const boundKeys = new Set();
  for (const key of candidateKeys) {
    if (!availableKeys.has(key)) continue;
    secrets.push({
      id: secretId,
      versionId,
      key,
      environmentVariable: key,
    });
    boundKeys.add(key);
  }
  return { secrets, boundKeys };
}

export async function createFunctionVersionRest(
  iamToken,
  {
    functionId,
    runtime = 'nodejs22',
    entrypoint,
    memoryBytes,
    executionTimeout,
    serviceAccountId,
    environment,
    secrets = [],
    zipPath,
    description = '',
  }
) {
  const zipBuf = fs.readFileSync(zipPath);
  if (zipBuf.length > 3_500_000) {
    throw new Error(`ZIP archive ${zipPath} (${zipBuf.length} bytes) exceeds 3.5 MB inline REST limit`);
  }
  const cleanEnv = {};
  for (const [k, v] of Object.entries(environment || {})) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      cleanEnv[k] = String(v).trim();
    }
  }
  const body = {
    functionId,
    runtime,
    entrypoint,
    resources: { memory: String(memoryBytes) },
    executionTimeout,
    serviceAccountId,
    environment: cleanEnv,
    secrets,
    content: zipBuf.toString('base64'),
    ...(description ? { description } : {}),
  };

  const op = await ycFetchJson(
    'https://serverless-functions.api.cloud.yandex.net/functions/v1/versions',
    iamToken,
    {
      method: 'POST',
      body: JSON.stringify(body),
    }
  );
  if (op?.id) {
    return await waitForOperationRest(iamToken, op.id);
  }
  return op;
}
