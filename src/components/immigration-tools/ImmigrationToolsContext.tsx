'use client';

import { createContext, useCallback, useContext, useMemo, useState, ReactNode } from 'react';
import { apiSend, useApiQuery, useInvalidateApi, withParams } from '@/lib/apiQuery';

export interface SelectedLead {
  id: number;
  label: string;
}

export interface SavedToolResult {
  id: number;
  leadId: number | null;
  employeeId: number;
  employeeName: string | null;
  country: 'canada' | 'australia';
  tool: string;
  headlineScore: string | null;
  input: unknown;
  result: unknown;
  createdAt: string;
}

export interface SaveResultInput {
  country: 'canada' | 'australia';
  tool: string;
  headlineScore: string;
  input: unknown;
  result: unknown;
}

interface ImmigrationToolsContextValue {
  selectedLead: SelectedLead | null;
  setSelectedLead: (lead: SelectedLead | null) => void;
  saveResult: (payload: SaveResultInput) => Promise<void>;
  history: SavedToolResult[];
  historyLoading: boolean;
  refreshHistory: () => void;
}

const ImmigrationToolsContext = createContext<ImmigrationToolsContextValue | undefined>(undefined);

export function ImmigrationToolsProvider({ children }: { children: ReactNode }) {
  const [selectedLead, setSelectedLeadState] = useState<SelectedLead | null>(null);
  const invalidate = useInvalidateApi();

  // History follows the selected lead.
  const historyQuery = useApiQuery<{ results?: SavedToolResult[] }>(
    selectedLead ? withParams('/api/immigration-tools/results', { leadId: selectedLead.id }) : null,
  );
  const history = useMemo(() => (selectedLead ? historyQuery.data?.results ?? [] : []), [selectedLead, historyQuery.data]);
  const historyLoading = Boolean(selectedLead) && historyQuery.isFetching;
  const refetchHistory = historyQuery.refetch;
  const refreshHistory = useCallback(() => {
    if (selectedLead) void refetchHistory();
  }, [selectedLead, refetchHistory]);

  const setSelectedLead = useCallback((lead: SelectedLead | null) => {
    setSelectedLeadState(lead);
  }, []);

  const saveResult = useCallback(async (payload: SaveResultInput) => {
    await apiSend('/api/immigration-tools/results', 'POST', { ...payload, leadId: selectedLead?.id ?? null });
    await invalidate('/api/immigration-tools/results');
  }, [selectedLead, invalidate]);

  const value = useMemo(
    () => ({ selectedLead, setSelectedLead, saveResult, history, historyLoading, refreshHistory }),
    [selectedLead, setSelectedLead, saveResult, history, historyLoading, refreshHistory]
  );

  return <ImmigrationToolsContext.Provider value={value}>{children}</ImmigrationToolsContext.Provider>;
}

export function useImmigrationTools() {
  const context = useContext(ImmigrationToolsContext);
  if (!context) throw new Error('useImmigrationTools must be used within an ImmigrationToolsProvider');
  return context;
}
