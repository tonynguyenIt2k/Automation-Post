import { requireAdminAuth } from '../_adminAuth.js';
import { listUsers } from '../_store.js';
import type { ApiRequest, ApiResponse } from '../_types.js';

export default function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  if (!requireAdminAuth(req, res)) return;
  return res.status(200).json(listUsers());
}
