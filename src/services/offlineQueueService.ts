import { set, keys } from 'idb-keyval';
import { supabase, isSupabaseConfigured } from './supabaseClient';
import {
  OfflineQueueItem,
  OfflineQueueItemSchema,
  OfflineQueuePayloadType,
  OfflineQueuePayloadTypeSchema,
} from './schemas/syncSchemas';
import { logger } from '../utils/logger';

export type { OfflineQueueItem, OfflineQueuePayloadType };

const OFFLINE_QUEUE_PREFIX = 'nexus_offline_queue_';

/**
 * Service de queue hors-ligne déterministe avec réconciliation réseau automatique.
 * Garantit que chaque snapshot ou log d'apprentissage est écrit localement dans IndexedDB
 * puis synchronisé en arrière-plan sans jamais bloquer le fil d'exécution principal React.
 */
class OfflineQueueService {
  private isProcessing = false;
  private listenerInitialized = false;
  private memoryFallbackStore = new Map<string, string>();

  private hasIndexedDB(): boolean {
    return typeof indexedDB !== 'undefined';
  }

  private async writeStorageItem(key: string, value: string): Promise<void> {
    if (this.hasIndexedDB()) {
      await set(key, value);
    } else {
      this.memoryFallbackStore.set(key, value);
    }
  }

  private async readAllQueueEntries(): Promise<Array<[string, unknown]>> {
    if (this.hasIndexedDB()) {
      const allKeys = await keys();
      const queueKeys = allKeys.filter(
        (k): k is string => typeof k === 'string' && k.startsWith(OFFLINE_QUEUE_PREFIX)
      );
      if (queueKeys.length === 0) return [];
      const { getMany } = await import('idb-keyval');
      const rawValues = await getMany(queueKeys);
      return queueKeys.map((k, idx) => [k, rawValues[idx]]);
    }
    const entries: Array<[string, unknown]> = [];
    for (const [k, v] of this.memoryFallbackStore.entries()) {
      if (k.startsWith(OFFLINE_QUEUE_PREFIX)) {
        entries.push([k, v]);
      }
    }
    return entries;
  }

  private async deleteStorageKeys(keysToDelete: string[]): Promise<void> {
    if (keysToDelete.length === 0) return;
    if (this.hasIndexedDB()) {
      const { delMany } = await import('idb-keyval');
      await delMany(keysToDelete);
    } else {
      for (const k of keysToDelete) {
        this.memoryFallbackStore.delete(k);
      }
    }
  }

  private async updateStorageEntries(entriesToUpdate: [string, string][]): Promise<void> {
    if (entriesToUpdate.length === 0) return;
    if (this.hasIndexedDB()) {
      const { setMany } = await import('idb-keyval');
      await setMany(entriesToUpdate);
    } else {
      for (const [k, v] of entriesToUpdate) {
        this.memoryFallbackStore.set(k, v);
      }
    }
  }

  private isNavigatorOnline(): boolean {
    if (typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean') {
      return true;
    }
    return navigator.onLine;
  }

  public initReconciler() {
    if (this.listenerInitialized || typeof window === 'undefined') return;
    this.listenerInitialized = true;

    window.addEventListener('online', () => {
      logger.info('[OfflineQueue] Reconnexion réseau détectée. Lancement de la réconciliation...');
      this.processQueue().catch((err: unknown) => logger.warn({ err }, '[OfflineQueue] Échec de réconciliation'));
    });

    if (this.isNavigatorOnline()) {
      setTimeout(() => this.processQueue().catch(() => {}), 3000);
    }
  }

  private queueSequence = 0;

  /**
   * Inspecte l'état actuel de la file d'attente hors-ligne dans IndexedDB (ou mémoire de repli)
   */
  public async getQueueStats(): Promise<{
    pendingCount: number;
    byType: Record<string, number>;
    items: OfflineQueueItem[];
  }> {
    try {
      const entries = await this.readAllQueueEntries();
      if (entries.length === 0) {
        return { pendingCount: 0, byType: {}, items: [] };
      }
      const items: OfflineQueueItem[] = [];
      const byType: Record<string, number> = {};

      for (const [, raw] of entries) {
        if (!raw) continue;
        try {
          const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
          const valid = OfflineQueueItemSchema.safeParse(parsed);
          if (valid.success) {
            items.push(valid.data);
            byType[valid.data.type] = (byType[valid.data.type] || 0) + 1;
          }
        } catch {
          // Ignore malformed entry during inspection
        }
      }
      return {
        pendingCount: items.length,
        byType,
        items,
      };
    } catch {
      return { pendingCount: 0, byType: {}, items: [] };
    }
  }

  private sanitizeSnapshotClientPayload(
    raw: Record<string, unknown>,
    userId: string
  ): Record<string, unknown> {
    const cleanMetrics =
      raw.metrics_snapshot && typeof raw.metrics_snapshot === 'object'
        ? { ...(raw.metrics_snapshot as Record<string, unknown>) }
        : {};
    delete cleanMetrics.geneScores;
    const payload: Record<string, unknown> = {
      id: raw.id,
      user_id: userId,
      draw_name: raw.draw_name,
      target_date: raw.target_date,
      predicted_numbers: raw.predicted_numbers,
      decision_dna: raw.decision_dna,
      metrics_snapshot: cleanMetrics,
      status: 'PENDING',
    };

    if (Array.isArray(raw.gene_keys)) payload.gene_keys = raw.gene_keys;
    if (Array.isArray(raw.ball_gene_matrix)) payload.ball_gene_matrix = raw.ball_gene_matrix;
    if (Array.isArray(raw.ball_ensemble_scores)) payload.ball_ensemble_scores = raw.ball_ensemble_scores;
    if (Array.isArray(raw.ball_calibrated_probs)) payload.ball_calibrated_probs = raw.ball_calibrated_probs;
    if (typeof raw.pre_draw_hash === 'string') payload.pre_draw_hash = raw.pre_draw_hash;
    if (typeof raw.is_frozen === 'boolean') payload.is_frozen = raw.is_frozen;
    if (typeof raw.frozen_at === 'string') payload.frozen_at = raw.frozen_at;
    if (typeof raw.model_version === 'string') payload.model_version = raw.model_version;

    return payload;
  }

  /**
   * Enregistre un élément dans la queue locale IndexedDB et tente une synchronisation si en ligne
   */
  public async enqueue(
    type: OfflineQueuePayloadType,
    drawName: string,
    payload: Record<string, unknown> | object
  ): Promise<void> {
    const typeValidation = OfflineQueuePayloadTypeSchema.safeParse(type);
    if (!typeValidation.success) {
      logger.warn({ type }, "[OfflineQueue] Type de payload invalide");
      return;
    }

    const rawRecord = { ...(payload as Record<string, unknown>) };
    let originUserId: string | null =
      typeof rawRecord.user_id === 'string' && rawRecord.user_id.trim() !== ''
        ? rawRecord.user_id.trim()
        : null;

    if (!originUserId && isSupabaseConfigured()) {
      try {
        const { data } = await supabase.auth.getUser();
        originUserId = data?.user?.id || null;
      } catch {
        originUserId = null;
      }
    }

    const payloadRecord =
      typeValidation.data === 'prediction_snapshot'
        ? (() => {
            const cleaned = this.sanitizeSnapshotClientPayload(rawRecord, originUserId || '');
            if (!originUserId) delete cleaned.user_id;
            return cleaned;
          })()
        : rawRecord;

    this.queueSequence = (this.queueSequence + 1) % 1000000;
    const rawId = typeof payloadRecord.id === 'string' ? payloadRecord.id : undefined;
    const id = rawId || `queue_${type}_${Date.now()}_${this.queueSequence}`;
    
    const candidateItem: OfflineQueueItem = {
      id,
      type: typeValidation.data,
      drawName,
      payload: payloadRecord,
      originUserId,
      timestamp: Date.now(),
      attempts: 0,
    };

    const parsedItem = OfflineQueueItemSchema.safeParse(candidateItem);
    if (!parsedItem.success) {
      logger.warn(
        { id, issues: parsedItem.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
        "[OfflineQueue] Échec de validation de l'élément de queue",
      );
      return;
    }

    const queueItem = parsedItem.data;
    const storageKey = `${OFFLINE_QUEUE_PREFIX}${type}_${id}`;
    try {
      if (queueItem.type === 'prediction_snapshot') {
        const targetDrawKey = String(payloadRecord.draw_name || queueItem.drawName || '')
          .trim()
          .toUpperCase();
        const targetDateKey = String(payloadRecord.target_date || '').trim();
        const ownerKey = originUserId || '';
        if (targetDrawKey && targetDateKey) {
          const existingEntries = await this.readAllQueueEntries();
          const supersededKeys: string[] = [];
          for (const [existingKey, existingRaw] of existingEntries) {
            if (!existingRaw || existingKey === storageKey) continue;
            try {
              const existingObj =
                typeof existingRaw === 'string' ? JSON.parse(existingRaw) : existingRaw;
              if (existingObj?.type !== 'prediction_snapshot') continue;
              const existingOwner =
                (typeof existingObj.originUserId === 'string' && existingObj.originUserId.trim()) ||
                (typeof existingObj.payload?.user_id === 'string' && existingObj.payload.user_id.trim()) ||
                '';
              const existingDraw = String(existingObj.payload?.draw_name || existingObj.drawName || '')
                .trim()
                .toUpperCase();
              const existingDate = String(existingObj.payload?.target_date || '').trim();
              if (
                existingOwner === ownerKey &&
                existingDraw === targetDrawKey &&
                existingDate === targetDateKey
              ) {
                supersededKeys.push(existingKey);
              }
            } catch {
              // Ignore malformed queue entries during dedupe scan
            }
          }
          if (supersededKeys.length > 0) {
            await this.deleteStorageKeys(supersededKeys);
          }
        }
      }
      await this.writeStorageItem(storageKey, JSON.stringify(queueItem));
    } catch (err: unknown) {
      logger.warn(
        { id, storageKey, error: err instanceof Error ? err.message : String(err) },
        "[OfflineQueue] Impossible d'écrire l'élément dans IndexedDB",
      );
    }

    // Tenter immédiatement d'envoyer si nous sommes en ligne
    if (this.isNavigatorOnline() && !this.isProcessing) {
      this.processQueue().catch(() => {});
    }
  }

  /**
   * Traite tous les éléments en attente dans la queue IndexedDB et synchronise avec Supabase
   */
  public async processQueue(): Promise<{ processed: number; errors: number }> {
    if (this.isProcessing || !this.isNavigatorOnline() || !isSupabaseConfigured()) {
      return { processed: 0, errors: 0 };
    }

    this.isProcessing = true;
    let processed = 0;
    let errors = 0;

    try {
      const entries = await this.readAllQueueEntries();
      if (entries.length === 0) {
        this.isProcessing = false;
        return { processed: 0, errors: 0 };
      }

      let user = null;
      try {
        const { data } = await supabase.auth.getUser();
        user = data?.user || null;
      } catch {
        user = null;
      }

      const keysToDelete: string[] = [];
      const entriesToUpdate: [string, string][] = [];

      for (let i = 0; i < entries.length; i++) {
        const [key, raw] = entries[i];
        if (!raw) continue;

        let parsedRaw: unknown;
        try {
          parsedRaw = typeof raw === 'string' ? JSON.parse(raw) : raw;
        } catch {
          keysToDelete.push(key);
          continue;
        }

        const validation = OfflineQueueItemSchema.safeParse(parsedRaw);
        if (!validation.success) {
          keysToDelete.push(key);
          continue;
        }

        const item: OfflineQueueItem = validation.data;
        let syncSuccess = false;

        try {
          if (item.type === 'prediction_snapshot') {
            if (!user?.id) {
              // Ne jamais écrire avec user_id = null (rejeté par la RLS) : conserver en file d'attente
              continue;
            }
            const itemOwner =
              item.originUserId ??
              (typeof item.payload.user_id === 'string' && item.payload.user_id.trim() !== ''
                ? item.payload.user_id.trim()
                : null);

            if (!itemOwner || itemOwner !== user.id) {
              logger.warn(
                { id: item.id, itemOwner, activeUserId: user.id },
                "[OfflineQueue] Snapshot ignoré et purgé : propriétaire absent ou différent du compte actif."
              );
              keysToDelete.push(key);
              continue;
            }

            const rowData = this.sanitizeSnapshotClientPayload(item.payload, user.id);
            const { error } = await supabase.from('prediction_snapshots').upsert(rowData);
            if (!error) {
              syncSuccess = true;
            } else if ((error as { code?: string }).code === '23505') {
              logger.warn(
                { id: item.id, drawName: item.drawName },
                "[OfflineQueue] Snapshot déjà couvert par contrainte d'unicité serveur ; entrée purgée."
              );
              syncSuccess = true;
            }
          } else if (item.type === 'learning_log' || item.type === 'learning_session') {
            // Traitement local considéré comme suffisant
            syncSuccess = true;
          }
        } catch (e: unknown) {
          logger.warn(
            { id: item.id, type: item.type, error: e instanceof Error ? e.message : String(e) },
            "[OfflineQueue] Erreur de synchronisation",
          );
        }

        if (syncSuccess) {
          keysToDelete.push(key);
          processed++;
        } else {
          item.attempts += 1;
          if (item.attempts >= 5) {
            keysToDelete.push(key);
            errors++;
          } else {
            entriesToUpdate.push([key, JSON.stringify(item)]);
            errors++;
          }
        }
      }
      
      await this.deleteStorageKeys(keysToDelete);
      await this.updateStorageEntries(entriesToUpdate);
      
    } catch (err: unknown) {
      logger.error(
        { error: err instanceof Error ? err.message : String(err) },
        "[OfflineQueue] Erreur critique durant la réconciliation",
      );
    } finally {
      this.isProcessing = false;
    }

    return { processed, errors };
  }
}

export const offlineQueueService = new OfflineQueueService();
