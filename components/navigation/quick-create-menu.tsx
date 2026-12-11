"use client";

import { FilePlus2, FileText, Plus, Receipt } from "lucide-react";
import { ReviewLink } from "@/components/purchases/review-link";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CREATE_LINKS } from "@/lib/navigation";

const actions = [
  { href: CREATE_LINKS.invoice, label: "Rechnung erstellen", icon: FilePlus2 },
  { href: CREATE_LINKS.quote, label: "Angebot erstellen", icon: FileText },
  { href: CREATE_LINKS.receipt, label: "Beleg hinzufügen", icon: Receipt },
];

export function QuickCreateMenu() {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" aria-label="Neu" className="min-w-11 gap-1.5 hover:translate-y-0 active:translate-y-0">
          <Plus aria-hidden="true" className="size-5" />
          <span className="hidden lg:inline">Neu</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} className="w-52 data-[state=open]:animate-none data-[state=closed]:animate-none">
        {actions.map(({ href, label, icon: Icon }) => (
          <DropdownMenuItem key={href} asChild className="min-h-11 cursor-pointer gap-3 px-3">
            <ReviewLink href={href} prefetch={false}>
              <Icon aria-hidden="true" />
              {label}
            </ReviewLink>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
