import type { AlgoWeights } from '../../types';

export interface WeightTransactionSyncPayload {
  drawName: string;
  appliedWeights: AlgoWeights;
  isRetroactive: boolean;
  origin?: string;
  fingerprint?: string;
}

export type WeightSyncListener = (payload: WeightTransactionSyncPayload) => void;

const listeners = new Set<WeightSyncListener>();

/**
 * Enregistre un écouteur synchrone (ex: store Zustand) appelé atomiquement lors de
 * toute transaction de poids validée, sans créer de dépendance circulaire.
 */
export function registerWeightSyncHandler(listener: WeightSyncListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Notifie tous les abonnés de l'état consolidé après écriture transactionnelle.
 */
export function notifyWeightSyncHandlers(payload: WeightTransactionSyncPayload): void {
  for (const listener of listeners) {
    try {
      listener(payload);
    } catch {
      // Isoler les erreurs d'abonnés pour ne jamais corrompre la transaction
    }
  }
}
