import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { useShallow } from "zustand/react/shallow";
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
  ActiveGenomicProfile,
  GenomicInoculationMode,
  GenomicPresetId,
} from "../types";
import { getNextScheduledDraw, fetchResults, syncHistoryToRustStore } from "../services/lotteryService";
import { normalizeDrawName } from "../constants";
import {
  getAlgoWeights,
  saveAlgoWeights,
  normalizeWeights,
} from "../services/prediction/weightsManager";
import { AlgoKey, EmpiricalCalibration } from "../shared/prediction.types";
import type { TransitionScope } from "../services/interDrawTransitionMatrix";
import {
  applyGenomicInoculation,
  buildBaselineGenomicProfile,
  detectAndSynthesizeGenomicProfile,
} from "../services/prediction/genomicPipelineService";
import { purifyHistoryForDraw } from "../utils/arrayUtils";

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
  temporalDepth: number;
  // Portée de la matrice de transition inter-tirages 90×90 (partagée entre onglets, persistée)
  interDrawMatrixScope: TransitionScope;
  // Posture stratégique connectée aux paramètres d'inférence (Zéro paramètre décoratif)
  activeStrategicPosture: "balance" | "safe" | "growth";
  forcedOutsiderCount: number;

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

  // Genomic & DNA Proof-Guard State (strictly isolated per draw key)
  genomicProfilesByDraw: Record<string, ActiveGenomicProfile>;
  genomicLoadingByDraw: Record<string, boolean>;
  genomicRefreshToken: number;

  // Actions
  setDrawName: (name: string) => void;
  setInspectingNumber: (num: number | null) => void;
  setHoveredNumber: (num: number | null) => void;
  setFocusMode: (focus: boolean) => void;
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
  setTemporalDepth: (depth: number) => void;
  setInterDrawMatrixScope: (scope: TransitionScope) => void;
  setStrategicPosture: (posture: "balance" | "safe" | "growth") => void;
  setForcedOutsiderCount: (count: number) => void;
  setLastPrediction: (pred: Prediction | null) => void;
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

  // Genomic Pipeline Actions
  refreshGenomicProfile: (
    targetDrawName?: string,
    options?: { applyWeightsThroughProofGuard?: boolean; force?: boolean },
  ) => Promise<ActiveGenomicProfile | null>;
  inoculateGenomicProfile: (options: {
    drawName?: string;
    mode: GenomicInoculationMode;
    presetId?: GenomicPresetId;
    selectedGeneKeys?: AlgoKey[];
    selectedCodonIds?: string[];
    persistToGlobalWeights?: boolean;
  }) => ActiveGenomicProfile | null;
  resetGenomicProfileToAuto: (targetDrawName?: string) => ActiveGenomicProfile | null;
  applyProvenGenomicWeightsToEngine: (targetDrawName?: string) => Promise<void>;
}

let latestRefreshSeq = 0;
let latestDrawWeightsSeq = 0;
const genomicSeqByDraw: Record<string, number> = {};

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
      agentLogs: [],
      neuralFeedbackLogs: [],
      vocalContext: null,
      useCloudEngine: false,
      temporalDepth: 100,
      interDrawMatrixScope: "NETWORK",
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
      genomicProfilesByDraw: {},
      genomicLoadingByDraw: {},
      genomicRefreshToken: 0,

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
            if (e?.detail?.drawName === currentDraw && e?.detail?.weights) {
              const currentWeights = useNexusStore.getState().globalWeights;
              if (JSON.stringify(currentWeights) !== JSON.stringify(e.detail.weights)) {
                set({ globalWeights: e.detail.weights });
              }
            }
          });

          window.addEventListener("OPTIMIZED_WEIGHTS_APPLIED", (e: any) => {
            const currentDraw = useNexusStore.getState().drawName;
            if (e?.detail?.drawName === currentDraw && e?.detail?.appliedWeights) {
              const currentWeights = useNexusStore.getState().globalWeights;
              if (JSON.stringify(currentWeights) !== JSON.stringify(e.detail.appliedWeights)) {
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
        const reqSeq = ++latestDrawWeightsSeq;
        set({
          drawName: name,
          currentDrawName: name,
          ...(drawChanged || predMismatched ? { lastPrediction: null } : {}),
        });
        if (name) {
          getAlgoWeights(name)
            .then((weights) => {
              if (
                reqSeq === latestDrawWeightsSeq &&
                normalizeDrawName(get().drawName) === normalizeDrawName(name)
              ) {
                set({ globalWeights: weights });
              }
            })
            .catch(() => {});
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
      navigateToModule: (mainTab, subTab = null) => {
        const raw = (mainTab || "").trim();
        const lower = raw.toLowerCase();
        let targetMain = raw;
        let targetSub = subTab;

        if (lower === "flux" || lower === "history" || lower === "data") {
          targetMain = "Flux";
        } else if (
          lower === "genes" ||
          lower === "gènes" ||
          lower === "genomique" ||
          lower === "genomic" ||
          lower === "forensic" ||
          lower === "audit" ||
          lower === "autopsy" ||
          lower === "dna" ||
          lower === "dnahistory" ||
          lower === "dna_history"
        ) {
          targetMain = "Genes";
          if (!targetSub) {
            if (lower === "dnahistory" || lower === "dna" || lower === "dna_history") {
              targetSub = "history_dna";
            } else if (lower === "autopsy") {
              targetSub = "autopsy";
            } else if (lower === "forensic" || lower === "audit") {
              targetSub = "forensic";
            } else if (lower === "genomique" || lower === "genomic") {
              targetSub = "sequencer";
            }
          }
        } else if (
          lower === "predictions" ||
          lower === "prediction" ||
          lower === "oracle" ||
          lower === "predictive" ||
          lower === "inference" ||
          lower === "meta"
        ) {
          targetMain = "Predictions";
          if (!targetSub) {
            if (lower === "prediction" || lower === "predictions" || lower === "inference") {
              targetSub = "prediction";
            } else if (lower === "meta") {
              targetSub = "meta";
            }
          }
        } else if (
          lower === "labo" ||
          lower === "lab" ||
          lower === "signaux" ||
          lower === "signals" ||
          lower === "ensemble" ||
          lower === "stats" ||
          lower === "topologie" ||
          lower === "topology" ||
          lower === "geometry" ||
          lower === "combinations" ||
          lower === "covering" ||
          lower === "kernel" ||
          lower === "simulation" ||
          lower === "backtest" ||
          lower === "replay" ||
          lower === "forest" ||
          lower === "decision_forest" ||
          lower === "whatif" ||
          lower === "interdraw" ||
          lower === "weights_audit"
        ) {
          targetMain = "Labo";
          if (!targetSub) {
            if (lower === "stats") targetSub = "stats";
            else if (lower === "combinations" || lower === "covering") targetSub = "combinations";
            else if (lower === "kernel") targetSub = "python";
            else if (lower === "replay") targetSub = "replay";
            else if (lower === "simulation" || lower === "backtest") targetSub = "simulation";
            else if (lower === "forest" || lower === "decision_forest") targetSub = "decision_forest";
            else if (lower === "whatif") targetSub = "whatif";
            else if (lower === "interdraw") targetSub = "interdraw";
            else if (lower === "weights_audit") targetSub = "weights_audit";
            else if (lower === "signaux" || lower === "signals" || lower === "ensemble") targetSub = "signals";
            else if (lower === "topologie" || lower === "topology" || lower === "geometry") targetSub = "topology";
          }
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
        const normalized = normalizeWeights(weights);
        if (!targetDrawName || targetDrawName === currentDraw) {
          const prev = get().globalWeights;
          if (JSON.stringify(prev) !== JSON.stringify(normalized)) {
            set({ globalWeights: normalized });
          }
        }
        if (effectiveDraw) {
          saveAlgoWeights(effectiveDraw, normalized).catch((err) => {
            console.error("Failed to persist global weights:", err);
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
      setTemporalDepth: (depth) => set({ temporalDepth: depth }),
      setInterDrawMatrixScope: (scope) =>
        set({ interDrawMatrixScope: scope === "IMMEDIATE" ? "IMMEDIATE" : "NETWORK" }),
      setStrategicPosture: (posture) => {
        const forcedOutsider = posture === "safe" ? 0 : posture === "growth" ? 2 : 1;
        set({ activeStrategicPosture: posture, forcedOutsiderCount: forcedOutsider });
      },
      setForcedOutsiderCount: (count) =>
        set({ forcedOutsiderCount: Math.max(0, Math.min(5, Math.round(count))) }),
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
        const refreshSeq = ++latestRefreshSeq;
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
        });
        try {
          const { data } = await fetchResults(name, force);
          if (
            refreshSeq !== latestRefreshSeq ||
            normalizeDrawName(get().drawName) !== normalizeDrawName(name)
          ) {
            return;
          }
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

          if (
            refreshSeq !== latestRefreshSeq ||
            normalizeDrawName(get().drawName) !== normalizeDrawName(name)
          ) {
            return;
          }

          // Synchronisation immédiate zéro-copie avec le store natif Rust/WASM
          syncHistoryToRustStore(historyData, name);

          set({ history: historyData, stats, gaps });
        } catch (error) {
          if (refreshSeq === latestRefreshSeq) {
            console.error("Failed to refresh data:", error);
          }
        } finally {
          if (refreshSeq === latestRefreshSeq) {
            set({ loading: false });
          }
        }
      },
      updateGlobalWeights: async (weights, targetDrawName) => {
        const nameToSave = targetDrawName || get().drawName;
        if (nameToSave === get().drawName) {
          set({ globalWeights: weights });
        }
        try {
          await saveAlgoWeights(nameToSave, weights);
        } catch (error) {
          console.error("Failed to save algo weights:", error);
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

      refreshGenomicProfile: async (targetDrawName, options) => {
        const effectiveDraw = targetDrawName || get().drawName;
        if (!effectiveDraw || effectiveDraw === "ALL") return null;
        const drawKey = normalizeDrawName(effectiveDraw);
        const seq = (genomicSeqByDraw[drawKey] || 0) + 1;
        genomicSeqByDraw[drawKey] = seq;

        const stateSnapshot = get();
        const pureHistory = purifyHistoryForDraw(effectiveDraw, stateSnapshot.history || []);
        const currentWeights =
          Object.keys(stateSnapshot.globalWeights || {}).length > 0
            ? stateSnapshot.globalWeights
            : await getAlgoWeights(effectiveDraw).catch(() => ({} as AlgoWeights));

        if (genomicSeqByDraw[drawKey] !== seq) return null;

        // Instant synchronous baseline seed so UI never flickers blank
        if (!get().genomicProfilesByDraw[drawKey]) {
          const seed = buildBaselineGenomicProfile(effectiveDraw, pureHistory, currentWeights);
          set((s) => ({
            genomicProfilesByDraw: { ...s.genomicProfilesByDraw, [drawKey]: seed },
          }));
        }

        set((s) => ({
          genomicLoadingByDraw: { ...s.genomicLoadingByDraw, [drawKey]: true },
        }));

        try {
          const profile = await detectAndSynthesizeGenomicProfile(
            effectiveDraw,
            pureHistory,
            currentWeights,
            {
              applyWeightsThroughProofGuard: options?.applyWeightsThroughProofGuard,
              shouldCancel: () => genomicSeqByDraw[drawKey] !== seq,
            },
          );

          if (genomicSeqByDraw[drawKey] !== seq) return null;

          // Preserve active manual inoculation if not explicitly resetting via applyWeightsThroughProofGuard
          const existing = get().genomicProfilesByDraw[drawKey];
          const finalProfile =
            !options?.force &&
            !options?.applyWeightsThroughProofGuard &&
            existing &&
            existing.inoculationMode !== "AUTO_PROOF_GUARD"
              ? applyGenomicInoculation(profile, {
                  mode: existing.inoculationMode,
                  presetId: existing.activePresetId,
                  selectedGeneKeys: existing.selectedGeneKeys,
                  selectedCodonIds: existing.selectedCodonIds,
                })
              : profile;

          set((s) => ({
            genomicProfilesByDraw: { ...s.genomicProfilesByDraw, [drawKey]: finalProfile },
            genomicLoadingByDraw: { ...s.genomicLoadingByDraw, [drawKey]: false },
            genomicRefreshToken: s.genomicRefreshToken + 1,
          }));

          if (options?.applyWeightsThroughProofGuard) {
            await get().updateGlobalWeights(finalProfile.appliedWeights, effectiveDraw);
          }

          return finalProfile;
        } catch (err) {
          console.warn("[GenomicPipeline] Profile detection fallback:", err);
          if (genomicSeqByDraw[drawKey] === seq) {
            set((s) => ({
              genomicLoadingByDraw: { ...s.genomicLoadingByDraw, [drawKey]: false },
            }));
          }
          return get().genomicProfilesByDraw[drawKey] ?? null;
        }
      },

      inoculateGenomicProfile: (options) => {
        const effectiveDraw = options.drawName || get().drawName;
        if (!effectiveDraw || effectiveDraw === "ALL") return null;
        const drawKey = normalizeDrawName(effectiveDraw);
        const stateSnapshot = get();
        const existing =
          stateSnapshot.genomicProfilesByDraw[drawKey] ||
          buildBaselineGenomicProfile(
            effectiveDraw,
            purifyHistoryForDraw(effectiveDraw, stateSnapshot.history || []),
            stateSnapshot.globalWeights,
          );

        const modulated = applyGenomicInoculation(existing, {
          mode: options.mode,
          presetId: options.presetId,
          selectedGeneKeys: options.selectedGeneKeys,
          selectedCodonIds: options.selectedCodonIds,
        });

        set((s) => ({
          genomicProfilesByDraw: { ...s.genomicProfilesByDraw, [drawKey]: modulated },
          genomicRefreshToken: s.genomicRefreshToken + 1,
          ...(normalizeDrawName(s.drawName) === drawKey
            ? { globalWeights: modulated.appliedWeights }
            : {}),
        }));

        if (options.persistToGlobalWeights !== false) {
          saveAlgoWeights(effectiveDraw, modulated.appliedWeights).catch((err) => {
            console.warn("Failed to persist inoculated genomic weights:", err);
          });
        }

        return modulated;
      },

      resetGenomicProfileToAuto: (targetDrawName) => {
        const effectiveDraw = targetDrawName || get().drawName;
        if (!effectiveDraw || effectiveDraw === "ALL") return null;
        const drawKey = normalizeDrawName(effectiveDraw);
        const existing = get().genomicProfilesByDraw[drawKey];
        if (!existing) return null;

        const restored = applyGenomicInoculation(existing, {
          mode: "AUTO_PROOF_GUARD",
          presetId: "AUTO_OOS",
          selectedGeneKeys: [],
          selectedCodonIds: [],
        });

        set((s) => ({
          genomicProfilesByDraw: { ...s.genomicProfilesByDraw, [drawKey]: restored },
          genomicRefreshToken: s.genomicRefreshToken + 1,
          ...(normalizeDrawName(s.drawName) === drawKey
            ? { globalWeights: restored.appliedWeights }
            : {}),
        }));

        saveAlgoWeights(effectiveDraw, restored.appliedWeights).catch((err) => {
          console.warn("Failed to persist auto OOS genomic weights:", err);
        });

        return restored;
      },

      applyProvenGenomicWeightsToEngine: async (targetDrawName) => {
        const effectiveDraw = targetDrawName || get().drawName;
        if (!effectiveDraw || effectiveDraw === "ALL") return;
        const drawKey = normalizeDrawName(effectiveDraw);
        const profile = get().genomicProfilesByDraw[drawKey];
        if (!profile) {
          await get().refreshGenomicProfile(effectiveDraw, {
            applyWeightsThroughProofGuard: true,
            force: true,
          });
          return;
        }
        await get().updateGlobalWeights(profile.appliedWeights, effectiveDraw);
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
        interDrawMatrixScope: state.interDrawMatrixScope,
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
export const useNexusTemporalDepth = () => useNexusStore((s) => s.temporalDepth);
export const useNexusInterDrawMatrixScope = () => useNexusStore((s) => s.interDrawMatrixScope);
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

// Genomic selectors
export const useNexusGenomicProfilesByDraw = () => useNexusStore((s) => s.genomicProfilesByDraw);
export const useNexusActiveGenomicProfile = (drawName?: string) =>
  useNexusStore((s) => {
    const key = normalizeDrawName(drawName || s.drawName);
    return key ? s.genomicProfilesByDraw[key] ?? null : null;
  });
export const useNexusGenomicLoadingForDraw = (drawName?: string) =>
  useNexusStore((s) => {
    const key = normalizeDrawName(drawName || s.drawName);
    return key ? Boolean(s.genomicLoadingByDraw[key]) : false;
  });
export const useNexusGenomicRefreshToken = () => useNexusStore((s) => s.genomicRefreshToken);

// Actions selectors
export const useNexusActions = () =>
  useNexusStore(
    useShallow((s) => ({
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
      setTemporalDepth: s.setTemporalDepth,
      setInterDrawMatrixScope: s.setInterDrawMatrixScope,
      setStrategicPosture: s.setStrategicPosture,
      setForcedOutsiderCount: s.setForcedOutsiderCount,
      setLastPrediction: s.setLastPrediction,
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
      refreshGenomicProfile: s.refreshGenomicProfile,
      inoculateGenomicProfile: s.inoculateGenomicProfile,
      resetGenomicProfileToAuto: s.resetGenomicProfileToAuto,
      applyProvenGenomicWeightsToEngine: s.applyProvenGenomicWeightsToEngine,
    })),
  );

