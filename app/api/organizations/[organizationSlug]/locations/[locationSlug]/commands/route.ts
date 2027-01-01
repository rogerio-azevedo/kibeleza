import { NextResponse } from "next/server";
import type { CommandDisplayStatus } from "@/modules/commands/schemas";
import { toErrorResponse } from "@/lib/http";
import { extractClientIp } from "@/modules/auth/rate-limit";
import { requireAuthenticatedActor } from "@/modules/auth/session";
import {
  listGroupableAppointmentsForCustomer,
  listLocationCommandsPage,
  listOwnProfessionalCommandItems,
  openCommand,
} from "@/modules/commands/service";

const VALID_STATUS_FILTERS = new Set([
  "all",
  "open",
  "ready_for_payment",
  "closed",
  "cancelled",
  "refunded",
]);

export async function GET(
  request: Request,
  context: {
    params: Promise<{ organizationSlug: string; locationSlug: string }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const url = new URL(request.url);

    if (url.searchParams.get("scope") === "own") {
      const own = await listOwnProfessionalCommandItems({
        actor,
        organizationSlug,
        locationSlug,
      });
      return NextResponse.json(own, { status: 200 });
    }

    const groupCustomerId = url.searchParams.get("groupableCustomerId");
    const groupDate = url.searchParams.get("date");
    if (groupCustomerId && groupDate) {
      const appointments = await listGroupableAppointmentsForCustomer({
        actor,
        organizationSlug,
        locationSlug,
        customerProfileId: groupCustomerId,
        dateIso: groupDate,
      });
      return NextResponse.json({ appointments }, { status: 200 });
    }

    const rawStatus = url.searchParams.get("status");
    const status =
      rawStatus && VALID_STATUS_FILTERS.has(rawStatus)
        ? (rawStatus as CommandDisplayStatus | "all")
        : null;

    const hasPagination = url.searchParams.has("page") || url.searchParams.has("pageSize");
    const rawPage = Number(url.searchParams.get("page") ?? "1");
    const pageSize = hasPagination ? (url.searchParams.get("pageSize") === "50" ? 50 : 25) : 120;
    const result = await listLocationCommandsPage({
      actor,
      organizationSlug,
      locationSlug,
      page: hasPagination ? rawPage : 1,
      pageSize,
      filters: {
        search: url.searchParams.get("search"),
        status,
        dateIso: url.searchParams.get("date"),
        dateFrom: url.searchParams.get("dateFrom"),
        dateTo: url.searchParams.get("dateTo"),
        professionalProfileId: url.searchParams.get("professionalId"),
      },
    });
    return NextResponse.json(hasPagination ? { ...result, commands: result.items } : { commands: result.items }, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(
  request: Request,
  context: {
    params: Promise<{ organizationSlug: string; locationSlug: string }>;
  },
) {
  try {
    const actor = await requireAuthenticatedActor(request.headers);
    const { organizationSlug, locationSlug } = await context.params;
    const body = await request.json().catch(() => null);
    const result = await openCommand({
      actor,
      organizationSlug,
      locationSlug,
      input: body,
      ipAddress: extractClientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
    });
    return NextResponse.json(result, {
      status: result.deduplicated ? 200 : 201,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
