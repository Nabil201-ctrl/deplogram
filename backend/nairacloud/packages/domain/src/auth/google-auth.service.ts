import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';

/**
 * Google OAuth 2.0 Authorization Code flow.
 *
 * Initiate: redirect the user's browser to Google's authorization URL.
 * Callback: Google redirects back with an `code`; exchange it for an ID token,
 * verify the ID token, and extract the user's profile (sub, email, name, picture).
 *
 * Required env vars:
 *   GOOGLE_CLIENT_ID       - from Google Cloud Console
 *   GOOGLE_CLIENT_SECRET   - from Google Cloud Console
 *   GOOGLE_CALLBACK_URL    - e.g. https://api.nairacloud.xyz/v1/auth/google/callback
 */
@Injectable()
export class GoogleAuthService {
  private readonly logger = new Logger(GoogleAuthService.name);
  private readonly clientId: string | undefined;
  private readonly clientSecret: string | undefined;
  private readonly callbackUrl: string | undefined;

  constructor(config: ConfigService) {
    this.clientId = config.get<string>('GOOGLE_CLIENT_ID');
    this.clientSecret = config.get<string>('GOOGLE_CLIENT_SECRET');
    this.callbackUrl = config.get<string>('GOOGLE_CALLBACK_URL');
  }

  /** Build the Google authorization URL to redirect the user to. */
  getAuthorizationUrl(state: string): string {
    if (!this.clientId || !this.callbackUrl) {
      throw new Error(
        'Google OAuth is not configured (missing GOOGLE_CLIENT_ID or GOOGLE_CALLBACK_URL)',
      );
    }
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.callbackUrl,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'offline',
      prompt: 'consent',
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  /** Exchange the authorization code for Google tokens and return the ID token payload. */
  async verifyCode(code: string): Promise<GoogleUserInfo> {
    if (!this.clientId || !this.clientSecret || !this.callbackUrl) {
      throw new Error('Google OAuth is not configured');
    }

    const tokenRes = await axios.post(
      'https://oauth2.googleapis.com/token',
      new URLSearchParams({
        code,
        client_id: this.clientId,
        client_secret: this.clientSecret,
        redirect_uri: this.callbackUrl,
        grant_type: 'authorization_code',
      }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
    );

    const idToken = tokenRes.data.id_token as string | undefined;
    if (!idToken) {
      throw new Error('No id_token returned from Google');
    }

    // Verify the ID token via Google's tokeninfo endpoint.
    const infoRes = await axios.get<GoogleTokenInfo>('https://oauth2.googleapis.com/tokeninfo', {
      params: { id_token: idToken },
    });

    const info = infoRes.data;
    if (info.aud !== this.clientId) {
      throw new Error('ID token audience mismatch');
    }

    return {
      sub: info.sub,
      email: info.email,
      name: info.name ?? undefined,
      picture: info.picture ?? undefined,
      emailVerified: info.email_verified === 'true',
    };
  }
}

export interface GoogleUserInfo {
  sub: string;
  email: string;
  name?: string;
  picture?: string;
  emailVerified: boolean;
}

interface GoogleTokenInfo {
  sub: string;
  aud: string;
  email: string;
  email_verified: string;
  name?: string;
  picture?: string;
  iss: string;
  azp: string;
}
