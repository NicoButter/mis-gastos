export type ReportPeriod =
  | 'current_month' | 'previous_month' | 'last_3_months' | 'last_6_months'
  | 'last_12_months' | 'current_year' | 'custom';

export interface ReportTotals {
  effective_income: string;
  everyday_expenses: string;
  installments_due: string;
  total_expenses: string;
  result: string;
  margin_percent: string | null;
  expense_count: number;
  average_everyday_expense: string;
}

export interface ReportMonth extends ReportTotals {
  month: string;
  is_partial: boolean;
}

export interface ReportCategory {
  category_id: string | null;
  name: string;
  amount: string;
  percent_of_expenses: string | null;
  count: number;
  average: string;
  monthly: { month: string; amount: string; count: number; average: string }[];
}

export interface ReportSummary {
  period: ReportPeriod;
  start: string;
  end: string;
  as_of: string;
  currency: string;
  totals: ReportTotals;
  monthly: ReportMonth[];
  categories: ReportCategory[];
  funds_flow: {
    effective_income: string;
    everyday_expenses: string;
    installment_payments: string;
    opening_balances: string;
    net: string;
  };
}


export type HistoryOrdering = 'date' | '-date' | 'amount' | '-amount' | 'category' | '-category' | 'description' | '-description';
export interface HistoryRow {
  id: string; date: string; description: string; category_id: string | null; category_name: string | null;
  account_id: string | null; account_name: string | null; type: 'expense' | 'installment'; amount: string;
  installment_number: number | null; installments_count: number | null; payment_status: 'pending' | 'partial' | 'paid' | null;
}
export interface HistoryResponse {
  period: ReportPeriod; start: string; end: string; as_of: string; currency: string;
  summary: { count: number; expense_count: number; installment_count: number; amount: string; everyday_expenses: string; installments_due: string; average_everyday_expense: string };
  count: number; next: string | null; previous: string | null; results: HistoryRow[];
}

export interface SavingsMonth {
  month: string; is_partial: boolean; effective_income: string; everyday_expenses: string;
  installment_payments: string; effective_outflows: string; effective_savings: string;
  savings_rate_percent: string | null; cumulative_savings: string; financial_result: string;
}
export interface SavingsVariation { difference: string; percent: string | null; }
export interface SavingsReport {
  period: ReportPeriod; start: string; end: string; as_of: string; currency: string;
  totals: {
    effective_income: string; effective_outflows: string; financial_result: string;
    effective_savings: string; savings_rate_percent: string | null; average_monthly_savings: string | null;
    positive_months: number; negative_months: number; neutral_months: number;
    complete_months: number; partial_months: number; best_complete_month: SavingsMonth | null;
    worst_complete_month: SavingsMonth | null;
  };
  monthly: SavingsMonth[];
  comparison: {
    previous_month: string; current_month: string; effective_income: SavingsVariation;
    effective_outflows: SavingsVariation; effective_savings: SavingsVariation;
    savings_rate_difference_pp: string | null;
  } | null;
  current_funds: { as_of: string; accumulated_funds: string; pending_current_month: string; pending_overdue: string; spendable: string };
}

export interface ProjectionSource {
  account_id: string; name: string; configured: boolean; configured_amount: string | null;
  reconciled_amount: string; is_settled: boolean; projected_income: string | null;
}
export interface ProjectionMonth {
  month: string; projected_income: string; income_sources: ProjectionSource[];
  pending_installments: string; installment_count: number; purchase_count: number;
  commitment_percent: string | null; income_minus_installments: string; exceeds_income: boolean;
}
export interface ProjectionReport {
  as_of: string; start: string; end: string; horizon_months: number; currency: string;
  current_funds: { as_of: string; accumulated_funds: string; pending_current_month: string; pending_overdue: string; spendable: string };
  totals: { projected_income: string; horizon_pending_installments: string; all_pending_installments: string;
    pending_beyond_horizon: boolean; pending_purchase_count: number; next_month_commitments: string;
    highest_commitment_month: string | null; last_pending_due_date: string | null; months_with_commitments: number };
  monthly: ProjectionMonth[];
  purchases: { purchase_id: string; description: string; pending_total: string; pending_installments: number;
    next_due_date: string; next_due_amount: string; last_due_date: string }[];
}
