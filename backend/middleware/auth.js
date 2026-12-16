import { bearerToken, signSession, verifySession } from '../lib/authTokens.js';
import pool from '../config/database.js';
import { isSessionValid } from '../lib/security.js';

export const authenticateToken = async (req, res, next) => {
  const token = bearerToken(req);

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  let decoded;
  try {
    decoded = verifySession(token);
  } catch {
    return res.status(403).json({ error: 'Invalid or expired access token' });
  }
  try {

    // Only fully authenticated client tokens are accepted (never pending-OTP or staff tokens)
    if (decoded.pending || decoded.role !== 'client' || !decoded.userId || !decoded.jti) {
      return res.status(403).json({ error: 'Invalid or expired token' });
    }

    const sessionOk = await isSessionValid(decoded.jti, 'client', decoded.userId);
    if (!sessionOk) {
      return res.status(401).json({ error: 'Access token expired. Please sign in again.' });
    }

    // Verify user still exists and has not been deleted
    const result = await pool.query(
      'SELECT id, email, name, deleted_at, session_version FROM "user" WHERE id = $1 AND deleted_at IS NULL',
      [decoded.userId]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'User not found' });
    }

    req.user = result.rows[0];
    req.auth = { jti: decoded.jti, role: 'client' };
    next();
  } catch {
    console.error('Client session lookup failed');
    return res.status(503).json({ error: 'Session service unavailable. Please try again.' });
  }
};

export const generateToken = (userId, jti) => {
  return signSession({ userId, role: 'client', jti });
};
