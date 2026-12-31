"use client";

import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronDown, X } from "lucide-react";
import { useState } from "react";
import { normalizeSearchText } from "@/lib/br-format";
import { cn } from "@/lib/cn";

export type SearchableComboboxOption = {
  value: string;
  label: string;
  detail?: string;
  searchText?: string;
};

export function matchesComboboxOption(option: SearchableComboboxOption, query: string): boolean {
  const normalized = normalizeSearchText([option.label, option.searchText ?? ""].join(" "));
  return normalizeSearchText(query).split(" ").every(part => normalized.includes(part));
}

/** Seleção de uma opção real, jamais de texto livre. Usa ARIA/teclado da Base UI. */
export function SearchableCombobox({
  id,
  options,
  value,
  onValueChange,
  placeholder = "Digite para buscar...",
  emptyMessage = "Nenhum resultado encontrado.",
  disabled = false,
  required = false,
}: {
  id: string;
  options: readonly SearchableComboboxOption[];
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  emptyMessage?: string;
  disabled?: boolean;
  required?: boolean;
}) {
  const selected = options.find(option => option.value === value) ?? null;
  const [query, setQuery] = useState<string | null>(null);
  return (
    <Combobox.Root<SearchableComboboxOption>
      items={options}
      value={selected}
      inputValue={query ?? selected?.label ?? ""}
      itemToStringLabel={option => option.label}
      itemToStringValue={option => option.value}
      isItemEqualToValue={(a,b) => a.value === b.value}
      filter={matchesComboboxOption}
      autoHighlight
      disabled={disabled}
      onInputValueChange={(text, details) => {
        if (details.reason === "input-change") {
          setQuery(text);
          // Digitar outro termo invalida a seleção anterior imediatamente;
          // nunca é possível enviar o ID antigo com um rótulo diferente.
          if (selected && text !== selected.label) onValueChange("");
        } else if (details.reason === "input-clear") {
          setQuery(null);
          if (selected) onValueChange("");
        }
      }}
      onValueChange={(option) => {
        setQuery(null);
        onValueChange(option?.value ?? "");
      }}
      onOpenChange={(open) => {
        if (!open) setQuery(null);
      }}
    >
      <Combobox.InputGroup
        className={cn(
          "flex min-h-11 w-full items-center rounded-[10px] border border-input bg-card focus-within:ring-2 focus-within:ring-ring focus-within:border-primary",
          disabled && "opacity-60 cursor-not-allowed",
        )}
      >
        <Combobox.Input id={id} aria-required={required || undefined}
          placeholder={placeholder} autoComplete="off"
          onFocus={event => { if (selected) event.currentTarget.select(); }}
          className="min-w-0 flex-1 w-full bg-transparent px-3.5 py-2 text-base md:text-sm text-foreground placeholder:text-muted-foreground/80 outline-none disabled:cursor-not-allowed"
        />
        <Combobox.Clear aria-label="Limpar seleção" className="flex min-h-10 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <X className="h-4 w-4" aria-hidden="true" />
        </Combobox.Clear>
        <Combobox.Trigger type="button" aria-label="Mostrar opções" className="flex min-h-10 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed">
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </Combobox.Trigger>
      </Combobox.InputGroup>
      <Combobox.Portal>
        <Combobox.Positioner align="start" sideOffset={4} className="z-[70] w-[var(--anchor-width)] max-w-[var(--available-width)]">
          <Combobox.Popup className="overflow-hidden rounded-[10px] border border-border bg-card text-foreground shadow-lg outline-none">
            <Combobox.Empty className="px-3 py-4 text-sm text-muted-foreground">{emptyMessage}</Combobox.Empty>
            <Combobox.List className="max-h-[min(16rem,var(--available-height))] overflow-y-auto overscroll-contain p-1">
              {(option: SearchableComboboxOption) => (
                <Combobox.Item key={option.value} value={option}
                  className="flex min-h-10 cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-sm data-[highlighted]:bg-muted data-[selected]:font-semibold outline-none"
                >
                  <span className="min-w-0">
                    <span className="block break-words">{option.label}</span>
                    {option.detail ? <span className="block text-xs text-muted-foreground">{option.detail}</span> : null}
                  </span>
                  <Combobox.ItemIndicator className="shrink-0 text-primary"><Check className="h-4 w-4" aria-hidden="true" /></Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
