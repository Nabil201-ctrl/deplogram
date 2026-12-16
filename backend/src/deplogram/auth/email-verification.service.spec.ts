import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmailVerificationService } from './email-verification.service.js';

const viewer = { id: 'user_1', email: 'user@example.test', name: 'User', image: null };
const JWT_SECRET = 'test-email-verification-secret';

function digest(userId: string, code: string) {
  return createHmac('sha256', JWT_SECRET).update(`email-verification:${userId}:${code}`).digest('hex');
}

function fixture() {
  vi.stubEnv('JWT_SECRET', JWT_SECRET);
  const users = {
    updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    findOne: vi.fn().mockResolvedValue(null),
  };
  const sendTransactionalEmail = vi.fn().mockResolvedValue(undefined);
  const service = new EmailVerificationService(
    { getCollection: () => users } as never, { sendTransactionalEmail } as never,
  );
  return { service, users, sendTransactionalEmail };
}

describe('email verification codes', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('emails a single-use code and consumes its digest against the current email', async () => {
    const { service, users, sendTransactionalEmail } = fixture();
    await expect(service.send(viewer)).resolves.toEqual({ message: 'Verification code sent.' });

    const [recipient, subject, html] = sendTransactionalEmail.mock.calls[0];
    const code = html.match(/<strong>(\d{6})<\/strong>/)[1];
    expect(recipient).toBe(viewer.email);
    expect(subject).toBe('Verify your Deplogram email');
    expect(code).toMatch(/^\d{6}$/);

    const verification = users.updateOne.mock.calls[0][1].$set.emailVerification;
    expect(verification).toEqual({
      hash: digest(viewer.id, code),
      sentAt: expect.any(Date),
      expiresAt: expect.any(Date),
      attempts: 0,
    });
    expect(verification.expiresAt.getTime() - verification.sentAt.getTime()).toBe(5 * 60_000);
    expect(users.updateOne.mock.calls[0][0]).toEqual({
      id: viewer.id,
      'emailVerification.sentAt': { $not: { $gt: expect.any(Date) } },
    });

    await expect(service.verify(viewer, code)).resolves.toEqual({ valid: true });
    expect(users.updateOne).toHaveBeenLastCalledWith(
      {
        id: viewer.id,
        'emailVerification.expiresAt': { $gt: expect.any(Date) },
        'emailVerification.attempts': { $lt: 5 },
        'emailVerification.hash': digest(viewer.id, code),
      },
      { $set: { emailVerifiedAt: expect.any(Date) }, $unset: { emailVerification: '' } },
    );

    users.updateOne.mockResolvedValueOnce({ modifiedCount: 0 });
    await expect(service.verify(viewer, code)).resolves.toEqual({ valid: false });
    expect(users.updateOne).toHaveBeenLastCalledWith(
      {
        id: viewer.id,
        'emailVerification.expiresAt': { $gt: expect.any(Date) },
        'emailVerification.attempts': { $lt: 5 },
      },
      { $inc: { 'emailVerification.attempts': 1 } },
    );
  });

  it('rejects malformed codes before querying MongoDB', async () => {
    const { service, users } = fixture();
    await expect(service.verify(viewer, '12345')).resolves.toEqual({ valid: false });
    await expect(service.verify(viewer, 'abcdef')).resolves.toEqual({ valid: false });
    await expect(service.verify(viewer, null)).resolves.toEqual({ valid: false });
    expect(users.updateOne).not.toHaveBeenCalled();
  });

  it('does not send another code during the resend cooldown', async () => {
    const { service, users, sendTransactionalEmail } = fixture();
    users.updateOne.mockResolvedValueOnce({ matchedCount: 0 });

    await expect(service.send(viewer)).rejects.toMatchObject({ status: 429 });
    expect(sendTransactionalEmail).not.toHaveBeenCalled();
  });

  it('clears only the failed code when delivery fails', async () => {
    const { service, users, sendTransactionalEmail } = fixture();
    sendTransactionalEmail.mockRejectedValueOnce(new Error('SMTP unavailable'));

    await expect(service.send(viewer)).rejects.toMatchObject({ status: 503 });
    const issued = users.updateOne.mock.calls[0][1].$set.emailVerification;
    expect(users.updateOne).toHaveBeenLastCalledWith(
      { id: viewer.id, 'emailVerification.hash': issued.hash },
      { $unset: { emailVerification: '' } },
    );
  });

  it('fails closed when the signing secret is missing', async () => {
    const { service } = fixture();
    vi.stubEnv('JWT_SECRET', '');

    await expect(service.send(viewer)).rejects.toMatchObject({ status: 503 });
  });
});
