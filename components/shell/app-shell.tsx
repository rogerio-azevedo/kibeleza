"use client";

import {
  ArrowLeftRight,
  Building2,
  CalendarDays,
  ChevronDown,
  ContactRound,
  CreditCard,
  FileCheck2,
  Home,
  KeyRound,
  Landmark,
  MapPin,
  Menu,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Percent,
  ReceiptText,
  Scissors,
  Shield,
  ShieldCheck,
  UserCog,
  Users,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Badge } from "@/components/ui/badge";
import { BrandMark } from "@/components/ui/brand-mark";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/cn";
import {
  ROLE_LABELS,
  type RoleCode,
} from "@/modules/authorization/permissions";
import type {
  AuthorizedLocationContext,
  AuthorizedOrganizationContext,
} from "@/modules/contexts/service";
import { LogoutButton } from "./logout-button";

export type ShellNavItem = {
  href: string;
  label: string;
  group: "operacao" | "organizacao" | "conta";
  icon:
    | "home"
    | "schedule"
    | "commands"
    | "payments"
    | "cash"
    | "commissions"
    | "customers"
    | "team"
    | "services"
    | "products"
    | "fiscal"
    | "users"
    | "profiles"
    | "building"
    | "shield"
    | "contexts";
  matchPrefix?: boolean;
};

export type AppShellActiveContext = {
  kind: "location" | "organization";
  organizationName: string;
  organizationSlug: string;
  locationName?: string;
  locationSlug?: string;
  roles: RoleCode[];
};

const iconMap = {
  home: Home,
  schedule: CalendarDays,
  commands: ReceiptText,
  payments: CreditCard,
  cash: Landmark,
  commissions: Percent,
  customers: ContactRound,
  team: UserCog,
  services: Scissors,
  products: Package,
  fiscal: FileCheck2,
  users: Users,
  profiles: ShieldCheck,
  building: Building2,
  shield: Shield,
  contexts: ArrowLeftRight,
};

const groupLabels: Record<ShellNavItem["group"], string> = {
  operacao: "Unidade",
  organizacao: "Organização",
  conta: "Conta",
};

export function AppShell({
  user,
  activeContext,
  navItems,
  availableLocations,
  availableOrganizations,
  children,
}: {
  user: { name: string; email: string };
  activeContext: AppShellActiveContext;
  navItems: ShellNavItem[];
  availableLocations: AuthorizedLocationContext[];
  availableOrganizations: AuthorizedOrganizationContext[];
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const switcherRef = useRef<HTMLDivElement>(null);

  const totalSwitchableContexts =
    availableLocations.length + availableOrganizations.length;

  useLayoutEffect(() => {
    return () => {
      setSwitcherOpen(false);
      setMobileMenuOpen(false);
    };
  }, []);

  useEffect(() => {
    if (!switcherOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setSwitcherOpen(false);
    }
    function onClickOutside(e: MouseEvent) {
      if (
        switcherRef.current &&
        !switcherRef.current.contains(e.target as Node)
      ) {
        setSwitcherOpen(false);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onClickOutside);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onClickOutside);
    };
  }, [switcherOpen]);

  const groupedNav = (["operacao", "organizacao", "conta"] as const)
    .map((group) => ({
      group,
      label: groupLabels[group],
      items: navItems.filter((item) => item.group === group),
    }))
    .filter((section) => section.items.length > 0);

  function renderNavList(compact: boolean, onNavigate?: () => void) {
    return (
      <nav aria-label="Navegação principal" className="space-y-5">
        {groupedNav.map((section) => (
          <div key={section.group} className="space-y-1.5">
            {!compact ? (
              <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {section.label}
              </p>
            ) : null}
            <ul className="space-y-1">
              {section.items.map((item) => {
                const Icon = iconMap[item.icon];
                const isActive =
                  pathname === item.href ||
                  (item.matchPrefix === true &&
                    pathname.startsWith(`${item.href}/`));
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onNavigate={onNavigate}
                      title={compact ? item.label : undefined}
                      aria-current={isActive ? "page" : undefined}
                      className={cn(
                        "flex min-h-11 items-center gap-3 rounded-[10px] px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isActive
                          ? "bg-accent text-accent-foreground"
                          : "text-foreground hover:bg-muted",
                        compact && "justify-center px-2",
                      )}
                    >
                      <Icon
                        className="h-4 w-4 shrink-0"
                        aria-hidden="true"
                      />
                      {!compact ? (
                        <span className="truncate">{item.label}</span>
                      ) : (
                        <span className="sr-only">{item.label}</span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    );
  }

  return (
    <div className="min-h-screen bg-background flex">
      {/* Sidebar recolhível desktop */}
      <aside
        aria-label="Barra lateral"
        className={cn(
          "hidden lg:flex shrink-0 flex-col border-r border-border bg-card transition-[width] duration-150",
          sidebarCollapsed ? "w-20" : "w-64",
        )}
      >
        <div className="flex h-16 items-center justify-between gap-2 border-b border-border px-4">
          <Link
            href="/app"
            className="min-w-0 rounded-[10px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <BrandMark compact={sidebarCollapsed} />
          </Link>
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9 shrink-0"
            aria-label={
              sidebarCollapsed ? "Expandir barra lateral" : "Recolher barra lateral"
            }
            aria-expanded={!sidebarCollapsed}
            onClick={() => setSidebarCollapsed((c) => !c)}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
            ) : (
              <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
            )}
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-4">
          {renderNavList(sidebarCollapsed)}
        </div>

        <div className="border-t border-border p-3 space-y-2">
          {!sidebarCollapsed ? (
            <div className="rounded-[10px] bg-muted/70 px-3 py-2.5">
              <p className="text-xs font-semibold text-foreground truncate">
                {user.name}
              </p>
              <p className="text-xs text-muted-foreground truncate">
                {user.email}
              </p>
            </div>
          ) : null}
          <LogoutButton
            variant="outline"
            size="sm"
            label={sidebarCollapsed ? "" : "Sair da conta"}
            className="w-full"
          />
        </div>
      </aside>

      {/* Sheet de navegação móvel */}
      <Sheet
        open={mobileMenuOpen}
        onOpenChange={setMobileMenuOpen}
        side="left"
        title={BRAND.name}
        description={`${activeContext.organizationName}${
          activeContext.locationName ? ` · ${activeContext.locationName}` : " · Visão da organização"
        }`}
      >
        <div className="flex h-full flex-col justify-between gap-6">
          <div className="space-y-6">
            <div className="rounded-[10px] border border-border bg-muted/70 p-3 space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">
                Contexto ativo
              </p>
              <p className="text-sm font-semibold text-foreground">
                {activeContext.organizationName}
              </p>
              {activeContext.locationName ? (
                <p className="text-xs text-foreground/85 flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  {activeContext.locationName}
                </p>
              ) : (
                <p className="text-xs text-foreground/85">Visão organizacional</p>
              )}
              <div className="flex flex-wrap gap-1 pt-1">
                {activeContext.roles.map((role) => (
                  <Badge key={role} variant="accent">
                    {ROLE_LABELS[role]}
                  </Badge>
                ))}
              </div>
            </div>

            {renderNavList(false, () => setMobileMenuOpen(false))}
          </div>

          <div className="space-y-3 border-t border-border pt-4">
            <div>
              <p className="text-xs font-semibold text-foreground truncate">
                {user.name}
              </p>
              <p className="text-xs text-muted-foreground truncate">
                {user.email}
              </p>
            </div>
            <LogoutButton
              variant="outline"
              size="md"
              label="Sair da conta"
              className="w-full"
            />
          </div>
        </div>
      </Sheet>

      {/* Coluna principal */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur-xs">
          <div className="flex min-h-16 items-center justify-between gap-2 px-3 py-2 sm:px-6">
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <Button
                variant="outline"
                size="icon"
                className="lg:hidden shrink-0"
                aria-label="Abrir menu de navegação"
                onClick={() => setMobileMenuOpen(true)}
              >
                <Menu className="h-5 w-5" aria-hidden="true" />
              </Button>

              {/* Contexto sempre visível (desktop e mobile) */}
              <div className="relative min-w-0" ref={switcherRef}>
                {totalSwitchableContexts > 1 ? (
                  <button
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={switcherOpen}
                    onClick={() => setSwitcherOpen((open) => !open)}
                    className="flex min-h-11 max-w-[13.5rem] sm:max-w-xs md:max-w-md items-center gap-2 rounded-[10px] border border-border bg-background px-2.5 py-1.5 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
                      {activeContext.kind === "location" ? (
                        <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1 leading-tight">
                      <span className="block truncate text-xs font-semibold text-foreground">
                        {activeContext.organizationName}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {activeContext.locationName ?? "Visão da organização"}
                      </span>
                    </span>
                    <ChevronDown
                      className={cn(
                        "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
                        switcherOpen && "rotate-180",
                      )}
                      aria-hidden="true"
                    />
                  </button>
                ) : (
                  <div className="flex min-h-11 max-w-[13.5rem] sm:max-w-xs md:max-w-md items-center gap-2 rounded-[10px] border border-border bg-muted/60 px-2.5 py-1.5">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
                      {activeContext.kind === "location" ? (
                        <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1 leading-tight">
                      <span className="block truncate text-xs font-semibold text-foreground">
                        {activeContext.organizationName}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {activeContext.locationName ?? "Visão da organização"}
                      </span>
                    </span>
                  </div>
                )}

                {switcherOpen ? (
                  <div
                    role="menu"
                    aria-label="Alternar contexto autorizado"
                    className="absolute left-0 top-full z-40 mt-2 w-[min(90vw,20rem)] rounded-[10px] border border-border bg-popover p-2 shadow-lg"
                  >
                    {availableLocations.length > 0 ? (
                      <div className="space-y-1">
                        <p className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                          Unidades autorizadas
                        </p>
                        {availableLocations.map((ctx) => {
                          const isCurrent =
                            activeContext.kind === "location" &&
                            activeContext.organizationSlug ===
                              ctx.organizationSlug &&
                            activeContext.locationSlug === ctx.locationSlug;

                          return (
                            <Link
                              key={ctx.membershipId}
                              href={ctx.href}
                              role="menuitem"
                              onNavigate={() => setSwitcherOpen(false)}
                              className={cn(
                                "flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                isCurrent
                                  ? "bg-accent text-accent-foreground font-medium"
                                  : "text-foreground hover:bg-muted",
                              )}
                            >
                              <span className="min-w-0">
                                <span className="block truncate text-xs font-semibold">
                                  {ctx.locationName}
                                </span>
                                <span className="block truncate text-[11px] text-muted-foreground">
                                  {ctx.organizationName}
                                </span>
                              </span>
                              <Badge variant="outline">
                                {ctx.roles
                                  .map((r) => ROLE_LABELS[r])
                                  .join(", ")}
                              </Badge>
                            </Link>
                          );
                        })}
                      </div>
                    ) : null}

                    {availableOrganizations.length > 0 ? (
                      <div className="mt-2 border-t border-border pt-2 space-y-1">
                        <p className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                          Visão organizacional
                        </p>
                        {availableOrganizations.map((org) => {
                          const isCurrent =
                            activeContext.kind === "organization" &&
                            activeContext.organizationSlug ===
                              org.organizationSlug;

                          return (
                            <Link
                              key={org.membershipId}
                              href={org.href}
                              role="menuitem"
                              onNavigate={() => setSwitcherOpen(false)}
                              className={cn(
                                "flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                isCurrent
                                  ? "bg-accent text-accent-foreground font-medium"
                                  : "text-foreground hover:bg-muted",
                              )}
                            >
                              <span className="truncate text-xs font-semibold">
                                {org.organizationName}
                              </span>
                              <Badge variant="secondary">Organização</Badge>
                            </Link>
                          );
                        })}
                      </div>
                    ) : null}

                    <div className="mt-2 border-t border-border pt-2">
                      <Link
                        href="/app/contextos"
                        role="menuitem"
                        onNavigate={() => setSwitcherOpen(false)}
                        className="flex items-center gap-2 rounded-[8px] px-2.5 py-2 text-xs font-medium text-primary hover:bg-muted"
                      >
                        <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                        Ver todos os meus contextos
                      </Link>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div className="hidden md:flex items-center gap-1.5">
                {activeContext.roles.map((role) => (
                  <Badge key={role} variant="accent">
                    {ROLE_LABELS[role]}
                  </Badge>
                ))}
              </div>
              <Link
                href="/app/conta"
                aria-label="Minha conta e sessões"
                className="inline-flex min-h-11 items-center gap-2 rounded-[10px] border border-border bg-background px-2.5 sm:px-3 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <KeyRound className="h-4 w-4 text-primary" aria-hidden="true" />
                <span className="hidden sm:inline max-w-[9rem] truncate">
                  {user.name}
                </span>
              </Link>
              <div className="hidden sm:block">
                <LogoutButton variant="outline" size="sm" label="Sair" />
              </div>
            </div>
          </div>
        </header>

        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto w-full max-w-7xl space-y-6">{children}</div>
        </main>
      </div>
    </div>
  );
}
