import pool from '../config/database.js';

// Only these read paths identify the client. Numeric write paths identify individual records.
const clientReadPath = /^\/(?:profile|goals?|expenses?|loans?|planned-loans|assets?|work-assets|insurances?|asset-columns|user-tags|expense-categories|expense-tags)\/(\d+)\/?$/i;

function clientId(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (!/^[1-9]\d{0,9}$/.test(String(value)) || Number(value) > 2147483647) return null;
  return Number(value);
}

export const setAdminUserContext = async (req, res, next) => {
  try {
    if (!['admin', 'super_admin'].includes(req.admin?.role)) {
      return res.status(403).json({ error: 'Admin access required' });
    }
    const pathId = ['GET', 'HEAD'].includes(req.method) ? clientReadPath.exec(req.path)?.[1] : undefined;
    const ids = [req.query.userId, req.body?.userId, req.params.userId, pathId]
      .filter(value => value !== undefined).map(clientId);
    if (!ids.length || ids.includes(null)) {
      return res.status(400).json({ error: 'A valid userId is required' });
    }
    const [userId] = ids;
    if (ids.some(id => id !== userId)) {
      return res.status(403).json({ error: 'The client IDs do not match' });
    }

    const result = await pool.query(
      'SELECT id, email, name, admin_id FROM "user" WHERE id = $1 AND deleted_at IS NULL',
      [userId]
    );
    const user = result.rows[0];
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (req.admin.role === 'admin' && user.admin_id !== req.admin.id) {
      return res.status(403).json({ error: 'Access denied. User is not assigned to you' });
    }

    req.user = user;
    next();
  } catch {
    console.error('Error setting admin user context');
    res.status(500).json({ error: 'Internal server error' });
  }
};
