import { z } from "zod";
import { safeText } from "@/lib/validations";

// Zoho data centres. Allowlisting hosts also stops the app being used to probe arbitrary servers (SSRF).
const ZOHO_DC = String.raw`(zoho\.(com|eu|in|com\.au|jp|sa|uk|com\.cn)|zohocloud\.ca)`;
const SMTP_HOST = new RegExp(`^smtp(pro)?\\.${ZOHO_DC}$`);
const IMAP_HOST = new RegExp(`^imap(pro)?\\.${ZOHO_DC}$`);

export const MAX_BODY_CHARS = 1_000_000;
export const MAX_INCOMING_BYTES = 25 * 1024 * 1024;

const email = z.string().trim().toLowerCase().email("Invalid email address").max(320);

const connectionFields = {
  smtpHost: z.string().trim().toLowerCase().regex(SMTP_HOST, "SMTP host must be a Zoho SMTP server, e.g. smtp.zoho.com / smtp.zoho.eu / smtppro.zoho.in"),
  smtpPort: z.coerce.number().int(),
  smtpSecurity: z.enum(["ssl", "starttls"]),
  imapHost: z.string().trim().toLowerCase().regex(IMAP_HOST, "IMAP host must be a Zoho IMAP server, e.g. imap.zoho.com / imappro.zoho.eu"),
  imapPort: z.coerce.number().int(),
  username: z.string().trim().min(1, "Username is required").max(320),
};

function checkPorts(v: { smtpPort: number; smtpSecurity: string; imapPort: number }, ctx: z.RefinementCtx) {
  const ok = (v.smtpPort === 465 && v.smtpSecurity === "ssl") || (v.smtpPort === 587 && v.smtpSecurity === "starttls");
  if (!ok) ctx.addIssue({ code: "custom", path: ["smtpPort"], message: "SMTP must be 465 with SSL or 587 with STARTTLS" });
  if (v.imapPort !== 993) ctx.addIssue({ code: "custom", path: ["imapPort"], message: "IMAP must use port 993 with SSL" });
}

export const connectionTestSchema = z
  .object({ ...connectionFields, password: z.string().min(1, "Password is required").max(512), target: z.enum(["smtp", "imap"]) })
  .superRefine(checkPorts);

export const accountCreateSchema = z
  .object({
    email,
    displayName: safeText(100).default(""),
    ...connectionFields,
    password: z.string().min(1, "Password is required").max(512),
  })
  .superRefine(checkPorts);

// Password optional on edit: blank keeps the stored one.
export const accountUpdateSchema = z
  .object({
    displayName: safeText(100).default(""),
    ...connectionFields,
    password: z.string().max(512).optional(),
  })
  .superRefine(checkPorts);

const recipients = z.array(email).max(50).default([]);

export const sendSchema = z
  .object({
    accountId: z.string().uuid(),
    to: recipients,
    cc: recipients,
    bcc: recipients,
    subject: safeText(998).default(""),
    body: z.string().max(MAX_BODY_CHARS, "Message is too large").default(""),
    isHtml: z.boolean().default(false),
    threadId: z.string().uuid().optional(),
    idempotencyKey: z.string().min(8).max(100),
  })
  .refine((v) => v.to.length > 0, { path: ["to"], message: "Add at least one recipient" })
  .refine((v) => v.body.trim().length > 0 || v.subject.trim().length > 0, { path: ["body"], message: "Message is empty" });

export function firstIssue(err: z.ZodError) {
  const i = err.issues[0];
  return i ? `${i.path.join(".") || "input"}: ${i.message}` : "Invalid input";
}
