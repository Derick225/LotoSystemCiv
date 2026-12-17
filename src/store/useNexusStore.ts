import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { idbStorage } from "./idbStorage";
import {
  AlgoWeights,
  Prediction,
  SmartInsight,
  OracleVocalContext,
  DrawResult,
  AnalyticsData,
  CalibrationData,
  SpectralMetric,
  FractalMetric,
  VolatilityMetric,
  GameRegime,
  NumberRegularity,
  SymbioticContext,
  NeuralFeedbackLog,
  PredictionSourceModule,
} from "../types";
import { getNextScheduledDraw, fetchResults, syncHistoryToRustStore } from "../services/lotteryService";
import { normalizeDrawName } from "../constants";
import {
  getAlgoWeights,
  sanitizeWeightsForDraw,
  areWeightsEquivalent,
} from "../services/prediction/weightsManager";
import { registerWeightSyncHandler } from "../services/prediction/weightSyncBridge";
import {
  getFeatureFlags,
  registerFeatureFlagSyncHandler,
  saveFeatureFlags,
} from "../services/prediction/featureFlags";
import { EmpiricalCalibration } from "../shared/prediction.types";
import {
  resolveUnifiedEngineConfig,
  type UnifiedEngineInferenceConfig,
} from "../services/prediction/engineConfig";

interface NexusState {
  // UI State
  drawName: string;
  currentDrawName: string;
  inspectingNumber: number | null;
  hoveredNumber: number | null;
  activeMainTab: string;
  activeSubTab: string | null;
  isFocusMode: boolean;

  // Settings & Config
  globalWeights: AlgoWeights;
  isForensicOptimized: boolean;
  isAutonomousAgentActive: boolean;
  lastProcessedAutonomousDrawByDraw: Record<string, string>;
  agentLogs: {
    id: string;
    timestamp: Date;
    action: string;
    type: "SCAN" | "AUTOTUNE" | "WARNING" | "OVERRIDE" | "META";
    impact?: string;
  }[];
  neuralFeedbackLogs: NeuralFeedbackLog[];
  vocalContext: OracleVocalContext | null;
  useCloudEngine: boolean;
  useSpatioTemporalHawkes: boolean;
  adversarialMode: boolean;
  temporalDepth: number;
  // Posture stratégique connectée aux paramètres d'inférence (auto = thermodynamique adaptatif)
  activeStrategicPosture: "auto" | "balance" | "safe" | "growth";
  forcedOutsiderCount: number | null;

  // Data State
  history: DrawResult[];
  stats: { number: number; count: number }[];
  gaps: { number: number; gap: number }[];

  // Analytics State
  spectral: SpectralMetric[];
  wavelet: any[];
  fractal: FractalMetric[];
  volatility: VolatilityMetric | null;
  regime: GameRegime | null;
  correlationMatrix: Record<number, { affinities: Record<number, number> }>;
  regularity: NumberRegularity[];
  symbioticContext: SymbioticContext | null;

  // Engine State
  lastPrediction: Prediction | null;
  smartInsights: SmartInsight[];
  calibration: CalibrationData | null;
  empiricalCalibration: EmpiricalCalibration | null;
  loading: boolean;
  pendingCombinationPool: {
    drawName: string;
    primary: number[];
    secondary: number[];
    sourceLabel?: string;
    timestamp: number;
  } | null;

  // Actions
  setDrawName: (name: string) => void;
  setInspectingNumber: (num: number | null) => void;
  setHoveredNumber: (num: number | null) => void;
  setFocusMode: (focus: boolean) => void;
  setPendingCombinationPool: (
    payload: {
      drawName: string;
      primary: number[];
      secondary: number[];
      sourceLabel?: string;
      timestamp: number;
    } | null,
  ) => void;
  navigateToModule: (mainTab: string, subTab?: string | null) => void;
  setGlobalWeights: (weights: AlgoWeights, targetDrawName?: string) => void;
  setForensicOptimized: (opt: boolean) => void;
  setAutonomousAgentActive: (active: boolean) => void;
  markAutonomousDrawProcessed: (drawName: string, signature: string) => void;
  addAgentLog: (log: {
    id: string;
    timestamp: Date;
    action: string;
    type: "SCAN" | "AUTOTUNE" | "WARNING" | "OVERRIDE" | "META";
    impact?: string;
  }) => void;
  addNeuralFeedbackLogs: (logs: NeuralFeedbackLog[]) => void;
  setVocalContext: (ctx: OracleVocalContext | null) => void;
  setUseCloudEngine: (useCloud: boolean) => void;
  setUseSpatioTemporalHawkes: (use: boolean) => void;
  setAdversarialMode: (adversarial: boolean) => void;
  setTemporalDepth: (depth: number) => void;
  setStrategicPosture: (posture: "auto" | "balance" | "safe" | "growth") => void;
  setForcedOutsiderCount: (count: number | null) => void;
  setLastPrediction: (pred: Prediction | null) => void;
  setActivePrediction: (
    pred: Prediction | null,
    meta?: { sourceModule?: PredictionSourceModule; sourceLabel?: string },
  ) => void;
  setSmartInsights: (insights: SmartInsight[]) => void;
  setCalibration: (cal: CalibrationData | null) => void;
  setEmpiricalCalibration: (cal: EmpiricalCalibration) => void;

  // Engine Actions
  setHistoryData: (
    history: DrawResult[],
    stats: { number: number; count: number }[],
    gaps: { number: number; gap: number }[],
  ) => void;
  setAnalyticsData: (analytics: AnalyticsData) => void;
  setLoading: (loading: boolean) => void;
  refreshData: (name: string, force?: boolean) => Promise<void>;
  updateGlobalWeights: (
    weights: AlgoWeights,
    targetDrawName?: string,
  ) => Promise<void>;
  refresh: () => Promise<void>;
  resetInfrastructure: () => void;
  initialize: () => void;
}

export const useNexusStore = create<NexusState>()(
  persist(
    (set, get) => ({
      drawName: "",
      currentDrawName: "",
      inspectingNumber: null,
      hoveredNumber: null,
      activeMainTab: "Flux",
      activeSubTab: null,
      isFocusMode: false,

      globalWeights: {} as AlgoWeights, // Will be initialized by initialize or getAlgoWeights
      isForensicOptimized: false,
      isAutonomousAgentActive: typeof window !== "undefined" && window.localStorage && window.localStorage.getItem("nexus_enable_bg_autolearn") === "true" ? true : false,
      lastProcessedAutonomousDrawByDraw: {},
      useSpatioTemporalHawkes: false,
      adversarialMode: getFeatureFlags().adversarialMode,
      agentLogs: [],
      neuralFeedbackLogs: [],
      vocalContext: null,
      useCloudEngine: false,
      temporalDepth: 100,
      activeStrategicPosture: "balance",
      forcedOutsiderCount: 1,

      history: [],
      stats: [],
      gaps: [],

      spectral: [],
      wavelet: [],
      fractal: [],
      volatility: null,
      regime: null,
      correlationMatrix: {},
      regularity: [],
      symbioticContext: null,

      lastPrediction: null,
      smartInsights: [],
      calibration: null,
      empiricalCalibration: null,
      loading: true,
      pendingCombinationPool: null,

      initialize: async () => {
        // Safety boot check
        if (
          typeof window !== "undefined" &&
          window.localStorage.getItem("nexus_safety_boot") === "true"
        ) {
          window.localStorage.removeItem("nexus_safety_boot");
          console.warn(
            "Nexus s'est réinitialisé en mode de sécurité pour contourner une corruption de cache.",
          );
        }

        // Purge automatique et immédiate des tirages simulés résiduels de la mémoire du store
        const currentHist = get().history || [];
        const cleanHist = currentHist.filter(d => !d.id?.startsWith('deterministic-'));
        if (cleanHist.length !== currentHist.length) {
          set({ history: cleanHist });
        }

        // Garbage Collection du cache et purge des tirages synthétiques
        const runGcWhenIdle = () => {
          import("../services/cache/CacheService")
            .then(({ globalCache }) => {
              globalCache.purgeSyntheticDraws();
              globalCache.runGarbageCollection();
            })
            .catch((e) => console.warn("Garbage collection skipped:", e));
        };
        if (typeof window !== "undefined") {
          const ric = (window as unknown as {
            requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
          }).requestIdleCallback;
          if (ric) ric(runGcWhenIdle, { timeout: 2000 });
          else setTimeout(runGcWhenIdle, 1000);
        }

        // Écouter l'hydratation cloud et les mises à jour de poids pour forcer le store à se synchroniser
        if (
          typeof window !== "undefined" &&
          !(window as any).__NEXUS_SYNC_REGISTERED__
        ) {
          (window as any).__NEXUS_SYNC_REGISTERED__ = true;
          window.addEventListener("PREFERENCES_HYDRATED", async () => {
            try {
              await useNexusStore.persist.rehydrate();
              const currentDraw = useNexusStore.getState().drawName;
              if (currentDraw) {
                const weights = await getAlgoWeights(currentDraw);
                set({ globalWeights: weights });
              }
            } catch (e) {
              console.error(
                "Failed to rehydrate NexusStore on cloud hydration:",
                e,
              );
            }
          });

          window.addEventListener("NEXUS_WEIGHTS_UPDATED", (e: any) => {
            const currentDraw = useNexusStore.getState().drawName;
            if (
              e?.detail?.drawName &&
              currentDraw &&
              normalizeDrawName(e.detail.drawName) === normalizeDrawName(currentDraw) &&
              e?.detail?.weights
            ) {
              const currentWeights = useNexusStore.getState().globalWeights;
              if (!areWeightsEquivalent(currentWeights, e.detail.weights)) {
                set({ globalWeights: e.detail.weights });
              }
            }
          });

          window.addEventListener("OPTIMIZED_WEIGHTS_APPLIED", (e: any) => {
            if (e?.detail?.isRetroactive) return;
            const currentDraw = useNexusStore.getState().drawName;
            if (
              e?.detail?.drawName &&
              currentDraw &&
              normalizeDrawName(e.detail.drawName) === normalizeDrawName(currentDraw) &&
              e?.detail?.appliedWeights
            ) {
              const currentWeights = useNexusStore.getState().globalWeights;
              if (!areWeightsEquivalent(currentWeights, e.detail.appliedWeights)) {
                set({ globalWeights: e.detail.appliedWeights });
              }
            }
          });

          window.addEventListener("NEXUS_NEURAL_FEEDBACK_LOGS", (e: any) => {
            const logs = e?.detail?.logs;
            if (Array.isArray(logs) && logs.length > 0) {
              useNexusStore.getState().addNeuralFeedbackLogs(logs);
            }
          });
        }

        const nextDraw = getNextScheduledDraw();
        const currentDraw = get().drawName;
        
        if (!currentDraw && nextDraw) {
          set({ drawName: nextDraw.name, currentDrawName: nextDraw.name });

          // On initialise aussi les poids si le store est vide
          const { globalWeights } = get();
          if (Object.keys(globalWeights).length === 0) {
            const weights = await getAlgoWeights(nextDraw.name);
            set({ globalWeights: weights });
          }
        } else if (currentDraw) {
          // Si on a déjà un tirage actif, on s'assure de charger ses poids s'ils sont vides
          const { globalWeights } = get();
          if (Object.keys(globalWeights).length === 0) {
            const weights = await getAlgoWeights(currentDraw);
            set({ globalWeights: weights });
          }
        }
      },

      setDrawName: (name) => {
        const prevDraw = get().drawName;
        const currentPred = get().lastPrediction;
        const drawChanged = normalizeDrawName(name) !== normalizeDrawName(prevDraw);
        const predMismatched =
          Boolean(currentPred?.drawName) &&
          normalizeDrawName(currentPred!.drawName!) !== normalizeDrawName(name);
        set({
          drawName: name,
          currentDrawName: name,
          ...(drawChanged || predMismatched ? { lastPrediction: null } : {}),
          ...(drawChanged
            ? {
                history: [],
                stats: [],
                gaps: [],
                spectral: [],
                wavelet: [],
                fractal: [],
                volatility: null,
                regime: null,
                correlationMatrix: {},
                regularity: [],
                symbioticContext: null,
                smartInsights: [],
                calibration: null,
                empiricalCalibration: null,
              }
            : {}),
        });
        if (name) {
          getAlgoWeights(name).then((weights) => {
            if (normalizeDrawName(get().drawName) === normalizeDrawName(name)) {
              set({ globalWeights: weights });
            }
          }).catch(() => {});
        }
      },
      markAutonomousDrawProcessed: (name, signature) => {
        const normalized = (name || "").trim().toUpperCase();
        if (!normalized || !signature) return;
        set((state) => ({
          lastProcessedAutonomousDrawByDraw: {
            ...state.lastProcessedAutonomousDrawByDraw,
            [normalized]: signature,
          },
        }));
      },
      setInspectingNumber: (num) => set({ inspectingNumber: num }),
      setHoveredNumber: (num) => set({ hoveredNumber: num }),
      setFocusMode: (focus) => set({ isFocusMode: focus }),
      setPendingCombinationPool: (payload) => set({ pendingCombinationPool: payload }),
      navigateToModule: (mainTab, subTab = null) => {
        const raw = (mainTab || "").trim();
        const lower = raw.toLowerCase();
        let targetMain = raw;
        let targetSub = subTab;

        if (lower === "flux" || lower === "history" || lower === "data") {
          targetMain = "Flux";
        } else if (lower === "signaux" || lower === "signals" || lower === "ensemble" || lower === "stats") {
          targetMain = "Signaux";
          if (lower === "stats" && !targetSub) targetSub = "stats";
        } else if (lower === "topologie" || lower === "topology" || lower === "geometry") {
          targetMain = "Topologie";
        } else if (lower === "combinations" || lower === "covering" || lower === "kernel") {
          targetMain = "Topologie";
          if (!targetSub) targetSub = lower === "kernel" ? "python" : "combinations";
        } else if (
          lower === "oracle" ||
          lower === "predictive" ||
          lower === "prediction" ||
          lower === "predictions" ||
          lower === "inference" ||
          lower === "intelligence"
        ) {
          targetMain = "Oracle";
          if (lower === "intelligence" && !targetSub) {
            targetSub = "strategic";
          } else if ((lower === "prediction" || lower === "predictions" || lower === "inference") && !targetSub) {
            targetSub = "prediction";
          }
        } else if (lower === "simulation" || lower === "backtest" || lower === "replay") {
          targetMain = "Simulation";
          if (lower === "replay" && !targetSub) targetSub = "replay";
        } else if (lower === "forensic" || lower === "audit" || lower === "autopsy") {
          targetMain = "Forensic";
        } else if (lower === "genomique" || lower === "genomic") {
          targetMain = "Forensic";
          if (!targetSub) targetSub = "dna";
        } else if (lower === "dnahistory" || lower === "dna" || lower === "dna_history") {
          targetMain = "Forensic";
          targetSub = "history_dna";
        } else if (lower === "admin") {
          targetMain = "admin";
          const subLower = (targetSub || "").trim().toLowerCase();
          if (subLower === "tuning") targetSub = "fusion";
          else if (subLower === "telemetry") targetSub = "database";
        }

        set({ activeMainTab: targetMain, activeSubTab: targetSub });
      },
      setGlobalWeights: (weights, targetDrawName) => {
        const currentDraw = get().drawName;
        const effectiveDraw = targetDrawName || currentDraw;
        const historySnapshot = get().history || [];
        const sanitized = effectiveDraw
          ? sanitizeWeightsForDraw(effectiveDraw, weights, historySnapshot)
          : weights;
        if (
          !targetDrawName ||
          (currentDraw && normalizeDrawName(targetDrawName) === normalizeDrawName(currentDraw))
        ) {
          const prev = get().globalWeights;
          if (!areWeightsEquivalent(prev, sanitized)) {
            set({ globalWeights: sanitized });
          }
        }
        if (effectiveDraw) {
          import("../services/prediction/optimizationController")
            .then(({ applyOptimizedWeights }) =>
              applyOptimizedWeights({
                drawName: effectiveDraw,
                weights: sanitized,
                origin: "MANUAL_CALIBRATION",
                allowCriticalDrift: true,
                history: historySnapshot,
                causalAuditTrail: [`Mise à jour transactionnelle des poids via store (${effectiveDraw})`],
                reason: "Mise à jour manuelle des poids (store Nexus)",
              })
            )
            .catch((err) => {
              console.error("Failed to commit global weights transaction:", err);
            });
        }
      },
      setForensicOptimized: (opt) => set({ isForensicOptimized: opt }),
      setAutonomousAgentActive: (active) => {
        if (typeof window !== "undefined" && window.localStorage) {
          window.localStorage.setItem("nexus_enable_bg_autolearn", active ? "true" : "false");
        }
        set({ isAutonomousAgentActive: active });
      },
      addAgentLog: (log) =>
        set((s) => ({ agentLogs: [log, ...s.agentLogs].slice(0, 15) })),
      addNeuralFeedbackLogs: (logs) =>
        set((s) => ({
          neuralFeedbackLogs: [...logs, ...s.neuralFeedbackLogs].slice(0, 100),
        })),
      setVocalContext: (ctx) => set({ vocalContext: ctx }),
      setUseCloudEngine: (useCloud) => set({ useCloudEngine: useCloud }),
      setUseSpatioTemporalHawkes: (use) => set({ useSpatioTemporalHawkes: use }),
      setAdversarialMode: (adversarial) => {
        const nextVal = Boolean(adversarial);
        if (get().adversarialMode !== nextVal) {
          set({ adversarialMode: nextVal });
        }
        if (getFeatureFlags().adversarialMode !== nextVal) {
          saveFeatureFlags({ adversarialMode: nextVal }).catch(() => {});
        }
      },
      setTemporalDepth: (depth) => set({ temporalDepth: depth }),
      setStrategicPosture: (posture) => {
        const forcedOutsider =
          posture === "auto"
            ? null
            : posture === "safe"
              ? 0
              : posture === "growth"
                ? 2
                : 1;
        set({ activeStrategicPosture: posture, forcedOutsiderCount: forcedOutsider });
      },
      setForcedOutsiderCount: (count) => {
        if (count === null) {
          set({ forcedOutsiderCount: null, activeStrategicPosture: "auto" });
          return;
        }
        const clamped = Math.max(0, Math.min(5, Math.round(count)));
        const inferredPosture: "balance" | "safe" | "growth" =
          clamped === 0 ? "safe" : clamped >= 2 ? "growth" : "balance";
        set({
          forcedOutsiderCount: clamped,
          activeStrategicPosture: inferredPosture,
        });
      },
      setLastPrediction: (pred) => {
        if (pred && pred.drawName) {
          const activeDraw = get().drawName;
          if (
            activeDraw &&
            normalizeDrawName(pred.drawName) !== normalizeDrawName(activeDraw)
          ) {
            return;
          }
        }
        set({ lastPrediction: pred });
      },
      setActivePrediction: (pred, meta) => {
        if (!pred) {
          set({ lastPrediction: null });
          return;
        }
        const activeDraw = get().drawName;
        const resolvedDrawName = pred.drawName || activeDraw;
        if (
          activeDraw &&
          resolvedDrawName &&
          normalizeDrawName(resolvedDrawName) !== normalizeDrawName(activeDraw)
        ) {
          return;
        }
        const enriched: Prediction = {
          ...pred,
          ...(resolvedDrawName ? { drawName: resolvedDrawName } : {}),
          ...(meta?.sourceModule
            ? { sourceModule: meta.sourceModule }
            : pred.sourceModule
              ? {}
              : { sourceModule: "oracle_base" }),
          ...(meta?.sourceLabel
            ? { sourceLabel: meta.sourceLabel }
            : {}),
        };
        set({ lastPrediction: enriched });
      },
      setSmartInsights: (insights) => set({ smartInsights: insights }),
      setCalibration: (cal) => set({ calibration: cal }),
      setEmpiricalCalibration: (cal) => set({ empiricalCalibration: cal }),

      setHistoryData: (history, stats, gaps) => {
        syncHistoryToRustStore(history, get().drawName);
        set({ history, stats, gaps });
      },
      setAnalyticsData: (analytics) =>
        set({
          spectral: analytics?.spectral || [],
          fractal: analytics?.fractal || [],
          volatility: analytics?.volatility || null,
          regime: analytics?.regime || null,
          correlationMatrix: analytics?.correlationMatrix || {},
          regularity: analytics?.regularity || [],
          symbioticContext: analytics?.symbioticContext || null,
        }),
      setLoading: (loading) => set({ loading }),

      refreshData: async (name, force) => {
        const prevDraw = get().drawName;
        const currentPred = get().lastPrediction;
        const drawChanged = normalizeDrawName(name) !== normalizeDrawName(prevDraw);
        const predMismatched =
          Boolean(currentPred?.drawName) &&
          normalizeDrawName(currentPred!.drawName!) !== normalizeDrawName(name);
        set({
          loading: true,
          drawName: name,
          currentDrawName: name,
          ...(drawChanged || predMismatched ? { lastPrediction: null } : {}),
          ...(drawChanged
            ? {
                history: [],
                stats: [],
                gaps: [],
                spectral: [],
                wavelet: [],
                fractal: [],
                volatility: null,
                regime: null,
                correlationMatrix: {},
                regularity: [],
                symbioticContext: null,
                smartInsights: [],
                calibration: null,
                empiricalCalibration: null,
              }
            : {}),
        });
        try {
          const { data } = await fetchResults(name, force);
          const historyData = data || [];
          
          const counts: Record<number, number> = {};
          historyData.forEach((d) =>
            (d.gagnants || []).forEach((n) => {
              if (n >= 1 && n <= 90) counts[n] = (counts[n] || 0) + 1;
            })
          );
          const stats = Object.entries(counts)
            .map(([n, c]) => ({ number: Number(n), count: c }))
            .sort((a, b) => b.count - a.count);

          // Calcul continu optimisé des écarts en une seule passe O(N) au lieu de 90 x N
          const gaps: { number: number; gap: number }[] = [];
          const foundNumbers = new Set<number>();
          const gapLookup = new Int32Array(91);
          for (let i = 1; i <= 90; i++) {
            gapLookup[i] = historyData.length;
          }

          for (let d = 0; d < historyData.length; d++) {
            const gagnants = historyData[d].gagnants || [];
            for (let g = 0; g < gagnants.length; g++) {
              const num = gagnants[g];
              if (num >= 1 && num <= 90 && !foundNumbers.has(num)) {
                foundNumbers.add(num);
                gapLookup[num] = d;
              }
            }
            if (foundNumbers.size === 90) break;
          }

          for (let i = 1; i <= 90; i++) {
            gaps.push({ number: i, gap: gapLookup[i] });
          }

          // Synchronisation immédiate zéro-copie avec le store natif Rust/WASM
          syncHistoryToRustStore(historyData, name);

          set({ history: historyData, stats, gaps });
        } catch (error) {
          console.error("Failed to refresh data:", error);
        } finally {
          set({ loading: false });
        }
      },
      updateGlobalWeights: async (weights, targetDrawName) => {
        const currentDraw = get().drawName;
        const nameToSave = targetDrawName || currentDraw;
        const historySnapshot = get().history || [];
        if (!nameToSave) return;
        const sanitized = sanitizeWeightsForDraw(nameToSave, weights, historySnapshot);
        if (currentDraw && normalizeDrawName(nameToSave) === normalizeDrawName(currentDraw)) {
          if (!areWeightsEquivalent(get().globalWeights, sanitized)) {
            set({ globalWeights: sanitized });
          }
        }
        try {
          const { applyOptimizedWeights } = await import("../services/prediction/optimizationController");
          await applyOptimizedWeights({
            drawName: nameToSave,
            weights: sanitized,
            origin: "MANUAL_CALIBRATION",
            allowCriticalDrift: true,
            history: historySnapshot,
            causalAuditTrail: [`Mise à jour transactionnelle des poids via store (${nameToSave})`],
            reason: "Mise à jour manuelle des poids (store Nexus)",
          });
        } catch (error) {
          console.error("Failed to commit algo weights transaction:", error);
        }
      },
      refresh: async () => {
        const { drawName } = get();
        await get().refreshData(drawName, true);
      },
      resetInfrastructure: () => {
        if (typeof window !== "undefined") {
          import("idb-keyval").then(({ clear }) => {
            clear();
            window.localStorage.removeItem("nexus_safety_boot");
            window.localStorage.removeItem("nexus-storage"); // Keep this just in case old data exists
            window.localStorage.setItem("nexus-cloud-disabled", "true");
            window.location.reload();
          });
        }
      },
    }),
    {
      name: "nexus-storage",
      version: 2,
      partialize: (state) => ({
        globalWeights: state.globalWeights,
        drawName: state.drawName,
        useCloudEngine: state.useCloudEngine,
        temporalDepth: state.temporalDepth,
        adversarialMode: state.adversarialMode,
        activeStrategicPosture: state.activeStrategicPosture,
        forcedOutsiderCount: state.forcedOutsiderCount,
        lastProcessedAutonomousDrawByDraw: state.lastProcessedAutonomousDrawByDraw,
      }),
      storage:
        typeof window !== "undefined"
          ? createJSONStorage(() => idbStorage)
          : createJSONStorage(() => ({
              getItem: () => null,
              setItem: () => {},
              removeItem: () => {},
            })),
    },
  ),
);

registerWeightSyncHandler(({ drawName, appliedWeights, isRetroactive }) => {
  if (isRetroactive || !drawName) return;
  const state = useNexusStore.getState();
  if (state.drawName && normalizeDrawName(state.drawName) === normalizeDrawName(drawName)) {
    if (!areWeightsEquivalent(state.globalWeights, appliedWeights)) {
      useNexusStore.setState({ globalWeights: appliedWeights });
    }
  }
});

registerFeatureFlagSyncHandler((flags) => {
  const state = useNexusStore.getState();
  if (state.adversarialMode !== flags.adversarialMode) {
    useNexusStore.setState({ adversarialMode: flags.adversarialMode });
  }
});

// --- ATOMIC SELECTORS FOR SUB-TABS AND COMPONENTS ---
// State selectors
export const useNexusDrawName = () => useNexusStore((s) => s.drawName);
export const useNexusCurrentDrawName = () => useNexusStore((s) => s.currentDrawName);
export const useNexusInspectingNumber = () => useNexusStore((s) => s.inspectingNumber);
export const useNexusHoveredNumber = () => useNexusStore((s) => s.hoveredNumber);
export const useNexusActiveMainTab = () => useNexusStore((s) => s.activeMainTab);
export const useNexusActiveSubTab = () => useNexusStore((s) => s.activeSubTab);
export const useNexusIsFocusMode = () => useNexusStore((s) => s.isFocusMode);

// Config & Settings selectors
export const useNexusGlobalWeights = () => useNexusStore((s) => s.globalWeights);
export const useNexusIsForensicOptimized = () => useNexusStore((s) => s.isForensicOptimized);
export const useNexusIsAutonomousAgentActive = () => useNexusStore((s) => s.isAutonomousAgentActive);
export const useNexusLastProcessedAutonomousDraws = () =>
  useNexusStore((s) => s.lastProcessedAutonomousDrawByDraw);
export const useNexusAgentLogs = () => useNexusStore((s) => s.agentLogs);
export const useNexusNeuralFeedbackLogs = () => useNexusStore((s) => s.neuralFeedbackLogs);
export const useNexusVocalContext = () => useNexusStore((s) => s.vocalContext);
export const useNexusUseCloudEngine = () => useNexusStore((s) => s.useCloudEngine);
export const useNexusUseSpatioTemporalHawkes = () => useNexusStore((s) => s.useSpatioTemporalHawkes);
export const useNexusAdversarialMode = () => useNexusStore((s) => s.adversarialMode);
export const useNexusTemporalDepth = () => useNexusStore((s) => s.temporalDepth);
export const useNexusStrategicPosture = () => useNexusStore((s) => s.activeStrategicPosture);
export const useNexusForcedOutsiderCount = () => useNexusStore((s) => s.forcedOutsiderCount);

// Data selectors
export const useNexusHistory = () => useNexusStore((s) => s.history);
export const useNexusStats = () => useNexusStore((s) => s.stats);
export const useNexusGaps = () => useNexusStore((s) => s.gaps);

// Analytics selectors
export const useNexusSpectral = () => useNexusStore((s) => s.spectral);
export const useNexusWavelet = () => useNexusStore((s) => s.wavelet);
export const useNexusFractal = () => useNexusStore((s) => s.fractal);
export const useNexusVolatility = () => useNexusStore((s) => s.volatility);
export const useNexusRegime = () => useNexusStore((s) => s.regime);
export const useNexusCorrelationMatrix = () => useNexusStore((s) => s.correlationMatrix);
export const useNexusRegularity = () => useNexusStore((s) => s.regularity);
export const useNexusSymbioticContext = () => useNexusStore((s) => s.symbioticContext);

// Engine selectors
export const useNexusLastPrediction = () => useNexusStore((s) => s.lastPrediction);
export const useNexusSmartInsights = () => useNexusStore((s) => s.smartInsights);
export const useNexusCalibration = () => useNexusStore((s) => s.calibration);
export const useNexusEmpiricalCalibration = () => useNexusStore((s) => s.empiricalCalibration);
export const useNexusLoading = () => useNexusStore((s) => s.loading);

// Actions selectors
export const useNexusActions = () =>
  useNexusStore((s) => ({
    setDrawName: s.setDrawName,
    setInspectingNumber: s.setInspectingNumber,
    setHoveredNumber: s.setHoveredNumber,
    setFocusMode: s.setFocusMode,
    navigateToModule: s.navigateToModule,
    setGlobalWeights: s.setGlobalWeights,
    setForensicOptimized: s.setForensicOptimized,
    setAutonomousAgentActive: s.setAutonomousAgentActive,
    markAutonomousDrawProcessed: s.markAutonomousDrawProcessed,
    addAgentLog: s.addAgentLog,
    addNeuralFeedbackLogs: s.addNeuralFeedbackLogs,
    setVocalContext: s.setVocalContext,
    setUseCloudEngine: s.setUseCloudEngine,
    setUseSpatioTemporalHawkes: s.setUseSpatioTemporalHawkes,
    setAdversarialMode: s.setAdversarialMode,
    setTemporalDepth: s.setTemporalDepth,
    setStrategicPosture: s.setStrategicPosture,
    setForcedOutsiderCount: s.setForcedOutsiderCount,
    setLastPrediction: s.setLastPrediction,
    setActivePrediction: s.setActivePrediction,
    setSmartInsights: s.setSmartInsights,
    setCalibration: s.setCalibration,
    setEmpiricalCalibration: s.setEmpiricalCalibration,
    setHistoryData: s.setHistoryData,
    setAnalyticsData: s.setAnalyticsData,
    setLoading: s.setLoading,
    refreshData: s.refreshData,
    updateGlobalWeights: s.updateGlobalWeights,
    refresh: s.refresh,
    resetInfrastructure: s.resetInfrastructure,
  }));

export const getUnifiedEngineConfigSnapshot = (): UnifiedEngineInferenceConfig => {
  const state = useNexusStore.getState();
  return resolveUnifiedEngineConfig({
    temporalDepth: state.temporalDepth,
    isForensicOptimized: state.isForensicOptimized,
    useSpatioTemporalHawkes: state.useSpatioTemporalHawkes,
    adversarialMode: state.adversarialMode,
    forcedOutsiderCount: state.forcedOutsiderCount,
    useCloudEngine: state.useCloudEngine,
  });
};

export const useUnifiedEngineConfig = (): UnifiedEngineInferenceConfig => {
  const temporalDepth = useNexusStore((s) => s.temporalDepth);
  const isForensicOptimized = useNexusStore((s) => s.isForensicOptimized);
  const useSpatioTemporalHawkes = useNexusStore((s) => s.useSpatioTemporalHawkes);
  const adversarialMode = useNexusStore((s) => s.adversarialMode);
  const forcedOutsiderCount = useNexusStore((s) => s.forcedOutsiderCount);
  const useCloudEngine = useNexusStore((s) => s.useCloudEngine);

  return resolveUnifiedEngineConfig({
    temporalDepth,
    isForensicOptimized,
    useSpatioTemporalHawkes,
    adversarialMode,
    forcedOutsiderCount,
    useCloudEngine,
  });
};

