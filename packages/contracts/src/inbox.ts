import { z } from "zod";

/**
 * One-way sealed envelope the Share Extension writes into the App Groups inbox. Mirrors
 * `SealedInboxEnvelope` in `ios/SharedKit/Security/InboxEnvelopeCrypto.swift`; the payload itself
 * travels only inside `ciphertext_b64`.
 */
export const InboxEnvelopeSchema = z
  .object({
    envelope_version: z.literal(1),
    envelope_id: z.string().min(8).max(64),
    created_at_epoch_ms: z.number().int().min(0),
    ephemeral_public_key_b64: z.string().min(32).max(128),
    nonce_b64: z.string().min(12).max(64),
    ciphertext_b64: z.string().min(1),
    tag_b64: z.string().min(16).max(64),
  })
  .strict();
export type InboxEnvelope = z.infer<typeof InboxEnvelopeSchema>;
