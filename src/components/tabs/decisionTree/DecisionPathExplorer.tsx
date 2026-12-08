import React from "react";
import { GitBranch, ArrowRight, CheckCircle2 } from "lucide-react";
import type { DecisionNode } from "../../../types";

interface DecisionPathExplorerProps {
  node: DecisionNode;
  candidateNumber: number;
}

const renderTreeNodes = (node: DecisionNode, depth: number = 0): React.ReactNode => {
  if (!node) return null;

  if (node.type === "outcome" || node.type === "leaf") {
    const leafPct = node.prob !== undefined ? (node.prob * 100).toFixed(1) : null;
    return (
      <div
        key={`${node.id}_${depth}`}
        className="flex items-center justify-between gap-3 bg-emerald-950/60 border border-emerald-500/35 px-3 py-2 rounded-lg font-mono text-xs text-emerald-300"
      >
        <div className="flex items-center gap-2 min-w-0">
          <CheckCircle2 size={14} className="text-emerald-400 shrink-0" />
          <span className="truncate font-semibold">{node.label}</span>
        </div>
        {leafPct !== null && (
          <span className="tabular-nums text-[11px] font-bold text-emerald-200 bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 rounded shrink-0">
            p_leaf = {leafPct}%
          </span>
        )}
      </div>
    );
  }

  const branchPct = node.prob !== undefined ? (node.prob * 100).toFixed(0) : null;
  const dirLabel =
    node.branchDirection === "right"
      ? "Branche Droite (≥)"
      : node.branchDirection === "left"
        ? "Branche Gauche (<)"
        : "Bifurcation";

  return (
    <div key={`${node.id}_${depth}`} className="space-y-2 font-mono text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900/90 border border-indigo-500/30 px-3 py-2 rounded-lg text-slate-200">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[10px] font-bold text-indigo-400 bg-indigo-500/10 border border-indigo-500/25 px-1.5 py-0.5 rounded tabular-nums shrink-0">
            N{depth + 1}
          </span>
          <GitBranch size={13} className="text-indigo-400 shrink-0" />
          <span className="truncate">{node.label}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-[10px] text-slate-400 border border-slate-700 bg-slate-950 px-1.5 py-0.5 rounded">
            {dirLabel}
          </span>
          {branchPct !== null && (
            <span className="text-[10px] font-bold text-indigo-300 bg-indigo-500/15 border border-indigo-500/30 px-1.5 py-0.5 rounded tabular-nums">
              routage {branchPct}%
            </span>
          )}
        </div>
      </div>

      {node.children && node.children.length > 0 && (
        <div className="pl-4 ml-2 space-y-2 relative">
          <div className="flex items-start gap-2">
            <ArrowRight size={12} className="text-slate-600 mt-2.5 shrink-0" />
            <div className="flex-1 min-w-0 space-y-2">
              {node.children.map((child, idx) => renderTreeNodes(child, depth + 1 + idx * 0))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const DecisionPathExplorer: React.FC<DecisionPathExplorerProps> = ({
  node,
  candidateNumber,
}) => {
  return (
    <div className="bg-slate-900/75 p-5 rounded-2xl border border-slate-800 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-bold uppercase tracking-widest text-indigo-300 flex items-center gap-2">
          <GitBranch size={14} className="text-indigo-400" />
          Chemin de Décision Flou — N°{candidateNumber}
        </h4>
        <span className="text-[10px] font-mono text-slate-400">
          Routage sigmoïdal τ = σ/√2 sur l'arbre primaire élagué OOB
        </span>
      </div>
      <div className="p-3.5 bg-slate-950/90 rounded-xl border border-slate-800/90">
        {renderTreeNodes(node, 0)}
      </div>
    </div>
  );
};
