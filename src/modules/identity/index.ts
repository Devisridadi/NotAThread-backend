// identity module: registration, sign-in, Google, sessions, password reset, profile and addresses.
import type { Router } from 'express';
import type { Audit } from '../../core/audit/audit';
import type { Auth } from '../../core/auth/auth';
import type { Database } from '../../core/db/database';
import type { Logger } from '../../core/logger/logger';
import type { IdentityPort } from '../../core/ports/identity.port';
import type { NotificationsPort } from '../../core/ports/notifications.port';
import type { Limiters } from '../../core/rate-limit/limiters';
import { createAddressService } from './identity.addresses';
import { createCustomerAdmin } from './identity.customers';
import { customersController } from './identity.customers.controller';
import { createIdentityController } from './identity.controller';
import { createGoogleClient } from './identity.google-client';
import { createGoogleService } from './identity.google-service';
import { createIdentityPort } from './identity.port';
import { identityRoutes } from './identity.routes';
import { createIdentityService } from './identity.service';
import { createSessions } from './identity.sessions';
import type { GoogleClient, IdentitySettings } from './identity.types';

export interface IdentityDeps {
  database: Database;
  audit: Audit;
  auth: Auth;
  logger: Logger;
  notifications: NotificationsPort;
  settings: IdentitySettings;
  /** The keys switch Google sign-in on. A ready client may be given instead (tests). */
  google: { clientId?: string; clientSecret?: string; redirectUri: string; client?: GoogleClient };
}

export function createIdentityModule(deps: IdentityDeps): { port: IdentityPort; routes(limiters: Limiters): Router } {
  const { database, audit, auth, logger, notifications, settings, google } = deps;
  const sessions = createSessions(database, settings);
  const accounts = createIdentityService({ database, audit, sessions, notifications, settings });
  const addresses = createAddressService(database);
  const client =
    google.client ??
    (google.clientId && google.clientSecret
      ? createGoogleClient({
          clientId: google.clientId,
          clientSecret: google.clientSecret,
          redirectUri: google.redirectUri,
        })
      : null);
  const googleSignIn = createGoogleService({ database, audit, logger, sessions, accounts, settings, client });
  const controller = createIdentityController({ auth, accounts, addresses, google: googleSignIn, settings });

  return {
    port: createIdentityPort(accounts, sessions, database, audit),
    routes: (limiters) => identityRoutes(controller, auth, limiters, customersController(auth, createCustomerAdmin({ database, audit, accounts }))),
  };
}
