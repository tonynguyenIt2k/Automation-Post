import { getAdminAuthStatus } from '../../_adminAuth.js';
import type { ApiRequest, ApiResponse } from '../../_types.js';

export default function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json(getAdminAuthStatus(req));
}
