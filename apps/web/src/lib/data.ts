import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatUnits } from 'ethers';
import type { DashboardData, PublicConfig, TransactionRecord, WalletRecord } from '@easystart/shared';
import { api, getStoredNetworkMode, subscribeNetworkMode } from './api';
import { useAuth } from '../contexts/AuthContext';

export function useNetworkModeValue() {
  return useSyncExternalStore(subscribeNetworkMode, getStoredNetworkMode, () => 'ethereum' as const);
}

export type HealthStatus = {
  status: string;
  service: string;
  version: string;
  firebase?: {
    enabled: boolean;
    credentialsReady: boolean;
    mode: string | null;
    databaseConnected: boolean;
    reason: string | null;
  };
};
export const useHealth = () => useQuery({ queryKey: ['health'], queryFn: () => api<HealthStatus>('/health'), staleTime: 30_000, retry: false });
export const useConfig = () => {
  const mode = useNetworkModeValue();
  return useQuery({ queryKey: ['config', mode], queryFn: () => api<PublicConfig>('/config'), staleTime: 60_000, retry: false });
};
export function useDashboard() {
  const { user } = useAuth();
  const mode = useNetworkModeValue();
  return useQuery({ queryKey: ['dashboard', user?.uid, mode], queryFn: () => api<DashboardData & { metricsTruncated: boolean }>('/dashboard'), enabled: !!user, staleTime: 15_000, retry: false });
}
export function useWallets() {
  const { user } = useAuth();
  return useQuery({ queryKey: ['wallets', user?.uid], queryFn: () => api<WalletRecord[]>('/wallets'), enabled: !!user, staleTime: 30_000, retry: false });
}
export function useTransactions() {
  const { user } = useAuth();
  const mode = useNetworkModeValue();
  return useQuery({ queryKey: ['transactions', user?.uid, mode], queryFn: () => api<{ items: TransactionRecord[]; nextCursor: string | null }>('/transactions?limit=100'), enabled: !!user, staleTime: 20_000, retry: false });
}
export function formatToken(baseUnits: string | null | undefined, decimals = 18, maxFraction = 6): string {
  if (baseUnits == null) return '—';
  try {
    const [integer = '0', fraction = ''] = formatUnits(baseUnits, decimals).split('.');
    const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const displayed = fraction.slice(0, maxFraction).replace(/0+$/, '');
    const remaining = fraction.slice(maxFraction).match(/[1-9]/) !== null;
    return `${grouped}${displayed ? `.${displayed}` : ''}${remaining ? '…' : ''}`;
  } catch { return '—'; }
}
export function shortAddress(address: string) { return `${address.slice(0, 6)}…${address.slice(-4)}`; }
export function dateLabel(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(date); }
