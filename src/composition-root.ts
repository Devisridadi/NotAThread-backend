import type { Express } from 'express';
import { healthRoutes } from './core/health/health.routes';
import { createApp } from './core/http/app';

/** The only file that sees every module. Modules are created and wired here. */
export function buildApp(): Express {
  return createApp([healthRoutes()]);
}
