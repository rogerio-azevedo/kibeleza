import { metric } from "@vercel/functions";
import { NextResponse } from "next/server";
import { processPendingFiscalJobsBatch } from "@/modules/fiscal/worker";

function isAuthorizedCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) {
    return process.env.NODE_ENV !== "production";
  }
  const auth = request.headers.get("authorization") ?? "";
  return auth === `Bearer ${secret}`;
}

async function handleCron(request: Request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json(
      { error: "Não autorizado para varredura fiscal agendada." },
      { status: 401 },
    );
  }
  const batch = await processPendingFiscalJobsBatch({
    workerId: `cron-fiscal-${Date.now()}`,
    maxJobs: 25,
  });
  metric("fiscal.cron_sweep", batch.processed);
  return NextResponse.json(batch, { status: 200 });
}

export async function GET(request: Request) {
  return handleCron(request);
}

export async function POST(request: Request) {
  return handleCron(request);
}
