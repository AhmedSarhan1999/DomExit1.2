import { YcHttpEvent, YcHttpResponse } from '../types.js';
import { json } from '../lib/http.js';

export async function handleHealth(event: YcHttpEvent): Promise<YcHttpResponse> {
  return json(event, 200, {
    ok: true,
    status: 'healthy',
    timestamp: new Date().toISOString(),
  });
}
