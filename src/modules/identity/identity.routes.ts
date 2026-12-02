import { apiPaths } from '@nat/contracts/auth';
import { Router, type RequestHandler } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { Limiters } from '../../core/rate-limit/limiters';
import { shopPaths } from '@nat/contracts/paths';
import type { IdentityController } from './identity.controller';
import type { customersController } from './identity.customers.controller';

export function identityRoutes(controller: IdentityController, auth: Auth, limiters: Limiters, customers: ReturnType<typeof customersController>): Router {
  const router = Router();

  const customer = auth.loadSession('customer');
  const admin = auth.loadSession('admin');
  /** A change made by someone who may not be signed in yet. */
  const visitor = [customer, auth.requireCsrf('customer')];
  const asCustomer = [customer, auth.requirePermission('account:manage_own'), auth.requireCsrf('customer')];
  /** Signing out always works; a live session still needs its CSRF token. */
  const csrfWhenSignedIn = (scope: 'customer' | 'admin'): RequestHandler => {
    const check = auth.requireCsrf(scope);
    return (req, res, next) => (auth.principal(res) ? check(req, res, next) : next());
  };
  /** A session of the other kind may not sign out through this door. */
  const ownKind = (permission: 'account:manage_own' | 'admin:access'): RequestHandler => {
    const check = auth.requirePermission(permission);
    return (req, res, next) => (auth.principal(res) ? check(req, res, next) : next());
  };

  const { auth: paths, adminAuth, me } = apiPaths;

  router.get(paths.csrf, customer, controller.csrf('customer'));
  router.get(paths.providers, controller.providers);
  router.post(paths.register, ...visitor, limiters.register, controller.register);
  router.post(paths.login, ...visitor, ...limiters.customerLogin, controller.login);
  router.post(
    paths.logout,
    customer,
    ownKind('account:manage_own'),
    csrfWhenSignedIn('customer'),
    controller.logout('customer'),
  );
  router.get(paths.me, limiters.sessionCheck, customer, auth.requirePermission('account:manage_own'), controller.me);
  router.post(paths.forgotPassword, ...visitor, ...limiters.forgotPassword, controller.forgotPassword);
  router.post(paths.resetPassword, ...visitor, limiters.resetPassword, controller.resetPassword);

  router.get(paths.googleStart, controller.googleStart);
  router.get(paths.googleCallback, customer, controller.googleCallback);
  router.post(paths.googleLink, ...visitor, limiters.linkGoogle, controller.googleLink);

  router.get(me.profile, customer, auth.requirePermission('account:manage_own'), controller.me);
  router.patch(me.profile, ...asCustomer, limiters.profileChange, controller.updateProfile);
  router.post(me.password, ...asCustomer, limiters.changePassword, controller.changePassword);
  router.get(me.addresses, customer, auth.requirePermission('account:manage_own'), controller.listAddresses);
  router.post(me.addresses, ...asCustomer, controller.createAddress);
  router.patch(`${me.addresses}/:id`, ...asCustomer, controller.updateAddress);
  router.delete(`${me.addresses}/:id`, ...asCustomer, controller.removeAddress);

  router.get(adminAuth.csrf, admin, controller.csrf('admin'));
  router.post(adminAuth.login, admin, auth.requireCsrf('admin'), ...limiters.adminLogin, controller.adminLogin);
  router.post(adminAuth.logout, admin, ownKind('admin:access'), csrfWhenSignedIn('admin'), controller.logout('admin'));
  router.get(adminAuth.me, limiters.sessionCheck, admin, auth.requirePermission('admin:access'), controller.me);

  const adminOnly = [admin, auth.requirePermission('admin:access')];
  router.get(shopPaths.admin.customers, ...adminOnly, customers.list);
  router.get('/admin/customers/:id', ...adminOnly, customers.get);
  router.patch('/admin/customers/:id/status', ...adminOnly, auth.requireCsrf('admin'), customers.setStatus);
  router.post('/admin/customers/:id/reset-password', ...adminOnly, auth.requireCsrf('admin'), customers.sendReset);
  return router;
}
