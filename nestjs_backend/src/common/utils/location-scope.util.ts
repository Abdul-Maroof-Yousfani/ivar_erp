import { ForbiddenException } from '@nestjs/common';

export const ALLOWED_LOCATIONS_PREF_KEY = 'allowed_location_ids';

export function parseAllowedLocationIds(raw?: string | null): string[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [
      ...new Set(
        parsed
          .map((id) => (typeof id === 'string' ? id.trim() : ''))
          .filter(Boolean),
      ),
    ];
  } catch {
    return [];
  }
}

export function isUserAdmin(req: any): boolean {
  const perms: string[] = Array.isArray(req?.user?.permissions)
    ? req.user.permissions
    : [];
  const roleName = String(req?.user?.roleName || '').toLowerCase();
  return perms.includes('*') || roleName === 'super_admin' || roleName === 'admin';
}

export function getUserAllowedLocationIds(req: any): string[] {
  if (isUserAdmin(req)) return [];
  const ids = req?.user?.allowedLocationIds;
  if (!Array.isArray(ids)) return [];
  return ids.map((id) => String(id).trim()).filter(Boolean);
}

export interface ResolvedLocationScope {
  isRestricted: boolean;
  excludeWarehouses: boolean;
  allowedLocationIds: string[];
  effectiveLocationId?: string;
  effectiveLocationIds?: string[];
  effectiveWarehouseId?: string;
}

/**
 * Resolves effective location/warehouse filters against the authenticated user's
 * allowedLocationIds (configured in Direct Permissions & Expiry).
 * When restricted to specific outlets:
 * - Warehouses are hidden/excluded everywhere (effectiveWarehouseId = undefined, excludeWarehouses = true)
 * - Unfiltered or 'all' queries are automatically scoped to allowedLocationIds
 * - Explicit location queries are intersected with allowedLocationIds (throws ForbiddenException if none overlap)
 */
export function resolveScopedLocations(
  req: any,
  requestedLocationId?: string,
  requestedWarehouseId?: string,
): ResolvedLocationScope {
  const allowedLocationIds = getUserAllowedLocationIds(req);
  const isRestricted = allowedLocationIds.length > 0;

  const parsedRequested =
    requestedLocationId && requestedLocationId !== 'all'
      ? requestedLocationId
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  if (!isRestricted) {
    const cleanWarehouseId =
      requestedWarehouseId && requestedWarehouseId !== 'all'
        ? requestedWarehouseId
        : undefined;
    return {
      isRestricted: false,
      excludeWarehouses: false,
      allowedLocationIds: [],
      effectiveLocationId:
        parsedRequested.length > 0 ? parsedRequested.join(',') : undefined,
      effectiveLocationIds:
        parsedRequested.length > 0 ? parsedRequested : undefined,
      effectiveWarehouseId: cleanWarehouseId,
    };
  }

  const allowedSet = new Set(allowedLocationIds);
  let effectiveIds: string[];

  if (parsedRequested.length > 0) {
    effectiveIds = parsedRequested.filter((id) => allowedSet.has(id));
    if (effectiveIds.length === 0) {
      throw new ForbiddenException(
        'You do not have permission to view data for the selected outlet(s).',
      );
    }
  } else {
    effectiveIds = allowedLocationIds;
  }

  return {
    isRestricted: true,
    excludeWarehouses: true,
    allowedLocationIds,
    effectiveLocationId: effectiveIds.join(','),
    effectiveLocationIds: effectiveIds,
    effectiveWarehouseId: undefined,
  };
}
