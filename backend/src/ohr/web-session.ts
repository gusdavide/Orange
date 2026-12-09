/**
 * ohr/web-session.ts
 * Gestione sessione autenticata via Web Form (login / cookie _orangehrm)
 * Usa curlRequest per massima affidabilità su Windows/Wireguard.
 */
import { curlRequest } from './curl-client.js';

export class OrangeHrmWebSession {
  private cookieHeader: string | null = null;
  private cookieExpiresAt: number = 0;

  constructor(
    private readonly baseUrl: string,
    private readonly username: string,
    private readonly password: string,
  ) {}

  async getSessionCookie(): Promise<string> {
    const now = Date.now();
    // Cache del cookie per 20 minuti
    if (this.cookieHeader && now < this.cookieExpiresAt) {
      return this.cookieHeader;
    }

    const loginPageUrl = `${this.baseUrl}/web/index.php/auth/login`;
    const validateUrl = `${this.baseUrl}/web/index.php/auth/validate`;

    // 1. GET login page per cookie iniziale e token CSRF
    const loginRes = await curlRequest(loginPageUrl);
    const initialCookie = loginRes.cookies[0] ? loginRes.cookies[0].split(';')[0] : '';
    const html = loginRes.body;

    let csrfToken = '';
    const match1 = html.match(/:token="&quot;([^&]+)&quot;"/);
    const match2 = html.match(/"token":\s*"([^"]+)"/);
    const match3 = html.match(/name="_token"\s+value="([^"]+)"/);
    const match4 = html.match(/:token="([^"]+)"/);

    if (match1) csrfToken = match1[1];
    else if (match2) csrfToken = match2[1];
    else if (match3) csrfToken = match3[1];
    else if (match4) csrfToken = match4[1];

    if (!csrfToken) {
      throw new Error('CSRF token non trovato nella pagina di login di OrangeHRM');
    }

    const postBody = new URLSearchParams({
      _token: csrfToken,
      username: this.username,
      password: this.password,
    }).toString();

    // 2. POST auth/validate
    const authRes = await curlRequest(validateUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: this.baseUrl,
        Referer: loginPageUrl,
      },
      cookies: initialCookie,
      body: postBody,
    });

    const finalCookie = authRes.cookies[0]
      ? authRes.cookies[0].split(';')[0]
      : initialCookie;

    if (!finalCookie) {
      throw new Error('Impossibile ottenere il cookie di sessione da OrangeHRM');
    }

    this.cookieHeader = finalCookie;
    this.cookieExpiresAt = now + 20 * 60 * 1000; // 20 minuti

    return this.cookieHeader;
  }
}
