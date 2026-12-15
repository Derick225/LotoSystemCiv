import { get, set, del, keys as idbKeys, clear } from "idb-keyval";
import { getCanonicalDrawHistoryHash } from "../../utils/mathUtils";
import { getDrawNetworkId, normalizeDrawName } from "../../config/networks";
import { logger } from "../../utils/logger";

/**
 * Configuration centralisée des durées de vie du cache (TTL) par domaine métier.
 */
export const CACHE_CONFIG = {
  SHORT_TTL: 5 * 60 * 1000,        // 5 minutes : données volatiles temps réel (pings, états actifs)
  MEDIUM_TTL: 60 * 60 * 1000,      // 1 heure : statistiques et scores intermédiaires calculés
  LONG_TTL: 24 * 60 * 60 * 1000,   // 24 heures : poids d'algorithmes et configurations globales stables
  HISTORY_TTL: 24 * 60 * 60 * 1000, // 24 heures : historiques officiels de tirages (stables hors ligne)
};

/**
 * Maintien de l'objet historique CACHE_TTL pour la compatibilité descendante avec l'ensemble du projet.
 */
export const CACHE_TTL = {
  SHORT: CACHE_CONFIG.SHORT_TTL,
  MEDIUM: CACHE_CONFIG.MEDIUM_TTL,
  LONG: CACHE_CONFIG.LONG_TTL,
  HISTORY: CACHE_CONFIG.HISTORY_TTL,
};

/**
 * Retourne dynamiquement la durée de vie (TTL) cohérente basée sur le domaine d'application.
 * JSDOC: La centralisation de la résolution des TTL par domaine garantit une cohérence absolue
 * de l'état du cache et évite les instanciations de durées de vie arbitraires et dispersées.
 */
export const getTTL = (domain: string): number => {
  switch (domain.toLowerCase()) {
    case 'history':
    case 'tirages':
    case 'draws':
      return CACHE_CONFIG.HISTORY_TTL;
    case 'predictions':
    case 'forensic':
    case 'stats':
    case 'metrics':
      return CACHE_CONFIG.MEDIUM_TTL;
    case 'concepts':
    case 'weights':
    case 'config':
      return CACHE_CONFIG.LONG_TTL;
    default:
      return CACHE_CONFIG.SHORT_TTL;
  }
};

/**
 * Calcule dynamiquement la limite de taille du cache en mémoire
 * basée sur la mémoire physique déclarée de l'appareil via navigator.deviceMemory.
 * JSDOC: Utilise une formule logarithmique continue f(m) = round(Base * ln(m + 1)) pour garantir une dégradation
 * douce et sécurisée de l'empreinte mémoire sur les terminaux mobiles de faibles ressources.
 */
export const getDynamicMemoryCacheLimit = (): number => {
  const BASE_LIMIT = 50; // Capacité minimale absolue de protection
  if (typeof navigator === 'undefined' || !('deviceMemory' in navigator)) {
    return BASE_LIMIT * 3; // Environ 150 entrées sur desktop sans API deviceMemory
  }
  const memoryGb = (navigator as any).deviceMemory || 4.0;
  // Calcul logarithmique continu : pour 1GB -> ~69, 2GB -> ~109, 4GB -> ~160, 8GB -> ~219 entrées
  return Math.round(BASE_LIMIT * Math.log(memoryGb + 1.0)) + BASE_LIMIT;
};

export interface CacheEntry<T> {
  data: T;
  expiry: number;
  hash?: string; // Sceau d'intégrité ou version
  drawCountRef?: number; // Permet l'invalidation automatique lors de l'arrivée de nouveaux tirages
}

export const CACHE_FLAGS = {
  ENABLE_MEMORY: true,
  ENABLE_IDB: typeof indexedDB !== 'undefined',
  ENABLE_SUPABASE: false, // Cache partagé désactivé par défaut
};

class CacheService {
  private memoryCache: Map<string, CacheEntry<any>> = new Map();
  private recentDrawCounts: Map<string, number> = new Map();
  private pendingComputes: Map<string, Promise<any>> = new Map();

  /**
   * Génère une clé de cache déterministe et structurée.
   */
  public generateKey(
    domain: string,
    identifier: string,
    subKey?: string,
  ): string {
    return `nexus_${domain}_${identifier}${subKey ? `_${subKey}` : ""}`;
  }

  /**
   * Génère une clé de cache déterministe isolée par la signature canonique de l'historique propre du tirage.
   * Empêche toute pollution ou croisement de données inter-tirages.
   */
  public generateCanonicalDrawKey(
    domain: string,
    drawName: string,
    history: { date?: string; gagnants?: number[] }[],
    subKey?: string,
  ): string {
    const canonicalHash = getCanonicalDrawHistoryHash(drawName, history);
    return `nexus_${domain}_${canonicalHash}${subKey ? `_${subKey}` : ""}`;
  }

  /**
   * Génère la clé d'isolation canonique stricte pour les relations inter-tirages (AGENTS.md) :
   * nexus_interdraw_${networkId}_${drawName} avec networkId ∈ {hebdomadaire, quotidien}
   */
  public getInterDrawKey(
    networkOrFamilyId: string,
    drawName: string,
    subKey?: string
  ): string {
    const cleanDraw = drawName.toLowerCase().trim().replace(/[\s-]+/g, "_");
    let networkId = networkOrFamilyId.toLowerCase().trim();
    if (networkId !== "hebdomadaire" && networkId !== "quotidien") {
      const officialNetwork = getDrawNetworkId(drawName);
      if (officialNetwork) {
        networkId = officialNetwork;
      } else if (networkId.includes("19h55") || networkId.includes("hebdo")) {
        networkId = "hebdomadaire";
      } else if (networkId === "isolated" || networkId.includes("isole")) {
        networkId = "isolated";
      } else {
        networkId = "quotidien";
      }
    }
    return `nexus_interdraw_${networkId}_${cleanDraw}${subKey ? `_${subKey}` : ""}`;
  }

  /**
   * Vérifie si une clé de cache respecte la stricte isolation canonique AGENTS.md.
   */
  public isHermeticInterDrawKey(key: string): boolean {
    if (!key.startsWith("nexus_interdraw_")) return false;
    const parts = key.split("_");
    if (parts.length < 4) return false;
    const net = parts[2];
    return net === "hebdomadaire" || net === "quotidien" || net === "isolated";
  }

  /**
   * Calcule un TTL adaptatif continu pour les matrices et rapports inter-tirages
   * basé sur le volume d'échantillons (N) et la stabilité stochastique.
   * TTL(N) = Base * (1 + ln(1 + N / 50)), borné de manière continue entre 30 min et 12 heures.
   */
  public getAdaptiveInterDrawTTL(sampleSize: number = 50, entropy: number = 0.5): number {
    const BASE_TTL = 30 * 60 * 1000; // 30 minutes
    const sampleFactor = Math.log(1.0 + Math.max(1, sampleSize) / 50.0);
    const entropyFactor = Math.exp(-0.5 * Math.abs(entropy - 0.5)); // Stabilité maximale autour d'entropie équilibrée
    const adaptiveMs = BASE_TTL * (1.0 + sampleFactor) * entropyFactor;
    return Math.min(12 * 60 * 60 * 1000, Math.max(15 * 60 * 1000, Math.round(adaptiveMs)));
  }

  /**
   * Récupère un élément de manière synchrone depuis le cache mémoire L1 (< 0.1 ms de latence).
   * Utilisé pour éliminer tout overhead de microtask lors des recalculs récurrents à chaud.
   */
  public getSync<T>(key: string, drawName?: string): T | null {
    if (!CACHE_FLAGS.ENABLE_MEMORY || !this.memoryCache.has(key)) {
      return null;
    }
    const entry = this.memoryCache.get(key)!;
    if (this.isValid(entry, drawName)) {
      return entry.data as T;
    }
    this.memoryCache.delete(key);
    return null;
  }

  /**
   * Peuple uniquement le cache L1 en mémoire vive (synchrone, sans accès IDB).
   * Idéal pour hydrater un Web Worker avec des historiques pré-résolus par le thread principal.
   */
  public seedMemoryCache<T>(
    key: string,
    data: T,
    ttlMs: number,
    drawName?: string,
  ): void {
    if (!CACHE_FLAGS.ENABLE_MEMORY) return;
    const entry: CacheEntry<T> = {
      data,
      expiry: Date.now() + ttlMs,
    };
    if (drawName && this.recentDrawCounts.has(drawName)) {
      entry.drawCountRef = this.recentDrawCounts.get(drawName);
    }
    const dynamicLimit = getDynamicMemoryCacheLimit();
    if (this.memoryCache.size >= dynamicLimit) {
      const oldestKey = this.memoryCache.keys().next().value;
      if (oldestKey) {
        this.memoryCache.delete(oldestKey);
      }
    }
    this.memoryCache.set(key, entry);
  }

  /**
   * Enregistre un élément dans le cache à double niveau (Mémoire + IDB).
   */
  public async set<T>(
    key: string,
    data: T,
    ttlMs: number,
    drawName?: string,
  ): Promise<void> {
    const entry: CacheEntry<T> = {
      data,
      expiry: Date.now() + ttlMs,
    };

    if (drawName && this.recentDrawCounts.has(drawName)) {
      entry.drawCountRef = this.recentDrawCounts.get(drawName);
    }

    if (CACHE_FLAGS.ENABLE_MEMORY) {
      const dynamicLimit = getDynamicMemoryCacheLimit();
      if (this.memoryCache.size >= dynamicLimit) {
        const oldestKey = this.memoryCache.keys().next().value;
        if (oldestKey) {
          this.memoryCache.delete(oldestKey);
        }
      }
      this.memoryCache.set(key, entry);
    }

    if (CACHE_FLAGS.ENABLE_IDB) {
      try {
        await set(key, entry);
      } catch (e) {
        logger.warn({ key, error: e instanceof Error ? e.message : String(e) }, "[CacheService] Failed to set IDB key");
      }
    }
  }

  /**
   * Récupère un élément depuis les caches hiérarchisés.
   */
  public async get<T>(key: string, drawName?: string): Promise<T | null> {
    // 1. Cache en mémoire vive (L1)
    if (CACHE_FLAGS.ENABLE_MEMORY && this.memoryCache.has(key)) {
      const entry = this.memoryCache.get(key)!;
      if (this.isValid(entry, drawName)) {
        return entry.data as T;
      } else {
        this.memoryCache.delete(key);
      }
    }

    // 2. Cache IndexedDB (L2)
    if (CACHE_FLAGS.ENABLE_IDB) {
      try {
        const idbEntry = await get<CacheEntry<T>>(key);
        if (idbEntry && this.isValid(idbEntry, drawName)) {
          // Remonter l'élément dans le cache L1 pour les accès futurs rapides
          if (CACHE_FLAGS.ENABLE_MEMORY) this.memoryCache.set(key, idbEntry);
          return idbEntry.data;
        } else if (idbEntry) {
          await del(key);
        }
      } catch (e) {
        logger.warn({ key, error: e instanceof Error ? e.message : String(e) }, "[CacheService] Failed to fetch IDB key");
      }
    }

    return null;
  }

  /**
   * Invalide les caches d'un domaine ou d'un préfixe particulier.
   */
  public async invalidateByPrefix(prefix: string): Promise<void> {
    // Invalidation mémoire
    for (const key of this.memoryCache.keys()) {
      if (key.startsWith(prefix)) {
        this.memoryCache.delete(key);
      }
    }

    // Invalidation IndexedDB
    if (CACHE_FLAGS.ENABLE_IDB) {
      try {
        const allKeys = await idbKeys();
        const keysToDelete = allKeys.filter(
          (k) => typeof k === "string" && k.startsWith(prefix),
        ) as string[];
        
        if (keysToDelete.length > 0) {
            import('idb-keyval').then(({ delMany }) => {
                delMany(keysToDelete).catch((e) =>
                  logger.warn({ prefix, error: e instanceof Error ? e.message : String(e) }, "[CacheService] Batch IDB delete failed"),
                );
            });
        }
      } catch (e) {
        logger.warn(
          { prefix, error: e instanceof Error ? e.message : String(e) },
          "[CacheService] Prefix invalidation failed",
        );
      }
    }
  }

  /**
   * Invalidation ciblée de tous les caches dépendant des poids d'un tirage donné
   * (prédictions, EpiGenome-SQ live/épistasie, backtests, simulations, entraînements).
   * Préserve strictement les historiques bruts (`nexus_history_*`) et les matrices inter-tirages (`nexus_interdraw_*`).
   */
  public async invalidateDrawWeightCaches(drawName: string): Promise<number> {
    const rawTrimmed = (drawName || "").trim();
    if (!rawTrimmed) return 0;

    const normLower = normalizeDrawName(rawTrimmed).toLowerCase();
    const rawLower = rawTrimmed.toLowerCase();
    const underscoreLower = rawLower.replace(/[\s-]+/g, "_");
    const normUnderscoreLower = normLower.replace(/[\s-]+/g, "_");

    const WEIGHT_DEPENDENT_PREFIXES = [
      "nexus_prediction_",
      "nexus_epigenome_live_",
      "nexus_epigenome_epistasis_",
      "nexus_neural_dna_",
      "nexus_loop_simulation_",
      "nexus_dna_audit_",
      "nexus_backtest_",
      "nexus_master_pred_",
    ];

    const matchesDrawWeightKey = (key: string): boolean => {
      const matchedPrefix = WEIGHT_DEPENDENT_PREFIXES.find((p) => key.startsWith(p));
      if (!matchedPrefix) return false;
      const suffixLower = key.slice(matchedPrefix.length).toLowerCase();
      return (
        suffixLower.startsWith(`${rawLower}_`) ||
        suffixLower === rawLower ||
        suffixLower.startsWith(`${normLower}_`) ||
        suffixLower === normLower ||
        suffixLower.startsWith(`${underscoreLower}_`) ||
        suffixLower.startsWith(`${normUnderscoreLower}_`) ||
        suffixLower.includes(`_${normLower}_`) ||
        suffixLower.includes(`_${rawLower}_`)
      );
    };

    let purgedCount = 0;
    for (const key of Array.from(this.memoryCache.keys())) {
      if (matchesDrawWeightKey(key)) {
        this.memoryCache.delete(key);
        purgedCount++;
      }
    }

    if (CACHE_FLAGS.ENABLE_IDB) {
      try {
        const allKeys = await idbKeys();
        const keysToDelete = allKeys.filter(
          (k) => typeof k === "string" && matchesDrawWeightKey(k),
        ) as string[];
        if (keysToDelete.length > 0) {
          const { delMany } = await import("idb-keyval");
          await delMany(keysToDelete);
          purgedCount += keysToDelete.length;
        }
      } catch (e) {
        logger.warn(
          { drawName, error: e instanceof Error ? e.message : String(e) },
          "[CacheService] Targeted draw weight cache invalidation failed",
        );
      }
    }

    return purgedCount;
  }

  /**
   * Enregistre l'arrivée d'un nouveau tirage pour invalider à la volée le cache dépendant.
   */
  public async registerNewDraw(
    drawName: string,
    newTotalCount: number,
  ): Promise<void> {
    const oldCount = this.recentDrawCounts.get(drawName) || 0;
    if (newTotalCount > oldCount) {
      this.recentDrawCounts.set(drawName, newTotalCount);
      logger.debug(
        { drawName, newTotalCount },
        `[CacheService] New draw registered. Dependent caches will auto-invalidate on access.`
      );
    }
  }

  /**
   * Encapsule le calcul d'une fonction avec mise en cache transparente.
   * Empêche tout effet de "Cache Stampede" grâce à la déduplication des promesses en vol.
   */
  public async getOrCompute<T>(
    key: string,
    computeFn: () => Promise<T> | T,
    ttlMs: number = CACHE_TTL.MEDIUM,
    drawName?: string,
  ): Promise<T> {
    // 1. Accès ultra-rapide synchrone en mémoire L1 (< 0.1ms)
    const syncFast = this.getSync<T>(key, drawName);
    if (syncFast !== null) return syncFast;

    // 2. Accès asynchrone hiérarchisé (L1 / L2 IDB)
    const cached = await this.get<T>(key, drawName);
    if (cached !== null) return cached;

    // 3. Déduplication des calculs lourds en cours d'exécution
    if (this.pendingComputes.has(key)) {
      return this.pendingComputes.get(key)! as Promise<T>;
    }

    const computePromise = (async () => {
      try {
        const freshData = await computeFn();
        await this.set(key, freshData, ttlMs, drawName);
        return freshData;
      } finally {
        this.pendingComputes.delete(key);
      }
    })();

    this.pendingComputes.set(key, computePromise);
    return computePromise;
  }

  /**
   * Analyse de validité (Périssabilité temporelle et cohérence du nombre de tirages)
   */
  private isValid(entry: CacheEntry<any>, drawName?: string): boolean {
    if (Date.now() > entry.expiry) return false;

    if (drawName && entry.drawCountRef !== undefined) {
      const currentCount = this.recentDrawCounts.get(drawName);
      if (currentCount !== undefined && entry.drawCountRef < currentCount) {
        return false; // Donnée obsolète car un nouveau tirage a été enregistré
      }
    }
    return true;
  }

  public async clearAll(): Promise<void> {
    this.memoryCache.clear();
    this.pendingComputes.clear();
    if (CACHE_FLAGS.ENABLE_IDB) {
      await clear();
    }
  }

  public async delete(key: string): Promise<void> {
    this.memoryCache.delete(key);
    if (CACHE_FLAGS.ENABLE_IDB) {
      try {
        await del(key);
      } catch (e) {
        logger.warn({ key, error: e instanceof Error ? e.message : String(e) }, "[CacheService] Failed to delete IDB key");
      }
    }
  }

  /**
   * Collecteur de déchets du cache (Garbage Collection)
   */
  public async runGarbageCollection(): Promise<number> {
    let clearedCount = 0;

    // 1. Nettoyage mémoire
    for (const [key, entry] of this.memoryCache.entries()) {
      if (!this.isValid(entry)) {
        this.memoryCache.delete(key);
        clearedCount++;
      }
    }

    // 2. Nettoyage IndexedDB
    if (CACHE_FLAGS.ENABLE_IDB) {
      try {
        const allKeys = await idbKeys();
        const stringKeys = allKeys.filter(k => typeof k === 'string') as string[];
        
        if (stringKeys.length > 0) {
            const { getMany, delMany } = await import('idb-keyval');
            const values = await getMany(stringKeys);
            const keysToDelete: string[] = [];
            
            for (let i = 0; i < values.length; i++) {
                const entry = values[i];
                if (entry && !this.isValid(entry as CacheEntry<any>)) {
                    keysToDelete.push(stringKeys[i]);
                }
            }
            
            if (keysToDelete.length > 0) {
                await delMany(keysToDelete);
                clearedCount += keysToDelete.length;
            }
        }
      } catch (e) {
        logger.warn({ error: e instanceof Error ? e.message : String(e) }, "[CacheService] GC Error on IDB");
      }
    }

    logger.debug(
      { clearedCount },
      `[CacheService] Garbage Collection complete.`
    );
    return clearedCount;
  }

  /**
   * Permet la récupération groupée par domaine (comportement de table relationnelle locale)
   */
  public async getByDomain<T>(domain: string): Promise<T[]> {
    const prefix = `nexus_${domain}_`;
    const results: T[] = [];

    // Récupération mémoire L1
    for (const [key, entry] of this.memoryCache.entries()) {
      if (key.startsWith(prefix) && this.isValid(entry)) {
        results.push(entry.data as T);
      } else if (key.startsWith(prefix)) {
        this.memoryCache.delete(key);
      }
    }

    // Récupération IndexedDB L2 pour les clés non résidentes en mémoire vive
    if (CACHE_FLAGS.ENABLE_IDB) {
      try {
        const allKeys = await idbKeys();
        const domainKeys = allKeys.filter(
          (k) => typeof k === "string" && k.startsWith(prefix),
        ) as string[];

        const keysToFetch = domainKeys.filter(k => !this.memoryCache.has(k));
        if (keysToFetch.length > 0) {
            const { getMany, delMany } = await import('idb-keyval');
            const values = await getMany(keysToFetch);
            const keysToDelete: string[] = [];
            
            for (let i = 0; i < values.length; i++) {
                const entry = values[i] as CacheEntry<T> | undefined;
                if (entry && this.isValid(entry)) {
                    if (CACHE_FLAGS.ENABLE_MEMORY) this.memoryCache.set(keysToFetch[i], entry);
                    results.push(entry.data);
                } else if (entry) {
                    keysToDelete.push(keysToFetch[i]);
                }
            }
            if (keysToDelete.length > 0) {
                await delMany(keysToDelete);
            }
        }
      } catch (e) {
        logger.warn(
          { domain, error: e instanceof Error ? e.message : String(e) },
          "[CacheService] Failed retrieving domain from IDB",
        );
      }
    }
    return results;
  }

  /**
   * Purge automatique et complète de toutes les données simulées (zéro faux tirage).
   * Élimine tout tirage dont l'identifiant commence par 'deterministic-' tant en mémoire (L1)
   * que dans IndexedDB (L2).
   */
  public async purgeSyntheticDraws(): Promise<{ memoryPurged: number; idbPurged: number }> {
    let memoryPurged = 0;
    let idbPurged = 0;

    // 1. Purge Mémoire (L1)
    for (const [key, entry] of this.memoryCache.entries()) {
      if (Array.isArray(entry.data)) {
        const hasSynthetic = entry.data.some((d: any) => typeof d?.id === 'string' && d.id.startsWith('deterministic-'));
        if (hasSynthetic) {
          const filtered = entry.data.filter((d: any) => !(typeof d?.id === 'string' && d.id.startsWith('deterministic-')));
          if (filtered.length === 0) {
            this.memoryCache.delete(key);
          } else {
            entry.data = filtered;
          }
          memoryPurged++;
        }
      }
    }

    // 2. Purge IndexedDB (L2)
    if (CACHE_FLAGS.ENABLE_IDB) {
      try {
        const allKeys = await idbKeys();
        const stringKeys = allKeys.filter(k => typeof k === 'string') as string[];
        if (stringKeys.length > 0) {
          const { getMany, setMany, delMany } = await import('idb-keyval');
          const values = await getMany(stringKeys);
          const keysToDelete: string[] = [];
          const entriesToUpdate: [string, any][] = [];

          for (let i = 0; i < values.length; i++) {
            const raw = values[i];
            const k = stringKeys[i];
            if (!raw) continue;

            // Format standard CacheEntry ou tableau direct
            const data = (raw as any)?.data ?? raw;
            if (Array.isArray(data)) {
              const hasSynthetic = data.some((d: any) => typeof d?.id === 'string' && d.id.startsWith('deterministic-'));
              if (hasSynthetic) {
                const filtered = data.filter((d: any) => !(typeof d?.id === 'string' && d.id.startsWith('deterministic-')));
                if (filtered.length === 0) {
                  keysToDelete.push(k);
                } else {
                  if ((raw as any)?.data) {
                    (raw as any).data = filtered;
                    entriesToUpdate.push([k, raw]);
                  } else {
                    entriesToUpdate.push([k, filtered]);
                  }
                }
                idbPurged++;
              }
            }
          }

          if (keysToDelete.length > 0) {
            await delMany(keysToDelete);
          }
          if (entriesToUpdate.length > 0) {
            await setMany(entriesToUpdate);
          }
        }
      } catch (e) {
        logger.warn(
          { error: e instanceof Error ? e.message : String(e) },
          "[CacheService] Erreur lors de la purge IDB des tirages synthétiques",
        );
      }
    }

    if (memoryPurged > 0 || idbPurged > 0) {
      logger.info({ memoryPurged, idbPurged }, `[CacheService] Purge des tirages simulés complétée.`);
    }

    return { memoryPurged, idbPurged };
  }
}

export const globalCache = new CacheService();
