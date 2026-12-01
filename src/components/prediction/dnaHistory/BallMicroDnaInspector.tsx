import React, { useMemo, useState } from 'react';
import { ArrowUpDown, Cpu, Eye, EyeOff, Info } from 'lucide-react';
import type { NumberDnaAttribution } from '../../../services/prediction/dnaAuditLogService';
import { NumberBall } from '../../NumberBall';
import {
  CATEGORY_META,
  DYNAMIC_FAMILIES,
  getAlgoFamilyId,
  getAlgoFamilyShortLabel,
  getAlgoLabel,
} from './dnaHistoryUtils';

interface BallMicroDnaInspectorProps {
  attr: NumberDnaAttribution;
  drawDateFormatted: string;
  hasExactLog: boolean;
}

export const BallMicroDnaInspector: React.FC<BallMicroDnaInspectorProps> = ({
  attr,
  drawDateFormatted,
  hasExactLog,
}) => {
  const [familyFilter, setFamilyFilter] = useState<'ALL' | 0 | 1 | 2 | 3>('ALL');
  const [sortBy, setSortBy] = useState<'activation' | 'delta'>('activation');
  const [hideZero, setHideZero] = useState<boolean>(true);

  const catMeta = CATEGORY_META[attr.causalCategory] || CATEGORY_META.NOISE_ATTRIBUTED;
  const CatIcon = catMeta.icon;

  const entries = useMemo(() => {
    const raw = Object.entries(attr.microDna).map(([algo, pct]) => {
      const priorPct = attr.normalizedWeightsUsed?.[algo] ?? 0;
      const deltaPct = attr.algoDeltas?.[algo] ?? Number((pct - priorPct).toFixed(2));
      const familyId = getAlgoFamilyId(algo);
      return {
        algo,
        label: getAlgoLabel(algo),
        familyId,
        familyLabel: getAlgoFamilyShortLabel(familyId),
        pct,
        priorPct,
        deltaPct,
      };
    });

    const filtered = raw.filter((item) => {
      if (hideZero && item.pct <= 0 && item.priorPct <= 0) return false;
      if (familyFilter !== 'ALL' && item.familyId !== familyFilter) return false;
      return true;
    });

    filtered.sort((a, b) =>
      sortBy === 'delta'
        ? Math.abs(b.deltaPct) !== Math.abs(a.deltaPct)
          ? Math.abs(b.deltaPct) - Math.abs(a.deltaPct)
          : b.pct - a.pct
        : b.pct !== a.pct
        ? b.pct - a.pct
        : Math.abs(b.deltaPct) - Math.abs(a.deltaPct)
    );

    return filtered;
  }, [attr, familyFilter, sortBy, hideZero]);

  const barScaleMax = useMemo(() => {
    let maxVal = 15;
    entries.forEach((e) => {
      if (e.pct > maxVal) maxVal = e.pct;
      if (e.priorPct > maxVal) maxVal = e.priorPct;
    });
    return maxVal;
  }, [entries]);

  const hiddenZeroCount = useMemo(() => {
    return Object.entries(attr.microDna).filter(
      ([algo, pct]) => pct <= 0 && (attr.normalizedWeightsUsed?.[algo] ?? 0) <= 0
    ).length;
  }, [attr]);

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 md:p-6 space-y-5">
      {/* En-tête de la boule inspectée */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 pb-4 border-b border-slate-800">
        <div className="flex items-start gap-3.5">
          <NumberBall number={attr.number} size="lg" />
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-base md:text-lg font-bold text-white">
                Profil Micro-ADN · Boule {attr.number}
              </h4>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border ${catMeta.chipClass}`}
              >
                <CatIcon size={12} />
                {catMeta.label}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 font-mono tabular-nums">
              <span>
                Rang pré-tirage{' '}
                <strong className="text-slate-100">
                  #{attr.preDrawRank ?? '—'} / 90
                </strong>
              </span>
              <span>·</span>
              <span>
                Score composite{' '}
                <strong className="text-slate-200">
                  {(attr.compositeScore ?? attr.predictedScore).toFixed(1)}
                </strong>
              </span>
              {attr.fromPrevMachine && (
                <>
                  <span>·</span>
                  <span className="text-amber-300 font-sans font-medium inline-flex items-center gap-1">
                    <Cpu size={12} /> Report machine n-1
                  </span>
                </>
              )}
              {!attr.fromPrevMachine && attr.inMachineTray && (
                <>
                  <span>·</span>
                  <span className="text-sky-300 font-sans font-medium inline-flex items-center gap-1">
                    <Cpu size={12} /> Présent plateau machine
                  </span>
                </>
              )}
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">{attr.explanation}</p>
          </div>
        </div>

        <div className="sm:text-right sm:border-l sm:border-slate-800 sm:pl-4 shrink-0">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Puissance Spectrale
          </div>
          <div className="text-xl font-mono font-bold text-purple-300 tabular-nums">
            {attr.spectralPower.toFixed(2)}
            <span className="text-xs text-slate-500 font-normal"> / 10</span>
          </div>
          <div className="text-[11px] text-indigo-300 font-medium">
            {attr.dominantAlgoLabel} ({attr.dominantWeight.toFixed(1)}%)
          </div>
        </div>
      </div>

      {/* Contrôles de tri et filtrage */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {DYNAMIC_FAMILIES.map((fam) => {
            const active = familyFilter === fam.id;
            return (
              <button
                key={String(fam.id)}
                type="button"
                onClick={() => setFamilyFilter(fam.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer border ${
                  active
                    ? 'bg-indigo-600/25 border-indigo-500/50 text-indigo-200'
                    : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                }`}
              >
                {fam.shortLabel}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setSortBy((prev) => (prev === 'activation' ? 'delta' : 'activation'))
            }
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 text-[11px] font-semibold text-slate-300 cursor-pointer"
          >
            <ArrowUpDown size={12} className="text-indigo-400" />
            <span>Tri : {sortBy === 'activation' ? 'Activation %' : 'Écart Δ vs Poids'}</span>
          </button>

          {hiddenZeroCount > 0 && (
            <button
              type="button"
              onClick={() => setHideZero((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 text-[11px] font-semibold text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              {hideZero ? <Eye size={12} /> : <EyeOff size={12} />}
              <span>
                {hideZero
                  ? `Afficher ${hiddenZeroCount} inactif${hiddenZeroCount > 1 ? 's' : ''}`
                  : 'Masquer 0%'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Légende de lecture */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
        <span>
          {entries.length} algorithme{entries.length > 1 ? 's' : ''} affiché
          {entries.length > 1 ? 's' : ''} · Barre pleine = Activation du numéro · Trait blanc = Poids global actif
        </span>
      </div>

      {/* Liste des activations Micro-ADN */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        {entries.map((item) => {
          const isDominant = item.algo === attr.dominantAlgo;
          const actWidthPct = Math.min(100, Math.max(0, (item.pct / barScaleMax) * 100));
          const priorMarkerPct = Math.min(
            100,
            Math.max(0, (item.priorPct / barScaleMax) * 100)
          );
          const deltaPositive = item.deltaPct >= 0;

          return (
            <div
              key={item.algo}
              className={`p-3 rounded-xl border transition-colors ${
                isDominant
                  ? 'bg-indigo-950/35 border-indigo-500/45'
                  : 'bg-slate-950/60 border-slate-800/80'
              }`}
            >
              <div className="flex items-start justify-between gap-2 mb-2">
                <div className="min-w-0">
                  <div
                    className={`text-xs font-semibold truncate ${
                      isDominant ? 'text-indigo-200' : 'text-slate-200'
                    }`}
                  >
                    {item.label}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {item.familyLabel} · Poids {item.priorPct.toFixed(1)}%
                  </div>
                </div>

                <div className="text-right shrink-0 font-mono tabular-nums">
                  <div
                    className={`text-xs font-bold ${
                      isDominant ? 'text-indigo-300' : 'text-slate-200'
                    }`}
                  >
                    {item.pct.toFixed(1)}%
                  </div>
                  <div
                    className={`text-[10px] font-semibold ${
                      Math.abs(item.deltaPct) < 0.15
                        ? 'text-slate-500'
                        : deltaPositive
                        ? 'text-emerald-400'
                        : 'text-rose-400'
                    }`}
                  >
                    Δ {deltaPositive ? '+' : ''}
                    {item.deltaPct.toFixed(1)}%
                  </div>
                </div>
              </div>

              <div
                className="relative w-full h-2 bg-slate-800 rounded-full overflow-hidden"
                title={`Activation: ${item.pct.toFixed(2)}% | Poids actif: ${item.priorPct.toFixed(2)}%`}
              >
                <div
                  className={`h-full rounded-full ${
                    isDominant
                      ? 'bg-indigo-400'
                      : deltaPositive
                      ? 'bg-sky-500/80'
                      : 'bg-slate-600'
                  }`}
                  style={{ width: `${actWidthPct}%` }}
                />
                {item.priorPct > 0 && (
                  <div
                    className="absolute top-0 bottom-0 w-0.5 bg-slate-100/80"
                    style={{ left: `${priorMarkerPct}%` }}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Note méthodologique */}
      <div className="p-3.5 bg-slate-950/70 rounded-xl border border-slate-800/80 flex items-start gap-2.5 text-xs text-slate-400 leading-relaxed">
        <Info size={15} className="text-indigo-400 shrink-0 mt-0.5" />
        <div>
          <span className="font-semibold text-slate-200">
            {hasExactLog
              ? 'Audit pré-tirage vérifié :'
              : 'Reconstitution causale anté-tirage :'}
          </span>{' '}
          Les activations des 25 canaux sont extraites strictement à partir de
          l’historique antérieur au {drawDateFormatted} par réponse log-Bayésienne
          continue, sans aucune donnée postérieure ni variable aléatoire.
        </div>
      </div>
    </div>
  );
};
