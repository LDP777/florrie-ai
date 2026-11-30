import { paywall } from './require-plan.js';

// A lapsed subscription must not prevent a salon fulfilling a privacy request.
// These exact paths still run the route's requireAuth and tenant ownership check.
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const exportPath = new RegExp(`^/${UUID}/export/?$`, 'i');
const erasePath = new RegExp(`^/${UUID}/?$`, 'i');
export function clientPrivacyAccess(subscriptionCheck = paywall) {
  return (req, res, next) => {
    if (req.method === 'GET' && exportPath.test(req.path)
      || req.method === 'DELETE' && erasePath.test(req.path)) return next();
    return subscriptionCheck(req, res, next);
  };
}
