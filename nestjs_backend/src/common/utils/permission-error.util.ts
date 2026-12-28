/**
 * Builds a user-friendly 403 Forbidden message when a user lacks required permissions.
 */
export function formatPermissionDeniedMessage(
  requiredPermissions?: string[],
): string {
  const permissions = (requiredPermissions || []).filter(Boolean);
  if (permissions.length === 0) {
    return 'Permission denied. Please contact admin.';
  }
  return `${permissions.join(', ')}: You don't have this permission. Please contact admin.`;
}
