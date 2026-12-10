/**
 * Contact form — Zod schema. Agent 47.
 *
 * Phone validation/normalization is REUSED from
 * @advance-ecommerce/validators (normalizeBdPhone), never re-implemented.
 * User-facing issue messages are locale-neutral codes (wave L5,
 * src/contact/messages.ts), localized by the route at the response
 * boundary in the request locale.
 *
 * The `website` field is a HONEYPOT: it is rendered off-screen, real
 * users never see or fill it, and bots that fill every field trip it.
 * The route checks it on the RAW body before validation — see
 * policy.ts (isHoneypotTripped) and the route handler. The field name
 * must never be revealed in any response.
 */
import { z } from "zod";
import { normalizeBdPhone } from "@advance-ecommerce/validators";

/** Name of the honeypot field in the submitted body. */
export const CONTACT_HONEYPOT_FIELD = "website";

export const contactSubmissionSchema = z.object({
  name: z
    .string({ required_error: "contact.nameRequired" })
    .trim()
    .min(2, "contact.nameTooShort")
    .max(80, "contact.nameTooLong"),
  phone: z
    .string({ required_error: "contact.phoneRequired" })
    .trim()
    .refine((v) => normalizeBdPhone(v) !== null, {
      message: "contact.phoneInvalid",
    })
    // Safe: the refine above guarantees normalizeBdPhone succeeds.
    .transform((v) => normalizeBdPhone(v) as string),
  email: z
    .union([
      z.literal(""),
      z
        .string()
        .trim()
        .email("contact.emailInvalid")
        .max(200, "contact.emailTooLong"),
    ])
    .optional()
    .transform((v) => (v ? v : null)),
  subject: z
    .string({ required_error: "contact.subjectRequired" })
    .trim()
    .min(3, "contact.subjectTooShort")
    .max(120, "contact.subjectTooLong"),
  message: z
    .string({ required_error: "contact.messageRequired" })
    .trim()
    .min(10, "contact.messageTooShort")
    .max(2000, "contact.messageTooLong"),
  // Honeypot — accepted by the schema so a tripped bot that otherwise
  // validates still flows to the same response shape; the route checks
  // it before this schema runs and stores nothing.
  website: z.string().max(200).optional(),
});

/** Raw body shape (pre-validation), used for the honeypot pre-check. */
export interface ContactRawBody {
  [CONTACT_HONEYPOT_FIELD]?: unknown;
  [key: string]: unknown;
}
