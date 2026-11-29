import { Injectable } from '@nestjs/common';
import { SystemSettingModel } from '@nairacloud/mongoose';

/**
 * Customer-facing provisioning notice defaults. Admins can edit these from
 * Admin → Global Settings. Until explicitly changed, provisioning stays paused
 * and the notice is shown on every customer page.
 */
export const PROVISIONING_NOTICE_DEFAULT_TITLE = 'Infrastructure is being prepared';
export const PROVISIONING_NOTICE_DEFAULT_MESSAGE =
  "We'll notify you when instance provisioning opens.";

const PUBLIC_SETTING_KEYS = [
  'provisioning_notice_enabled',
  'provisioning_notice_title',
  'provisioning_notice_message',
  'provisioning_notice_deadline',
  'dashboard_page_access',
  'dashboard_action_access',
] as const;

@Injectable()
export class SettingsService {
  async all() {
    const rows = await SystemSettingModel.find();
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }

  /**
   * Settings the customer app may read without authentication. Only expose
   * deliberately public keys here — never the full settings table.
   */
  async public() {
    const rows = await SystemSettingModel.find({ key: { $in: [...PUBLIC_SETTING_KEYS] } });
    const values = new Map(rows.map((row) => [row.key, row.value]));

    const enabledValue = values.get('provisioning_notice_enabled');
    const enabled =
      enabledValue === undefined ? true : enabledValue !== false && enabledValue !== 'false';

    const titleValue = values.get('provisioning_notice_title');
    const messageValue = values.get('provisioning_notice_message');
    const deadlineValue = values.get('provisioning_notice_deadline');

    return {
      provisioningNoticeEnabled: enabled,
      provisioningNoticeTitle:
        typeof titleValue === 'string' ? titleValue : PROVISIONING_NOTICE_DEFAULT_TITLE,
      provisioningNoticeMessage:
        typeof messageValue === 'string' ? messageValue : PROVISIONING_NOTICE_DEFAULT_MESSAGE,
      provisioningNoticeDeadline: typeof deadlineValue === 'string' ? deadlineValue : '',
      dashboardPageAccess: values.get('dashboard_page_access') ?? {},
      dashboardActionAccess: values.get('dashboard_action_access') ?? {},
    };
  }

  async patch(entries: Record<string, unknown>) {
    for (const [key, value] of Object.entries(entries)) {
      await SystemSettingModel.findOneAndUpdate(
        { key },
        { key, value, updatedAt: new Date() },
        { upsert: true },
      );
    }
    return this.all();
  }
}
