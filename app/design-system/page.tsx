import { CheckCircle2, Sparkles } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { BrandMark } from "@/components/ui/brand-mark";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = {
  title: "Referência de Design System",
};

const tokens = [
  { name: "background", hex: "#F9F6F2", usage: "Área de trabalho", className: "bg-background text-foreground" },
  { name: "foreground", hex: "#2A211D", usage: "Texto principal", className: "bg-foreground text-card" },
  { name: "card", hex: "#FFFFFF", usage: "Superfícies", className: "bg-card text-foreground" },
  { name: "primary", hex: "#594136", usage: "Ação principal e marca", className: "bg-primary text-primary-foreground" },
  { name: "secondary", hex: "#EDE5DD", usage: "Ação secundária", className: "bg-secondary text-secondary-foreground" },
  { name: "muted", hex: "#F4EEE8", usage: "Fundo sutil", className: "bg-muted text-muted-foreground" },
  { name: "accent", hex: "#D9B69A", usage: "Destaque com texto escuro", className: "bg-accent text-accent-foreground" },
  { name: "destructive", hex: "#A62D32", usage: "Erro / ação destrutiva", className: "bg-destructive text-destructive-foreground" },
  { name: "success", hex: "#23634A", usage: "Confirmação", className: "bg-success text-primary-foreground" },
  { name: "warning", hex: "#89570B", usage: "Aviso", className: "bg-warning text-primary-foreground" },
  { name: "info", hex: "#255D82", usage: "Informativo", className: "bg-info text-primary-foreground" },
];

export default function DesignSystemReferencePage() {
  if (process.env.NODE_ENV === "production") {
    notFound();
  }

  return (
    <div className="min-h-screen bg-background px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-7xl space-y-8">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
          <BrandMark />
          <Badge variant="info">Referência local · dados sintéticos</Badge>
        </header>

        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            {BRAND.name} — Design System v0
          </h1>
          <p className="text-sm text-muted-foreground">
            Catálogo interno de tokens semânticos, estados e componentes base
            para revisão visual (nunca exposto em produção).
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Paleta e tokens semânticos</CardTitle>
            <CardDescription>
              Contraste validado para tema claro operacional, sem texto claro em
              superfícies claras.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {tokens.map((token) => (
              <div
                key={token.name}
                className="overflow-hidden rounded-[10px] border border-border"
              >
                <div className={`px-3.5 py-4 text-sm font-medium ${token.className}`}>
                  {token.name} · {token.hex}
                </div>
                <div className="bg-card px-3.5 py-2 text-xs text-muted-foreground">
                  {token.usage}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Botões, emblemas e campos</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="flex flex-wrap gap-2.5">
              <Button variant="primary">Ação principal</Button>
              <Button variant="secondary">Secundária</Button>
              <Button variant="outline">Contorno</Button>
              <Button variant="ghost">Sutil</Button>
              <Button variant="destructive">Revogar acesso</Button>
            </div>

            <div className="flex flex-wrap gap-2">
              <Badge variant="default">Marca</Badge>
              <Badge variant="accent">Proprietário</Badge>
              <Badge variant="secondary">Unidade Centro</Badge>
              <Badge variant="success">
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                Ativo
              </Badge>
              <Badge variant="warning">Expirado</Badge>
              <Badge variant="info">Pendente</Badge>
              <Badge variant="destructive">Revogado</Badge>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Campo padrão (16px no mobile)"
                htmlFor="ds-input-1"
                hint="Texto de apoio claro e persistente."
                required
              >
                <Input id="ds-input-1" placeholder="exemplo@salao.com.br" />
              </Field>
              <Field
                label="Campo com erro"
                htmlFor="ds-input-2"
                error="Informe um e-mail válido."
                required
              >
                <Input
                  id="ds-input-2"
                  defaultValue="valor-invalido"
                  aria-invalid="true"
                />
              </Field>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Estados de retorno, carregamento e vazio</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <Alert variant="info" title="Informativo">
              Sinalização semântica combinando ícone, borda e texto explícito.
            </Alert>
            <Alert variant="success" title="Operação confirmada">
              Vínculo ativado com efeito imediato no servidor.
            </Alert>
            <Alert variant="warning" title="Atenção operacional">
              A entrega real de e-mail depende de provedor configurado.
            </Alert>
            <Alert variant="destructive" title="Ação bloqueada">
              Você não possui permissão para alterar dados de outra unidade.
            </Alert>
            <div className="grid gap-4 sm:grid-cols-2 pt-2">
              <div className="space-y-2 rounded-[10px] border border-border p-4">
                <p className="text-xs font-medium text-muted-foreground">
                  Estado de carregamento
                </p>
                <Skeleton className="h-6 w-40" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-2/3" />
              </div>
              <EmptyState
                icon={<Sparkles className="h-5 w-5" aria-hidden="true" />}
                title="Lista sem registros"
                description="Exemplo de estado vazio claro e acolhedor, sem ações falsas."
              />
            </div>
          </CardContent>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle>Tabela operacional</CardTitle>
            <CardDescription>
              Componente base de tabela densa para listagens desktop (dados
              fictícios).
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0 sm:p-0 border-t border-border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>Cliente</TableHead>
                  <TableHead>Celular</TableHead>
                  <TableHead>E-mail</TableHead>
                  <TableHead>Cadastro</TableHead>
                  <TableHead>Situação</TableHead>
                  <TableHead className="text-right">Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell className="font-medium whitespace-nowrap">
                    Camila Ferreira (exemplo)
                  </TableCell>
                  <TableCell className="tabular-nums whitespace-nowrap">
                    (65) 99911-0001
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    camila@exemplo.com.br
                  </TableCell>
                  <TableCell className="text-muted-foreground tabular-nums whitespace-nowrap">
                    Matriz · 31/12/2026
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Badge variant="success">
                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                      Ativo
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    <Button variant="outline" size="sm" className="min-h-8 h-8">
                      Abrir ficha
                    </Button>
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableCell className="font-medium whitespace-nowrap">
                    Mariana Costa (exemplo)
                  </TableCell>
                  <TableCell className="tabular-nums whitespace-nowrap">
                    (65) 99922-0002
                  </TableCell>
                  <TableCell className="text-muted-foreground/60">—</TableCell>
                  <TableCell className="text-muted-foreground tabular-nums whitespace-nowrap">
                    Matriz · 31/12/2026
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Badge variant="outline">Inativo</Badge>
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    <Button variant="outline" size="sm" className="min-h-8 h-8">
                      Abrir ficha
                    </Button>
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
