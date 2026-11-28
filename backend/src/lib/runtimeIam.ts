/**
 * backend/src/lib/runtimeIam.ts
 *
 * Stores the runtime IAM access token provided by the Yandex Cloud Function execution context.
 * In Serverless Yandex Cloud Functions, the invocation context provides:
 *   context.token.access_token (or context.token.accessToken)
 * which represents the IAM token of the service account attached to the function.
 */

let runtimeIamToken: string | null = null;

export function setRuntimeIamToken(token: string | null | undefined): void {
  if (token && typeof token === 'string' && token.trim()) {
    runtimeIamToken = token.trim();
  }
}

export function getRuntimeIamToken(): string | null {
  return runtimeIamToken;
}
