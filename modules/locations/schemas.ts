import { z } from "zod";
import { DEFAULT_TIMEZONE } from "@/lib/format";
import { slugSchema } from "@/modules/platform/schemas";

export const createOrganizationLocationSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Informe o nome da unidade.")
    .max(120, "Nome da unidade muito longo."),
  slug: slugSchema,
  timezone: z
    .string()
    .trim()
    .min(3, "Informe o fuso horário.")
    .max(64)
    .default(DEFAULT_TIMEZONE),
});

export type CreateOrganizationLocationInput = z.infer<
  typeof createOrganizationLocationSchema
>;
