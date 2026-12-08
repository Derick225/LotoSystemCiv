import React, { useMemo, useState } from "react";
import { AlertTriangle, Lock, Search, SlidersHorizontal, X } from "lucide-react";
import type { AlgoWeights } from "../../../types";
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from "../../../shared/prediction.types";
import { formatAlgoLabel } from "./trainingConstants";

interface TrainingFineTuneModalProps {
  isOpen: boolean;
  drawName: string;
  hasMachineNumbers: boolean;
  fineTuningWeights: AlgoWeights;
  originalWeights: AlgoWeights;
  onClose: () => void;
  onNudgeGene: (key: string, value: number) => void;
  onResetLocal: () => void;
  onPreviewLive: () => void;
  onApply: () => void;
}

export const TrainingFineTuneModal: React.FC<TrainingFineTuneModalProps> = ({
  isOpen,
  drawName,
  hasMachineNumbers,
  fineTuningWeights,
  originalWeights,
  onClose,
  onNudgeGene,
  onResetLocal,
  onPreviewLive,
  onApply,
}) => {
  const [query, setQuery] = useState("");

  const activeKeys = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (Object.keys(fineTuningWeights) as AlgoKey[])
      .filter((k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k))
      .filter((k) => {
        if (!q) return true;
        return (
          formatAlgoLabel(k).toLowerCase().includes(q) ||
          k.toLowerCase().includes(q)
        );
      });
  }, [fineTuningWeights, query]);

  if (!isOpen) return null;

  const totalActiveChannels = (Object.keys(fineTuningWeights) as AlgoKey[]).filter(
    (k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k)
  ).length;

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-slate-950 border border-slate-800 rounded-xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-2xl overflow-hidden">
        <div className="p-5 border-b border-slate-800 flex justify-between items-center gap-3">
          <div>
            <h3 className="text-base font-semibold text-white flex items-center gap-2">
              <SlidersHorizontal size={16} className="text-emerald-400" />
              Ajustement Fin Manuel de l'ADN — {drawName}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Calibrez les {totalActiveChannels} canaux actifs avec normalisation L1 automatique à 100%.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        <div className="px-5 pt-4">
          <div className="relative">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Rechercher un canal algorithmique..."
              className="w-full pl-9 pr-3 py-2 text-xs rounded-lg bg-slate-900 border border-slate-800 text-slate-200 placeholder-slate-500 focus:outline-none focus:border-emerald-500/60"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-2.5 custom-scrollbar tabular-nums">
          {activeKeys.map((key) => {
            const isMachineLocked = key === AlgoKey.MACHINE_TRANSFER && !hasMachineNumbers;
            const currentVal = isMachineLocked
              ? 0
              : (fineTuningWeights as Record<string, number>)[key] || 0;
            const origVal = (originalWeights as Record<string, number>)[key] || 0;
            const deltaPct = (currentVal - origVal) * 100;

            return (
              <div
                key={key}
                className={`space-y-1.5 p-3 rounded-lg border ${
                  isMachineLocked
                    ? "bg-slate-900/30 border-slate-800/60 opacity-70"
                    : "bg-slate-900/60 border-slate-800"
                }`}
              >
                <div className="flex justify-between items-center text-xs gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-medium text-slate-200 truncate">
                      {formatAlgoLabel(key)}
                    </span>
                    {isMachineLocked && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-mono text-amber-400">
                        <Lock size={10} /> Verrouillé (0% — sans numéros machine)
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 font-mono shrink-0">
                    <span className="text-[11px] text-slate-400">
                      Base {(origVal * 100).toFixed(1)}%
                    </span>
                    <span
                      className={`text-[11px] ${
                        deltaPct > 0.05
                          ? "text-emerald-400"
                          : deltaPct < -0.05
                          ? "text-rose-400"
                          : "text-slate-500"
                      }`}
                    >
                      ({deltaPct >= 0 ? "+" : ""}
                      {deltaPct.toFixed(1)}%)
                    </span>
                    <span className="font-semibold text-emerald-300">
                      {(currentVal * 100).toFixed(2)}%
                    </span>
                  </div>
                </div>
                <input
                  type="range"
                  min={isMachineLocked ? "0" : "0.001"}
                  max="0.5"
                  step="0.002"
                  disabled={isMachineLocked}
                  value={currentVal}
                  onChange={(e) => onNudgeGene(key, parseFloat(e.target.value))}
                  className="w-full h-1.5 bg-slate-800 rounded-full appearance-none cursor-pointer accent-emerald-400 disabled:cursor-not-allowed"
                />
              </div>
            );
          })}
        </div>

        <div className="p-5 border-t border-slate-800 bg-slate-900/50 flex flex-wrap justify-between items-center gap-2">
          <button
            type="button"
            onClick={onResetLocal}
            className="px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white rounded-lg border border-slate-700 hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
          >
            Rétablir Base
          </button>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={onPreviewLive}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 border border-cyan-500/40 text-cyan-300 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              Charger en Candidat (Benchmark)
            </button>
            <button
              type="button"
              onClick={onApply}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              Publier dans le Modèle
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface TrainingResetConfirmModalProps {
  isOpen: boolean;
  drawName: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export const TrainingResetConfirmModal: React.FC<TrainingResetConfirmModalProps> = ({
  isOpen,
  drawName,
  onCancel,
  onConfirm,
}) => {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[250] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      onClick={onCancel}
    >
      <div
        className="bg-slate-950 border border-slate-800 rounded-xl p-6 max-w-md w-full shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3">
          <span className="p-2 rounded-lg bg-amber-500/10 text-amber-400">
            <AlertTriangle size={18} />
          </span>
          <h3 className="text-sm font-semibold text-white">
            Réinitialiser l'ADN — {drawName}
          </h3>
        </div>
        <p className="text-xs text-slate-300 leading-relaxed">
          Réinitialiser les pondérations algorithmiques de {drawName} aux poids canoniques par défaut ?
        </p>
        <div className="flex items-center gap-2.5 justify-end pt-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-slate-300 rounded-lg text-xs font-medium transition-colors border border-slate-700 cursor-pointer"
          >
            Annuler
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer"
          >
            Réinitialiser
          </button>
        </div>
      </div>
    </div>
  );
};
