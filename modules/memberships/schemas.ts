import { z } from "zod";

export const revokeMembershipInputSchema = z.object({
  revokeSessions: z.boolean().default(false),
});

export type RevokeMembershipInput = z.infer<typeof revokeMembershipInputSchema>;
