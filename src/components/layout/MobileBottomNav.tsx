import React, { useState } from "react";
import {
  Home,
  Dna,
  Target,
  FlaskConical,
  Sliders,
  ChevronUp,
  RefreshCw,
  Zap,
  X,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { useNexusStore } from "../../store/useNexusStore";
import { audioEngine } from "../../utils/audioEngine";
import { ALL_DRAWS } from "../../constants";
import { getNextScheduledDraw } from "../../services/lotteryService";
import type { ViewMode } from "./AppShell";

interface MobileBottomNavProps {
  viewMode: ViewMode;
  setViewMode: (mode: ViewMode) => void;
  isDrawSelected: boolean;
  isAdmin: boolean;
  onReset: () => void;
  onOpenPalette?: () => void;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  viewMode,
  setViewMode,
  isDrawSelected,
  onReset,
  onOpenPalette,
}) => {
  const isFocusMode = useNexusStore((state) => state.isFocusMode);
  const activeMainTab = useNexusStore((state) => state.activeMainTab);
  const drawName = useNexusStore((state) => state.drawName);
  const refreshData = useNexusStore((state) => state.refreshData);
  const loading = useNexusStore((state) => state.loading);

  const [showQuickSheet, setShowQuickSheet] = useState(false);

  const getActiveKey = () => {
    if (viewMode === "admin") return "admin";
    if (!isDrawSelected) return "home";
    const tab = (activeMainTab || "").toLowerCase();
    if (tab === "genes" || tab === "forensic" || tab === "genomique" || tab === "dnahistory") {
      return "genes";
    }
    if (tab === "predictions" || tab === "oracle") {
      return "predictions";
    }
    if (tab === "labo" || tab === "signaux" || tab === "topologie" || tab === "simulation") {
      return "labo";
    }
    return "session";
  };

  const activeKey = getActiveKey();

  const handleNavigateToHub = (hub: "home" | "genes" | "predictions" | "labo") => {
    audioEngine.play("click");

    if (hub === "home") {
      onReset();
      setViewMode("home");
      return;
    }

    let targetDraw = drawName;
    if (!targetDraw || targetDraw === "ALL") {
      const next = getNextScheduledDraw();
      targetDraw = next?.name || ALL_DRAWS[0]?.name || "Fortune";
    }

    let mainTab = "Predictions";
    let subTab: string | undefined = "prediction";

    if (hub === "genes") {
      mainTab = "Genes";
      subTab = "synth";
    } else if (hub === "predictions") {
      mainTab = "Predictions";
      subTab = "prediction";
    } else if (hub === "labo") {
      mainTab = "Labo";
      subTab = "signals";
    }

    window.dispatchEvent(
      new CustomEvent("CROSS_MODULE_NAVIGATE", {
        detail: {
          view: "home",
          drawName: targetDraw,
          mainTab,
          subTab,
        },
      }),
    );
  };

  if (isFocusMode) return null;

  return (
    <>
      <AnimatePresence>
        {showQuickSheet && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[95] bg-black/55 backdrop-blur-sm flex flex-col justify-end md:hidden"
            onClick={() => setShowQuickSheet(false)}
          >
            <motion.div
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ type: "spring", damping: 25, stiffness: 280 }}
              className="bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-white/10 rounded-t-3xl p-5 pb-8 shadow-2xl flex flex-col gap-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-white/5 pb-3">
                <div className="flex items-center gap-2">
                  <Sliders size={16} className="text-cyan-600 dark:text-cyan-400" />
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-white">
                    Actions Rapides
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowQuickSheet(false)}
                  className="p-1.5 rounded-lg bg-slate-100 dark:bg-white/5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  Tirage actif : {drawName || "Non sélectionné"}
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {ALL_DRAWS.slice(0, 4).map((d) => (
                    <button
                      key={d.name}
                      type="button"
                      onClick={() => {
                        audioEngine.play("click");
                        setShowQuickSheet(false);
                        window.dispatchEvent(
                          new CustomEvent("CROSS_MODULE_NAVIGATE", {
                            detail: { view: "home", drawName: d.name },
                          }),
                        );
                      }}
                      className={`p-2.5 rounded-xl text-xs font-semibold text-left transition-colors border ${
                        drawName === d.name
                          ? "bg-cyan-50 dark:bg-cyan-950/40 border-cyan-500 text-cyan-800 dark:text-white"
                          : "bg-slate-50 dark:bg-white/5 border-slate-200 dark:border-white/5 text-slate-700 dark:text-slate-300"
                      }`}
                    >
                      {d.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200 dark:border-white/5">
                <button
                  type="button"
                  onClick={() => {
                    audioEngine.play("click");
                    if (drawName) refreshData(drawName, true);
                    setShowQuickSheet(false);
                  }}
                  disabled={loading}
                  className="p-3 bg-slate-100 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-2"
                >
                  <RefreshCw size={14} className={loading ? "animate-spin text-cyan-500" : "text-cyan-500"} />
                  <span>Actualiser</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    audioEngine.play("click");
                    setShowQuickSheet(false);
                    onOpenPalette?.();
                  }}
                  className="p-3 bg-cyan-600 text-white rounded-xl text-xs font-semibold flex items-center justify-center gap-2"
                >
                  <Zap size={14} />
                  <span>Palette ⌘K</span>
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <nav
        aria-label="Navigation mobile"
        className="fixed left-3 right-3 z-[90] md:hidden transition-transform duration-300 touch-manipulation"
        style={{ bottom: "calc(0.75rem + env(safe-area-inset-bottom, 0px))" }}
      >
        <div className="bg-white/95 dark:bg-slate-950/95 backdrop-blur-xl border border-slate-200 dark:border-white/15 rounded-2xl px-2 py-1.5 shadow-xl flex items-center justify-around relative select-none">
          <button
            type="button"
            onClick={() => handleNavigateToHub("home")}
            className={`relative flex flex-col items-center justify-center py-1.5 px-3 min-w-[56px] min-h-[48px] rounded-xl transition-colors ${
              activeKey === "home" ? "text-cyan-600 dark:text-white" : "text-slate-500 dark:text-slate-400"
            }`}
          >
            <Home size={18} />
            <span className="text-[10px] font-semibold mt-0.5 leading-none">Station</span>
          </button>

          <button
            type="button"
            onClick={() => handleNavigateToHub("genes")}
            className={`relative flex flex-col items-center justify-center py-1.5 px-3 min-w-[56px] min-h-[48px] rounded-xl transition-colors ${
              activeKey === "genes" ? "text-cyan-600 dark:text-cyan-400" : "text-slate-500 dark:text-slate-400"
            }`}
          >
            <Dna size={18} />
            <span className="text-[10px] font-semibold mt-0.5 leading-none">Gènes</span>
          </button>

          <button
            type="button"
            onClick={() => handleNavigateToHub("predictions")}
            className={`relative flex flex-col items-center justify-center py-1.5 px-3 min-w-[56px] min-h-[48px] rounded-xl transition-colors ${
              activeKey === "predictions" ? "text-indigo-600 dark:text-indigo-400" : "text-slate-500 dark:text-slate-400"
            }`}
          >
            <Target size={18} />
            <span className="text-[10px] font-semibold mt-0.5 leading-none">Prédire</span>
          </button>

          <button
            type="button"
            onClick={() => handleNavigateToHub("labo")}
            className={`relative flex flex-col items-center justify-center py-1.5 px-3 min-w-[56px] min-h-[48px] rounded-xl transition-colors ${
              activeKey === "labo" ? "text-emerald-600 dark:text-emerald-400" : "text-slate-500 dark:text-slate-400"
            }`}
          >
            <FlaskConical size={18} />
            <span className="text-[10px] font-semibold mt-0.5 leading-none">Labo</span>
          </button>

          <button
            type="button"
            onClick={() => {
              audioEngine.play("click");
              setShowQuickSheet((prev) => !prev);
            }}
            className={`relative flex flex-col items-center justify-center py-1.5 px-3 min-w-[56px] min-h-[48px] rounded-xl transition-colors ${
              showQuickSheet ? "text-cyan-600 dark:text-cyan-400" : "text-slate-500 dark:text-slate-400"
            }`}
          >
            <ChevronUp
              size={18}
              className={`transition-transform duration-200 ${showQuickSheet ? "rotate-180" : ""}`}
            />
            <span className="text-[10px] font-semibold mt-0.5 leading-none">Menu</span>
          </button>
        </div>
      </nav>
    </>
  );
};
