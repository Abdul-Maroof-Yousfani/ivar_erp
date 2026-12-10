import { FirebasePushService } from './firebase-push.service';

describe('FirebasePushService', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('degrades gracefully when Firebase credentials are not configured', async () => {
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    delete process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
    delete process.env.FIREBASE_PROJECT_ID;
    delete process.env.FIREBASE_CLIENT_EMAIL;
    delete process.env.FIREBASE_PRIVATE_KEY;

    const prismaMaster: any = {
      userFcmToken: {
        findMany: jest.fn(),
        upsert: jest.fn(),
        updateMany: jest.fn(),
      },
    };
    const service = new FirebasePushService(prismaMaster);

    expect(service.isConfigured()).toBe(false);
    const result = await service.sendToUser('user-1', {
      title: 'IVAR WARNING LETTER',
      body: 'Test warning',
    });
    expect(result.sent).toBe(false);
    expect(result.error).toBe('Firebase credentials not configured');
  });

  it('registers and unregisters FCM device tokens', async () => {
    const prismaMaster: any = {
      userFcmToken: {
        upsert: jest.fn().mockResolvedValue({
          id: 'tok-1',
          userId: 'user-1',
          token: 'fcm-token-123',
          platform: 'android',
          isActive: true,
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const service = new FirebasePushService(prismaMaster);

    const reg = await service.registerToken('user-1', {
      token: ' fcm-token-123 ',
      platform: 'android',
      deviceId: 'dev-1',
    });
    expect(reg.status).toBe(true);
    expect(prismaMaster.userFcmToken.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { token: 'fcm-token-123' },
      }),
    );

    const unreg = await service.unregisterToken('user-1', 'fcm-token-123');
    expect(unreg.status).toBe(true);
    expect(prismaMaster.userFcmToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', token: 'fcm-token-123' },
      data: { isActive: false },
    });
  });
});
