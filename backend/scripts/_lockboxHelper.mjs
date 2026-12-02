import { execFileSync } from 'node:child_process';

/**
 * Resolves Yandex Lockbox secret bindings (`--secret`) for Cloud Functions deployment
 * and strips any secret values from plaintext `--environment` variables.
 */
export function resolveLockboxBindings(targetEnvConfig, envMap, candidateKeys) {
  const secretFlags = [];
  const cleanEnvMap = { ...envMap };
  const secretId = targetEnvConfig?.lockboxSecretId;
  const secretName = targetEnvConfig?.lockboxSecretName;
  const secretRef = secretId || secretName;

  if (!secretRef) {
    return { secretFlags, envMap: cleanEnvMap, usingLockbox: false };
  }

  let availableKeys = new Set();
  let versionId = targetEnvConfig?.lockboxVersionId || '';

  try {
    const raw = execFileSync('yc', ['lockbox', 'secret', 'get', secretRef, '--format', 'json'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20000,
    });
    const secretMeta = JSON.parse(raw);
    versionId = secretMeta?.current_version?.id || versionId;
    for (const k of secretMeta?.current_version?.payload_entry_keys || []) {
      availableKeys.add(k);
    }
  } catch {
    return { secretFlags, envMap: cleanEnvMap, usingLockbox: false };
  }

  if (availableKeys.size === 0 || !versionId) {
    return { secretFlags, envMap: cleanEnvMap, usingLockbox: false };
  }

  for (const envVarName of candidateKeys) {
    const lockboxKey = envVarName;
    if (!availableKeys.has(lockboxKey)) continue;
    secretFlags.push(
      `--secret id=${secretRef},version-id=${versionId},key=${lockboxKey},environment-variable=${envVarName}`
    );
    delete cleanEnvMap[envVarName];
  }

  return {
    secretFlags,
    envMap: cleanEnvMap,
    usingLockbox: secretFlags.length > 0,
  };
}
