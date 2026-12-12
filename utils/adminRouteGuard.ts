/**
 * In-memory admin route access tracker for protected admin screens.
 *
 * Because this state lives strictly in JS memory (never persisted to localStorage),
 * typing a protected URL like /patient-records or /appointments-list directly into
 * the browser address bar or reloading the page always starts with no grant and
 * redirects immediately to /admin-login without rendering protected records.
 */

export type ProtectedAdminRoute =
  | '/patient-records'
  | '/appointments-list'
  | '/Doctors-list';

const grantedRoutes = new Set<ProtectedAdminRoute>();

export function grantAdminRouteAccess(route: ProtectedAdminRoute): void {
  grantedRoutes.add(route);
}

export function grantAllAdminRoutesAccess(): void {
  grantedRoutes.add('/patient-records');
  grantedRoutes.add('/appointments-list');
  grantedRoutes.add('/Doctors-list');
}

export function hasAdminRouteAccess(route: ProtectedAdminRoute): boolean {
  return grantedRoutes.has(route);
}

export function clearAdminRouteAccess(): void {
  grantedRoutes.clear();
}

export function isProtectedAdminRoute(route?: string): route is ProtectedAdminRoute {
  return (
    route === '/patient-records' ||
    route === '/appointments-list' ||
    route === '/Doctors-list'
  );
}
