import { Injectable } from '@nestjs/common';
import { AppError } from '@nairacloud/common';
import {
  ApiKeyModel,
  InstanceModel,
  MongooseService,
  NotificationSettingsModel,
  RefreshTokenModel,
  UserModel,
  UserStatus,
} from '@nairacloud/mongoose';
import { AuthService } from '../auth/auth.service';

@Injectable()
export class UsersService {
  constructor(
    private readonly db: MongooseService,
    private readonly auth: AuthService,
  ) {}

  async getMe(userId: string) {
    return this.auth.me(userId);
  }

  async updateMe(userId: string, patch: { name?: string }) {
    await UserModel.updateOne({ _id: userId }, { $set: { name: patch.name } });
    const user = await UserModel.findOne({ _id: userId });
    return { id: user!.id, email: user!.email, name: user!.name };
  }

  async getNotificationSettings(userId: string) {
    return NotificationSettingsModel.findOneAndUpdate(
      { userId },
      { $setOnInsert: { userId } },
      { upsert: true, new: true },
    );
  }

  async updateNotificationSettings(
    userId: string,
    patch: Partial<{
      emailInstanceAlerts: boolean;
      emailBillingAlerts: boolean;
      emailMarketing: boolean;
      inAppAlerts: boolean;
    }>,
  ) {
    await this.getNotificationSettings(userId);
    await NotificationSettingsModel.updateOne({ userId }, { $set: patch });
    return NotificationSettingsModel.findOne({ userId });
  }

  async deleteMe(userId: string) {
    const active = await InstanceModel.countDocuments({
      userId,
      deletedAt: null,
      status: { $nin: ['DELETED', 'DELETING'] },
    });
    if (active > 0) {
      throw new AppError(
        'HAS_ACTIVE_INSTANCES',
        'Delete or cancel all instances before deleting your account',
        409,
      );
    }
    await Promise.all([
      UserModel.updateOne(
        { _id: userId },
        {
          $set: {
            status: UserStatus.DELETED,
            deletedAt: new Date(),
            email: `deleted+${userId}@invalid`,
          },
        },
      ),
      RefreshTokenModel.updateMany(
        { userId, revokedAt: null },
        { $set: { revokedAt: new Date() } },
      ),
      ApiKeyModel.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: new Date() } }),
    ]);
    return { message: 'Account deleted' };
  }
}
