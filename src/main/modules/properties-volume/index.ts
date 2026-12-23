import path from 'path';

import * as propertiesVolume from '@hmcts/properties-volume';
import config from 'config';
import { Application } from 'express';
import { get, set } from 'lodash';

export class PropertiesVolume {
  enableFor(server: Application): void {
    if (server.locals.ENV === 'development') {
      propertiesVolume.addTo(config, { mountPoint: path.resolve(server.locals.appRoot, 'secrets/') });
    } else {
      propertiesVolume.addTo(config);
    }
    this.setSecret('secrets.cui.app-insights-connection-string', 'appInsights.connectionString');
    this.setSecret('secrets.cui.s2s-secret', 'services.s2s.secret');
    this.setSecret('secrets.cui.redis-access-key', 'session.redis.key');
    this.setSecret('secrets.cui.session-secret', 'session.secret');
    this.setSecret('secrets.cui.cui-system-user-username', 'services.cuiSystemUser.username');
    this.setSecret('secrets.cui.cui-system-user-password', 'services.cuiSystemUser.password');
    this.setSecret('secrets.cui.idam-client-secret', 'services.idam.clientSecret');
  }

  private setSecret(fromPath: string, toPath: string): void {
    if (config.has(fromPath)) {
      set(config, toPath, get(config, fromPath));
    }
  }
}
