import { z } from "zod";
import { DEFAULT_TIMEZONE } from "@/lib/format";
import {
  canonicalEmailSchema,
  passwordPolicySchema,
} from "@/modules/auth/schemas";

const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "Slug deve conter apenas letras minúsculas, números e hífen.",
  )
  .min(2)
  .max(64);

export const bootstrapInitialTenantSchema = z.object({
  organizationName: z.string().trim().min(2).max(120),
  organizationSlug: slugSchema,
  locationName: z.string().trim().min(2).max(120),
  locationSlug: slugSchema,
  locationTimezone: z.string().trim().min(3).max(64).default(DEFAULT_TIMEZONE),
  ownerName: z.string().trim().min(2).max(120),
  ownerEmail: canonicalEmailSchema,
  ownerPassword: passwordPolicySchema,
});

export type BootstrapInitialTenantInput = z.infer<
  typeof bootstrapInitialTenantSchema
>;
