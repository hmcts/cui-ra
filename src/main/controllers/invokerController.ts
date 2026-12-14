import autobind from 'autobind-decorator';
import { randomBytes } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { serviceMappings } from '../../../config/serviceMappings';
import {
  DataManagerDataObject,
  FlagProcessorInterface,
  Logger,
  ReferenceData,
  ServiceAuth,
  ServiceConfigFlagInterface,
} from '../interfaces';
import { flagResourceType } from '../services';
import { ExistingFlagsManager, NewFlagsManager } from '../managers';
import { DataTimeUtilities, ServiceConfig, UrlRoute } from '../utilities';
import { MasterNotFoundError } from '../errors';
import { Route } from '../constants';
import { IdamTokenService } from '../services';

@autobind
export class InvokerController {
  constructor(
    private readonly logger: Logger,
    private readonly refdata: ReferenceData,
    private readonly flagProcessor: FlagProcessorInterface,
    private readonly serviceAuth: ServiceAuth,
    private readonly idamTokenService: IdamTokenService
  ) {}

  public async get(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      req.session.history = [];
      req.session.partyname = 'john doe';
      const hasIdamToken = typeof req.session.idamToken === 'string' && req.session.idamToken.length > 0;
      if (hasIdamToken && !req.session.idamTokenDisplay) {
        req.session.idamTokenDisplay = randomBytes(8).toString('hex');
      }
      res.render('invoker', {
        idamTokenDisplay: hasIdamToken ? req.session.idamTokenDisplay : '',
      });
    } catch (e) {
      next(e);
    }
  }

  public async startInvoker(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      // constants
      const idamToken = req.session.idamToken;

      if (!idamToken) {
        this.logger.error('No IDAM token found in session');
        return;
      }

      // need to change host based on environment - local and aat should be aat, demo should be demo etc
      const host = 'https://cui-ra.aat.platform.hmcts.net';

      const journey = req.query.journey;

      if (typeof journey !== 'string') {
        this.logger.error('Invalid journey parameter');
        return;
      }

      const mapping = serviceMappings[journey];
      const serviceId = mapping[0];
      this.logger.info(`Journey: ${journey}. Invoked by HMCTS service with id: ${serviceId}`);

      // fetch case flags using service id. only onboarded services will be reachable.
      // this uses the same logic as the data controller.

      this.logger.info('Service onboarded. Fetching case flags...');
      req.session.hmctsserviceid = serviceId;
      req.session.welsh = false;

      const serviceToken = await this.serviceAuth.getToken();
      const refdata = await this.refdata.getFlags(serviceToken, idamToken, serviceId, flagResourceType.PARTY, true);

      if (refdata) {
        this.logger.info('case flags found');

        const processedData: DataManagerDataObject[] = this.flagProcessor.processAll(
          DataTimeUtilities.getDateTime(),
          refdata,
          req.session.welsh
        );

        req.session.newmanager = new NewFlagsManager();
        req.session.newmanager.set(processedData);
        const config = new ServiceConfig(req.session.hmctsserviceid);

        const flagsToRemove: string[] = config
          .getFlags()
          .filter((item: ServiceConfigFlagInterface) => item.remove === true)
          .map(item => item.flagCode);
        //newFlagsManager remove items based on flagcodes
        req.session.newmanager.deleteFlagCodeByDotKeyList(flagsToRemove);

        req.session.masterflagcode = 'RA0001';
        const master: DataManagerDataObject | null = req.session.newmanager.setMaster(req.session.masterflagcode);
        if (!master) {
          throw new MasterNotFoundError(`Master flag with code ${req.session.masterflagcode} not found`);
        }
        req.session.mastername = master.value.name;
        req.session.mastername_cy = master.value.name_cy;

        req.session.sessioninit = true;

        this.setSessionData(req, host, req.session.newmanager, serviceId, false);

        return res
          .status(301)
          .redirect(UrlRoute.make(Route.JOURNEY_DISPLAY_FLAGS, { id: master.id }, UrlRoute.url(req)));
      } else {
        console.log('No case flags found');
      }

      return res.render('invoker');
    } catch (e) {
      next(e);
    }
  }

  public async serviceDummy(req: Request, res: Response, next: NextFunction): Promise<Response | void> {
    try {
      const id = req.params.id;

      return res.send(
        `This is a service dummy page. Copy the id: ${id} and use it in the get request to get the payload`
      );
    } catch (e) {
      return next(e);
    }
  }

  public async generateIdamToken(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      req.session.idamToken = await this.idamTokenService.generateIdamToken();
      req.session.idamTokenDisplay = randomBytes(8).toString('hex');

      if (this.idamTokenService) {
        this.logger.info('IDAM token generated successfully');
      }

      return res.redirect(Route.INVOKER);
    } catch (e) {
      return next(e);
    }
  }

  private setSessionData(
    req: Request,
    host: string,
    newManager: NewFlagsManager,
    hmctsServiceId: string,
    welsh: boolean,
    existingManager: ExistingFlagsManager = new ExistingFlagsManager()
  ): void {
    req.session.newmanager = newManager;
    req.session.existingmanager = existingManager;
    req.session.callbackUrl = `${host}${Route.DEMO_SERVICE_DUMMY}`;
    req.session.logoutUrl = `${host}${Route.ROOT}`;
    req.session.hmctsserviceid = hmctsServiceId;
    req.session.sessioninit = true;
    req.session.welsh = welsh;
  }
}
