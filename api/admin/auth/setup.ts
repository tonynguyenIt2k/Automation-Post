import { setupInitialAdminPin } from '../../_adminAuth.js';
import { getRequestBody, type ApiRequest, type ApiResponse } from '../../_types.js';

export default function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  res.setHeader('Cache-Control', 'no-store');
  const body = getRequestBody(req);
  const result = setupInitialAdminPin(body.pin, body.confirmPin);
  if (!result.ok) {
    return res.status(result.status).json({ ok: false, error: result.error });
  }
  return res.status(200).json(result);
}
