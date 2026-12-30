"use client";

import {
  Activity,
  ArrowLeftRight,
  Building2,
  KeyRound,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Shield,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { LogoutButton } from "@/components/shell/logout-button";
import { Badge } from "@/components/ui/badge";
import { BrandMark } from "@/components/ui/brand-mark";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/cn";

type PlatformNavItem = {
  href: string;
  label: string;
  group: "plataforma" | "conta";
  icon: "salons" | "audit" | "contexts" | "account";
};

const iconMap = {
  salons: Building2,
  audit: Activity,
  contexts: ArrowLeftRight,
  account: KeyRound,
};

export function PlatformAdminShell({
  user,
  hasTenantContexts,
  children,
}: {
  user: { name: string; email: string };
  hasTenantContexts: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useLayoutEffect(() => {
    return () => {
      setMobileMenuOpen(false);
    };
  }, []);

  const navItems: PlatformNavItem[] = [
    {
      href: "/admin",
      label: "Salões cadastrados",
      group: "plataforma",
      icon: "salons",
    },
    {
      href: "/admin/auditoria",
      label: "Auditoria global",
      group: "plataforma",
      icon: "audit",
    },
    ...(hasTenantContexts
      ? [
          {
            href: "/app/contextos",
            label: "Meus contextos",
            group: "conta" as const,
            icon: "contexts" as const,
          },
        ]
      : []),
    {
      href: "/app/conta",
      label: "Minha conta e sessões",
      group: "conta",
      icon: "account",
    },
  ];

  const grouped = (["plataforma", "conta"] as const).map((group) => ({
    group,
    label: group === "plataforma" ? "Plataforma" : "Conta",
    items: navItems.filter((item) => item.group === group),
  }));

  function renderNav(compact: boolean, onNavigate?: () => void) {
    return (
      <nav aria-label="Navegação administrativa da plataforma" className="space-y-5">
        {grouped.map((section) => (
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
                  item.href === "/admin"
                    ? pathname === "/admin" ||
                      pathname.startsWith("/admin/saloes")
                    : pathname === item.href;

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
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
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
      <aside
        aria-label="Barra lateral da plataforma"
        className={cn(
          "hidden lg:flex shrink-0 flex-col border-r border-border bg-card transition-[width] duration-150",
          sidebarCollapsed ? "w-20" : "w-64",
        )}
      >
        <div className="flex h-16 items-center justify-between gap-2 border-b border-border px-4">
          <Link
            href="/admin"
            className="min-w-0 rounded-[10px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <BrandMark
              compact={sidebarCollapsed}
              subtitle={BRAND.platformTagline}
            />
          </Link>
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9 shrink-0"
            aria-label={
              sidebarCollapsed
                ? "Expandir barra lateral"
                : "Recolher barra lateral"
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
          {renderNav(sidebarCollapsed)}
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

      <Sheet
        open={mobileMenuOpen}
        onOpenChange={setMobileMenuOpen}
        side="left"
        title={BRAND.name}
        description={BRAND.platformAdminTitle}
      >
        <div className="flex h-full flex-col justify-between gap-6">
          <div className="space-y-6">
            <div className="rounded-[10px] border border-border bg-muted/70 p-3 space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">
                Escopo ativo
              </p>
              <p className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                <Shield className="h-4 w-4 text-primary" aria-hidden="true" />
                {BRAND.platformAdminTitle}
              </p>
              <Badge variant="default">Superadmin global</Badge>
            </div>

            {renderNav(false, () => setMobileMenuOpen(false))}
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

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur-xs">
          <div className="flex min-h-16 items-center justify-between gap-2 px-3 py-2 sm:px-6">
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <Button
                variant="outline"
                size="icon"
                className="lg:hidden shrink-0"
                aria-label="Abrir menu da plataforma"
                onClick={() => setMobileMenuOpen(true)}
              >
                <Menu className="h-5 w-5" aria-hidden="true" />
              </Button>

              <div className="flex min-h-11 max-w-[14rem] sm:max-w-md items-center gap-2.5 rounded-[10px] border border-primary/25 bg-muted/70 px-3 py-1.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
                  <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <span className="min-w-0 leading-tight">
                  <span className="block truncate text-xs font-semibold text-foreground">
                    {BRAND.platformAdminTitle}
                  </span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {BRAND.name} · Escopo global SaaS
                  </span>
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Badge variant="default" className="hidden md:inline-flex">
                Superadmin
              </Badge>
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
          <div className="mx-auto w-full max-w-5xl space-y-6">{children}</div>
        </main>
      </div>
    </div>
  );
}
