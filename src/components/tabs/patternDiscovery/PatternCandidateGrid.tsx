import React from 'react';
import { Activity } from 'lucide-react';
import type { PatternCandidateSelection } from '../../../services/prediction/patternDiscoveryService';
import { NumberBall } from '../../NumberBall';

interface PatternCandidateGridProps {
  candidates: PatternCandidateSelection[];
  customSelection: number[];
  activeCycleNumbers: number[];
  hasMachineChannel: boolean;
  onToggleBall: (num: number) => void;
}

const getRoleBadge = (role: PatternCandidateSelection['selectionRole']) => {
  if (role === 'PIVOT_CONVERGENT') {
    return (
      <span className="px-2 py-0.5 rounded text-[9px] font-black uppercase bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
        Pivot Convergent
      </span>
    );
  }
  if (role === 'COMPLETION_PRIMED') {
    return (
      <span className="px-2 py-0.5 rounded text-[9px] font-black uppercase bg-amber-500/20 text-amber-300 border border-amber-500/30">
        Complétion Amorcée
      </span>
    );
  }
  if (role === 'TRANSITION_CIBLE') {
    return (
      <span className="px-2 py-0.5 rounded text-[9px] font-black uppercase bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
        Cible Transition
      </span>
    );
  }
  return (
    <span className="px-2 py-0.5 rounded text-[9px] font-black uppercase bg-fuchsia-500/20 text-fuchsia-300 border border-fuchsia-500/30">
      Résonance Périodique
    </span>
  );
};

const formatSignedZ = (z: number | undefined): string => {
  if (z === undefined || !Number.isFinite(z)) return '0.0';
  return `${z >= 0 ? '+' : ''}${z.toFixed(1)}`;
};

const zColorClass = (z: number | undefined): string => {
  if (z === undefined || !Number.isFinite(z)) return 'text-slate-500';
  if (z >= 1.65) return 'text-emerald-400 font-bold';
  if (z >= 0.4) return 'text-cyan-300';
  if (z <= -0.8) return 'text-rose-400';
  return 'text-slate-400';
};

export const PatternCandidateGrid: React.FC<PatternCandidateGridProps> = ({
  candidates,
  customSelection,
  activeCycleNumbers,
  hasMachineChannel,
  onToggleBall,
}) => {
  const activeSet = new Set(activeCycleNumbers);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-black uppercase tracking-wider text-slate-200 flex items-center gap-2">
          <Activity size={15} className="text-indigo-400" />
          Classement des Candidats par Convergence Stouffer &amp; Décomposition Z
        </span>
        <span className="text-[10px] text-slate-400">
          Cliquez pour inclure/retirer du panier (max 5)
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[420px] overflow-y-auto pr-1 custom-scrollbar">
        {candidates.slice(0, 10).map((cand, idx) => {
          const isSelected = customSelection.includes(cand.number);
          const inActiveCycle = activeSet.has(cand.number);
          const recencyGap = cand.recencyGap;
          const ch = cand.channelZScores;

          const recencyLabel = cand.lastDrawHit
            ? { text: 'Sorti dernier tirage', cls: 'text-amber-300 bg-amber-500/10 border-amber-500/25' }
            : inActiveCycle
              ? { text: `Cycle actif (é:${recencyGap ?? 0})`, cls: 'text-cyan-300 bg-cyan-500/10 border-cyan-500/25' }
              : { text: recencyGap !== undefined ? `Écart ${recencyGap}t` : 'Hors cycle', cls: 'text-slate-400 bg-slate-900 border-slate-800' };

          const channels: Array<{ label: string; value: number | undefined }> = [
            { label: 'Amorc', value: ch?.zPrimed },
            { label: 'Mark', value: ch?.zTransition },
            { label: 'Pér', value: ch?.zPeriodic },
            { label: 'Phase', value: ch?.zPhase },
            { label: 'Syn', value: ch?.zSynergy },
            ...(hasMachineChannel ? [{ label: 'Mach', value: ch?.zMachine }] : []),
          ];

          return (
            <div
              key={cand.number}
              onClick={() => onToggleBall(cand.number)}
              className={`p-3 rounded-2xl border transition-all cursor-pointer flex flex-col justify-between gap-2 ${
                isSelected
                  ? 'bg-indigo-950/70 border-indigo-500/60 shadow-md shadow-indigo-500/10'
                  : 'bg-slate-950/60 border-slate-800/80 hover:border-slate-700'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="text-[10px] font-mono tabular-nums font-black text-slate-500">
                    #{idx + 1}
                  </span>
                  <NumberBall number={cand.number} size="sm" selected={isSelected} />
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {getRoleBadge(cand.selectionRole)}
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[9px] font-mono tabular-nums ${recencyLabel.cls}`}
                      >
                        {recencyLabel.text}
                      </span>
                    </div>
                    <div className="text-[10px] font-mono tabular-nums text-slate-400 mt-1">
                      Stouffer :{' '}
                      <strong className="text-emerald-400">
                        {cand.stoufferZScore !== undefined
                          ? `${cand.stoufferZScore >= 0 ? '+' : ''}${cand.stoufferZScore.toFixed(2)}σ`
                          : `${cand.convergenceScore}%`}
                      </strong>{' '}
                      ({cand.convergenceScore}%) · Phase{' '}
                      <strong className="text-cyan-400">{cand.phaseAffinityScore}%</strong>
                    </div>
                  </div>
                </div>
              </div>

              {/* Micro-matrice 5/6 canaux Stouffer */}
              {ch && (
                <div
                  className={`grid gap-1 bg-slate-900/75 rounded-lg px-2 py-1 border border-slate-800/70 text-[9px] font-mono tabular-nums text-center ${
                    hasMachineChannel ? 'grid-cols-6' : 'grid-cols-5'
                  }`}
                >
                  {channels.map((item) => (
                    <div key={item.label}>
                      <span className="text-slate-500 block leading-none">{item.label}</span>
                      <span className={zColorClass(item.value)}>{formatSignedZ(item.value)}</span>
                    </div>
                  ))}
                </div>
              )}

              <p className="text-[10px] text-slate-300 leading-snug">{cand.reasoningSummary}</p>

              {cand.supportingPatterns.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-1 border-t border-slate-800/70">
                  {cand.supportingPatterns.slice(0, 2).map((lbl, i) => (
                    <span
                      key={i}
                      className="text-[9px] font-mono bg-slate-900 text-slate-400 px-1.5 py-0.5 rounded border border-slate-800 truncate max-w-full"
                    >
                      {lbl}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
