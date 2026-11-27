import {
  AccountingExpense,
  AccountingIncome,
  applyDeductiblePercentage,
  calculateExpenseBaseForYear,
  calculateExpenseDeductionForRange,
  getDateRange,
  getDeductiblePercentage,
  getIncomeAccountingDate,
  isDateInRange,
  isIncludedIncome,
  roundAccountingAmount,
  type AccountingTimeRange,
} from "@/lib/accounting";
import { isPrivateWithdrawal } from "@/lib/private-categories";
import { getTaxRulePack, isSupportedTaxYear, type SupportedTaxYear } from "@/lib/tax-calculator";

export type TaxSummaryPeriod = Extract<AccountingTimeRange, "all" | "last3Months" | "last6Months" | "thisYear" | "lastYear">;

export type TaxSummaryInput = {
  year: number;
  timeRange: TaxSummaryPeriod;
  incomes: AccountingIncome[];
  expenses: AccountingExpense[];
  now?: Date;
};

export type TaxSummary = {
  year: SupportedTaxYear;
  timeRange: TaxSummaryPeriod;
  annualBasis: boolean;
  /** Complete server query, not a declaration of business-wide completeness. */
  complete: true;
  inputScope: "IN_APP_ONLY";
  externalDataIncluded: false;
  ruleVersion: string;
  ruleSource: string;
  generatedAt: string;
  dataAsOf: string;
  totalIncome: number;
  totalExpenses: number;
  profit: number;
  incomeCount: number;
  expenseCount: number;
  sourceCount: number;
  nonTaxRelevantIncomeCount: number;
  nonTaxRelevantIncomeAmount: number;
  nonTaxRelevantExpenseCount: number;
  nonTaxRelevantExpenseAmount: number;
  partialDeductionShortfall: number;
  warnings: string[];
};

function dateOnlyRange(year: number) {
  return {
    start: new Date(Date.UTC(year, 0, 1)),
    endExclusive: new Date(Date.UTC(year + 1, 0, 1)),
  };
}

/**
 * Aggregate the complete server-side accounting input into a compact DTO.
 * No list endpoint or client pagination is involved here. The function is
 * pure, so the API and regression tests use exactly the same accounting view.
 */
export function buildTaxSummary(input: TaxSummaryInput): TaxSummary {
  const rules = getTaxRulePack(input.year);
  if (!rules || !isSupportedTaxYear(input.year)) {
    throw new Error(`Nicht unterstütztes Veranlagungsjahr: ${input.year}`);
  }

  const now = input.now ?? new Date();
  const timeRange = input.timeRange;
  const annualBasis = timeRange === "thisYear" || timeRange === "lastYear";
  const targetYear = input.year;
  const range = annualBasis ? dateOnlyRange(targetYear) : getDateRange(timeRange, now);

  const allIncomesInRange = input.incomes.filter((income) =>
    isDateInRange(getIncomeAccountingDate(income), range),
  );
  const periodExpenses = input.expenses.filter((expense) =>
    isDateInRange(expense.date, range),
  );
  // An AfA asset acquired before the selected year remains part of the
  // annual accounting view while a one-off expense is selected by its
  // transaction date. Non-tax-relevant counts still use the period only.
  const expenseAmounts = (annualBasis ? input.expenses : periodExpenses).map((expense) => {
    const base = annualBasis
      ? calculateExpenseBaseForYear(expense, targetYear)
      : calculateExpenseDeductionForRange({ ...expense, taxDeductiblePercentage: 100 }, range);
    const percentage = getDeductiblePercentage(expense.taxDeductiblePercentage);
    return { base, percentage, deductible: applyDeductiblePercentage(base, percentage) };
  });

  const includedIncomes = allIncomesInRange.filter(isIncludedIncome);
  const includedExpenses = expenseAmounts.filter(({ deductible }) => deductible !== 0);

  const totalIncome = roundAccountingAmount(includedIncomes.reduce((sum, income) => sum + income.amount, 0));
  const totalExpenses = roundAccountingAmount(includedExpenses.reduce((sum, { deductible }) => sum + deductible, 0));
  const profit = roundAccountingAmount(totalIncome - totalExpenses);
  const partialDeductionShortfall = expenseAmounts.reduce(
    (sum, { base, deductible, percentage }) => percentage < 100 ? sum + (base - deductible) : sum,
    0,
  );

  const nonTaxRelevantIncomes = allIncomesInRange.filter((income) => !income.taxRelevant);
  const nonTaxRelevantExpenses = periodExpenses.filter((expense) =>
    !expense.taxRelevant && !isPrivateWithdrawal(expense.category),
  );

  const warnings: string[] = [
    "Alle passenden In-App-Buchungen wurden serverseitig geladen. Das bestätigt nicht die Vollständigkeit Ihrer Unternehmensdaten; externe Einnahmen und Ausgaben sind nicht enthalten.",
    "Optionale Jahreskontextangaben werden weder zum Gewinn addiert noch als Simulationsparameter oder Steuerstatus verwendet.",
    "Das Regelpaket ist auf eine natürliche Person mit Einzelveranlagung und einen Betrieb begrenzt; Zusammenveranlagung, Sonder-/Auslandseinkünfte und komplexe Verlustfälle sind nicht enthalten.",
  ];
  if (!annualBasis) {
    warnings.push("Der ausgewählte Zeitraum ist kein vollständiges Veranlagungsjahr; Steuerwerte sind eine Periodenansicht.");
  }
  if (profit < 0) {
    warnings.push("Verlustfälle, Verlustvortrag und Verlustrücktrag werden nicht als endgültige Einkommensteuer berechnet.");
  }

  return {
    year: input.year,
    timeRange,
    annualBasis,
    complete: true,
    inputScope: "IN_APP_ONLY",
    externalDataIncluded: false,
    ruleVersion: `de-tax-${rules.year}-limited-v1`,
    ruleSource: rules.source,
    generatedAt: new Date().toISOString(),
    dataAsOf: now.toISOString(),
    totalIncome,
    totalExpenses,
    profit,
    incomeCount: includedIncomes.length,
    expenseCount: includedExpenses.length,
    sourceCount: includedIncomes.length + includedExpenses.length,
    nonTaxRelevantIncomeCount: nonTaxRelevantIncomes.length,
    nonTaxRelevantIncomeAmount: roundAccountingAmount(nonTaxRelevantIncomes.reduce((sum, income) => sum + income.amount, 0)),
    nonTaxRelevantExpenseCount: nonTaxRelevantExpenses.length,
    nonTaxRelevantExpenseAmount: roundAccountingAmount(nonTaxRelevantExpenses.reduce((sum, expense) => sum + expense.amount, 0)),
    partialDeductionShortfall: roundAccountingAmount(partialDeductionShortfall),
    warnings,
  };
}

// Stable service name for API callers and integration tests.
export const getTaxSummary = buildTaxSummary;
