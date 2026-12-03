import { YcHttpEvent, YcHttpResponse } from '../types.js';
import { json } from '../lib/http.js';

export async function handleHealth(event: YcHttpEvent): Promise<YcHttpResponse> {
  const buildId = (process.env.BUILD_ID || process.env.RELEASE_VERSION || 'dev').trim();
  return json(event, 200, {
    ok: true,
    status: 'healthy',
    buildId,
    timestamp: new Date().toISOString(),
  });
}
