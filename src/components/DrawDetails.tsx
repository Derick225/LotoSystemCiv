import React, { useEffect, Suspense, useCallback } from "react";
import { useNexusStore } from "../store/useNexusStore";
import {
  Database,
  Target,
  ShieldCheck,
  RefreshCw,
  AlertTriangle,
  CloudOff,
  FlaskConical,
  Brain,
  Dna,
  GitBranch,
  ArrowLeft,
} from "lucide-react";
import { getPrimaryInterDrawFamily, getDrawNetworkId } from "../constants";
import { useToast } from "./ui/Toast";
import { LocalErrorBoundary } from "./ui/LocalErrorBoundary";
import { audioEngine } from "../utils/audioEngine";
import { logger } from "../utils/logger";
import { useSyncStatus } from "../hooks/useSyncStatus";
import { lazyWithRetry } from "../utils/lazyWithRetry";
import { GenomicExpressionRibbon } from "./genomic/GenomicExpressionRibbon";

const FluxHub = lazyWithRetry(() => import("./tabs/FluxHub"), "FluxHub");
const DetectedGenesHub = lazyWithRetry(
  () => import("./tabs/DetectedGenesHub").then((m) => ({ default: m.DetectedGenesHub })),
  "DetectedGenesHub",
);
const OracleHub = lazyWithRetry(() => import("./tabs/OracleHub"), "OracleHub");
const ExpertLabHub = lazyWithRetry(
  () => import("./tabs/ExpertLabHub").then((m) => ({ default: m.ExpertLabHub })),
  "ExpertLabHub",
);

type CorePillar = "Flux" | "Genes" | "Predictions" | "Labo";

const tabPreloaders: Record<CorePillar, () => Promise<unknown>> = {
  Flux: () => import("./tabs/FluxHub"),
  Genes: () => import("./tabs/DetectedGenesHub"),
  Predictions: () => import("./tabs/OracleHub"),
  Labo: () => import("./tabs/ExpertLabHub"),
};

export const DrawDetails: React.FC<{ onBack?: () => void }> = ({ onBack }) => {
  const drawName = useNexusStore((state) => state.drawName);
  const history = useNexusStore((state) => state.history);
  const loading = useNexusStore((state) => state.loading);
  const refreshData = useNexusStore((state) => state.refreshData);
  const rawMainTab = useNexusStore((state) => state.activeMainTab);
  const activeSubTab = useNexusStore((state) => state.activeSubTab);
  const navigateToModule = useNexusStore((state) => state.navigateToModule);
  const isForensicOptimized = useNexusStore((state) => state.isForensicOptimized);
  const setForensicOptimized = useNexusStore((state) => state.setForensicOptimized);
  const { showToast } = useToast();
  const { isOnline, dbConnection } = useSyncStatus();

  // Normalise tout identifiant d'onglet vers les 4 piliers DNA-centrés
  const activePillar: CorePillar = (() => {
    const t = (rawMainTab || "Flux").toLowerCase();
    if (t === "genes" || t === "forensic" || t === "genomique" || t === "dnahistory") {
      return "Genes";
    }
    if (t === "predictions" || t === "oracle") {
      return "Predictions";
    }
    if (t === "labo" || t === "signaux" || t === "topologie" || t === "simulation") {
      return "Labo";
    }
    return "Flux";
  })();

  useEffect(() => {
    let navTimer: ReturnType<typeof setTimeout> | null = null;
    if (rawMainTab && activeSubTab) {
      navTimer = setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent(`NAVIGATE_SUB_${rawMainTab.toUpperCase()}`, {
            detail: { subTab: activeSubTab },
          }),
        );
      }, 80);
    }
    return () => {
      if (navTimer) clearTimeout(navTimer);
    };
  }, [rawMainTab, activeSubTab]);

  const handleTabChange = useCallback(
    (tabId: CorePillar) => {
      audioEngine.play("click");
      if (tabId === "Predictions") {
        navigateToModule("Predictions", "prediction");
      } else {
        navigateToModule(tabId);
      }
    },
    [navigateToModule],
  );

  if (loading && history.length === 0) {
    return (
      <div className="h-[55vh] flex flex-col items-center justify-center gap-4">
        <div className="w-12 h-12 border-2 border-cyan-500/20 border-t-cyan-500 rounded-full animate-spin" />
        <p className="text-xs font-semibold uppercase tracking-widest text-slate-500 dark:text-slate-400">
          Synchronisation du Registre {drawName}...
        </p>
      </div>
    );
  }

  const networkId = drawName && drawName !== "ALL" ? getDrawNetworkId(drawName) : null;

  const allTabs: { id: CorePillar; icon: React.ComponentType<{ size?: number; className?: string }>; label: string }[] = [
    { id: "Flux", icon: Database, label: "Flux" },
    { id: "Genes", icon: Dna, label: "Gènes ADN" },
    { id: "Predictions", icon: Target, label: "Prédictions" },
    { id: "Labo", icon: FlaskConical, label: "Labo" },
  ];

  const tabs = drawName === "ALL" ? allTabs.filter((t) => t.id === "Flux") : allTabs;

  return (
    <div className="space-y-5 animate-fade-in pb-20 w-full overflow-x-hidden font-sans">
      {/* En-tête scientifique épuré */}
      <header className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 bg-white dark:bg-slate-900/80 p-5 md:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm w-full">
        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap text-xs text-slate-500 dark:text-slate-400">
            <button
              type="button"
              onClick={() => {
                audioEngine.play("click");
                if (onBack) {
                  onBack();
                } else {
                  window.dispatchEvent(
                    new CustomEvent("CROSS_MODULE_NAVIGATE", {
                      detail: { view: "home" },
                    }),
                  );
                }
              }}
              className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
              title="Retourner à la Station principale"
            >
              <ArrowLeft size={12} className="text-cyan-600 dark:text-cyan-400" />
              <span>Station</span>
            </button>

            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
              ·
            </span>

            <span className="font-mono tabular-nums">
              {history.length} tirage{history.length > 1 ? "s" : ""}
            </span>

            {networkId && (
              <>
                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                  ·
                </span>
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Réseau {networkId === "hebdomadaire" ? "Hebdomadaire (6)" : "Quotidien (22)"}
                </span>
              </>
            )}
          </div>

          <h2 className="text-2xl md:text-4xl font-extrabold text-slate-900 dark:text-white tracking-tight uppercase truncate">
            {drawName === "ALL" ? "Archives Globales" : drawName}
          </h2>
        </div>

        <div className="flex flex-wrap gap-2 w-full lg:w-auto justify-start lg:justify-end items-center">
          {(() => {
            const fam = getPrimaryInterDrawFamily(drawName);
            if (!fam) return null;
            return (
              <button
                type="button"
                onClick={() => {
                  audioEngine.play("click");
                  navigateToModule("Labo", "interdraw");
                }}
                className="flex items-center gap-2 px-3 py-2 bg-amber-50 hover:bg-amber-100 dark:bg-amber-500/10 dark:hover:bg-amber-500/20 border border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-300 rounded-xl transition-colors cursor-pointer text-xs font-semibold"
                title={`Accéder aux flux de la ${fam.label} (${fam.slotsSummary})`}
              >
                <GitBranch size={14} className="text-amber-600 dark:text-amber-400" />
                <span>{fam.shortName}</span>
              </button>
            );
          })()}

          <button
            type="button"
            onClick={() => {
              setForensicOptimized(!isForensicOptimized);
              try {
                audioEngine.play("success");
              } catch (err) {
                logger.debug({ err }, "Audio playback non-bloquant");
              }
              showToast(
                `Rétroaction Forensic ${!isForensicOptimized ? "activée" : "désactivée"}.`,
                !isForensicOptimized ? "success" : "info",
              );
            }}
            className={`flex items-center gap-2 px-3 py-2 border rounded-xl transition-colors cursor-pointer text-xs font-semibold ${
              isForensicOptimized
                ? "bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-400"
                : "bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
            }`}
            title="Activer ou désactiver la rétroaction d'autopsies sur les prédictions"
          >
            <Brain size={14} />
            <span>Forensic {isForensicOptimized ? "Actif" : "Inactif"}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              audioEngine.play("click");
              refreshData(drawName, true);
            }}
            className="p-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl transition-colors border border-slate-200 dark:border-slate-700 cursor-pointer"
            title="Actualiser le tirage"
          >
            <RefreshCw size={15} className={loading ? "animate-spin text-cyan-500" : ""} />
          </button>

          <div
            className={`px-3 py-2 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 ${
              !isOnline
                ? "bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/20 text-rose-700 dark:text-rose-400"
                : dbConnection === "connected"
                  ? "bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/20 text-emerald-700 dark:text-emerald-400"
                  : "bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/20 text-amber-700 dark:text-amber-400"
            }`}
          >
            {!isOnline ? (
              <CloudOff size={14} />
            ) : dbConnection === "connected" ? (
              <ShieldCheck size={14} />
            ) : (
              <AlertTriangle size={14} />
            )}
            <span>
              {!isOnline
                ? "Hors ligne"
                : dbConnection === "connected"
                  ? "Synchronisé"
                  : "Local"}
            </span>
          </div>
        </div>
      </header>

      {/* Navigation 4 Piliers DNA-Centrée */}
      <div className="sticky top-[68px] md:top-[76px] z-30 bg-slate-50/90 dark:bg-nexus-950/90 backdrop-blur-md py-1.5">
        <nav
          aria-label="Piliers d'analyse"
          className="flex bg-slate-100 dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto scrollbar-hide w-full md:w-fit max-w-full"
        >
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = activePillar === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => handleTabChange(t.id)}
                onMouseEnter={() => tabPreloaders[t.id]?.()}
                onTouchStart={() => tabPreloaders[t.id]?.()}
                className={`flex items-center gap-2 px-4 md:px-5 py-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap flex-shrink-0 cursor-pointer ${
                  active
                    ? "bg-white dark:bg-cyan-600 text-slate-900 dark:text-white shadow-sm"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                <Icon size={15} className={active ? "text-cyan-600 dark:text-white" : ""} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Ruban Génique Persistant reliant Détection ↔ Prédictions */}
      {drawName !== "ALL" && (
        <GenomicExpressionRibbon drawName={drawName} activeMainTab={activePillar} />
      )}

      {/* Zone de Contenu Dynamique */}
      <div
        id="module-container"
        className="min-h-[540px] relative w-full overflow-x-hidden pt-1"
      >
        <LocalErrorBoundary key={activePillar}>
          <Suspense
            fallback={
              <div className="flex flex-col items-center justify-center py-28 gap-4 bg-white/40 dark:bg-slate-900/30 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                <RefreshCw className="animate-spin text-cyan-500" size={24} />
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Initialisation du pilier {activePillar}...
                </p>
              </div>
            }
          >
            {activePillar === "Flux" && <FluxHub history={history} />}
            {activePillar === "Genes" && <DetectedGenesHub drawName={drawName} />}
            {activePillar === "Predictions" && <OracleHub drawName={drawName} />}
            {activePillar === "Labo" && <ExpertLabHub drawName={drawName} />}
          </Suspense>
        </LocalErrorBoundary>
      </div>
    </div>
  );
};
