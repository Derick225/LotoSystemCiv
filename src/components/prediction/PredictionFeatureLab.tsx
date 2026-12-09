import React from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Sliders, ChevronUp, ChevronDown } from "lucide-react";
import { useNexusStore } from "../../store/useNexusStore";

interface PredictionFeatureLabProps {
  showCyberFlags: boolean;
  setShowCyberFlags: (show: boolean) => void;
}

const TEMPORAL_DEPTH_OPTIONS = [30, 60, 100, 150, 250] as const;
const OUTSIDER_QUOTA_OPTIONS: Array<{ label: string; value: number | null }> = [
  { label: "Auto", value: null },
  { label: "0", value: 0 },
  { label: "1", value: 1 },
  { label: "2", value: 2 },
  { label: "3", value: 3 },
];

export const PredictionFeatureLab: React.FC<PredictionFeatureLabProps> = ({
  showCyberFlags,
  setShowCyberFlags,
}) => {
  const temporalDepth = useNexusStore((state) => state.temporalDepth);
  const setTemporalDepth = useNexusStore((state) => state.setTemporalDepth);
  const forcedOutsiderCount = useNexusStore(
    (state) => state.forcedOutsiderCount
  );
  const setForcedOutsiderCount = useNexusStore(
    (state) => state.setForcedOutsiderCount
  );
  const isForensicOptimized = useNexusStore(
    (state) => state.isForensicOptimized
  );
  const setForensicOptimized = useNexusStore(
    (state) => state.setForensicOptimized
  );
  const adversarialMode = useNexusStore((state) => state.adversarialMode);
  const setAdversarialMode = useNexusStore((state) => state.setAdversarialMode);
  const useSpatioTemporalHawkes = useNexusStore(
    (state) => state.useSpatioTemporalHawkes
  );
  const setUseSpatioTemporalHawkes = useNexusStore(
    (state) => state.setUseSpatioTemporalHawkes
  );

  const activeFlagsCount =
    (isForensicOptimized ? 1 : 0) +
    (adversarialMode ? 1 : 0) +
    (useSpatioTemporalHawkes ? 1 : 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setShowCyberFlags(!showCyberFlags)}
          className={`flex items-center gap-2 px-3.5 py-2 rounded-lg border text-xs font-mono font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            showCyberFlags
              ? "bg-cyan-500/20 border-cyan-500/40 text-cyan-300"
              : "bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700"
          }`}
        >
          <Sliders size={14} />
          <span>
            Paramètres Moteur ({temporalDepth}t · {activeFlagsCount} flags)
          </span>
          {showCyberFlags ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
      </div>

      <AnimatePresence>
        {showCyberFlags && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-4 overflow-hidden text-left"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
              <div>
                <h4 className="text-xs font-bold text-white tracking-tight">
                  Paramètres Causaux d'Inférence
                </h4>
                <p className="text-[11px] text-slate-400">
                  Chaque réglage modifie directement l'extraction, la fenêtre temporelle ou la sélection MAP.
                </p>
              </div>
              <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                Profondeur {temporalDepth} · Outsiders{" "}
                {forcedOutsiderCount === null ? "Auto" : forcedOutsiderCount}
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="space-y-2">
                <span className="text-[11px] font-mono uppercase text-slate-400 block">
                  Fenêtre Temporelle (tirages)
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {TEMPORAL_DEPTH_OPTIONS.map((depth) => (
                    <button
                      key={depth}
                      type="button"
                      onClick={() => setTemporalDepth(depth)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold border transition-colors cursor-pointer ${
                        temporalDepth === depth
                          ? "bg-cyan-500/20 border-cyan-500/40 text-cyan-300"
                          : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {depth}t
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <span className="text-[11px] font-mono uppercase text-slate-400 block">
                  Quota Outsiders dans le Top-5
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {OUTSIDER_QUOTA_OPTIONS.map((opt) => (
                    <button
                      key={String(opt.value)}
                      type="button"
                      onClick={() => setForcedOutsiderCount(opt.value)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold border transition-colors cursor-pointer ${
                        forcedOutsiderCount === opt.value
                          ? "bg-indigo-500/20 border-indigo-500/40 text-indigo-300"
                          : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
              <button
                type="button"
                onClick={() => setForensicOptimized(!isForensicOptimized)}
                className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                  isForensicOptimized
                    ? "bg-indigo-950/40 border-indigo-500/50 text-white"
                    : "bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span>Optimisation Forensic</span>
                  <span
                    className={`font-mono text-[11px] ${
                      isForensicOptimized ? "text-indigo-300" : "text-slate-500"
                    }`}
                  >
                    {isForensicOptimized ? "ON" : "OFF"}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-1">
                  Intègre écarts passés (±1, miroirs, dérives).
                </p>
              </button>

              <button
                type="button"
                onClick={() => setAdversarialMode(!adversarialMode)}
                className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                  adversarialMode
                    ? "bg-rose-950/40 border-rose-500/50 text-white"
                    : "bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span>Mode Adverse</span>
                  <span
                    className={`font-mono text-[11px] ${
                      adversarialMode ? "text-rose-300" : "text-slate-500"
                    }`}
                  >
                    {adversarialMode ? "ON" : "OFF"}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-1">
                  Vivier durci de 10 à 15 numéros candidats.
                </p>
              </button>

              <button
                type="button"
                onClick={() =>
                  setUseSpatioTemporalHawkes(!useSpatioTemporalHawkes)
                }
                className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                  useSpatioTemporalHawkes
                    ? "bg-cyan-950/40 border-cyan-500/50 text-white"
                    : "bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span>Hawkes Spatio-Temporel</span>
                  <span
                    className={`font-mono text-[11px] ${
                      useSpatioTemporalHawkes ? "text-cyan-300" : "text-slate-500"
                    }`}
                  >
                    {useSpatioTemporalHawkes ? "ON" : "OFF"}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-1">
                  Décroissance d'après-coups géométrique.
                </p>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
