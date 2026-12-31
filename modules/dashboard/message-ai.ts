import "server-only";
import { and, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import {
  appointments,
  commandItems,
  commands,
  customerProfiles,
  persons,
} from "@/db/schema";
import { DomainError } from "@/lib/errors";
import { getTodayIsoInTimeZone } from "@/lib/time-slots";
import type { AuthenticatedActor } from "@/modules/auth/session";
import { requireLocationAccess } from "@/modules/authorization/service";
import type {
  GeneratedCustomerMessageDTO,
  MessageOccasion,
  MessageTone,
} from "./schemas";

export const generateCustomerMessageInputSchema = z.object({
  customerProfileId: z.string().uuid("Cliente inválido."),
  occasion: z.enum(["birthday", "overdue_return", "reactivation", "welcome"]),
  tone: z.enum(["warm", "miss_you", "special_invite", "direct"]).default("warm"),
  serviceName: z.string().trim().max(80).nullable().optional(),
  daysSinceLastVisit: z.number().int().min(0).max(3650).nullable().optional(),
  daysOverdue: z.number().int().min(-30).max(365).nullable().optional(),
  suggestedReturnDays: z.number().int().min(1).max(365).nullable().optional(),
  variation: z.number().int().min(0).max(100).optional().default(0),
});

export function buildWhatsAppLink(phoneE164: string, message: string): string {
  const digits = phoneE164.replace(/\D/g, "");
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? fullName;
}

function isoDateDiffDays(laterIso: string, earlierIso: string): number {
  const [y1, m1, d1] = laterIso.split("-").map(Number);
  const [y2, m2, d2] = earlierIso.split("-").map(Number);
  return Math.floor(
    (Date.UTC(y1!, m1! - 1, d1!) - Date.UTC(y2!, m2! - 1, d2!)) / 86_400_000,
  );
}

/**
 * Monta o prompt 100% livre de PII (LGPD):
 * - NUNCA envia nome da cliente, telefone, CPF, e-mail ou nome real do salão ao provedor de IA.
 * - Usa exclusivamente marcadores `{{CLIENTE}}` e `{{SALAO}}`, substituídos no servidor após a resposta.
 */
export function buildZeroPiiGeminiPrompt(params: {
  occasion: MessageOccasion;
  tone: MessageTone;
  serviceName: string | null;
  daysSinceLastVisit: number | null;
  daysOverdue: number | null;
  suggestedReturnDays: number | null;
  totalVisits: number;
  variation: number;
}): string {
  const occasionDesc: Record<MessageOccasion, string> = {
    birthday: "Aniversário da cliente (gancho de carinho e convite para se cuidar)",
    overdue_return:
      "Lembrete de manutenção/retorno do serviço realizado anteriormente",
    reactivation:
      "Reativação de cliente que está há bastante tempo sem aparecer no salão",
    welcome:
      "Boas-vindas e pós-atendimento para cliente nova cadastrada recentemente",
  };

  const toneDesc: Record<MessageTone, string> = {
    warm: "Carinhosa, próxima e acolhedora (sem exagero)",
    miss_you:
      "Emocional de saudade e resgate (ex.: 'sentimos a sua falta, faz tempo que não te vemos')",
    special_invite:
      "Convite especial e elegante incentivando reservar um momento só para ela",
    direct: "Curta, educada, prática e direta para facilitar a resposta rápida",
  };

  const contextLines = [
    `Ocasião: ${occasionDesc[params.occasion]}`,
    `Tom desejado: ${toneDesc[params.tone]}`,
    params.serviceName
      ? `Serviço relacionado: ${params.serviceName}`
      : "Serviço relacionado: atendimento geral de beleza",
    params.daysSinceLastVisit !== null
      ? `Dias desde a última visita: ${params.daysSinceLastVisit} dias`
      : "Dias desde a última visita: primeira experiência ou histórico ainda sem visita registrada",
    params.totalVisits > 0
      ? `Histórico de visitas: ${params.totalVisits} visita(s) registrada(s)`
      : "Histórico de visitas: cliente nova",
  ];

  if (params.occasion === "overdue_return" && params.suggestedReturnDays) {
    contextLines.push(
      `Prazo sugerido de manutenção deste serviço: ${params.suggestedReturnDays} dias`,
    );
    if (params.daysOverdue !== null && params.daysOverdue > 0) {
      contextLines.push(
        `Situação: passou ${params.daysOverdue} dia(s) do prazo ideal`,
      );
    }
  }

  return [
    "Você é a recepcionista atenciosa de um salão de beleza brasileiro.",
    "Escreva UMA única mensagem curta de WhatsApp em português do Brasil (2 a 3 frases, máximo 290 caracteres).",
    "Regras obrigatórias:",
    "- Use exatamente o marcador {{CLIENTE}} no lugar do primeiro nome da cliente.",
    "- Use exatamente o marcador {{SALAO}} no lugar do nome do salão.",
    "- NÃO invente descontos em reais/percentuais nem promoções falsas.",
    "- NÃO use aspas ao redor da resposta, nem explicações extras — devolva APENAS o texto pronto para enviar.",
    "- Use no máximo 1 emoji sutil ou nenhum.",
    params.variation > 0
      ? `- Crie uma variação diferente e original (variação #${params.variation + 1}).`
      : "",
    "",
    "Contexto anônimo do atendimento:",
    ...contextLines,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Fallback contextual inteligente em pt-BR (quando GEMINI_API_KEY não está configurada
 * ou se a API externa estiver temporariamente indisponível).
 */
export function buildContextualFallbackTemplate(params: {
  occasion: MessageOccasion;
  tone: MessageTone;
  serviceName: string | null;
  daysSinceLastVisit: number | null;
  daysOverdue: number | null;
  totalVisits: number;
  variation: number;
}): string {
  const svc = params.serviceName ?? "seus cuidados";
  const absentLong =
    params.daysSinceLastVisit !== null && params.daysSinceLastVisit >= 45;

  let pool: string[] = [];

  if (params.occasion === "birthday") {
    if (params.tone === "miss_you" || (absentLong && params.tone !== "direct")) {
      pool = [
        "Oi, {{CLIENTE}}! Parabéns pelo seu dia! Sentimos muito a sua falta aqui no {{SALAO}} — faz tempo que não te vemos por aqui. Que tal comemorar seu aniversário cuidando de você com a gente?",
        "Feliz aniversário, {{CLIENTE}}! Lembramos de você com muito carinho aqui no {{SALAO}} e estamos com saudade. Vamos aproveitar essa data especial para reservar um horário só seu?",
        "Oi, {{CLIENTE}}! Muitas felicidades no seu novo ciclo! Faz um tempinho desde a sua última visita no {{SALAO}} — adoraríamos celebrar esse momento recebendo você novamente.",
      ];
    } else if (params.tone === "special_invite") {
      pool = [
        "Feliz aniversário, {{CLIENTE}}! A equipe do {{SALAO}} deseja um ano incrível. Que tal se presentear com um horário de cuidado essa semana? Posso ver os melhores horários para você!",
        "Oi, {{CLIENTE}}! Parabéns pelo seu dia especial! Aqui no {{SALAO}} queremos celebrar com você — me conta qual dia fica bom para você vir renovar o visual.",
      ];
    } else if (params.tone === "direct") {
      pool = [
        "Oi, {{CLIENTE}}! Parabéns pelo seu aniversário! Desejamos tudo de melhor. Se quiser agendar um horário aqui no {{SALAO}} essa semana, é só responder por aqui.",
      ];
    } else {
      pool = [
        "Oi, {{CLIENTE}}! Parabéns pelo seu dia! A equipe do {{SALAO}} deseja um ciclo maravilhoso, cheio de saúde e leveza. Quando quiser passar para se cuidar com a gente, estamos te esperando!",
        "Feliz aniversário, {{CLIENTE}}! Adoramos cuidar de você aqui no {{SALAO}} e desejamos um dia lindo. Se quiser comemorar tirando um tempinho para você, é só chamar!",
      ];
    }
  } else if (params.occasion === "overdue_return") {
    const tempo =
      params.daysSinceLastVisit !== null
        ? `já faz ${params.daysSinceLastVisit} dias do seu último atendimento de ${svc}`
        : `já está na hora da manutenção de ${svc}`;

    if (params.tone === "miss_you") {
      pool = [
        `Oi, {{CLIENTE}}! Tudo bem? Sentimos sua falta aqui no {{SALAO}}! Passando para lembrar que ${tempo}. Quer que eu já separe um horário bem gostoso para você?`,
        `Oi, {{CLIENTE}}! Lembramos de você por aqui no {{SALAO}} — ${tempo}. Vamos agendar seu retorno para manter tudo impecável?`,
      ];
    } else if (params.tone === "special_invite") {
      pool = [
        `Oi, {{CLIENTE}}! Como você está? Aqui é do {{SALAO}}. Vi aqui que ${tempo} e temos horários ótimos essa semana. Qual período fica melhor para você?`,
      ];
    } else if (params.tone === "direct") {
      pool = [
        `Oi, {{CLIENTE}}! Aqui é do {{SALAO}}. Passando para avisar que ${tempo}. Quer que eu reserve um horário para você?`,
      ];
    } else {
      pool = [
        `Oi, {{CLIENTE}}! Tudo bem? Aqui é do {{SALAO}}. Passando com carinho para lembrar que ${tempo}. Quer que eu já veja um horário bom para você?`,
        `Oi, {{CLIENTE}}! Esperamos que sua semana esteja ótima! Vi que ${tempo} aqui no {{SALAO}}. Vamos deixar seu próximo horário reservado?`,
      ];
    }
  } else if (params.occasion === "reactivation") {
    const dias = params.daysSinceLastVisit ?? 30;
    const svcHint = params.serviceName ? ` (${params.serviceName})` : "";
    if (params.tone === "miss_you" || dias >= 60) {
      pool = [
        `Oi, {{CLIENTE}}! Tudo bem? Sentimos muito a sua falta aqui no {{SALAO}} — já faz ${dias} dias da sua última visita${svcHint}. Que tal tirarmos um tempinho para cuidar de você essa semana?`,
        `Oi, {{CLIENTE}}! Passando para dar um oi carinhoso aqui do {{SALAO}}. Faz um tempinho que não te vemos por aqui e estamos com saudade! Qual dia fica bom para você voltar?`,
        `Oi, {{CLIENTE}}! Como estão as coisas? Já faz ${dias} dias que não cuidamos de você aqui no {{SALAO}}${svcHint}. Vamos agendar um horário para você relaxar um pouco?`,
      ];
    } else if (params.tone === "direct") {
      pool = [
        `Oi, {{CLIENTE}}! Aqui é do {{SALAO}}. Faz ${dias} dias da sua última visita${svcHint}. Temos horários disponíveis essa semana — quer reservar o seu?`,
      ];
    } else {
      pool = [
        `Oi, {{CLIENTE}}! Tudo bem? Aqui é do {{SALAO}}. Faz ${dias} dias da sua última visita${svcHint} e lembramos de você! Vamos reservar um horário essa semana?`,
        `Oi, {{CLIENTE}}! Como você está? Aqui no {{SALAO}} estamos com agenda aberta essa semana para receber você novamente${svcHint}. Qual horário prefere?`,
      ];
    }
  } else {
    // welcome (novos clientes 10 dias)
    pool = [
      "Oi, {{CLIENTE}}! Que alegria ter você com a gente no {{SALAO}}! Como foi sua experiência por aqui? Quando quiser agendar o próximo atendimento, é só chamar.",
      "Oi, {{CLIENTE}}! Passando para agradecer pela confiança no {{SALAO}}. Adoramos receber você e estamos à disposição sempre que quiser marcar seu próximo horário!",
    ];
  }

  return pool[params.variation % pool.length]!;
}

function hydratePlaceholders(
  template: string,
  customerFirstName: string,
  salonName: string,
): string {
  return template
    .replace(/\{\{\s*CLIENTE\s*\}\}/gi, customerFirstName)
    .replace(/\{\{\s*SALAO\s*\}\}/gi, salonName)
    .replace(/^["“]|["”]$/g, "")
    .trim();
}

// Controle simples de rajada por usuário em memória para proteger a cota gratuita do Gemini
const rateWindowByUser = new Map<string, { count: number; resetAt: number }>();

function checkAiBurstQuota(userId: string): boolean {
  const now = Date.now();
  const entry = rateWindowByUser.get(userId);
  if (!entry || now > entry.resetAt) {
    rateWindowByUser.set(userId, { count: 1, resetAt: now + 10 * 60_000 });
    return true;
  }
  if (entry.count >= 35) return false;
  entry.count += 1;
  return true;
}

async function callGeminiZeroPii(prompt: string): Promise<{
  text: string;
  model: string;
} | null> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;

  const configuredModel = process.env.GEMINI_MODEL?.trim().replace(
    /^models\//,
    "",
  );
  const candidateModels = configuredModel
    ? [configuredModel]
    : ["gemini-3.5-flash-lite", "gemini-flash-lite-latest"];

  for (const model of candidateModels) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.85,
            maxOutputTokens: 260,
          },
        }),
        signal: AbortSignal.timeout(8000),
      });

      if (res.status === 404 && candidateModels.length > 1) {
        continue;
      }
      if (!res.ok) return null;

      const json = (await res.json()) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{ text?: string; thought?: boolean }>;
          };
        }>;
      };
      const rawText = json.candidates?.[0]?.content?.parts
        ?.filter((p) => !p.thought)
        .map((p) => p.text ?? "")
        .join("")
        .trim();

      if (!rawText || rawText.length < 15) return null;
      return { text: rawText.slice(0, 420), model };
    } catch {
      return null;
    }
  }

  return null;
}

export async function generatePersonalizedCustomerMessage(params: {
  actor: AuthenticatedActor;
  organizationSlug: string;
  locationSlug: string;
  input: unknown;
}): Promise<GeneratedCustomerMessageDTO> {
  const scope = await requireLocationAccess({
    userId: params.actor.userId,
    organizationSlug: params.organizationSlug,
    locationSlug: params.locationSlug,
    requiredPermission: "clients:view",
  });

  const parsed = generateCustomerMessageInputSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new DomainError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Parâmetros de mensagem inválidos.",
    );
  }

  const data = parsed.data;
  const db = getDb();

  // Carrega a cliente garantindo pertencimento estrito ao tenant
  const [customer] = await db
    .select({
      id: customerProfiles.id,
      fullName: persons.fullName,
      phoneE164: persons.phoneE164,
      contactStatus: persons.contactStatus,
    })
    .from(customerProfiles)
    .innerJoin(
      persons,
      and(
        eq(persons.organizationId, customerProfiles.organizationId),
        eq(persons.id, customerProfiles.personId),
      ),
    )
    .where(
      and(
        eq(customerProfiles.organizationId, scope.organizationId),
        eq(customerProfiles.id, data.customerProfileId),
      ),
    )
    .limit(1);

  if (!customer) {
    throw new DomainError("NOT_FOUND", "Cliente não encontrada neste salão.");
  }

  if (customer.contactStatus !== "valid" || !customer.phoneE164) {
    throw new DomainError(
      "CONFLICT",
      "Este cliente está com celular pendente de correção. Informe um celular válido no cadastro antes de gerar ou enviar mensagens.",
    );
  }

  // Enriquecimento real do histórico no servidor (sem confiar cegamente no client)
  const [recentAppts, recentCmdServices] = await Promise.all([
    db
      .select({
        startsAt: appointments.startsAt,
        serviceName: appointments.serviceNameSnapshot,
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.organizationId, scope.organizationId),
          eq(appointments.customerProfileId, customer.id),
          eq(appointments.status, "completed"),
        ),
      )
      .orderBy(desc(appointments.startsAt))
      .limit(20),
    db
      .select({
        closedAt: commands.closedAt,
        serviceName: commandItems.descriptionSnapshot,
      })
      .from(commandItems)
      .innerJoin(
        commands,
        and(
          eq(commands.organizationId, commandItems.organizationId),
          eq(commands.id, commandItems.commandId),
        ),
      )
      .where(
        and(
          eq(commandItems.organizationId, scope.organizationId),
          eq(commands.customerProfileId, customer.id),
          eq(commandItems.itemType, "service"),
          eq(commandItems.status, "active"),
          eq(commandItems.servicePerformed, true),
          eq(commands.status, "closed"),
          ne(commands.financialStatus, "refunded"),
        ),
      )
      .orderBy(desc(commands.closedAt))
      .limit(20),
  ]);

  const tz = scope.locationTimezone;
  const todayIso = getTodayIsoInTimeZone(tz);
  const visitDates = new Set<string>();
  let latestDateIso: string | null = null;
  let latestServiceName: string | null = null;

  for (const a of recentAppts) {
    const dIso = getTodayIsoInTimeZone(tz, a.startsAt);
    visitDates.add(dIso);
    if (!latestDateIso || dIso > latestDateIso) {
      latestDateIso = dIso;
      latestServiceName = a.serviceName;
    }
  }
  for (const c of recentCmdServices) {
    if (!c.closedAt) continue;
    const dIso = getTodayIsoInTimeZone(tz, c.closedAt);
    visitDates.add(dIso);
    if (!latestDateIso || dIso > latestDateIso) {
      latestDateIso = dIso;
      latestServiceName = c.serviceName;
    }
  }

  const resolvedDaysSince =
    data.daysSinceLastVisit ??
    (latestDateIso ? Math.max(0, isoDateDiffDays(todayIso, latestDateIso)) : null);
  const resolvedServiceName = data.serviceName ?? latestServiceName;
  const totalVisits = visitDates.size;

  const prompt = buildZeroPiiGeminiPrompt({
    occasion: data.occasion,
    tone: data.tone,
    serviceName: resolvedServiceName,
    daysSinceLastVisit: resolvedDaysSince,
    daysOverdue: data.daysOverdue ?? null,
    suggestedReturnDays: data.suggestedReturnDays ?? null,
    totalVisits,
    variation: data.variation,
  });

  let templateText: string | null = null;
  let source: "gemini" | "contextual_fallback" = "contextual_fallback";
  let model: string | null = null;

  if (process.env.GEMINI_API_KEY?.trim() && checkAiBurstQuota(params.actor.userId)) {
    const aiResp = await callGeminiZeroPii(prompt);
    if (aiResp) {
      templateText = aiResp.text;
      source = "gemini";
      model = aiResp.model;
    }
  }

  if (!templateText) {
    templateText = buildContextualFallbackTemplate({
      occasion: data.occasion,
      tone: data.tone,
      serviceName: resolvedServiceName,
      daysSinceLastVisit: resolvedDaysSince,
      daysOverdue: data.daysOverdue ?? null,
      totalVisits,
      variation: data.variation,
    });
  }

  const finalMessage = hydratePlaceholders(
    templateText,
    firstName(customer.fullName),
    scope.organizationName,
  );

  return {
    message: finalMessage,
    source,
    model,
    whatsappUrl: buildWhatsAppLink(customer.phoneE164, finalMessage),
  };
}
