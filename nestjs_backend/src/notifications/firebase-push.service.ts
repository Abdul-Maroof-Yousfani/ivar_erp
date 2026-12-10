import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import { PrismaMasterService } from '../database/prisma-master.service';

interface ServiceAccountCredentials {
  project_id: string;
  client_email: string;
  private_key: string;
}

export interface PushNotificationPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
}

export interface PushDispatchResult {
  sent: boolean;
  successCount: number;
  failureCount: number;
  tokenCount: number;
  error?: string;
}

@Injectable()
export class FirebasePushService implements OnModuleInit {
  private readonly logger = new Logger(FirebasePushService.name);
  private credentials: ServiceAccountCredentials | null = null;
  private cachedAccessToken: { token: string; expiresAt: number } | null = null;

  constructor(private readonly prismaMaster: PrismaMasterService) {}

  onModuleInit() {
    this.loadCredentials();
  }

  private loadCredentials(): ServiceAccountCredentials | null {
    if (this.credentials) return this.credentials;

    try {
      const jsonEnv = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
      const pathEnv = process.env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim();

      let parsed: any = null;
      if (jsonEnv) {
        const raw = jsonEnv.startsWith('{')
          ? jsonEnv
          : Buffer.from(jsonEnv, 'base64').toString('utf8');
        parsed = JSON.parse(raw);
      } else if (pathEnv && fs.existsSync(pathEnv)) {
        parsed = JSON.parse(fs.readFileSync(pathEnv, 'utf8'));
      } else if (
        process.env.FIREBASE_PROJECT_ID &&
        process.env.FIREBASE_CLIENT_EMAIL &&
        process.env.FIREBASE_PRIVATE_KEY
      ) {
        parsed = {
          project_id: process.env.FIREBASE_PROJECT_ID.trim(),
          client_email: process.env.FIREBASE_CLIENT_EMAIL.trim(),
          private_key: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
        };
      }

      if (
        parsed?.project_id &&
        parsed?.client_email &&
        parsed?.private_key
      ) {
        this.credentials = {
          project_id: parsed.project_id,
          client_email: parsed.client_email,
          private_key: String(parsed.private_key).replace(/\\n/g, '\n'),
        };
        this.logger.log(
          `Firebase FCM push configured for project: ${this.credentials.project_id}`,
        );
        return this.credentials;
      }
    } catch (error: any) {
      this.logger.error(
        `Failed to parse Firebase credentials: ${error?.message || error}`,
      );
    }

    this.logger.warn(
      'Firebase FCM push is not configured (set FIREBASE_SERVICE_ACCOUNT_JSON, FIREBASE_SERVICE_ACCOUNT_PATH, or FIREBASE_PROJECT_ID/FIREBASE_CLIENT_EMAIL/FIREBASE_PRIVATE_KEY).',
    );
    return null;
  }

  isConfigured(): boolean {
    return !!this.loadCredentials();
  }

  async registerToken(
    userId: string,
    input: {
      token: string;
      platform?: string;
      deviceId?: string;
      deviceName?: string;
    },
  ) {
    const cleanToken = input.token?.trim();
    if (!cleanToken) {
      return { status: false, message: 'FCM token is required' };
    }

    const record = await this.prismaMaster.userFcmToken.upsert({
      where: { token: cleanToken },
      update: {
        userId,
        platform: input.platform || null,
        deviceId: input.deviceId || null,
        deviceName: input.deviceName || null,
        isActive: true,
        lastUsedAt: new Date(),
      },
      create: {
        userId,
        token: cleanToken,
        platform: input.platform || null,
        deviceId: input.deviceId || null,
        deviceName: input.deviceName || null,
        isActive: true,
        lastUsedAt: new Date(),
      },
    });

    return { status: true, data: record };
  }

  async unregisterToken(userId: string, token: string) {
    const cleanToken = token?.trim();
    if (!cleanToken) {
      return { status: false, message: 'FCM token is required' };
    }

    await this.prismaMaster.userFcmToken.updateMany({
      where: { userId, token: cleanToken },
      data: { isActive: false },
    });

    return { status: true };
  }

  private base64UrlEncode(input: Buffer | string): string {
    return Buffer.from(input)
      .toString('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
  }

  private async getAccessToken(
    creds: ServiceAccountCredentials,
  ): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    if (this.cachedAccessToken && this.cachedAccessToken.expiresAt > now + 60) {
      return this.cachedAccessToken.token;
    }

    const header = this.base64UrlEncode(
      JSON.stringify({ alg: 'RS256', typ: 'JWT' }),
    );
    const payload = this.base64UrlEncode(
      JSON.stringify({
        iss: creds.client_email,
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600,
      }),
    );

    const unsignedJwt = `${header}.${payload}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(unsignedJwt);
    signer.end();
    const signature = this.base64UrlEncode(signer.sign(creds.private_key));
    const assertion = `${unsignedJwt}.${signature}`;

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Firebase OAuth2 token error (${res.status}): ${errText}`);
    }

    const json = (await res.json()) as {
      access_token: string;
      expires_in?: number;
    };
    this.cachedAccessToken = {
      token: json.access_token,
      expiresAt: now + (json.expires_in || 3600),
    };
    return json.access_token;
  }

  async sendToUser(
    userId: string,
    payload: PushNotificationPayload,
  ): Promise<PushDispatchResult> {
    const creds = this.loadCredentials();
    if (!creds) {
      return {
        sent: false,
        successCount: 0,
        failureCount: 0,
        tokenCount: 0,
        error: 'Firebase credentials not configured',
      };
    }

    const tokens = await this.prismaMaster.userFcmToken.findMany({
      where: { userId, isActive: true },
      select: { id: true, token: true },
    });

    if (tokens.length === 0) {
      return {
        sent: false,
        successCount: 0,
        failureCount: 0,
        tokenCount: 0,
        error: 'No active FCM device tokens found for user',
      };
    }

    let accessToken: string;
    try {
      accessToken = await this.getAccessToken(creds);
    } catch (error: any) {
      this.logger.error(
        `Failed to obtain Firebase access token: ${error?.message || error}`,
      );
      return {
        sent: false,
        successCount: 0,
        failureCount: tokens.length,
        tokenCount: tokens.length,
        error: error?.message || 'Failed to authenticate with Firebase',
      };
    }

    const stringifiedData: Record<string, string> = {};
    if (payload.data) {
      for (const [k, v] of Object.entries(payload.data)) {
        if (v !== undefined && v !== null) {
          stringifiedData[k] = String(v);
        }
      }
    }

    const endpoint = `https://fcm.googleapis.com/v1/projects/${creds.project_id}/messages:send`;
    let successCount = 0;
    let failureCount = 0;
    let lastError: string | undefined;

    for (const row of tokens) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            message: {
              token: row.token,
              notification: {
                title: payload.title,
                body: payload.body,
              },
              data: stringifiedData,
              android: {
                priority: 'HIGH',
                notification: {
                  sound: 'default',
                  channel_id: 'hr_warnings',
                },
              },
              apns: {
                headers: {
                  'apns-priority': '10',
                },
                payload: {
                  aps: {
                    sound: 'default',
                    'content-available': 1,
                  },
                },
              },
            },
          }),
        });

        if (res.ok) {
          successCount++;
          await this.prismaMaster.userFcmToken
            .update({
              where: { id: row.id },
              data: { lastUsedAt: new Date() },
            })
            .catch(() => undefined);
        } else {
          failureCount++;
          const errBody = await res.text();
          lastError = `FCM ${res.status}: ${errBody}`;
          if (
            errBody.includes('UNREGISTERED') ||
            errBody.includes('registration-token-not-registered') ||
            errBody.includes('invalid-registration-token')
          ) {
            await this.prismaMaster.userFcmToken
              .update({
                where: { id: row.id },
                data: { isActive: false },
              })
              .catch(() => undefined);
          }
        }
      } catch (err: any) {
        failureCount++;
        lastError = err?.message || 'Network error sending FCM push';
      }
    }

    return {
      sent: successCount > 0,
      successCount,
      failureCount,
      tokenCount: tokens.length,
      error: successCount > 0 ? undefined : lastError,
    };
  }
}
