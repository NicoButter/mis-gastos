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
