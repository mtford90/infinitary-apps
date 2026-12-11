import { z } from "zod";

export const ONE_PASSWORD = "1Password";

// A field, not an account, vault, item, or CLI option. Query attributes can
// change what 1Password returns for the same field, so refuse them.
const fieldPart = /^(?!\.{1,2}$)[^\p{Cc}\p{Cf}/?#\\]+$/u;
export function onePasswordReference(value: string): boolean {
  if (!value.startsWith("op://") || value.length > 4096) return false;
  const parts = value.slice(5).split("/");
  return (
    (parts.length === 3 || parts.length === 4) &&
    parts.every((part) => part === part.trim() && fieldPart.test(part))
  );
}

export const onePasswordFieldsSchema = z
  .array(
    z.strictObject({
      reference: z.string().min(1).max(4096),
      name: z.string().trim().min(1),
      place: z.string().max(256).optional(),
    }),
  )
  .min(1)
  .max(1000);
export type OnePasswordField = z.infer<typeof onePasswordFieldsSchema>[number];
