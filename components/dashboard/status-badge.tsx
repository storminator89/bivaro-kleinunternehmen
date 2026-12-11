import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { ChevronDown, XCircle } from "lucide-react";

export interface StatusBadgeProps {
  status: string;
  paymentReturnId?: number;
  paymentState?: 'OPEN' | 'PARTIAL' | 'PAID';
  onStatusChange?: (newStatus: string) => void;
  availableStatuses?: string[];
}

const statusConfig: {
  [key: string]: { label: string; surface: string };
} = {
  DRAFT: { label: "Entwurf", surface: "bg-secondary text-foreground" },
  SENT: { label: "Gesendet", surface: "bg-caution-surface text-caution-foreground" },
  OPEN: { label: "Offen", surface: "bg-caution-surface text-caution-foreground" },
  PARTIAL: { label: "Teilbezahlt", surface: "bg-notice-surface text-notice-foreground" },
  PAID: { label: "Bezahlt", surface: "bg-positive-surface text-positive-foreground" },
  CANCELLED: { label: "Storniert", surface: "bg-critical-surface text-critical-foreground" },
};

// Statuses that can be changed via dropdown
const changeableStatuses = ["DRAFT", "SENT", "PAID"];

export function StatusBadge({ status, paymentReturnId, paymentState, onStatusChange, availableStatuses }: StatusBadgeProps) {
  const { label, surface } = statusConfig[status !== "CANCELLED" && paymentState ? paymentState : status] || { label: "Unbekannt", surface: "bg-secondary text-foreground" };
  const options = availableStatuses === undefined
    ? changeableStatuses
    : changeableStatuses.filter((value) => availableStatuses.includes(value));
  const isChangeable = changeableStatuses.includes(status) && options.length > 0;

  // CANCELLED status gets special styling with strikethrough icon
  if (status === "CANCELLED") {
    return (
      <Badge variant="outline" className="border-transparent bg-critical-surface text-critical-foreground">
        <XCircle className="w-3 h-3 mr-1.5 text-critical" />
        <span className="text-critical-foreground">{label}</span>
      </Badge>
    );
  }

  // If no onStatusChange provided or status is not changeable, render a non-interactive badge
  if (!onStatusChange || !isChangeable) {
    return (
      <Badge variant="outline" className={`border-transparent px-2.5 py-1 ${surface}`}>
        {label}
      </Badge>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" data-invoice-payment-return={paymentReturnId} aria-label={`Zahlungsstatus: ${label}`} className={`inline-flex min-h-11 items-center rounded-full px-3 text-sm font-medium transition-colors hover:brightness-95 ${surface}`}>
          {label}
          <ChevronDown aria-hidden="true" className="ml-1 size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {options.map((key) => (
          <DropdownMenuItem key={key} onSelect={() => onStatusChange(key)}>
            {key === "PAID" && paymentState === "PARTIAL" ? "Weitere Zahlung erfassen" : statusConfig[key].label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
