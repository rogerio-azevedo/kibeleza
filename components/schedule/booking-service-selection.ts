import type { AgendaBookableServiceDTO } from "@/modules/appointments/schemas";

/** Preserve a compatible, explicitly chosen grid/executor selection.
 * Never silently switch an incompatible executor when a new service is chosen;
 * the only automatic selection is the sole eligible executor on a blank form.
 */
export function selectBookingExecutor(
  service: AgendaBookableServiceDTO,
  preferredId: string,
  excludedConsumerId: string,
): string {
  const eligible = service.enabledProfessionals.filter(
    professional => professional.professionalProfileId !== excludedConsumerId,
  );
  if (preferredId) {
    return eligible.some(p => p.professionalProfileId === preferredId) ? preferredId : "";
  }
  return eligible.length === 1 ? eligible[0]!.professionalProfileId : "";
}
