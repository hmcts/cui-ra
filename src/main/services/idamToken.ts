import axios from 'axios';
import config from 'config';



export class IdamTokenService {
  public async generateIdamToken(): Promise<string> {
    const IDAM_URL = `${config.get('services.idam.url')}/o/token`;

    const queryParameters = new URLSearchParams({
      grant_type: 'password',
      username: config.get('services.cuiSystemUser.username'),
      password: config.get('services.cuiSystemUser.password'),
      client_id: 'cuiys-microservice',
      client_secret: config.get('services.idam.clientSecret'),
      scope: 'openid profile roles',
    });

    const response = await axios.post(IDAM_URL, queryParameters.toString(), {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      validateStatus: () => true,
    });

    if (response.status < 300) {
      return `Bearer ${response.data.access_token}`;
    }

    return typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
  }
}
