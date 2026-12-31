# Customer Email Setup (Hostinger hPanel DNS + Dokploy)

Your backend already supports transactional email through `Utils/emailSender.js`
(Nodemailer SMTP + Resend HTTP API) and `Utils/emailTemplates.js` (branded OTP,
invoice/receipt, goods tracking, assignment, cancellation and delivery notices).
Dokploy does not send emails itself — the Node app does, using environment
variables configured in the Dokploy service.

## Recommended: Resend (primary) + Brevo (fallback)

Hostinger VPS blocks outbound port `25`, and self-hosting Postfix/Mailu on the
VPS gives poor deliverability (no rDNS/PTR, shared VPS IP reputation). An
external transactional provider avoids both problems. Free tiers easily cover
this app's volume: Resend 3,000 emails/month, Brevo 300/day.

### 1. Hostinger hPanel DNS authentication

1. Log in to **Hostinger hPanel → Domains → `dynamicsroute.tech` → DNS / Zone Editor**.
2. Create an account at [resend.com](https://resend.com) → **Domains → Add Domain**
   → `dynamicsroute.tech`.
3. Resend gives you **SPF**, **DKIM** (several CNAME/TXT records) and a
   recommended **DMARC** record. Add them in Hostinger's DNS zone exactly as
   shown, wait for propagation, then click **Verify** in Resend.
   - If an SPF TXT record already exists for `dynamicsroute.tech`, **merge** the
     Resend `include:resend` mechanism into the existing single TXT record
     (never create two SPF TXT records).
4. In Resend → **Sender Addresses**, create `no-reply@dynamicsroute.tech` and
   generate an API key (`re_...`).

### 2. Dokploy environment variables

In **Dokploy → Application `dynamics-transport-app-w1zbkt` → Environment**, set:

```dotenv
NODE_ENV=production
APP_API_URL=https://app.dynamicsroute.tech

# Resend SMTP (primary)
SMTP_HOST=smtp.resend.com
SMTP_PORT=465
SMTP_USER=resend
SMTP_PASS=re_YOUR_RESEND_API_KEY
SMTP_FROM="Dynamics Transport <no-reply@dynamicsroute.tech>"

# Brevo SMTP (automatic fallback if Resend fails)
SMTP_FALLBACK_HOST=smtp-relay.brevo.com
SMTP_FALLBACK_PORT=587
SMTP_FALLBACK_USER=no-reply@dynamicsroute.tech
SMTP_FALLBACK_PASS=YOUR_BREVO_SMTP_KEY

# Internal system user (stops "seeded system user not found" queue warnings)
SYSTEM_PHONE=+2519XXXXXXXX
SYSTEM_EMAIL=system@dynamicsroute.tech
```

Save and **Redeploy**. The `/app/uploads` and `/app/logs` host bind mounts stay
intact across redeploys.

**If outbound SMTP ports 465/587 are blocked on the VPS**, use the Resend HTTP
API instead — remove `SMTP_HOST/USER/PASS` and set:

```dotenv
EMAIL_API_PROVIDER=resend
EMAIL_API_KEY=re_YOUR_RESEND_API_KEY
SMTP_FROM="Dynamics Transport <no-reply@dynamicsroute.tech>"
```

This sends over HTTPS (port 443) and needs no SMTP port at all.

### Alternative: Hostinger Email Hosting SMTP

If you already bought Hostinger Email for `dynamicsroute.tech`, create
`no-reply@dynamicsroute.tech` in hPanel → Emails, then use:

```dotenv
SMTP_HOST=smtp.hostinger.com
SMTP_PORT=465
SMTP_USER=no-reply@dynamicsroute.tech
SMTP_PASS=YOUR_MAILBOX_PASSWORD
SMTP_FROM="Dynamics Transport <no-reply@dynamicsroute.tech>"
```

`535 Incorrect authentication data` means the mailbox does not exist, the
password is wrong, two-factor authentication requires an app password, or SMTP
authentication is disabled for that account. Use the **full email address** as
`SMTP_USER`, not just the username part.

## 3. Verify delivery

From the running container (secrets come from its own environment):

```bash
docker exec $(docker ps -q --filter name=dynamics-transport-app | head -1) node -e '
const { sendEmail, getEmailProviders, verifyEmailTransport } = require("./Utils/emailSender");
(async () => {
  console.log("providers:", getEmailProviders());
  console.log("verify:", await verifyEmailTransport());
  console.log("send:", await sendEmail("your@gmail.com", "Dynamics email test", "Delivery works"));
})();'
```

Check the inbox (and spam), open the message, and confirm **signed-by /
DKIM: pass** in the email details. If it lands in spam, re-check the Hostinger
DNS SPF/DKIM/DMARC records.

## 4. Provider priority and failure behavior

`sendEmail()` tries providers in order and stops at the first success:

1. `EMAIL_API_PROVIDER=resend` + `EMAIL_API_KEY` (HTTPS)
2. `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` (primary SMTP)
3. `SMTP_FALLBACK_HOST` / `SMTP_FALLBACK_USER` / `SMTP_FALLBACK_PASS`

If none is configured, production returns an **error** (it never falsely reports
success), while local development logs the email to the console. With
`TEST_OTP_ENABLED=true` (dev only), dispatch is skipped entirely so test OTPs
are never sent to real customers.

OTP and email bodies are never logged — only `to`, `subject`, provider and
message ID.

## 5. Customer email coverage

Many users are created with phone-derived placeholder emails
(`Services/User/manage/update.service.js` syncs them when a real email is set).
Email notifications only reach customers with a real address; keep SMS
(AfroMessage) as the primary OTP channel and collect real emails during
registration / profile updates.

## 6. Templates available

`Utils/emailTemplates.js` exports:

- `otpTemplate({ otp, purpose, expiresInMinutes })`
- `emailVerificationTemplate({ link, expiresInHours })`
- `receiptInvoiceTemplate({ receiptNumber, customerName, companyName, journeyInfo, grossAmount, taxAmount, totalAmount, issuedAt, downloadUrl })`
- `trackingUpdateTemplate({ status, journeyNumber, origin, destination, driverName, vehiclePlate, eta, message, trackingUrl })`
- `assignmentNoticeTemplate({ roleName, status, journeyInfo, actionUrl })`
- `cancellationNoticeTemplate({ journeyInfo, reason })`
- `deliveryConfirmationTemplate({ receiptNumber, journeyInfo, deliveredAt, trackingUrl })`

All dynamic values are HTML-escaped. Templates return `{ subject, text, html }`
and can be passed directly to `sendEmail()`.
