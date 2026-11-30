import React from "react";
import { AlertTriangle, SlidersHorizontal, X } from "lucide-react";
import type { AlgoWeights } from "../../../types";
import { formatAlgoLabel } from "./trainingConstants";

interface TrainingFineTuneModalProps {
  isOpen: boolean;
  fineTuningWeights: AlgoWeights;
  originalWeights: AlgoWeights;
  onClose: () => void;
  onNudgeGene: (key: string, value: number) => void;
  onResetLocal: () => void;
  onApply: () => void;
}

export const TrainingFineTuneModal: React.FC<TrainingFineTuneModalProps> = ({
  isOpen,
  fineTuningWeights,
  onClose,
  onNudgeGene,
  onResetLocal,
  onApply,
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-md z-50 flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-800 rounded-3xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-2xl overflow-hidden animate-scale-in">
        <div className="p-6 border-b border-slate-800 flex justify-between items-center">
          <div>
            <h3 className="text-lg font-black text-white uppercase tracking-tight flex items-center gap-2">
              <SlidersHorizontal size={18} className="text-emerald-400" />
              Ajustement Fin Manuel de l'ADN
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Calibrez individuellement les 17 gènes avec renormalisation automatique à 100%.
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition-all cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4 custom-scrollbar">
          {Object.keys(fineTuningWeights).map((key) => {
            const currentVal = (fineTuningWeights as Record<string, number>)[key] || 0;
            const percentVal = (currentVal * 100).toFixed(1);
            return (
              <div
                key={key}
                className="space-y-1.5 p-3 rounded-2xl bg-slate-950/60 border border-slate-800/80"
              >
                <div className="flex justify-between items-center text-xs">
                  <span className="font-bold text-slate-300">{formatAlgoLabel(key)}</span>
                  <span className="font-mono font-black text-emerald-400">{percentVal}%</span>
                </div>
                <input
                  type="range"
                  min="0.001"
                  max="0.5"
                  step="0.005"
                  value={currentVal}
                  onChange={(e) => onNudgeGene(key, parseFloat(e.target.value))}
                  className="w-full h-1.5 bg-slate-800 rounded-full appearance-none cursor-pointer accent-emerald-500"
                />
              </div>
            );
          })}
        </div>

        <div className="p-6 border-t border-slate-800 bg-slate-950/80 flex justify-between items-center gap-3">
          <button
            onClick={onResetLocal}
            className="px-4 py-2.5 text-xs font-bold text-slate-400 hover:text-white rounded-xl border border-slate-800 hover:bg-slate-800 transition-all cursor-pointer"
          >
            Rétablir Initial
          </button>
          <button
            onClick={onApply}
            className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black uppercase tracking-wider rounded-xl shadow-lg shadow-emerald-600/20 transition-all cursor-pointer"
          >
            Appliquer les Poids au Modèle
          </button>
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
      className="fixed inset-0 z-[250] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fade-in"
      onClick={onCancel}
    >
      <div
        className="bg-slate-900 border border-slate-700 rounded-3xl p-6 max-w-md w-full shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3">
          <span className="p-2.5 rounded-xl bg-amber-500/10 text-amber-400">
            <AlertTriangle size={20} />
          </span>
          <h3 className="text-sm font-black text-white uppercase tracking-wider">
            Réinitialiser l'ADN
          </h3>
        </div>
        <p className="text-xs text-slate-300 leading-relaxed">
          Réinitialiser l'ADN algorithmique aux valeurs canoniques par défaut pour {drawName} ?
        </p>
        <div className="flex items-center gap-3 justify-end pt-2">
          <button
            onClick={onCancel}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition-all border border-slate-700 cursor-pointer"
          >
            Annuler
          </button>
          <button
            onClick={onConfirm}
            className="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all shadow-lg shadow-amber-600/30 cursor-pointer active:scale-95"
          >
            Réinitialiser
          </button>
        </div>
      </div>
    </div>
  );
};
