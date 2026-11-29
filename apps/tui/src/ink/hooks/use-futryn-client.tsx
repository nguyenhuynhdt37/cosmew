/** @jsxImportSource react */
import {createContext, useContext, type ReactNode} from 'react';
import type {CosmewClient} from '@cosmew/sdk';

const ClientContext = createContext<CosmewClient | null>(null);
export function FutrynClientProvider({client, children}: {client: CosmewClient; children: ReactNode}) {
  return <ClientContext.Provider value={client}>{children}</ClientContext.Provider>;
}
export function useFutrynClient(): CosmewClient {
  const client = useContext(ClientContext);
  if (!client) throw new Error('useFutrynClient requires FutrynClientProvider');
  return client;
}
