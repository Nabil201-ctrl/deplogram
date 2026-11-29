const brand = 'NairaCloud';
const domain = 'nairacloud.xyz';
const footerUrl = `https://${domain}`;
const supportEmail = `hello@${domain}`;
const year = new Date().getFullYear();

function preheader(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function wrap(title: string, bodyHtml: string, pre: string): string {
  const safeTitle = title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safePre = preheader(pre);

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="x-apple-disable-message-reformatting">
    <title>${safeTitle}</title>
  </head>
  <body style="margin:0;padding:0;background:#0A0A0B;color:#F4F4F6;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;">
    <p style="display:none;font-size:0px;line-height:1px;max-height:0px;opacity:0;color:transparent;">${safePre}</p>

    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0A0A0B;">
      <tr><td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" style="max-width:580px;background:#121214;border:1px solid #27272A;border-radius:12px;overflow:hidden;">
          <!-- Header banner -->
          <tr><td style="background:#00D9A0;padding:20px;text-align:center;">
            <span style="color:#0A0A0B;font-size:17px;font-weight:800;letter-spacing:0.12em;text-transform:uppercase;">${brand}</span>
          </td></tr>

          <!-- Title -->
          <tr><td style="padding:28px 32px 12px 32px;">
            <h1 style="margin:0;font-size:21px;font-weight:700;color:#F4F4F6;letter-spacing:-0.02em;">${safeTitle}</h1>
          </td></tr>

          <!-- Body -->
          <tr><td style="padding:0 32px 12px 32px;font-size:15px;line-height:1.7;color:#A1A1AA;">
            ${bodyHtml}
          </td></tr>

          <!-- Footer -->
          <tr><td style="padding:20px 32px 28px 32px;border-top:1px solid #27272A;font-size:12px;color:#71717A;">
            <p style="margin:0 0 6px 0;">NairaCloud — managed cloud, simplified.</p>
            <p style="margin:0 0 6px 0;">
              <a href="${footerUrl}" style="color:#A1A1AA;text-decoration:none;">${footerUrl}</a> · &nbsp;
              <a href="mailto:${supportEmail}" style="color:#A1A1AA;text-decoration:none;">${supportEmail}</a>
            </p>
            <p style="margin:0;font-size:11px;color:#52525B;">© ${year} NairaCloud. All rights reserved.</p>
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
}

export function otpEmail(
  name: string | null,
  otp: string,
): { subject: string; html: string; text: string } {
  const greeting = name ?? 'there';
  const safeOtp = otp.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return {
    subject: 'Verify your NairaCloud email',
    text: `Hi ${greeting},\n\nYour NairaCloud verification code is: ${otp}\n\nThis code expires in 10 minutes.\n\nNairaCloud — https://${domain}`,
    html: wrap(
      'Verify your email',
      `<p>Hi ${greeting},</p>
       <p>Welcome to NairaCloud. Use the code below to verify your email address and complete your account setup.</p>
       <p style="padding:16px 0;text-align:center;">
         <span style="font-size:26px;font-weight:700;color:#F4F4F6;letter-spacing:0.25em;background:#1A1A1E;padding:14px 24px;border-radius:10px;">${safeOtp}</span>
       </p>
       <p>This code expires in 10 minutes. If you did not request this code, you can safely ignore this email.</p>`,
      `Hi ${greeting}, your NairaCloud verification code is: ${otp}. This code expires in 10 minutes.`,
    ),
  };
}

export function verifyEmailUrl(
  name: string | null,
  token: string,
  verifyUrl: string,
): { subject: string; html: string; text: string } {
  const greeting = name ?? 'there';
  const safeUrl = verifyUrl.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return {
    subject: 'Verify your NairaCloud email',
    text: `Hi ${greeting},\n\nWelcome to NairaCloud. Click the link below to verify your email address and complete your account setup.\n\n${safeUrl}\n\nThis link expires in 10 minutes. If you did not request this, you can safely ignore this email.\n\nNairaCloud — https://${domain}`,
    html: wrap(
      'Verify your email',
      `<p>Hi ${greeting},</p>
       <p>Welcome to NairaCloud. Click the button below to verify your email address and complete your account setup.</p>
       <p style="text-align:center;padding:8px 0;">
         <a href="${safeUrl}" style="display:inline-block;background:#00D9A0;color:#0A0A0B;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:10px;font-size:15px;">Verify email</a>
       </p>
       <p style="font-size:13px;">Or paste this verification link into your browser:<br><a href="${safeUrl}" style="color:#F4F4F6;text-decoration:underline;word-break:break-all;">${safeUrl}</a></p>
       <p style="font-size:13px;color:#71717A;">This link expires in 10 minutes. If you did not request this, you can safely ignore this email.</p>`,
      `Hi ${greeting}, verify your NairaCloud email. Click the link below to complete your account setup.`,
    ),
  };
}

export function newSignupEmail(input: {
  name: string | null;
  email: string;
  createdAt: Date;
  orgName: string;
}): { subject: string; html: string; text: string } {
  const greeting = input.name ?? 'there';
  const safeEmail = input.email.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safeOrg = input.orgName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const created = input.createdAt.toLocaleString('en-NG', {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return {
    subject: `New signup: ${safeEmail}`,
    text: `A new NairaCloud account signed up.\n\nName: ${greeting}\nEmail: ${safeEmail}\nWorkspace: ${safeOrg}\nSigned up at: ${created}\n\nNairaCloud — https://${domain}`,
    html: wrap(
      'New account signup',
      `<p>A new NairaCloud account signed up.</p>
       <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:14px 16px;margin:14px 0;">
         <tr><td style="font-size:13px;color:#71717A;">Name</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:600;">${greeting}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;">Email</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:600;">${safeEmail}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;">Workspace</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:600;">${safeOrg}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;">Signed up at</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:600;">${created}</td></tr>
       </table>
       <p style="text-align:center;padding:8px 0;">
         <a href="https://${domain}/dashboard" style="display:inline-block;background:#00D9A0;color:#0A0A0B;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:10px;font-size:15px;">Open admin dashboard</a>
       </p>`,
      `New signup: ${greeting} (${safeEmail}) — ${safeOrg} — ${created}`,
    ),
  };
}

export function identityVerificationEmail(
  name: string | null,
  otp: string,
): { subject: string; html: string; text: string } {
  const greeting = name ?? 'there';
  const safeOtp = otp.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return {
    subject: 'NairaCloud identity verification',
    text: `Hi ${greeting},\n\nYour NairaCloud identity verification code is: ${otp}\n\nThis code expires in 10 minutes.\n\nNairaCloud — https://${domain}`,
    html: wrap(
      'Verify your identity',
      `<p>Hi ${greeting},</p>
       <p>To verify your identity for support, use the code below.</p>
       <p style="padding:16px 0;text-align:center;">
         <span style="font-size:26px;font-weight:700;color:#F4F4F6;letter-spacing:0.25em;background:#1A1A1E;padding:14px 24px;border-radius:10px;">${safeOtp}</span>
       </p>
       <p>This code expires in 10 minutes. If you did not request this code, you can safely ignore this email.</p>`,
      `Hi ${greeting}, your NairaCloud identity verification code is: ${otp}. This code expires in 10 minutes.`,
    ),
  };
}

export function passwordResetEmail(url: string): { subject: string; html: string; text: string } {
  const safeUrl = url.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return {
    subject: 'Reset your NairaCloud password',
    text: `Hi there,\n\nWe received a request to reset your NairaCloud password. Click the link below to choose a new one. It expires in 30 minutes.\n\n${safeUrl}\n\nNairaCloud — https://${domain}`,
    html: wrap(
      'Reset your password',
      `<p>Hi there,</p>
       <p>We received a request to reset your NairaCloud password. If you initiated this, click the button below to set a new one.</p>
       <p style="text-align:center;padding:8px 0;">
         <a href="${safeUrl}" style="display:inline-block;background:#00D9A0;color:#0A0A0B;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:10px;font-size:15px;">Reset password</a>
       </p>
       <p style="font-size:13px;">Or paste this link into your browser:<br><a href="${safeUrl}" style="color:#F4F4F6;text-decoration:underline;word-break:break-all;">${safeUrl}</a></p>
       <p style="font-size:13px;color:#71717A;">This link expires in 30 minutes. If you didn't ask to reset your password, just ignore this email.</p>`,
      `Reset your NairaCloud password. Click the link below to choose a new one. It expires in 30 minutes.`,
    ),
  };
}

export function instanceStatusEmail(
  hostname: string,
  status: string,
): { subject: string; html: string; text: string } {
  const safeHost = hostname.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safeStatus = status.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return {
    subject: `Instance ${hostname} is now ${status}`,
    text: `Your instance ${hostname} is now ${status}. View it in your dashboard.\n\nNairaCloud — https://${domain}`,
    html: wrap(
      'Instance status update',
      `<p>Your instance <strong style="color:#F4F4F6;">${safeHost}</strong> is now <strong style="color:#F4F4F6;">${safeStatus}</strong>.</p>
       <p style="font-size:13px;">You can check it out in your dashboard at any time.</p>`,
      `Your instance ${hostname} is now ${status}.`,
    ),
  };
}

export function orderPlacedEmail(input: {
  name: string | null;
  hostname: string;
  planName: string;
  /** Dedicated / manual plans wait for an operator to finish the cluster. */
  manual?: boolean;
}): { subject: string; html: string; text: string } {
  const greeting = input.name ?? 'there';
  const safeHost = input.hostname
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safePlan = input.planName
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const statusLabel = input.manual ? 'Preparing your cluster' : 'Provisioning';
  const bodyText = input.manual
    ? `Hi ${greeting},\n\nWe have received your order for ${input.hostname} (${input.planName}). Your dedicated cluster is being prepared — this can take a little while. We will email you as soon as it is ready to use.\n\nYou can track progress any time in your dashboard: https://${domain}/dashboard/instances\n\nNairaCloud — https://${domain}`
    : `Hi ${greeting},\n\nWe have received your order for ${input.hostname} (${input.planName}). Your instance is being provisioned and will be live shortly — we'll email you the moment it's ready.\n\nNairaCloud — https://${domain}`;
  const bodyHtml = input.manual
    ? `<p>Hi ${greeting},</p>
       <p>Thank you for your order. Your <strong style="color:#F4F4F6;">dedicated cluster</strong> is being prepared — this step can take a little while while we finish setup.</p>
       <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:14px 16px;margin:14px 0;">
         <tr><td style="font-size:13px;color:#71717A;">Instance</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:600;">${safeHost}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;">Plan</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:600;">${safePlan}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;">Status</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:600;">${statusLabel}</td></tr>
       </table>
       <p>We will email you the moment your order is processed and the instance is ready. You can also watch the waiting page in your dashboard.</p>
       <p style="text-align:center;padding:10px 0;">
         <a href="https://${domain}/dashboard/instances" style="display:inline-block;background:#00D9A0;color:#0A0A0B;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:10px;font-size:15px;">Open dashboard</a>
       </p>`
    : `<p>Hi ${greeting},</p>
       <p>Thank you for your order. We are provisioning your instance right now.</p>
       <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:14px 16px;margin:14px 0;">
         <tr><td style="font-size:13px;color:#71717A;">Instance</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:600;">${safeHost}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;">Plan</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:600;">${safePlan}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;">Status</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:600;">${statusLabel}</td></tr>
       </table>
       <p>It will be live <strong style="color:#F4F4F6;">shortly</strong> — you will get an email the moment your instance is ready.</p>`;
  return {
    subject: `Order received — ${input.hostname}`,
    text: bodyText,
    html: wrap(
      'Order received',
      bodyHtml,
      `Hi ${greeting}, we have received your order for ${input.hostname}.`,
    ),
  };
}

/** Sent when a paid/waitlisted order finishes and the instance is RUNNING. */
export function orderReadyEmail(input: {
  name: string | null;
  hostname: string;
  planName: string;
  dashboardUrl: string;
}): { subject: string; html: string; text: string } {
  const greeting = input.name ?? 'there';
  const safeHost = input.hostname
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safePlan = input.planName
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safeUrl = input.dashboardUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return {
    subject: `Your order is ready — ${input.hostname}`,
    text: `Hi ${greeting},\n\nGood news — your order for ${input.hostname} (${input.planName}) has been processed and the instance is ready to use.\n\nOpen it here: ${input.dashboardUrl}\n\nNairaCloud — https://${domain}`,
    html: wrap(
      'Your order is ready',
      `<p>Hi ${greeting},</p>
       <p>Your order has been <strong style="color:#F4F4F6;">processed</strong> and the instance is live.</p>
       <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:14px 16px;margin:14px 0;">
         <tr><td style="font-size:13px;color:#71717A;">Instance</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:600;">${safeHost}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;">Plan</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:600;">${safePlan}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;">Status</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:600;">Running</td></tr>
       </table>
       <p style="text-align:center;padding:10px 0;">
         <a href="${safeUrl}" style="display:inline-block;background:#00D9A0;color:#0A0A0B;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:10px;font-size:15px;">Open instance</a>
       </p>`,
      `Your order for ${input.hostname} is ready.`,
    ),
  };
}

export function paymentFailedEmail(
  hostname: string,
  graceEndsAt: Date,
): { subject: string; html: string; text: string } {
  const safeHost = hostname.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const graceDate = graceEndsAt.toLocaleString('en-NG', {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return {
    subject: `Payment failed for ${hostname}`,
    text: `Hi there,\n\nWe could not charge your card for ${hostname}. You have until ${graceDate} to update your payment method; after that the instance will be suspended.\n\nNairaCloud — https://${domain}`,
    html: wrap(
      'Payment failed',
      `<p>Hi there,</p>
       <p>We were unable to charge your card for <strong style="color:#F4F4F6;">${safeHost}</strong>.</p>
       <p style="background:#1A1A1E;border-left:3px solid #F59E0B;padding:12px 14px;border-radius:8px;font-size:13px;color:#F4F4F6;">
         <strong style="color:#FCD34D;">Grace period ends: ${graceDate}</strong>
       </p>
       <p>Update your payment method in the billing dashboard to avoid suspension.</p>
       <p style="text-align:center;padding:10px 0;">
         <a href="https://${domain}/dashboard/billing/payment-methods" style="display:inline-block;background:#00D9A0;color:#0A0A0B;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:10px;font-size:15px;">Update payment method</a>
       </p>`,
      `Payment failed for ${hostname}. Grace period ends ${graceDate}. Update your payment method to avoid suspension.`,
    ),
  };
}

export function suspensionEmail(hostname: string): { subject: string; html: string; text: string } {
  const safeHost = hostname.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return {
    subject: `Instance ${hostname} suspended`,
    text: `Your instance ${hostname} has been suspended due to unpaid invoices. Settle the outstanding balance in billing to restore service.\n\nNairaCloud — https://${domain}`,
    html: wrap(
      'Instance suspended',
      `<p>Your instance <strong style="color:#F4F4F6;">${safeHost}</strong> has been suspended due to unpaid invoices.</p>
       <p style="background:#1A1A1E;border-left:3px solid #EF4444;padding:12px 14px;border-radius:8px;font-size:13px;color:#F4F4F6;">
         <strong style="color:#FCA5A5;">To restore service:</strong> settle the outstanding balance in the billing section.
       </p>
       <p style="text-align:center;padding:10px 0;">
         <a href="https://${domain}/dashboard/billing" style="display:inline-block;background:#F4F4F6;color:#0A0A0B;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:10px;font-size:15px;">Open billing</a>
       </p>`,
      `Your instance ${hostname} has been suspended due to unpaid invoices.`,
    ),
  };
}

export function abuseSuspensionEmail(hostname: string | null): {
  subject: string;
  html: string;
  text: string;
} {
  const accountWide = !hostname;
  const safeHost = (hostname ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return {
    subject: accountWide
      ? 'Account suspended — Acceptable Use Policy'
      : `Instance ${hostname} suspended — Acceptable Use Policy`,
    text: accountWide
      ? `Your account has been suspended for violating our Acceptable Use Policy. Reply to this email to appeal; an engineer will review it.\n\nNairaCloud — https://${domain}`
      : `Your instance ${safeHost} has been suspended for violating our Acceptable Use Policy. Reply to this email to appeal; an engineer will review it.\n\nNairaCloud — https://${domain}`,
    html: wrap(
      accountWide ? 'Account suspended' : 'Instance suspended',
      `<p><strong style="color:#F4F4F6;">${accountWide ? 'Your account' : `Your instance <span style="color:#F4F4F6;">${safeHost}</span>`}</strong> has been suspended for violating our <strong style="color:#F4F4F6;">Acceptable Use Policy</strong>.</p>
       <p style="background:#1A1A1E;border-left:3px solid #EF4444;padding:12px 14px;border-radius:8px;font-size:13px;color:#F4F4F6;">
         If you believe this is a mistake, simply reply to this email and an engineer will review your case.
       </p>`,
      accountWide
        ? `Your account has been suspended for violating our Acceptable Use Policy.`
        : `Your instance ${hostname} has been suspended for violating our Acceptable Use Policy.`,
    ),
  };
}

/**
 * Security-quarantine suspension notice: the instance was contained after a
 * security event (or manually quarantined by an operator). When an appeal
 * deadline is set the user has that window to appeal; otherwise the quarantine
 * is indefinite and lifted only by support.
 */
export function quarantineSuspensionEmail(
  hostname: string,
  reason: string,
  appealDeadline: Date | null,
): { subject: string; html: string; text: string } {
  const safeHost = hostname.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safeReason = (reason || 'a security incident')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const deadline = appealDeadline ? appealDeadline.toISOString().slice(0, 10) : null;
  const appealCopy = deadline
    ? `If you believe this was a mistake you can appeal. Appeals must be submitted within ${deadline} (2 days from now). Reply to this email to start an appeal and an engineer will review your case.\n\nIf no appeal is received by ${deadline} the case will be closed and no refunds will be issued.\n\n`
    : `If you believe this was a mistake, reply to this email or open a support ticket and an engineer will review your case.\n\n`;
  const appealHtml = deadline
    ? `<p style="background:#1A1A1E;border-left:3px solid #EF4444;padding:12px 14px;border-radius:8px;font-size:13px;color:#F4F4F6;">
         <strong style="color:#FCA5A5;">You can appeal.</strong> Appeals must be submitted by <strong style="color:#F4F4F6;">${deadline}</strong> — simply reply to this email or open a support ticket and an engineer will review your case.
       </p>
       <p style="border:1px solid #27272A;border-radius:8px;padding:12px 14px;font-size:13px;color:#A1A1AA;">
         If no appeal is received by <strong style="color:#F4F4F6;">${deadline}</strong>, the case will be closed and <strong style="color:#F4F4F6;">no refunds</strong> will be issued for the suspended period.
       </p>`
    : `<p style="background:#1A1A1E;border-left:3px solid #EF4444;padding:12px 14px;border-radius:8px;font-size:13px;color:#F4F4F6;">
         If you believe this was a mistake, reply to this email or open a support ticket and an engineer will review your case.
       </p>`;
  return {
    subject: `Instance ${hostname} suspended — quarantine`,
    text:
      `Your instance ${hostname} has been suspended because ${safeReason}.\n\n` +
      appealCopy +
      `NairaCloud — https://${domain}`,
    html: wrap(
      'Instance suspended — quarantine',
      `<p>Your instance <strong style="color:#F4F4F6;">${safeHost}</strong> has been <strong style="color:#FCA5A5;">suspended</strong> because ${safeReason}.</p>
       ${appealHtml}`,
      `Your instance ${hostname} was suspended (quarantine).${deadline ? ` Appeal by ${deadline} or the case is closed with no refunds.` : ' Contact support to appeal.'}`,
    ),
  };
}

export function welcomeEmail(
  name: string | null,
  loginUrl: string,
): {
  subject: string;
  html: string;
  text: string;
} {
  const greeting = name ?? 'there';
  const safeUrl = loginUrl.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return {
    subject: 'Welcome to NairaCloud',
    text: `Hi ${greeting},\n\nYour NairaCloud account is ready. Deploy instances priced in naira and manage them from your dashboard.\n\nSign in: ${safeUrl}\n\nNairaCloud — https://${domain}`,
    html: wrap(
      'Welcome aboard',
      `<p>Hi ${greeting},</p>
       <p>Your NairaCloud account is ready. Deploy instances priced in naira and manage them from your dashboard.</p>
       <p style="text-align:center;padding:10px 0;">
         <a href="${safeUrl}" style="display:inline-block;background:#00D9A0;color:#0A0A0B;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:10px;font-size:15px;">Sign in to dashboard</a>
       </p>
       <p style="font-size:13px;">Already have an account? Sign in to get started.</p>`,
      `Hi ${greeting}, your NairaCloud account is ready. Sign in at ${loginUrl}`,
    ),
  };
}

export function invoiceEmail(input: {
  name: string | null;
  number: string;
  amountNgn: number;
  currency?: string;
  planName: string;
  hostname: string;
  paidAt: Date;
  dashboardUrl: string;
}): { subject: string; html: string; text: string } {
  const greeting = input.name ?? 'there';
  const currency = input.currency ?? 'NGN';
  const formatted = new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
  }).format(input.amountNgn);
  const paid = input.paidAt.toLocaleString('en-NG', {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const safeNumber = input.number
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safePlan = input.planName
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safeHost = input.hostname
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safeUrl = input.dashboardUrl
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return {
    subject: `Invoice ${input.number} — NairaCloud`,
    text: `Hi ${greeting},\n\nYou have been charged ${formatted} for ${safePlan} (${safeHost}).\n\nInvoice: ${safeNumber}\nAmount: ${formatted}\nPaid: ${paid}\n\nView and download your invoice: ${safeUrl}\n\nNairaCloud — https://${domain}`,
    html: wrap(
      `Invoice ${input.number}`,
      `<p>Hi ${greeting},</p>
       <p>Thank you for your payment. Here is your receipt.</p>
       <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:16px;margin:14px 0;">
         <tr><td style="font-size:13px;color:#71717A;padding:8px 0;">Invoice number</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:700;padding:8px 0;">${safeNumber}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;padding:8px 0;">Plan</td><td align="right" style="font-size:13px;color:#F4F4F6;padding:8px 0;">${safePlan}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;padding:8px 0;">Instance</td><td align="right" style="font-size:13px;color:#F4F4F6;padding:8px 0;">${safeHost}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;padding:8px 0;">Amount</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:700;padding:8px 0;">${formatted}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;padding:8px 0;">Paid on</td><td align="right" style="font-size:13px;color:#F4F4F6;padding:8px 0;">${paid}</td></tr>
       </table>
       <p style="text-align:center;padding:8px 0;">
         <a href="${safeUrl}" style="display:inline-block;background:#00D9A0;color:#0A0A0B;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:10px;font-size:15px;">Download invoice</a>
       </p>
       <p style="font-size:13px;">View and download all your invoices from the <a href="https://${domain}/dashboard/billing/invoices" style="color:#F4F4F6;text-decoration:underline;">billing dashboard</a>.</p>`,
      `Hi ${greeting}, you have been charged ${formatted} for ${input.planName}. Invoice ${input.number}, paid on ${paid}.`,
    ),
  };
}

export function subprocessorNotificationEmail(input: {
  userName: string;
  subprocessorName: string;
  purpose: string;
  location: string;
  transferMechanism: string;
  objectionDeadline: string;
  objectionUrl: string;
}): { subject: string; html: string; text: string } {
  const safeUrl = input.objectionUrl
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return {
    subject: `New Subprocessor Added — NairaCloud`,
    text: `Hi ${input.userName},\n\nWe have added a new subprocessor: ${input.subprocessorName}.\nPurpose: ${input.purpose}\nLocation: ${input.location}\nTransfer mechanism: ${input.transferMechanism}\n\nYou can object by ${input.objectionDeadline}: ${input.objectionUrl}\n\nNairaCloud — https://${domain}`,
    html: wrap(
      'New Subprocessor Added',
      `<p>Hi ${input.userName},</p>
       <p>We have added a new subprocessor to our infrastructure.</p>
       <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:14px 16px;margin:14px 0;">
         <tr><td style="font-size:13px;color:#71717A;padding:6px 0;">Subprocessor</td><td align="right" style="font-size:13px;color:#F4F4F6;font-weight:600;padding:6px 0;">${input.subprocessorName}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;padding:6px 0;">Purpose</td><td align="right" style="font-size:13px;color:#F4F4F6;padding:6px 0;">${input.purpose}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;padding:6px 0;">Location</td><td align="right" style="font-size:13px;color:#F4F4F6;padding:6px 0;">${input.location}</td></tr>
         <tr><td style="font-size:13px;color:#71717A;padding:6px 0;">Transfer mechanism</td><td align="right" style="font-size:13px;color:#F4F4F6;padding:6px 0;">${input.transferMechanism}</td></tr>
       </table>
       <p>You have until <strong style="color:#F4F4F6;">${input.objectionDeadline}</strong> to raise an objection.</p>
       <p style="text-align:center;padding:8px 0;">
         <a href="${safeUrl}" style="display:inline-block;background:#00D9A0;color:#0A0A0B;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:10px;font-size:15px;">View details / Object</a>
       </p>`,
      `We have added a new subprocessor: ${input.subprocessorName}.`,
    ),
  };
}

export function dsarVerificationEmail(input: {
  verifyUrl: string;
  type: string;
  expiresHours: number;
}): { subject: string; html: string; text: string } {
  const safeUrl = input.verifyUrl
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return {
    subject: `Verify your ${input.type} request — NairaCloud`,
    text: `Click to verify your ${input.type} request: ${input.verifyUrl}\nThis link expires in ${input.expiresHours} hours.\n\nNairaCloud — https://${domain}`,
    html: wrap(
      `Verify your ${input.type} request`,
      `<p>We received a <strong style="color:#F4F4F6;">${input.type}</strong> request for your account.</p>
       <p>Please verify your identity by clicking the button below:</p>
       <p style="text-align:center;padding:10px 0;">
         <a href="${safeUrl}" style="display:inline-block;background:#00D9A0;color:#0A0A0B;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:10px;font-size:15px;">Verify request</a>
       </p>
       <p style="font-size:13px;color:#71717A;">This link expires in ${input.expiresHours} hours.</p>`,
      `We received a ${input.type} request for your account.`,
    ),
  };
}

export function breachNotificationDpaEmail(input: {
  incidentId: string;
  title: string;
  severity: string;
  detectedAt: string;
  personalDataAffected: boolean;
  dataCategories: string[];
  estimatedSubjects: number;
  description: string;
  containmentActions: string[];
}): { subject: string; html: string; text: string } {
  const severity = input.severity.toUpperCase();
  const safeDesc = input.description
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return {
    subject: `[URGENT] Data Breach Notification — ${severity} — ${input.title}`,
    text: `Incident ID: ${input.incidentId}\nTitle: ${input.title}\nSeverity: ${severity}\nDetected: ${input.detectedAt}\nPersonal Data Affected: ${input.personalDataAffected ? 'YES' : 'NO'}\nData Categories: ${input.dataCategories.join(', ') || 'N/A'}\nEstimated Subjects: ${input.estimatedSubjects || 'Unknown'}\n\nDescription:\n${input.description}\n\nContainment Actions:\n${input.containmentActions.join('\n') || 'None yet'}\n\nContact: dpo@${domain}`,
    html: wrap(
      'Data Breach Notification (DPA)',
      `<p style="background:#1A1A1E;border-left:3px solid #EF4444;padding:12px 14px;border-radius:8px;font-size:13px;color:#F4F4F6;margin-bottom:16px;">
         <strong style="color:#FCA5A5;">Incident ID: ${input.incidentId}</strong> · <strong style="color:#FCA5A5;">Severity: ${severity}</strong>
       </p>
       <p><strong style="color:#F4F4F6;">Title:</strong> ${input.title}</p>
       <p><strong style="color:#F4F4F6;">Detected:</strong> ${input.detectedAt}</p>
       <p><strong style="color:#F4F4F6;">Personal Data Affected:</strong> ${input.personalDataAffected ? 'Yes' : 'No'}</p>
       <p><strong style="color:#F4F4F6;">Data Categories:</strong> ${input.dataCategories.join(', ') || 'N/A'}</p>
       <p><strong style="color:#F4F4F6;">Estimated Subjects:</strong> ${input.estimatedSubjects || 'Unknown'}</p>
       <p><strong style="color:#F4F4F6;">Description:</strong> ${safeDesc}</p>
       <p><strong style="color:#F4F4F6;">Containment Actions:</strong> ${input.containmentActions.join('<br/>') || 'None yet'}</p>
       <p style="font-size:13px;color:#71717A;margin-top:16px;">Contact: <a href="mailto:dpo@${domain}" style="color:#71717A;text-decoration:underline;">dpo@${domain}</a></p>`,
      `Data Breach Notification — ${input.title} — ${severity}.`,
    ),
  };
}

export function breachNotificationUserEmail(input: {
  userName: string;
  incidentTitle: string;
  description: string;
  detectedAt: string;
  dataCategories: string[];
  actionsTaken: string[];
  contactEmail: string;
}): { subject: string; html: string; text: string } {
  const safeDesc = input.description
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return {
    subject: `Important: Security Incident Notification — NairaCloud`,
    text: `Hi ${input.userName},\n\nWe are writing to inform you of a security incident that may have affected your personal data.\n\nIncident: ${input.incidentTitle}\nDescription: ${input.description}\nDetected: ${input.detectedAt}\nData Categories: ${input.dataCategories.join(', ')}\nActions Taken: ${input.actionsTaken.join(', ')}\n\nContact: ${input.contactEmail}\n\nNairaCloud — https://${domain}`,
    html: wrap(
      'Security Incident Notification',
      `<p>Hi ${input.userName},</p>
       <p>We are writing to inform you of a security incident that may have affected your personal data.</p>
       <p><strong style="color:#F4F4F6;">Incident:</strong> ${input.incidentTitle}</p>
       <p><strong style="color:#F4F4F6;">Detected:</strong> ${input.detectedAt}</p>
       <p><strong style="color:#F4F4F6;">Description:</strong> ${safeDesc}</p>
       <p><strong style="color:#F4F4F6;">Data Categories:</strong> ${input.dataCategories.join(', ')}</p>
       <p><strong style="color:#F4F4F6;">Actions Taken:</strong> ${input.actionsTaken.join(', ')}</p>
       <p style="font-size:13px;color:#71717A;">If you have questions, contact us at <a href="mailto:${input.contactEmail}" style="color:#71717A;text-decoration:underline;">${input.contactEmail}</a></p>`,
      `We are writing to inform you of a security incident that may have affected your personal data.`,
    ),
  };
}

export function subprocessorObjectionReminderEmail(input: {
  subprocessorName: string;
  pendingObjections: number;
  deadline: string;
}): { subject: string; html: string; text: string } {
  return {
    subject: `Reminder: Pending subprocessor objections — ${input.subprocessorName}`,
    text: `${input.pendingObjections} pending objection(s) for ${input.subprocessorName}. Deadline: ${input.deadline}\n\nNairaCloud — https://${domain}`,
    html: wrap(
      'Pending Subprocessor Objections',
      `<p><strong style="color:#F4F4F6;font-size:18px;">${input.pendingObjections}</strong> pending objection(s) for <strong style="color:#F4F4F6;">${input.subprocessorName}</strong>.</p>
       <p style="background:#1A1A1E;border-left:3px solid #F59E0B;padding:10px 14px;border-radius:8px;font-size:13px;color:#F4F4F6;">
         <strong style="color:#FCD34D;">Deadline: ${input.deadline}</strong>
       </p>
       <p style="text-align:center;padding:10px 0;">
         <a href="https://${domain}/dashboard/settings/data-privacy" style="display:inline-block;background:#00D9A0;color:#0A0A0B;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:10px;font-size:15px;">Review objections</a>
       </p>`,
      `${input.pendingObjections} pending objections for ${input.subprocessorName}.`,
    ),
  };
}

export function onboardingWelcomeEmail(input: {
  name: string | null;
  instanceHostname: string;
  loginUrl: string;
  sshUrl: string;
  billingUrl: string;
  supportUrl: string;
  knowledgeBaseUrl: string;
}): { subject: string; html: string; text: string } {
  const greeting = input.name ?? 'there';
  const safeHost = input.instanceHostname
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safeLogin = input.loginUrl
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safeSsh = input.sshUrl.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safeBilling = input.billingUrl
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safeSupport = input.supportUrl
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safeKb = input.knowledgeBaseUrl
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  return {
    subject: `Welcome aboard, ${input.name ?? 'friend'} — your first instance is ready!`,
    text: `Hi ${greeting},\n\nWelcome aboard and thank you for choosing NairaCloud! We're delighted to have you with us.\n\nTo make your journey start smoothly, we've gathered a few essential resources to help you get up to speed:\n\nGet Started Easily\nSSH Access Guide — step-by-step instructions for connecting to your new instance (${safeHost}).\nBilling & Service Management — how to manage your account, invoices, and payment details.\nServer Management Help — tips and tricks for getting the most from your server.\nNairaCloud Knowledge Hub — guides, tips, and answers to common questions.\n\nAnd if you ever get stuck, our Support Team is just a message away.\n\nWe're excited to support you in achieving your goals with our services.\n\nWe'd Love Your Feedback\nCustomer satisfaction is our top priority. Please take 2 minutes to share your initial impressions with us.\n\n-> Start the survey: ${safeKb}\n\nBy completing the short survey, you'll help us improve the onboarding experience.\n\nThank you for being with us,\nYour NairaCloud Team\n\nNairaCloud — ${footerUrl}\n${supportEmail}`,
    html: wrap(
      'Welcome aboard',
      `<p>Hi ${greeting},</p>
       <p style="font-size:18px;color:#F4F4F6;"><strong>Welcome aboard and thank you for choosing NairaCloud!</strong> We're delighted to have you with us.</p>
       <p>To make your journey start smoothly, we've gathered a few essential resources to help you get up to speed:</p>
       <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;">
         <tr><td style="padding:18px 20px;">
           <p style="margin:0 0 8px 0;font-size:15px;font-weight:700;color:#00D9A0;">Get Started Easily</p>
           <ul style="margin:0;list-style:none;padding:0;">
             <li style="padding:6px 0;border-bottom:1px solid #27272A;font-size:14px;color:#A1A1AA;">
               <strong style="color:#F4F4F6;">SSH Access Guide</strong><br/><span style="font-size:13px;">Step-by-step instructions for connecting to your new instance — <a href="${safeSsh}" style="color:#00D9A0;text-decoration:none;">view guide</a> or <a href="${safeLogin}" style="color:#00D9A0;text-decoration:none;">open your dashboard</a>.
             </li>
             <li style="padding:6px 0;border-bottom:1px solid #27272A;font-size:14px;color:#A1A1AA;">
               <strong style="color:#F4F4F6;">Billing & Service Management</strong><br/><span style="font-size:13px;">Learn how to manage your account, invoices, and payment details with ease — <a href="${safeBilling}" style="color:#00D9A0;text-decoration:none;">go to billing</a>.
             </li>
             <li style="padding:6px 0;font-size:14px;color:#A1A1AA;">
               <strong style="color:#F4F4F6;">Server Management Help</strong><br/><span style="font-size:13px;">Tips and tricks for managing your server effectively.
             </li>
           </ul>
         </td></tr>
       </table>
       <p style="padding-top:14px;"><strong>NairaCloud Knowledge Hub</strong> — packed with helpful guides, tips, and answers to common questions: <a href="${safeKb}" style="color:#00D9A0;text-decoration:none;">${safeKb}</a>.</p>
       <p style="padding-top:8px;">And if you ever get stuck or need help, contacting our <strong>Support Team</strong> is the easiest way to reach us.</p>
       <p style="padding-top:12px;">We're excited to support you in achieving your goals with our services.</p>
       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:20px;margin-top:18px;">
         <p style="margin:0 0 10px 0;font-size:15px;font-weight:700;color:#00D9A0;">We'd Love Your Feedback</p>
         <p style="margin:0 0 12px 0;font-size:14px;color:#A1A1AA;">Customer satisfaction is our top priority. Please take 2 minutes to share your initial impressions with us.</p>
         <p style="margin:0 0 12px 0;font-size:14px;color:#A1A1AA;">-> Start the short survey: <a href="${safeKb}" style="color:#00D9A0;text-decoration:none;">${safeKb}</a></p>
         <p style="margin:0 0 8px 0;font-size:13px;color:#71717A;">By completing the survey, you'll help us improve the onboarding experience.</p>
         <p style="font-size:12px;color:#71717A;margin-top:10px;">How do you rate your experience with NairaCloud so far? <br/><span style="color:#F4F4F6;">Terrible · Bad · Okay · Good · Great</span></p>
       </div>
       <p style="padding-top:16px;">Thank you for being with us.</p>
       <p style="margin:0;">Your NairaCloud Team</p>`,
      `Hi ${greeting}, welcome aboard and thank you for choosing NairaCloud! Your first instance (${safeHost}) is ready.`,
    ),
  };
}

export function nodeStatusAdminEmail(input: {
  nodeId: string;
  nodeName: string;
  nodeIp: string | null;
  nodeStatus: string;
  lastHeartbeatAt?: string | null;
  totalCpu: number | null;
  totalRamMb: number | null;
  totalStorageGb: number | null;
  instanceCount: number;
  userCount: number;
  nodeBackupUrl: string | null;
  nodeBackupZip: string | null;
  alertType: 'node.offline' | 'node.offline.backup';
  aiExplanation?: string | null;
}): { subject: string; html: string; text: string } {
  const {
    nodeId,
    nodeName,
    nodeIp,
    nodeStatus,
    lastHeartbeatAt,
    totalCpu,
    totalRamMb,
    totalStorageGb,
    instanceCount,
    userCount,
    nodeBackupUrl,
    nodeBackupZip,
    alertType,
    aiExplanation,
  } = input;

  const timeAgo = lastHeartbeatAt
    ? `— last heartbeat ${Math.round((Date.now() - new Date(lastHeartbeatAt).getTime()) / 60000)} minutes ago`
    : '— no heartbeat on record';

  const backupSection = nodeBackupUrl
    ? `
       <div style="background:#0C3B2E;border:1px solid #1A7A5C;border-radius:10px;padding:18px;margin-top:18px;">
         <p style="margin:0 0 8px 0;font-size:15px;font-weight:700;color:#2EE6B5;">Snapshot uploaded for support and tide</p>
         <p style="margin:0 0 6px 0;font-size:13px;color:#A1A1AA;">We have backed up this node for you: ${instanceCount} instance records and ${userCount} user records, zipped and sent to our S3 storage.</p>
         <p style="margin:0 0 8px 0;font-size:13px;"><strong>Backup ID:</strong> ${nodeBackupZip}</p>
         <p style="margin:0;"><a href="${nodeBackupUrl}" style="display:inline-block;background:#00D9A0;color:#0A0A0B;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:8px;font-size:14px;">Download backup</a></p>
         <p style="margin:8px 0 0 0;font-size:12px;color:#71717A;">Keep this ID safe — give it to support if you need the snapshot restored or reviewed.</p>
       </div>`.trim()
    : `
       <div style="background:#3B240C;border:1px solid #7A5C1A;border-radius:10px;padding:18px;margin-top:18px;">
         <p style="margin:0 0 6px 0;font-size:15px;font-weight:700;color:#F5C24D;">Backup not available yet</p>
         <p style="margin:0 0 10px 0;font-size:13px;color:#A1A1AA;">The automatic snapshot was not created for this node (S3 export may not be configured). Check the dashboard settings.</p>
       </div>`.trim();

  const aiSection = aiExplanation
    ? `
       <div style="background:#0E2A22;border:1px solid #1A7A5C;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 8px 0;font-size:12px;font-weight:700;color:#2EE6B5;text-transform:uppercase;letter-spacing:0.04em;">AI explanation</p>
         <p style="margin:0;font-size:14px;color:#D4D4D8;line-height:1.5;">${preheader(aiExplanation)}</p>
       </div>`.trim()
    : '';

  return {
    subject:
      alertType === 'node.offline'
        ? `Alert: ${nodeName} went OFFLINE — ${instanceCount} instances affected`
        : `Node ${nodeName} — snapshot uploaded`,
    text:
      `${alertType === 'node.offline' ? 'ALERT' : 'NOTIFICATION'}: ${nodeName} went OFFLINE
` +
      `${timeAgo}

` +
      (aiExplanation
        ? `AI explanation: ${aiExplanation}

`
        : '') +
      `Node details:
` +
      `- Node ID: ${nodeId}
` +
      `- Node name: ${nodeName}
` +
      `- IP: ${nodeIp ?? '—'}
` +
      `- Status: ${nodeStatus}
` +
      `- CPU: ${totalCpu ?? '—'} vCPU
` +
      `- RAM: ${totalRamMb ?? '—'} MB
` +
      `- Storage: ${totalStorageGb ?? '—'} GB

` +
      `Impact:
` +
      `- ${instanceCount} instance(s) running on this node
` +
      `- ${userCount} user(s) are affected

` +
      `What to do:
` +
      `- Check the node's health and network connectivity
` +
      `- Restart the node agent or the machine if needed
` +
      `- Instances will be rescheduled to a healthy node when this one comes back

` +
      (nodeBackupUrl
        ? `A snapshot was uploaded to S3. Keep this ID for support:
- Backup ID: ${nodeBackupZip}
- Download: ${nodeBackupUrl}
`
        : '') +
      `Need help? Open a support ticket from the dashboard.
` +
      `NairaCloud — https://${domain}
${supportEmail}`,
    html: wrap(
      alertType === 'node.offline' ? 'Server node went offline' : 'Backup snapshot uploaded',
      `       <p style="font-size:15px;color:#A1A1AA;">Hi, an automated alert from NairaCloud.</p>
       <p style="font-size:18px;color:#F4F4F6;"><strong>${alertType === 'node.offline' ? "A server node on our network has gone offline and we couldn't reach it." : 'We have backed up a node on our network.'}</strong></p>

       ${aiSection}

       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 12px 0;font-size:15px;font-weight:700;color:#00D9A0;">What happened</p>
         <p style="margin:0 0 6px 0;font-size:14px;color:#A1A1AA;"><strong>Node:</strong> ${nodeName} <span style="color:#71717A;">(ID: ${nodeId})</span></p>
         <p style="margin:0 0 6px 0;font-size:14px;color:#A1A1AA;"><strong>Status:</strong> <span style="color:${nodeStatus === 'ONLINE' ? '#00D9A0' : '#EF4444'}">${nodeStatus}</span> — ${timeAgo}</p>
         <p style="margin:0 0 6px 0;font-size:14px;color:#A1A1AA;"><strong>IP address:</strong> ${nodeIp ?? '—'}</p>
         <p style="margin:0;font-size:14px;color:#A1A1AA;"><strong>Capacity:</strong> ${totalCpu ?? '—'} vCPU / ${totalRamMb ?? '—'} MB RAM / ${totalStorageGb ?? '—'} GB storage</p>
       </div>

       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 12px 0;font-size:15px;font-weight:700;color:#00D9A0;">Who is affected</p>
         <p style="margin:0 0 6px 0;font-size:14px;color:#A1A1AA;"><strong>${instanceCount} instance(s)</strong> — ${instanceCount === 1 ? 'server' : 'servers'} were running on this node</p>
         <p style="margin:0;font-size:14px;color:#A1A1AA;"><strong>${userCount} user(s)</strong> — ${userCount === 1 ? 'customer' : 'customers'} are impacted</p>
       </div>

       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 12px 0;font-size:15px;font-weight:700;color:#00D9A0;">What to do next</p>
         <ol style="margin:0;padding-left:18px;">
           <li style="margin:6px 0;color:#A1A1AA;">Check the node's health and network connection in the dashboard</li>
           <li style="margin:6px 0;color:#A1A1AA;">Try restarting the node agent (or the machine) if it is stuck</li>
           <li style="margin:6px 0;color:#A1A1AA;">Affected instances will be moved to a healthy node automatically when this one comes back online</li>
           ${nodeStatus === 'OFFLINE' ? '<li style="margin:6px 0;color:#A1A1AA;">If the node is lost, review the uploaded snapshot below to restore the affected instance records</li>' : ''}
         </ol>
       </div>

       ${backupSection}

       <p style="padding-top:16px;">Need help? Open a support ticket from the dashboard.</p>
       <p style="margin:0;">Your NairaCloud Team</p>`,
      `Alert: ${nodeName} went OFFLINE — ${instanceCount} instances, ${userCount} users affected.`,
    ),
  };
}

export function clusterFullEmail(input: {
  name: string | null;
  hostname?: string;
  /** When false the instance was queued by a policy/config gate rather than a
   *  full cluster, so the copy must not claim capacity. */
  atCapacity?: boolean;
}): {
  subject: string;
  html: string;
  text: string;
} {
  const greeting = input.name ?? 'there';
  const hostname = input.hostname ?? '—';
  const atCapacity = input.atCapacity !== false;
  const headline = atCapacity ? 'Your cluster is at capacity' : 'Your instance is queued';
  const lead = atCapacity
    ? 'Your NairaCloud cluster is currently at capacity, so your instance cannot be provisioned just yet.'
    : 'Your instance is queued and will be created as soon as we can place it.';
  const whatsHappening = atCapacity
    ? "Our servers are fully booked at the moment. We can't place your new instance until some capacity frees up."
    : 'We could not place your instance automatically yet. Your request is saved and we are on it.';
  const steps = atCapacity
    ? [
        "We'll email you the moment an instance slot opens up",
        'Check the dashboard occasionally — freed capacity shows up there too',
        "If you can't wait, contact support — we may be able to expedite",
      ]
    : [
        "We'll email you the moment your instance is running",
        'Check the dashboard occasionally — it updates as soon as we place it',
        "If it's urgent, contact support and we'll take a look",
      ];
  return {
    subject: atCapacity ? 'Your cluster is at capacity right now' : 'Your instance is queued',
    text: `Hi ${greeting},\n\n${lead}\n\nWhat this means: ${whatsHappening}\n\nWhat you can do:\n${steps
      .map((s) => `- ${s}`)
      .join(
        '\n',
      )}\n\nNo action is required on your part; we'll notify you as soon as your instance can be created.\n\nThank you for your patience,\nYour NairaCloud Team\n\nNairaCloud — https://${domain}\n${supportEmail}`,
    html: wrap(
      headline,
      `<p>Hi ${greeting},</p>
       <p><strong>${lead}</strong></p>
       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 6px 0;font-size:15px;font-weight:700;color:#00D9A0;">What's happening</p>
         <p style="margin:0 0 10px 0;font-size:14px;color:#A1A1AA;">${whatsHappening}</p>
         <p style="margin:0;font-size:14px;color:#A1A1AA;">This affects your instance: <strong style="color:#F4F4F6;">${hostname}</strong></p>
       </div>

       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 12px 0;font-size:15px;font-weight:700;color:#00D9A0;">What you can do</p>
         <ul style="margin:0;padding-left:18px;">
           ${steps.map((s) => `<li style="margin:6px 0;color:#A1A1AA;">${s}</li>`).join('\n           ')}
         </ul>
       </div>

       <p style="font-size:14px;color:#A1A1AA;">No action is required on your part. You'll be notified as soon as your instance can be created.</p>
       <p style="margin:0;">Thank you for your patience.</p>
       <p style="margin:0;">Your NairaCloud Team</p>`,
      atCapacity
        ? 'Your NairaCloud cluster is at capacity, so your instance cannot be provisioned right now.'
        : 'Your instance is queued — we will provision it as soon as we can place it.',
    ),
  };
}

export function usageMonitoringEmail(input: {
  name: string | null;
  instanceHostname: string;
  usagePct: number;
  isServiceRunning: boolean;
  resourcesAdded: boolean;
}): { subject: string; html: string; text: string } {
  const { name, instanceHostname, usagePct, isServiceRunning, resourcesAdded } = input;
  const greeting = name ?? 'there';
  const usageDisplay = Math.round(usagePct);

  // The base statement we always say: we monitored and added resources so it
  // does not crash.
  const base = resourcesAdded
    ? `We monitored your usage and added more resources so it does not crash.`
    : `We monitored your usage but did not need to add more resources right now.`;

  const runningStatus = isServiceRunning
    ? `<p style="margin:0 0 6px 0;font-size:14px;color:#A1A1AA;">Your service <strong style="color:#00D9A0;">is still running</strong> on ${instanceHostname}.</p>`
    : `<div style="background:#3B240C;border:1px solid #7A5C1A;border-radius:10px;padding:16px;margin:14px 0;">
         <p style="margin:0 0 6px 0;font-size:14px;font-weight:700;color:#F5C24D;">Your service is not still running</p>
         <p style="margin:0 0 8px 0;font-size:13px;color:#A1A1AA;">Things have most likely gone out of hand in the cluster, and we do not tolerate a noisy neighbor.</p>
       </div>`;

  return {
    subject: isServiceRunning
      ? `Usage spike on ${instanceHostname} — we added resources`
      : `Usage spike on ${instanceHostname} — we added resources and checked your service`,
    text: `Hi ${greeting},\n\nWe monitor the usage of every instance on our cluster, including yours: ${instanceHostname}.\n\n${base}\n\nUsage spike: ${usageDisplay}% of resources used.\n\n${isServiceRunning ? 'Your service is still running.' : 'Your service is not still running. Things have most likely gone out of hand in the cluster, and we do not tolerate a noisy neighbor.'}\n\nWhat you can do:\n- Check your application logs in the dashboard\n- Scale down services you no longer need\n- Contact support if you need help\n\nThank you,\nYour NairaCloud Team\n\nNairaCloud — https://${domain}\n${supportEmail}`,
    html: wrap(
      isServiceRunning ? 'Usage spike — resources added' : 'Usage spike — resources added',
      `<p>Hi ${greeting},</p>
       <p>We monitor the usage of every instance on our cluster, including yours: <strong style="color:#F4F4F6;">${instanceHostname}</strong>.</p>

       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 6px 0;font-size:15px;font-weight:700;color:#00D9A0;">What we saw</p>
         <p style="margin:0 0 10px 0;font-size:14px;color:#A1A1AA;">We detected a usage spike on your instance: <strong style="color:#F4F4F6;">${usageDisplay}%</strong> of your allocated resources are currently in use.</p>
         <p style="margin:0;font-size:14px;color:#A1A1AA;">${runningStatus}</p>
       </div>

       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 12px 0;font-size:15px;font-weight:700;color:#00D9A0;">What we did</p>
         <p style="margin:0;font-size:14px;color:#A1A1AA;">${base}</p>
       </div>

       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 12px 0;font-size:15px;font-weight:700;color:#00D9A0;">What you can do</p>
         <ul style="margin:0;padding-left:18px;">
           <li style="margin:6px 0;color:#A1A1AA;">Check your application logs in the dashboard</li>
           <li style="margin:6px 0;color:#A1A1AA;">Scale down services you no longer need</li>
           <li style="margin:6px 0;color:#A1A1AA;">Contact support if you need help</li>
         </ul>
       </div>

       <p style="margin:0;">Thank you,</p>
       <p style="margin:0;">Your NairaCloud Team</p>`,
      `Usage spike detected on ${instanceHostname}: ${usageDisplay}% of resources in use.`,
    ),
  };
}

/**
 * User-facing alert when the user's own instance is approaching its
 * allocated plan quota (CPU / RAM / disk). This is a per-instance
 * signal — never about node- or cluster-level capacity.
 */
export function usageThresholdExceededEmail(input: {
  name: string | null;
  instanceHostname: string;
  resource: 'cpu' | 'ram' | 'disk';
  usagePct: number;
  used: number;
  quota: number;
  noisyNeighbor?: boolean;
}): { subject: string; html: string; text: string } {
  const { name, instanceHostname, resource, usagePct, used, quota, noisyNeighbor = false } = input;
  const greeting = name ?? 'there';
  const resourceLabel = resource === 'cpu' ? 'CPU' : resource === 'ram' ? 'memory' : 'disk space';
  const usageDisplay = Math.round(usagePct);

  const noisyNeighborNote = noisyNeighbor
    ? `You share this instance with other workloads on the same node, and that node is currently under heavy load. Another workload on the server may be competing for CPU, disk I/O, or network with your instance — a noisy-neighbor effect that can make your instance feel slow even when your own usage looks fine.\n\n- Try scaling down your own workload and retesting\n- Contact support and ask about relocating your instance to a less-loaded node\n- If you consistently need isolated resources, ask us about a dedicated node`
    : `Contact support if you need help`;

  return {
    subject: `Almost out of ${resourceLabel} on ${instanceHostname}`,
    text: `Hi ${greeting},\n\nYour instance ${instanceHostname} is using ${usageDisplay}% of its allocated ${resourceLabel}, which is near your plan limit.\n\nDetails: ${resourceLabel} — ${used} of ${quota} used (${usageDisplay}%).\n\nWhat this means: your instance is close to the resources allocated by your current plan. When the limit is reached your service may slow down, crash, or be unable to start new processes.${noisyNeighbor ? '\n\n' + noisyNeighborNote : ''}\n\nWhat you can do:\n- Check your application logs in the dashboard and stop workloads you no longer need\n- Review the resource breakdown in /usage/summary\n- Upgrade your plan for more ${resourceLabel} if your workload needs it\n- ${noisyNeighbor ? '' : ''}${noisyNeighbor ? 'Contact support and ask about relocating your instance to a less-loaded node' : 'Contact support if you need help'}\n\nThank you,\nYour NairaCloud Team\n\nNairaCloud — https://${domain}\n${supportEmail}`,
    html: wrap(
      `Almost out of ${resourceLabel} on ${instanceHostname}`,
      `<p>Hi ${greeting},</p>
       <p>Your instance <strong style="color:#F4F4F6;">${instanceHostname}</strong> is using <strong style="color:#F5C24D;">${usageDisplay}%</strong> of its allocated ${resourceLabel}, which is near your plan limit.</p>

       <div style="background:#3B240C;border:1px solid #7A5C1A;border-radius:10px;padding:16px;margin:14px 0;">
         <p style="margin:0 0 6px 0;font-size:14px;font-weight:700;color:#F5C24D;">What this means</p>
         <p style="margin:0 0 8px 0;font-size:13px;color:#A1A1AA;">When the limit is reached your service may slow down, crash, or be unable to start new processes.</p>
       </div>

       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 12px 0;font-size:15px;font-weight:700;color:#00D9A0;">Your usage</p>
         <p style="margin:0;font-size:14px;color:#A1A1AA;">${resourceLabel}: <strong style="color:#F4F4F6;">${used} of ${quota}</strong> used (${usageDisplay}%)</p>
       </div>

${
  noisyNeighbor
    ? `<div style="background:#16253F;border:1px solid #2E5B9E;border-radius:10px;padding:16px;margin:16px 0;">
         <p style="margin:0 0 6px 0;font-size:14px;font-weight:700;color:#4F8BF3;">Possible noisy-neighbor effect</p>
         <p style="margin:0 0 8px 0;font-size:13px;color:#A1A1AA;">You share this node with other workloads, and that node is currently under heavy load. Another workload on the server may be competing for CPU, disk I/O, or network with your instance, which can make your instance feel slow even when your own usage looks fine.</p>
         <ul style="margin:8px 0;padding-left:18px;">
           <li style="margin:4px 0;color:#A1A1AA;">Try scaling down your own workload and retesting</li>
           <li style="margin:4px 0;color:#A1A1AA;">Contact support and ask about relocating your instance to a less-loaded node</li>
           <li style="margin:4px 0;color:#A1A1AA;">If you consistently need isolated resources, ask us about a dedicated node</li>
         </ul>
       </div>\n`
    : ''
}
       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 12px 0;font-size:15px;font-weight:700;color:#00D9A0;">What you can do</p>
         <ul style="margin:0;padding-left:18px;">
           <li style="margin:6px 0;color:#A1A1AA;">Check your application logs in the dashboard and stop workloads you no longer need</li>
           <li style="margin:6px 0;color:#A1A1AA;">Review your resource breakdown at /usage/summary</li>
           <li style="margin:6px 0;color:#A1A1AA;">Upgrade your plan for more ${resourceLabel} if your workload needs it</li>
           <li style="margin:6px 0;color:#A1A1AA;">${noisyNeighbor ? 'Contact support and ask about relocating your instance to a less-loaded node' : 'Contact support if you need help'}</li>
         </ul>
       </div>

       <p style="margin:0;">Thank you,</p>
       <p style="margin:0;">Your NairaCloud Team</p>`,
      `Your instance ${instanceHostname} is using ${usageDisplay}% of its allocated ${resourceLabel}.`,
    ),
  };
}

export function expiryReminderEmail(input: {
  name: string | null;
  hostname: string;
  planName: string;
  expiresAt: Date;
  dashboardUrl: string;
}): { subject: string; html: string; text: string } {
  const greeting = input.name ?? 'there';
  const safeHost = input.hostname
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safePlan = input.planName
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const expires = input.expiresAt.toLocaleString('en-NG', {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
  const safeUrl = input.dashboardUrl
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return {
    subject: `Your plan for ${input.hostname} expires in 5 days`,
    text: `Hi ${greeting},\n\nYour plan for ${safeHost} (${safePlan}) expires on ${expires}.\n\nTo keep your instance running, make sure your payment method is up to date or your wallet has sufficient funds before the expiry date.\n\nUpdate your billing details:\n${safeUrl}\n\nThank you,\nYour NairaCloud Team\n\nNairaCloud — https://${domain}\n${supportEmail}`,
    html: wrap(
      'Plan expiry reminder',
      `<p>Hi ${greeting},</p>
       <p>Your plan for <strong style="color:#F4F4F6;">${safeHost}</strong> (<strong style="color:#F4F4F6;">${safePlan}</strong>) expires on <strong style="color:#F4F4F6;">${expires}</strong>.</p>
       <p>To keep your instance running, make sure your payment method is up to date or your wallet has sufficient funds before the expiry date.</p>
       <p style="background:#1A1A1E;border-left:3px solid #F59E0B;padding:12px 14px;border-radius:8px;font-size:13px;color:#F4F4F6;">
         <strong style="color:#FCD34D;">Action needed:</strong> review your billing details before ${expires}
       </p>
       <p style="text-align:center;padding:10px 0;">
         <a href="${safeUrl}" style="display:inline-block;background:#00D9A0;color:#0A0A0B;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:10px;font-size:15px;">Open billing</a>
       </p>`,
      `Your plan for ${input.hostname} expires on ${expires}. Update your billing details to avoid service interruption.`,
    ),
  };
}

export function planUpgradeEmail(input: {
  name: string | null;
  oldPlanName: string;
  newPlanName: string;
  oldPriceNgn: number;
  newPriceNgn: number;
}): { subject: string; html: string; text: string } {
  const greeting = input.name ?? 'there';
  const newPriceDisplay = new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    minimumFractionDigits: 2,
  }).format(input.newPriceNgn);
  const oldPriceDisplay = new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    minimumFractionDigits: 2,
  }).format(input.oldPriceNgn);

  return {
    subject: `You upgraded to ${input.newPlanName}`,
    text: `Hi ${greeting},\n\nYou upgraded your plan from ${input.oldPlanName} to ${input.newPlanName}.\n\nPlan change:\n- Old plan: ${input.oldPlanName} (${oldPriceDisplay})\n- New plan: ${input.newPlanName} (${newPriceDisplay})\n\nYour instance has been moved to the new plan and you should now have more resources available.\n\nIf you have any questions, reach out to support.\n\nThank you,\nYour NairaCloud Team\n\nNairaCloud — https://${domain}\n${supportEmail}`,
    html: wrap(
      'Plan upgrade confirmed',
      `<p>Hi ${greeting},</p>
       <p>You upgraded your plan from <strong style="color:#F4F4F6;">${input.oldPlanName}</strong> to <strong style="color:#00D9A0;">${input.newPlanName}</strong>.</p>

       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 12px 0;font-size:15px;font-weight:700;color:#00D9A0;">Plan change</p>
         <p style="margin:0 0 6px 0;font-size:14px;color:#A1A1AA;"><strong style="color:#F4F4F6;">Old plan:</strong> ${input.oldPlanName} — ${oldPriceDisplay}</p>
         <p style="margin:0;font-size:14px;color:#A1A1AA;"><strong style="color:#00D9A0;">New plan:</strong> ${input.newPlanName} — ${newPriceDisplay}</p>
       </div>

       <p style="font-size:14px;color:#A1A1AA;">Your instance has been moved to the new plan and you should now have more resources available.</p>

       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 12px 0;font-size:15px;font-weight:700;color:#00D9A0;">What's next</p>
         <ul style="margin:0;padding-left:18px;">
           <li style="margin:6px 0;color:#A1A1AA;">Your instance now has more CPU, RAM, and storage</li>
           <li style="margin:6px 0;color:#A1A1AA;">You can start and stop instances with bigger resource needs</li>
           <li style="margin:6px 0;color:#A1A1AA;">Next billing runs at the usual time for the new plan</li>
         </ul>
       </div>

       <p style="margin:0;">Thank you,</p>
       <p style="margin:0;">Your NairaCloud Team</p>`,
       `You upgraded your plan from ${input.oldPlanName} to ${input.newPlanName}.`,
    ),
  };
}

/**
 * Node onboarded email — tells the admin a new node has joined the fleet
 * and lists its capacity and location.
 */
export function nodeOnboardedAdminEmail(input: {
  nodeId: string;
  nodeName: string;
  nodeIp: string | null;
  totalCpu: number | null;
  totalRamMb: number | null;
  totalStorageGb: number | null;
  agentVersion: string | null;
  sshPort: number | null;
  onboardedAt: Date | null;
}): { subject: string; html: string; text: string } {
  const {
    nodeId,
    nodeName,
    nodeIp,
    totalCpu,
    totalRamMb,
    totalStorageGb,
    agentVersion,
    sshPort,
    onboardedAt,
  } = input;

  const ramGb = totalRamMb ? (totalRamMb / 1024).toFixed(1) : '—';

  return {
    subject: `New node online: ${nodeName}`,
    text:
      `A new compute node has been onboarded to NairaCloud.\n\n` +
      `Node: ${nodeName} (ID: ${nodeId})\n` +
      `IP: ${nodeIp ?? '—'}\n` +
      `SSH port: ${sshPort ?? '—'}\n` +
      `Capacity: ${totalCpu ?? '—'} vCPU / ${ramGb} GB RAM / ${totalStorageGb ?? '—'} GB storage\n` +
      `Agent: ${agentVersion ?? '—'}\n` +
      `Onboarded: ${onboardedAt ? onboardedAt.toISOString() : '—'}\n\n` +
      `View and manage nodes in the dashboard.\n\n` +
      `NairaCloud — https://${domain}\n${supportEmail}`,
    html: wrap(
      'Node onboarded',
      `       <p style="font-size:15px;color:#A1A1AA;">Hi, an automated notification from NairaCloud.</p>
       <p style="font-size:18px;color:#F4F4F6;"><strong>A new compute node has been onboarded.</strong></p>

       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 12px 0;font-size:15px;font-weight:700;color:#00D9A0;">Node details</p>
         <p style="margin:0 0 6px 0;font-size:14px;color:#A1A1AA;"><strong>Name:</strong> ${nodeName}</p>
         <p style="margin:0 0 6px 0;font-size:14px;color:#A1A1AA;"><strong>Node ID:</strong> ${nodeId}</p>
         <p style="margin:0 0 6px 0;font-size:14px;color:#A1A1AA;"><strong>IP address:</strong> ${nodeIp ?? '—'}</p>
         <p style="margin:0 0 6px 0;font-size:14px;color:#A1A1AA;"><strong>SSH port:</strong> ${sshPort ?? '—'}</p>
         <p style="margin:0;font-size:14px;color:#A1A1AA;"><strong>Capacity:</strong> ${totalCpu ?? '—'} vCPU / ${ramGb} GB RAM / ${totalStorageGb ?? '—'} GB storage</p>
         <p style="margin:0 0 6px 0;font-size:14px;color:#A1A1AA;"><strong>Agent version:</strong> ${agentVersion ?? '—'}</p>
         <p style="margin:0;font-size:14px;color:#A1A1AA;"><strong>Onboarded:</strong> ${onboardedAt ? onboardedAt.toISOString() : '—'}</p>
       </div>

       <div style="background:#1A1A1E;border:1px solid #27272A;border-radius:10px;padding:18px;margin:16px 0;">
         <p style="margin:0 0 12px 0;font-size:15px;font-weight:700;color:#00D9A0;">What happens next</p>
         <ul style="margin:0;padding-left:18px;">
           <li style="margin:6px 0;color:#A1A1AA;">The node runs the NairaCloud agent and reports heartbeats every 15 seconds</li>
           <li style="margin:6px 0;color:#A1A1AA;">Falco + watchdog are installed for breakout detection and auto-quarantine</li>
           <li style="margin:6px 0;color:#A1A1AA;">Instances can now be provisioned onto this node</li>
           <li style="margin:6px 0;color:#A1A1AA;">Capacity alerts will fire if CPU, RAM, or storage exceed 80% / 95%</li>
         </ul>
       </div>

       <p style="margin:0;">Thank you,</p>
       <p style="margin:0;">Your NairaCloud Team</p>`,
      `New node ${nodeName} (${nodeId}) onboarded at ${nodeIp ?? '—'} with ${totalCpu ?? '—'} vCPU / ${ramGb} GB RAM / ${totalStorageGb ?? '—'} GB storage.`,
    ),
  };
}
