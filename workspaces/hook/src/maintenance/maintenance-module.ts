import { hookChannels } from '../hooks/hook-channels.ts';

/**
 * The maintenance commands of `@leyyo/server` (`HttpMaintenanceCommand`): the central
 * application turns routes of every service off and on with them.
 */
const MAINTENANCE_COMMAND_CHANNELS = ['http.maintenance-on', 'http.maintenance-off'] as const;

/**
 * The module of the HTTP maintenance: for now it only reserves the command channels, so no
 * service with a hook token can post one and turn off the routes of every service (without
 * `HUB_SIGNING_KEY` a service would apply it). The routes that queue them are not built yet.
 */
class MaintenanceModule {
  private _isRegistered = false;

  /** Reserves the command channels on the plumbing; once. */
  register(): void {
    if (this._isRegistered) {
      return;
    }
    this._isRegistered = true;
    for (const channel of MAINTENANCE_COMMAND_CHANNELS) {
      hookChannels.reserve(channel);
    }
  }
}

/** The maintenance module of the server. */
export const maintenanceModule = new MaintenanceModule();
