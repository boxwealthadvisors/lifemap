import jwt from 'jsonwebtoken'

const ISSUER = 'lifemap.finance'
const AUDIENCE = 'lifemap-api'
const PENDING_AUDIENCE = 'lifemap-login'
const ALGORITHM = 'HS256'

export function bearerToken(req) {
  return /^Bearer +([^\s]+)$/i.exec(req.headers.authorization || '')?.[1]
}

export function signSession(claims) {
  return jwt.sign(claims, process.env.JWT_SECRET, {
    algorithm: ALGORITHM, issuer: ISSUER, audience: AUDIENCE,
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  })
}

export function verifySession(token, { ignoreExpiration = false } = {}) {
  const claims = jwt.verify(token, process.env.JWT_SECRET, {
    algorithms: [ALGORITHM], issuer: ISSUER, audience: AUDIENCE, ignoreExpiration,
  })
  if (claims.pending || typeof claims.jti !== 'string' || !claims.jti || !Number.isSafeInteger(claims.exp)) {
    throw new Error('Invalid session')
  }
  return claims
}

export function signPending(role, account) {
  return jwt.sign({ pending: true, role, id: account.id, sv: account.session_version ?? 1 }, process.env.JWT_SECRET, {
    algorithm: ALGORITHM, issuer: ISSUER, audience: PENDING_AUDIENCE, expiresIn: '5m',
  })
}

export function readPending(token) {
  try {
    const claims = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: [ALGORITHM], issuer: ISSUER, audience: PENDING_AUDIENCE, maxAge: '5m',
    })
    if (claims.pending !== true || !['client', 'admin', 'super_admin'].includes(claims.role)
      || !Number.isSafeInteger(claims.id) || !Number.isSafeInteger(claims.sv)) return null
    return claims
  } catch {
    return null
  }
}
