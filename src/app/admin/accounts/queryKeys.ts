export const accountsQueryKeys = {
  root: ['admin', 'accounts'] as const,
  bankAccounts: () => [...accountsQueryKeys.root, 'bank-accounts'] as const,
  chartOfAccounts: () => [...accountsQueryKeys.root, 'chart-of-accounts'] as const,
  expenses: () => [...accountsQueryKeys.root, 'expenses'] as const,
  expenseList: (params: {
    page: number;
    limit: number;
    dateFrom?: string;
    dateTo?: string;
    branchId?: string;
    coaAccountId?: string;
    approved?: string;
  }) => [...accountsQueryKeys.expenses(), params] as const,
  pnl: () => [...accountsQueryKeys.root, 'pnl'] as const,
  pnlReport: (filters: { dateFrom: string; dateTo: string; branchId: string }) =>
    [...accountsQueryKeys.pnl(), filters] as const,
  salesReport: () => [...accountsQueryKeys.root, 'sales-report'] as const,
  salesReportList: (params: {
    page: number;
    limit: number;
    dateFrom: string;
    dateTo: string;
    branchId: string;
    counselorId: string;
    search: string;
  }) => [...accountsQueryKeys.salesReport(), params] as const,
  exchangeRates: () => [...accountsQueryKeys.root, 'exchange-rates'] as const,
  leadFilterOptions: () => [...accountsQueryKeys.root, 'lead-filter-options'] as const,
  branchCurrency: (branchId: string) => [...accountsQueryKeys.root, 'branch-currency', branchId] as const,
};
