// Resend transport.
//
// Deliberately a thin wrapper over fetch rather than the SDK: one POST, no extra
// dependency, and the failure surface stays visible.

const RESEND_ENDPOINT = "https://api.resend.com/emails";

export interface SendResult {
  ok: boolean;
  /** Resend's message id, for tracing a delivery back to an alert. */
  id?: string;
  error?: string;
}

export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.ALERT_FROM_EMAIL);
}

export interface EmailAttachment {
  filename: string;
  /** Raw bytes; encoded to base64 for Resend here. */
  content: Uint8Array;
}

export async function sendEmail(params: {
  to: string[];
  subject: string;
  text: string;
  html: string;
  /** Overrides ALERT_REPLY_TO for this message (invoices reply to billing). */
  replyTo?: string;
  attachments?: EmailAttachment[];
  /** Names this message so a repeat of the same send is not a second copy:
   *  Resend keeps the key for 24 hours and answers a repeat with the first
   *  result. */
  idempotencyKey?: string;
}): Promise<SendResult> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.ALERT_FROM_EMAIL;

  // Fail closed and say so. Silently succeeding here would mean an alerting
  // system that reports every alert as delivered while sending nothing.
  if (!apiKey || !from) {
    return { ok: false, error: "email_not_configured" };
  }
  if (params.to.length === 0) {
    return { ok: false, error: "no_recipients" };
  }

  try {
    const response = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(params.idempotencyKey ? { "Idempotency-Key": params.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from,
        to: params.to,
        // A line break in a subject is a header injection in the making;
        // sensor names are customer text, so it is folded here, once.
        subject: params.subject.replace(/[\r\n]+/g, " "),
        text: params.text,
        html: params.html,
        ...(params.replyTo ?? process.env.ALERT_REPLY_TO
          ? { reply_to: params.replyTo ?? process.env.ALERT_REPLY_TO }
          : {}),
        ...(params.attachments?.length
          ? { attachments: params.attachments.map(a => ({ filename: a.filename, content: Buffer.from(a.content).toString('base64') })) }
          : {}),
      }),
      // A hung provider must not hold the cron run open until the platform
      // kills it, which would leave every claimed alert on an expired lease.
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      // Resend's error body can echo the recipient addresses, which must
      // not land in the log; its `name` and `message` fields say enough.
      const detail = (await response.json().catch(() => ({}))) as { name?: string; message?: string };
      console.error("[alerts] resend rejected the send", {
        status: response.status,
        name: detail.name ?? null,
        message: (detail.message ?? "").replace(/[^\s@]+@[^\s@]+/g, "[address]").slice(0, 200),
      });
      return { ok: false, error: `resend_${response.status}` };
    }

    const data = (await response.json().catch(() => ({}))) as { id?: string };
    return { ok: true, id: data.id };
  } catch (error) {
    console.error("[alerts] resend request failed", error);
    return { ok: false, error: "request_failed" };
  }
}
