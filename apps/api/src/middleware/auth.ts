import type { RequestHandler } from 'express';
import { appCheck, firebaseAuth, firebaseCredentialStatus } from '../config/firebase.js';
import { env } from '../config/env.js';
import { logger } from '../services/logger.js';
import { ApiError } from './errors.js';
import type { Role } from '@easystart/shared';

export interface Principal { uid: string; email: string | null; emailVerified: boolean; phoneNumber?: string | null; displayName?: string | null; authTime: number; roles: Role[] }
declare global { namespace Express { interface Request { principal?: Principal } } }
const ROLES: Role[] = ['user', 'merchant', 'support', 'finance', 'security', 'super_admin'];
export const authenticate: RequestHandler = async (req, _res, next) => {
  const token = req.header('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return next(new ApiError(401, 'AUTH_REQUIRED', 'Please sign in to continue.'));
  if (!env.firebaseEnabled || !firebaseCredentialStatus().ready) {
    return next(new ApiError(503, 'FIREBASE_NOT_CONFIGURED', 'Secure account storage is not configured on this server yet.'));
  }
  try {
    if (env.requireAppCheck) {
      const appCheckToken = req.header('X-Firebase-AppCheck');
      if (!appCheckToken) throw new ApiError(401, 'APP_CHECK_REQUIRED', 'App verification is required.');
      try {
        await appCheck().verifyToken(appCheckToken);
      } catch (err) {
        const code = typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : '';
        if (code.startsWith('app-check/')) throw new ApiError(401, 'INVALID_APP_CHECK', 'App verification failed.');
        throw err;
      }
    }
    // checkRevoked=true requires server-side credentials and prevents revoked sessions.
    const decoded = await firebaseAuth().verifyIdToken(token, true);
    const claims = Array.isArray(decoded.roles) ? decoded.roles : [];
    const roles = claims.filter((role): role is Role => typeof role === 'string' && ROLES.includes(role as Role));
    req.principal = {
      uid: decoded.uid,
      email: decoded.email ?? null,
      emailVerified: decoded.email_verified === true,
      phoneNumber: typeof decoded.phone_number === 'string' ? decoded.phone_number : null,
      displayName: typeof decoded.name === 'string' ? decoded.name : null,
      authTime: decoded.auth_time,
      roles: ['user', ...roles.filter((r) => r !== 'user')],
    };
    return next();
  } catch (error) {
    if (error instanceof ApiError) return next(error);
    const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : '';
    if (code.startsWith('auth/')) {
      return next(new ApiError(401, 'INVALID_SESSION', 'Your session is invalid or has expired. Please sign in again.'));
    }
    logger.error({ requestId: req.id, errorCode: code || 'UNKNOWN', errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Firebase session verification failed');
    return next(new ApiError(503, 'AUTH_SERVICE_UNAVAILABLE', 'Authentication verification is temporarily unavailable. Check the server Firebase Admin configuration.'));
  }
};
export const requireRole = (...roles: Role[]): RequestHandler => (req, _res, next) => {
  if (!req.principal || !roles.some((r) => req.principal?.roles.includes(r))) return next(new ApiError(403, 'FORBIDDEN', 'You do not have permission to access this resource.'));
  next();
};
export const principal = (req: Express.Request): Principal => {
  if (!req.principal) throw new ApiError(401, 'AUTH_REQUIRED', 'Please sign in to continue.');
  return req.principal;
};

/** An ID-token refresh alone is not a fresh authentication. Use the verified auth_time claim. */
export function requireRecentAuth(current: Principal, message = 'Please reauthenticate to continue.'): void {
  const ageSeconds = Date.now() / 1000 - current.authTime;
  if (!Number.isFinite(current.authTime) || ageSeconds < -60 || ageSeconds > 300) {
    throw new ApiError(403, 'RECENT_AUTH_REQUIRED', message);
  }
}
