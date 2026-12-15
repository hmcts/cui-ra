import fs from 'fs';
import { randomBytes } from 'node:crypto';
import { Request, Response, NextFunction } from 'express';
import { InvokerController } from '../../../../main/controllers/invokerController';
import { Route } from '../../../../main/constants';
import { MasterNotFoundError } from '../../../../main/errors';
import { DataManagerDataObject, ReferenceDataResponse } from '../../../../main/interfaces';
import { ExistingFlagsManager, NewFlagsManager } from '../../../../main/managers';
import { flagResourceType, IdamTokenService } from '../../../../main/services';
import { DataTimeUtilities, ServiceConfig, UrlRoute } from '../../../../main/utilities';
import { mockLogger, mockServiceAuth, mockRefData, mockFlagProcessor } from '../../mocks';

jest.mock('node:crypto', () => ({
  ...jest.requireActual('node:crypto'),
  randomBytes: jest.fn(() => Buffer.from('0123456789abcdef', 'hex')),
}));

const tokenDisplay = '0123456789abcdef';
const serviceToken = 'service-token';
const idamToken = 'Bearer test-token';
const dateTime = '2026-12-15T12:00:00.000Z';

// Keep expected service IDs independent of the production mapping so a wrong mapping fails the tests.
const frontendServices = [
  { journey: 'PRIVATELAW', serviceId: 'ABA5' },
  { journey: 'EMPLOYMENT', serviceId: 'BHA1' },
  { journey: 'PCS', serviceId: 'AAA3' },
];

describe('InvokerController', () => {
  let controller: InvokerController;
  let mockRequest: Request;
  let mockResponse: Response;
  let mockNext: NextFunction;
  let logger: ReturnType<typeof mockLogger>;
  let serviceAuth: ReturnType<typeof mockServiceAuth>;
  let refData: ReturnType<typeof mockRefData>;
  let flagProcessor: ReturnType<typeof mockFlagProcessor>;
  let idamTokenService: jest.Mocked<IdamTokenService>;
  let processedData: DataManagerDataObject[];

  beforeEach(() => {
    jest.clearAllMocks();
    mockRequest = {
      params: { id: 'test-id' },
      query: { journey: 'PRIVATELAW' },
      session: { idamToken },
      protocol: 'https',
      headers: { host: 'www.test.com' },
    } as unknown as Request;
    mockResponse = {
      status: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
      redirect: jest.fn().mockReturnThis(),
      render: jest.fn().mockReturnThis(),
    } as unknown as Response;
    mockNext = jest.fn();
    logger = mockLogger();
    serviceAuth = mockServiceAuth();
    refData = mockRefData();
    flagProcessor = mockFlagProcessor();
    idamTokenService = { generateIdamToken: jest.fn().mockResolvedValue('Bearer generated-token') };
    processedData = JSON.parse(fs.readFileSync(__dirname + '/../../data/data-processor-results.json', 'utf-8'));
    jest.spyOn(serviceAuth, 'getToken').mockResolvedValue(serviceToken);
    jest.spyOn(flagProcessor, 'processAll').mockReturnValue(processedData);
    jest.spyOn(DataTimeUtilities, 'getDateTime').mockReturnValue(dateTime);
    jest.spyOn(ServiceConfig.prototype, 'getFlags').mockReturnValue([]);
    controller = new InvokerController(logger, refData, flagProcessor, serviceAuth, idamTokenService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('get', () => {
    test('resets journey history and party name and creates a masked token display', async () => {
      mockRequest.session.history = ['/previous'];
      mockRequest.session.partyname = 'previous party';

      await controller.get(mockRequest, mockResponse, mockNext);

      expect(mockRequest.session.history).toEqual([]);
      expect(mockRequest.session.partyname).toBe('john doe');
      expect(mockRequest.session.idamToken).toBe(idamToken);
      expect(mockRequest.session.idamTokenDisplay).toBe(tokenDisplay);
      expect(randomBytes).toHaveBeenCalledWith(8);
      expect(mockResponse.render).toHaveBeenCalledWith('invoker', { idamTokenDisplay: tokenDisplay });
      expect(mockNext).not.toHaveBeenCalled();
    });

    test('reuses the existing token display', async () => {
      mockRequest.session.idamTokenDisplay = 'existing-display';

      await controller.get(mockRequest, mockResponse, mockNext);

      expect(randomBytes).not.toHaveBeenCalled();
      expect(mockResponse.render).toHaveBeenCalledWith('invoker', { idamTokenDisplay: 'existing-display' });
    });

    test.each([undefined, '', 123])('renders an empty display for an invalid token (%s)', async token => {
      // Exercise malformed runtime input despite the declared string type.
      Object.assign(mockRequest.session, { idamToken: token });
      mockRequest.session.idamTokenDisplay = 'stale-display';

      await controller.get(mockRequest, mockResponse, mockNext);

      expect(randomBytes).not.toHaveBeenCalled();
      expect(mockResponse.render).toHaveBeenCalledWith('invoker', { idamTokenDisplay: '' });
      expect(mockNext).not.toHaveBeenCalled();
    });

    test('forwards rendering errors to the error handler', async () => {
      const error = new Error('Render failed');
      jest.spyOn(mockResponse, 'render').mockImplementation(() => {
        throw error;
      });

      await controller.get(mockRequest, mockResponse, mockNext);

      expect(mockNext).toHaveBeenCalledWith(error);
    });
  });

  describe('startInvoker', () => {
    test('covers exactly the non-empty journey options offered by the invoker frontend', () => {
      const template = fs.readFileSync(__dirname + '/../../../../main/views/invoker.njk', 'utf-8');
      const journeySelect = template.match(/<select\b[^>]*\bid="journey"[^>]*>([\s\S]*?)<\/select>/);
      expect(journeySelect).not.toBeNull();
      const journeys = [...(journeySelect?.[1] ?? '').matchAll(/<option\b[^>]*\bvalue="([^"]+)"/g)].map(
        option => option[1]
      );

      expect(journeys.sort()).toEqual(frontendServices.map(service => service.journey).sort());
    });

    test.each(frontendServices)(
      '$journey requests flags for $serviceId, processes the response and initialises the journey',
      async ({ journey, serviceId }) => {
        mockRequest.query.journey = journey;
        const referenceData: ReferenceDataResponse = JSON.parse(
          fs.readFileSync(__dirname + '/../../data/flags.json', 'utf-8')
        );
        jest.spyOn(refData, 'getFlags').mockResolvedValue(referenceData);

        await controller.startInvoker(mockRequest, mockResponse, mockNext);

        expect(serviceAuth.getToken).toHaveBeenCalledTimes(1);
        expect(refData.getFlags).toHaveBeenCalledTimes(1);
        expect(refData.getFlags).toHaveBeenCalledWith(serviceToken, idamToken, serviceId, flagResourceType.PARTY, true);
        expect(flagProcessor.processAll).toHaveBeenCalledTimes(1);
        expect(flagProcessor.processAll).toHaveBeenCalledWith(dateTime, referenceData, false);
        expect(jest.mocked(flagProcessor.processAll).mock.calls[0][1]).toBe(referenceData);
        expect(mockRequest.session.newmanager).toBeInstanceOf(NewFlagsManager);
        expect(mockRequest.session.newmanager?.data).toBe(processedData);
        expect(mockRequest.session.existingmanager).toBeInstanceOf(ExistingFlagsManager);
        expect(mockRequest.session.existingmanager?.data).toEqual([]);
        const master = mockRequest.session.newmanager?.get('PF0001-RA0001');
        expect(master).toEqual(expect.objectContaining({ _isMaster: true, _enabled: true }));
        expect(mockRequest.session).toEqual(
          expect.objectContaining({
            hmctsserviceid: serviceId,
            welsh: false,
            sessioninit: true,
            masterflagcode: 'RA0001',
            mastername: master?.value.name,
            mastername_cy: master?.value.name_cy,
            callbackUrl: 'https://cui-ra.aat.platform.hmcts.net' + Route.DEMO_SERVICE_DUMMY,
            logoutUrl: 'https://cui-ra.aat.platform.hmcts.net' + Route.ROOT,
          })
        );
        expect(mockResponse.status).toHaveBeenCalledWith(301);
        expect(mockResponse.redirect).toHaveBeenCalledWith(
          UrlRoute.make(Route.JOURNEY_DISPLAY_FLAGS, { id: 'PF0001-RA0001' }, UrlRoute.url(mockRequest))
        );
        expect(mockResponse.render).not.toHaveBeenCalled();
        expect(mockNext).not.toHaveBeenCalled();
      }
    );

    test('removes only flags explicitly marked for removal in the service configuration', async () => {
      jest
        .mocked(ServiceConfig.prototype.getFlags)
        .mockReturnValue([
          { flagCode: 'RA0044', remove: true },
          { flagCode: 'RA0001', remove: false },
          { flagCode: 'RA0002' },
        ]);
      const deleteFlags = jest.spyOn(NewFlagsManager.prototype, 'deleteFlagCodeByDotKeyList');
      expect(processedData.some(flag => flag.value.flagCode === 'RA0044')).toBe(true);

      await controller.startInvoker(mockRequest, mockResponse, mockNext);

      expect(deleteFlags).toHaveBeenCalledWith(['RA0044']);
      expect(mockRequest.session.newmanager?.find('value.flagCode', 'RA0044')).toEqual([]);
      expect(mockResponse.redirect).toHaveBeenCalled();
      expect(mockNext).not.toHaveBeenCalled();
    });

    test.each([undefined, ''])('logs and stops when the IDAM token is missing (%s)', async token => {
      mockRequest.session.idamToken = token;

      await controller.startInvoker(mockRequest, mockResponse, mockNext);

      expect(logger.error).toHaveBeenCalledWith('No IDAM token found in session');
      expect(serviceAuth.getToken).not.toHaveBeenCalled();
      expect(mockResponse.redirect).not.toHaveBeenCalled();
      expect(mockResponse.render).not.toHaveBeenCalled();
      expect(mockNext).not.toHaveBeenCalled();
    });

    test.each([undefined, ['PRIVATELAW'], { service: 'PRIVATELAW' }])(
      'logs and stops for a non-string journey (%s)',
      async journey => {
        mockRequest.query.journey = journey;

        await controller.startInvoker(mockRequest, mockResponse, mockNext);

        expect(logger.error).toHaveBeenCalledWith('Invalid journey parameter');
        expect(serviceAuth.getToken).not.toHaveBeenCalled();
        expect(mockResponse.redirect).not.toHaveBeenCalled();
        expect(mockResponse.render).not.toHaveBeenCalled();
        expect(mockNext).not.toHaveBeenCalled();
      }
    );

    test('forwards the error for an unmapped journey', async () => {
      mockRequest.query.journey = 'UNKNOWN';

      await controller.startInvoker(mockRequest, mockResponse, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(TypeError));
      expect(serviceAuth.getToken).not.toHaveBeenCalled();
      expect(mockResponse.redirect).not.toHaveBeenCalled();
    });

    test.each([null, undefined])('renders the invoker when no reference data is returned (%s)', async data => {
      jest.spyOn(refData, 'getFlags').mockResolvedValue(data as unknown as ReferenceDataResponse);
      jest.spyOn(console, 'log').mockImplementation(() => undefined);

      await controller.startInvoker(mockRequest, mockResponse, mockNext);

      expect(mockResponse.render).toHaveBeenCalledWith('invoker');
      expect(flagProcessor.processAll).not.toHaveBeenCalled();
      expect(mockRequest.session.sessioninit).toBeUndefined();
      expect(mockResponse.redirect).not.toHaveBeenCalled();
      expect(mockNext).not.toHaveBeenCalled();
    });

    test('forwards a missing master flag error', async () => {
      jest.mocked(flagProcessor.processAll).mockReturnValue([]);

      await controller.startInvoker(mockRequest, mockResponse, mockNext);

      expect(mockNext).toHaveBeenCalledWith(new MasterNotFoundError('Master flag with code RA0001 not found'));
      expect(mockRequest.session.sessioninit).toBeUndefined();
      expect(mockResponse.redirect).not.toHaveBeenCalled();
    });

    test.each(['authentication', 'reference data', 'processing'])('forwards %s errors', async dependency => {
      const error = new Error(dependency + ' failed');
      if (dependency === 'authentication') {
        jest.mocked(serviceAuth.getToken).mockRejectedValue(error);
      } else if (dependency === 'reference data') {
        jest.spyOn(refData, 'getFlags').mockRejectedValue(error);
      } else {
        jest.mocked(flagProcessor.processAll).mockImplementation(() => {
          throw error;
        });
      }

      await controller.startInvoker(mockRequest, mockResponse, mockNext);

      expect(mockNext).toHaveBeenCalledWith(error);
      expect(mockResponse.redirect).not.toHaveBeenCalled();
      expect(mockResponse.render).not.toHaveBeenCalled();
    });
  });

  describe('serviceDummy', () => {
    test('sends the service dummy message with the requested ID', async () => {
      await controller.serviceDummy(mockRequest, mockResponse, mockNext);

      expect(mockResponse.send).toHaveBeenCalledWith(
        'This is a service dummy page. Copy the id: test-id and use it in the get request to get the payload'
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    test('forwards response errors', async () => {
      const error = new Error('Send failed');
      jest.spyOn(mockResponse, 'send').mockImplementation(() => {
        throw error;
      });

      await controller.serviceDummy(mockRequest, mockResponse, mockNext);

      expect(mockNext).toHaveBeenCalledWith(error);
    });
  });

  describe('generateIdamToken', () => {
    test('stores the generated token, refreshes its display and redirects to the invoker', async () => {
      mockRequest.session.idamTokenDisplay = 'old-display';

      await controller.generateIdamToken(mockRequest, mockResponse, mockNext);

      expect(idamTokenService.generateIdamToken).toHaveBeenCalledTimes(1);
      expect(mockRequest.session.idamToken).toBe('Bearer generated-token');
      expect(mockRequest.session.idamTokenDisplay).toBe(tokenDisplay);
      expect(randomBytes).toHaveBeenCalledWith(8);
      expect(logger.info).toHaveBeenCalledWith('IDAM token generated successfully');
      expect(mockResponse.redirect).toHaveBeenCalledWith(Route.INVOKER);
      expect(mockNext).not.toHaveBeenCalled();
    });

    test('forwards token generation errors and preserves the current token and display', async () => {
      const error = new Error('Token generation failed');
      idamTokenService.generateIdamToken.mockRejectedValue(error);
      mockRequest.session.idamTokenDisplay = 'old-display';

      await controller.generateIdamToken(mockRequest, mockResponse, mockNext);

      expect(mockNext).toHaveBeenCalledWith(error);
      expect(mockRequest.session.idamToken).toBe(idamToken);
      expect(mockRequest.session.idamTokenDisplay).toBe('old-display');
      expect(randomBytes).not.toHaveBeenCalled();
      expect(logger.info).not.toHaveBeenCalled();
      expect(mockResponse.redirect).not.toHaveBeenCalled();
    });
  });
});
