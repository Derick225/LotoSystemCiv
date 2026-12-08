import React from "react";
import { Scale, Waves, Activity, Cpu } from "lucide-react";
import type { MarkowitzPortfolioReport } from "../../services/prediction/markowitzKellyPortfolioService";
import type { KalmanRegimeState } from "../../services/prediction/stochasticKalmanRegimeService";
import type { SpatioTemporalHawkesReport } from "../../services/prediction/spatioTemporalHawkes2DService";
import { NumberBall } from "../NumberBall";

interface PlatinumStochasticModelCardProps {
  markowitz?: MarkowitzPortfolioReport;
  kalman?: KalmanRegimeState;
  hawkes?: SpatioTemporalHawkesReport;
  selectedScenarioId?: string | null;
  onSelectScenarioId?: (id: string) => void;
}

export const PlatinumStochasticModelCard: React.FC<
  PlatinumStochasticModelCardProps
> = ({ markowitz, kalman, hawkes, selectedScenarioId, onSelectScenarioId }) => {
  if (!markowitz && !kalman && !hawkes) {
    return null;
  }

  const isBreakDetected = (kalman?.regimeBreakIntensity ?? 0) > 0.5;

  return (
    <div className="bg-slate-950 border border-slate-800 rounded-xl p-5 sm:p-6 space-y-5">
      {/* En-tête Télémétrie Stochastique */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-slate-800 pb-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Cpu size={14} className="text-indigo-400" />
            <span className="font-semibold text-slate-200">
              Modélisation Stochastique Continue
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-emerald-400">
              ● Déterministe C∞
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Frontière Efficiente Markowitz-Kelly, Processus Spatio-Temporel
            Hawkes 2D (grille 9×10) et Filtre Kalman EKF sur l'entropie.
          </p>
        </div>

        <div className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
          {markowitz && (
            <span>
              Sharpe Portefeuille :{" "}
              <strong className="text-slate-200">
                {markowitz.portfolioSharpeRatio.toFixed(2)}
              </strong>
            </span>
          )}
        </div>
      </div>

      {/* Grille 3 colonnes à niveau d'élévation unique */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-stretch">
        {/* 1. Markowitz & Kelly Multi-Scénarios */}
        <div className="bg-slate-900/60 border border-slate-800 rounded-lg p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-bold text-indigo-400 flex items-center gap-1.5">
                <Scale size={13} /> Markowitz &amp; Simplexe
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                Levier{" "}
                <strong className="text-emerald-400">
                  {markowitz
                    ? (markowitz.globalKellyLeverage * 100).toFixed(1)
                    : "0.0"}
                  %
                </strong>
              </span>
            </div>

            {markowitz ? (
              <div className="space-y-2">
                {markowitz.allocations.map((alloc) => {
                  const isSelected = selectedScenarioId === alloc.id;
                  return (
                    <button
                      type="button"
                      key={alloc.id}
                      onClick={() => onSelectScenarioId?.(alloc.id)}
                      className={`w-full text-left cursor-pointer rounded-md p-1.5 transition-colors border ${
                        isSelected
                          ? "bg-slate-800 border-indigo-500/50"
                          : "border-transparent hover:bg-slate-800/60"
                      }`}
                    >
                      <div className="flex justify-between items-center text-xs mb-1 font-mono tabular-nums">
                        <span className="text-slate-200 font-medium truncate">
                          {alloc.name}
                        </span>
                        <span className="text-indigo-300 font-bold">
                          {(alloc.markowitzWeight * 100).toFixed(1)}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full bg-slate-800 rounded-sm overflow-hidden">
                        <div
                          className="h-full bg-indigo-500"
                          style={{
                            width: `${Math.max(alloc.markowitzWeight * 100, 2)}%`,
                          }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                Portefeuille non calculé.
              </p>
            )}
          </div>

          {markowitz && (
            <div className="grid grid-cols-2 gap-2 pt-3 mt-3 border-t border-slate-800 text-xs font-mono tabular-nums">
              <div className="bg-slate-950/70 p-2 rounded-md border border-slate-800/80">
                <span className="text-slate-500 block text-[11px]">
                  Rendement μp
                </span>
                <span className="text-slate-200 font-semibold">
                  {markowitz.portfolioExpectedReturn.toFixed(3)}
                </span>
              </div>
              <div className="bg-slate-950/70 p-2 rounded-md border border-slate-800/80">
                <span className="text-slate-500 block text-[11px]">
                  Volatilité σp
                </span>
                <span className="text-slate-200 font-semibold">
                  {markowitz.portfolioVolatility.toFixed(3)}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* 2. Processus Spatio-Temporel Hawkes 2D */}
        <div className="bg-slate-900/60 border border-slate-800 rounded-lg p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-bold text-cyan-400 flex items-center gap-1.5">
                <Waves size={13} /> Hawkes 2D (Toroïdal 9×10)
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                E ={" "}
                <strong className="text-cyan-300">
                  {hawkes ? hawkes.totalSpatioTemporalEnergy.toFixed(1) : "n/d"}
                </strong>
              </span>
            </div>

            {hawkes ? (
              <div className="space-y-3">
                <div className="bg-slate-950/70 border border-slate-800 rounded-lg p-3 flex items-center justify-between">
                  <div>
                    <span className="text-[11px] font-mono text-cyan-400 block">
                      Hotspot Dominant
                    </span>
                    <span className="text-xs text-slate-200 font-medium">
                      Boule {hawkes.dominantHotspot} (excitation maximale)
                    </span>
                  </div>
                  <NumberBall
                    number={hawkes.dominantHotspot}
                    size="md"
                    isAttractor
                  />
                </div>

                <div className="space-y-1.5">
                  <span className="text-xs text-slate-400 block">
                    Top 5 Nœuds d'Intensité Spatiale :
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {hawkes.nodes.slice(0, 5).map((node) => (
                      <div
                        key={node.number}
                        className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 px-2 py-1 rounded-md"
                      >
                        <NumberBall number={node.number} size="xs" />
                        <span className="text-[11px] font-mono tabular-nums text-slate-300">
                          {node.normalizedScore.toFixed(0)}%
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                Noyau Hawkes 2D désactivé dans la configuration active.
              </p>
            )}
          </div>

          {hawkes && (
            <div className="grid grid-cols-2 gap-2 pt-3 mt-3 border-t border-slate-800 text-xs font-mono tabular-nums">
              <div className="bg-slate-950/70 p-2 rounded-md border border-slate-800/80">
                <span className="text-slate-500 block text-[11px]">
                  Déclin βt
                </span>
                <span className="text-cyan-300 font-semibold">
                  {hawkes.temporalDecayBeta.toFixed(4)}
                </span>
              </div>
              <div className="bg-slate-950/70 p-2 rounded-md border border-slate-800/80">
                <span className="text-slate-500 block text-[11px]">
                  Dispersion σs
                </span>
                <span className="text-cyan-300 font-semibold">
                  {hawkes.spatialSpreadSigma.toFixed(2)}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* 3. Filtre Kalman EKF sur l'Entropie */}
        <div className="bg-slate-900/60 border border-slate-800 rounded-lg p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-bold text-emerald-400 flex items-center gap-1.5">
                <Activity size={13} /> Filtre Kalman EKF
              </span>
              <span
                className={`text-xs font-mono ${
                  isBreakDetected ? "text-rose-400" : "text-emerald-400"
                }`}
              >
                {isBreakDetected ? "▲ Rupture CUSUM" : "● Flux Homogène"}
              </span>
            </div>

            {kalman ? (
              <div className="space-y-3.5">
                <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums">
                  <div className="bg-slate-950/70 p-2.5 rounded-md border border-slate-800/80">
                    <span className="text-slate-500 block text-[11px]">
                      Entropie Ĥ
                    </span>
                    <span className="text-emerald-400 font-bold">
                      {kalman.filteredEntropy.toFixed(4)} bit
                    </span>
                  </div>
                  <div className="bg-slate-950/70 p-2.5 rounded-md border border-slate-800/80">
                    <span className="text-slate-500 block text-[11px]">
                      Dérive Ḣ
                    </span>
                    <span className="text-slate-200 font-bold">
                      {kalman.entropyVelocity.toFixed(5)}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex justify-between items-center text-xs font-mono tabular-nums">
                    <span className="text-slate-400">
                      Probabilités de Régime
                    </span>
                    <span className="text-slate-500 text-[11px]">
                      K₀ = {kalman.kalmanGain[0].toFixed(2)}
                    </span>
                  </div>
                  <div className="w-full bg-slate-800 h-2 rounded-sm overflow-hidden flex">
                    <div
                      className="bg-emerald-500 h-full"
                      style={{ width: `${kalman.probStable * 100}%` }}
                      title={`Stable : ${(kalman.probStable * 100).toFixed(1)}%`}
                    />
                    <div
                      className="bg-amber-500 h-full"
                      style={{ width: `${kalman.probTransition * 100}%` }}
                      title={`Transition : ${(kalman.probTransition * 100).toFixed(1)}%`}
                    />
                    <div
                      className="bg-rose-500 h-full"
                      style={{ width: `${kalman.probChaotic * 100}%` }}
                      title={`Chaotique : ${(kalman.probChaotic * 100).toFixed(1)}%`}
                    />
                  </div>
                  <div className="flex justify-between text-[11px] font-mono tabular-nums">
                    <span className="text-emerald-400">
                      Stable {(kalman.probStable * 100).toFixed(1)}%
                    </span>
                    <span className="text-amber-400">
                      Trans {(kalman.probTransition * 100).toFixed(1)}%
                    </span>
                    <span className="text-rose-400">
                      Chaot {(kalman.probChaotic * 100).toFixed(1)}%
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                Filtre EKF non disponible.
              </p>
            )}
          </div>

          {kalman && (
            <div className="pt-3 mt-3 border-t border-slate-800 space-y-1.5">
              <div className="flex justify-between text-xs font-mono tabular-nums">
                <span className="text-slate-400">Intensité Rupture CUSUM</span>
                <span className="text-slate-200 font-bold">
                  {kalman.regimeBreakIntensity.toFixed(3)}
                </span>
              </div>
              <div className="h-1.5 w-full bg-slate-800 rounded-sm overflow-hidden">
                <div
                  className="h-full bg-rose-500"
                  style={{
                    width: `${Math.min(kalman.regimeBreakIntensity * 100, 100)}%`,
                  }}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
