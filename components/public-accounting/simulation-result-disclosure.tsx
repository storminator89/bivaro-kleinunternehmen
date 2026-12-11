import { simulationPeriodLabel, SIMULATION_MODEL_SCOPE, SIMULATION_EXCLUDED_CASES, type SimulationView } from '@/lib/simulation-disclosure';
import type { TaxSummary } from '@/lib/tax-summary';
import { simulationNumberError, type SimulationNumberField, type SimulationNumberValues } from '@/app/steuer-simulation/validation';

export type SimulationDisclosureAssumptions = SimulationNumberValues & {
  businessType: 'gewerblich' | 'freiberuflich';
  employmentType: 'self-employed' | 'side-business';
  autoCalcSocial: boolean;
  numberOfChildren: number;
  includeSolidarity: boolean;
  includeChurchTax: boolean;
};

type SimulationResultDisclosureProps = {
  view: SimulationView;
  /** Only the matched, confirmed server summary; unavailable/stale = null. */
  summary: TaxSummary | null;
  taxableIncome: number;
  calculationSupported: boolean;
  assumptions: SimulationDisclosureAssumptions;
};

const formatCurrency = (value: number) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(value);
const formatAssumption = (field: SimulationNumberField, value: number) =>
  simulationNumberError(field, value) ? 'ungültige Eingabe' : formatCurrency(value);

/** Presentation only. All accounting and tax arithmetic remains in its existing caller. */
export function SimulationResultDisclosure({ view, summary, taxableIncome, calculationSupported, assumptions }: SimulationResultDisclosureProps) {
  const taxYear = view.year;
  const periodLabel = simulationPeriodLabel(view);
  const sourceAvailable = summary !== null;
  const formatSimulationValue = (value: number) => calculationSupported ? formatCurrency(value) : 'nicht berechnet';
  const { healthInsurance, pensionInsurance, careInsurance, otherDeductions, businessType, employmentType,
    grossSalary, employeeExpenses, autoCalcSocial, numberOfChildren, tradeTaxHebesatz,
    includeSolidarity, includeChurchTax, churchTaxRate } = assumptions;
  return (
    <div aria-label="Einordnung des Simulationsergebnisses" className="space-y-3 text-sm leading-relaxed [overflow-wrap:anywhere]">
      <p><strong>Modelleingang nach Annahmen:</strong> {formatSimulationValue(taxableIncome)}</p>
      <p>Nur Bivaro-EÜR · Externe Einnahmen und Ausgaben fehlen.</p>
      <p>Modellschätzung · keine vollständige persönliche Steuerlast oder Steuerberatung.</p>
      {!sourceAvailable && <p role="status">Nicht bestätigt · keine Berechnung</p>}
      <a href="#parameters-heading" className="inline-flex min-h-11 items-center underline underline-offset-4">Annahmen bearbeiten</a>
      <details>
        <summary className="w-fit cursor-pointer py-3 font-medium">Details und Modellgrenzen</summary>
        <div className="space-y-3">
          <p><strong>Regeljahr {taxYear} · Zeitraum:</strong> {periodLabel}</p>
          {sourceAvailable && summary && <p><strong>Datenbasis:</strong> {summary.sourceCount} {summary.sourceCount === 1 ? 'Position' : 'Positionen'} · Serverstand {new Date(summary.dataAsOf).toLocaleString("de-DE")}</p>}
          <p>Jahreskontext wird nicht addiert. {SIMULATION_MODEL_SCOPE}</p>
          <ul className="grid gap-2 border-y py-4">
            <li>Krankenversicherung {formatAssumption("healthInsurance", healthInsurance)}</li>
            <li>Rentenversicherung {formatAssumption("pensionInsurance", pensionInsurance)}</li>
            <li>Pflegeversicherung {formatAssumption("careInsurance", careInsurance)}</li>
            <li>sonstige Abzüge {formatAssumption("otherDeductions", otherDeductions)}</li>
          </ul>
          {employmentType === "side-business" && <p>Bruttogehalt {formatAssumption("grossSalary", grossSalary)} · Werbungskosten {formatAssumption("employeeExpenses", employeeExpenses)} · Sozialabgaben-Näherung {autoCalcSocial ? `ein (${numberOfChildren} Kinder)` : "aus; manuelle Beiträge"}.</p>}
          <p>Gewerbesteuer {businessType === "gewerblich" ? simulationNumberError("tradeTaxHebesatz", tradeTaxHebesatz) ? "ungültiger Hebesatz" : `mit Hebesatz ${tradeTaxHebesatz} %` : "nicht angesetzt (freiberuflich)"} · Soli {includeSolidarity ? "ein" : "aus"} · Kirchensteuer {includeChurchTax ? simulationNumberError("churchTaxRate", churchTaxRate) ? "ungültige Eingabe" : `ein (${churchTaxRate} %)` : "aus"}.</p>
          <p><strong>Modellgrenzen:</strong> {SIMULATION_EXCLUDED_CASES}</p>
          <p>Nur lokal veränderbar, nicht serverbestätigt. Beim Neuladen gelten Standardannahmen.</p>
          {sourceAvailable && summary && <p>Regelpaket {summary.ruleVersion} · Quelle: {summary.ruleSource}.</p>}
        </div>
      </details>
    </div>
  );
}
