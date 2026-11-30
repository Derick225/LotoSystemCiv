import React from "react";
import {
  Activity,
  CheckCircle2,
  Cpu,
  History,
  RefreshCw,
  Sliders,
  Zap,
} from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { audioEngine } from "../../../utils/audioEngine";
import {
  BacktestResultsState,
  BacktestVerdictSummary,
  NEUTRAL_FDR_TOLERANCE,
  NULL_EXPECTED_HITS,
  NULL_PROB_AT_LEAST_2,
} from "./metaAnalystHelpers";

interface MetaBacktestCalibrationSectionProps {
  regimePivot: number;
  forensicGain: number;
  phaseFrequency: number;
  shannonEntropyFilter: boolean;
  isBacktesting: boolean;
  backtestResults: BacktestResultsState | null;
  backtestVerdict: BacktestVerdictSummary | null;
  onChangeRegimePivot: (val: number) => void;
  onChangeForensicGain: (val: number) => void;
  onChangePhaseFrequency: (val: number) => void;
  onToggleShannonFilter: () => void;
  onRunBacktest: () => void;
  onRunAnalysis: () => void;
  onClearBacktest: () => void;
}

export const MetaBacktestCalibrationSection: React.FC<
  MetaBacktestCalibrationSectionProps
> = ({
  regimePivot,
  forensicGain,
  phaseFrequency,
  shannonEntropyFilter,
  isBacktesting,
  backtestResults,
  backtestVerdict,
  onChangeRegimePivot,
  onChangeForensicGain,
  onChangePhaseFrequency,
  onToggleShannonFilter,
  onRunBacktest,
  onRunAnalysis,
  onClearBacktest,
}) => {
  return (
    <div className="space-y-6">
      <div
        id="platinum-calibration-panel"
        className="bg-slate-900/60 backdrop-blur-md rounded-3xl p-6 border border-white/5 space-y-6"
      >
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <h3 className="text-sm font-black text-white uppercase tracking-widest flex items-center gap-2">
              <Sliders size={16} className="text-amber-500" />
              Tableau de Calibration de Précision &amp; Paramètres Opérationnels
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              Ajustez les hyperparamètres continus et lancez un rétro-audit temporel
              pour auditer la validité empirique des modèles.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onRunBacktest}
              disabled={isBacktesting}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-white/5 text-[10px] font-black uppercase tracking-widest rounded-xl transition-colors disabled:opacity-50 flex items-center gap-2"
            >
              {isBacktesting ? (
                <>
                  <RefreshCw size={12} className="animate-spin" /> Audit rétrograde...
                </>
              ) : (
                <>
                  <History size={12} className="text-violet-400" /> Lancer Rétro-Audit
                </>
              )}
            </button>
            <button
              onClick={onRunAnalysis}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] font-black uppercase tracking-widest rounded-xl transition-all shadow-lg shadow-indigo-600/20 active:scale-95 flex items-center gap-2"
            >
              <Zap size={12} /> Appliquer &amp; Synchroniser
            </button>
          </div>
        </div>

        <div className="pt-4 border-t border-white/5 space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-4">
              {/* Regime Pivot Slider */}
              <div className="space-y-1.5">
                <div className="flex justify-between items-center text-[10px] font-black uppercase tracking-wider">
                  <span className="text-slate-400 flex items-center gap-1.5">
                    <Cpu size={12} className="text-indigo-400" /> Seuil Pivot de Régime
                  </span>
                  <span className="text-indigo-400 font-mono">
                    {regimePivot.toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  min="0.60"
                  max="0.95"
                  step="0.01"
                  value={regimePivot}
                  onChange={(e) => onChangeRegimePivot(Number(e.target.value))}
                  className="w-full accent-indigo-500 bg-slate-800 h-1.5 rounded-lg cursor-pointer"
                />
                <p className="text-[9px] text-slate-500 leading-normal">
                  Seuil d'inflexion stochastique. Détermine la limite de sensibilité
                  entre les régimes ordonnés et chaotiques.
                </p>
              </div>

              {/* Forensic Gain Slider */}
              <div className="space-y-1.5">
                <div className="flex justify-between items-center text-[10px] font-black uppercase tracking-wider">
                  <span className="text-slate-400 flex items-center gap-1.5">
                    <History size={12} className="text-violet-400" /> Gain Rétroactif
                    Forensic
                  </span>
                  <span className="text-violet-400 font-mono">
                    {forensicGain.toFixed(1)}x
                  </span>
                </div>
                <input
                  type="range"
                  min="0.1"
                  max="3.0"
                  step="0.1"
                  value={forensicGain}
                  onChange={(e) => onChangeForensicGain(Number(e.target.value))}
                  className="w-full accent-violet-500 bg-slate-800 h-1.5 rounded-lg cursor-pointer"
                />
                <p className="text-[9px] text-slate-500 leading-normal">
                  Intensité de correction d'erreurs. Multiplie la rétroaction des
                  dérives et manques historiques.
                </p>
              </div>
            </div>

            <div className="space-y-4">
              {/* Phase Frequency Slider */}
              <div className="space-y-1.5">
                <div className="flex justify-between items-center text-[10px] font-black uppercase tracking-wider">
                  <span className="text-slate-400 flex items-center gap-1.5">
                    <Activity size={12} className="text-rose-400" /> Phase
                    Trigonométrique
                  </span>
                  <span className="text-rose-400 font-mono">
                    {phaseFrequency.toFixed(1)} rad
                  </span>
                </div>
                <input
                  type="range"
                  min="0.2"
                  max="2.0"
                  step="0.1"
                  value={phaseFrequency}
                  onChange={(e) => onChangePhaseFrequency(Number(e.target.value))}
                  className="w-full accent-rose-500 bg-slate-800 h-1.5 rounded-lg cursor-pointer"
                />
                <p className="text-[9px] text-slate-500 leading-normal">
                  Dispersion orbitale des scénarios. Modifie le décalage fréquentiel
                  angulaire pour éviter les chevauchements.
                </p>
              </div>

              {/* Shannon Entropy Filter Toggle */}
              <div className="flex items-center justify-between p-3 bg-slate-800/50 rounded-2xl border border-white/5">
                <div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-300 block">
                    Filtre de Shannon (Réduction de Bruit)
                  </span>
                  <span className="text-[9px] text-slate-500 mt-0.5 block leading-normal max-w-xs">
                    Élimine de façon différentielle les bruits blancs sous le spectre
                    d'énergie moyenne.
                  </span>
                </div>
                <button
                  onClick={() => {
                    audioEngine.play("click");
                    onToggleShannonFilter();
                  }}
                  className={`w-12 h-6 rounded-full p-0.5 transition-colors duration-300 relative ${
                    shannonEntropyFilter ? "bg-indigo-600" : "bg-slate-700"
                  }`}
                >
                  <motion.div
                    layout
                    className="w-5 h-5 rounded-full bg-white shadow-md"
                    animate={{ x: shannonEntropyFilter ? 24 : 0 }}
                    transition={{
                      type: "spring",
                      stiffness: 500,
                      damping: 30,
                    }}
                  />
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Backtesting Results Dashboard */}
        <AnimatePresence>
          {backtestResults && (
            <motion.div
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.98 }}
              className="bg-slate-950/80 rounded-2xl p-5 border border-violet-500/10 space-y-5 pt-4"
            >
              <div className="flex justify-between items-center border-b border-white/5 pb-3">
                <div>
                  <h4 className="text-[10px] font-black text-violet-400 uppercase tracking-widest flex items-center gap-1.5">
                    <CheckCircle2 size={12} /> Diagnostic de l'Audit Temporel (Time
                    Machine)
                  </h4>
                  <p className="text-[10px] text-slate-400 mt-0.5">
                    Rapport d'autopsie stochastique simulé sur les{" "}
                    <strong>{backtestResults.trials}</strong> derniers tirages réels.
                  </p>
                </div>
                <button
                  onClick={() => {
                    audioEngine.play("click");
                    onClearBacktest();
                  }}
                  className="text-slate-500 hover:text-slate-300 text-[10px] font-bold uppercase tracking-wider font-mono p-1"
                >
                  Effacer
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {Object.entries(backtestResults.scenariosStats).map(
                  ([id, stats]) => (
                    <div
                      key={id}
                      className="p-4 bg-slate-900 rounded-xl border border-white/5 space-y-2"
                    >
                      <div className="flex justify-between items-start">
                        <span className="text-[11px] font-black text-white uppercase truncate max-w-[130px]">
                          {stats.name}
                        </span>
                        <span className="text-[10px] font-mono text-slate-500">
                          ≥2 bons :{" "}
                          <strong className="text-emerald-400">
                            {stats.ge2Rate}%
                          </strong>
                        </span>
                      </div>
                      <div className="space-y-1">
                        <div className="flex justify-between text-[9px] font-mono text-slate-400">
                          <span>Hits moyens</span>
                          <span className="text-slate-300">
                            {stats.meanHits} / 5{" "}
                            <span className="text-slate-500">
                              (aléatoire {stats.expectedHits})
                            </span>
                          </span>
                        </div>
                        <div className="relative w-full bg-slate-850 h-1 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-violet-500 to-indigo-500"
                            style={{ width: `${(stats.meanHits / 5) * 100}%` }}
                          />
                          <div
                            className="absolute top-0 h-full w-px bg-slate-400/70"
                            style={{
                              left: `${(stats.expectedHits / 5) * 100}%`,
                            }}
                            title={`Espérance sous tirage équitable : ${stats.expectedHits}`}
                          />
                        </div>
                      </div>
                      <span className="text-[9px] font-mono text-slate-500 block">
                        Nombre total de hits :{" "}
                        <strong className="text-indigo-400">
                          {stats.totalHits}
                        </strong>
                      </span>
                      <span className="text-[9px] font-mono text-slate-500 block">
                        Test équité (≥2 bons) :{" "}
                        {stats.pValue === null || stats.qValue === null ? (
                          <span className="text-slate-400">
                            n/d — échantillon insuffisant
                          </span>
                        ) : (
                          <>
                            p ={" "}
                            <strong className="text-slate-300">
                              {stats.pValue.toFixed(3)}
                            </strong>
                            {" · "}q (FDR) ={" "}
                            <strong
                              className={
                                stats.qValue <= NEUTRAL_FDR_TOLERANCE
                                  ? "text-emerald-400"
                                  : "text-slate-300"
                              }
                            >
                              {stats.qValue.toFixed(3)}
                            </strong>
                          </>
                        )}
                      </span>
                    </div>
                  )
                )}
              </div>

              <div className="p-3 bg-indigo-500/5 rounded-xl border border-indigo-500/15 space-y-1.5 text-[10px]">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">
                    Plus grand nombre de hits observés sur la fenêtre :
                  </span>
                  <span className="font-black text-emerald-400 uppercase tracking-wider">
                    {backtestResults.bestScenario}
                  </span>
                </div>
                <p className="text-[9px] font-mono text-slate-500 leading-relaxed">
                  Référence tirage équitable (loi hypergéométrique exacte 5/90) :{" "}
                  {NULL_EXPECTED_HITS.toFixed(2)} hit(s) attendu(s) par tirage et{" "}
                  {(NULL_PROB_AT_LEAST_2 * 100).toFixed(2)}% de tirages à ≥2 bons
                  numéros.{" "}
                  {backtestVerdict === null || backtestVerdict.testedCount === 0 ? (
                    <>
                      Aucun test de significativité n'a pu être calculé sur cette
                      fenêtre : la conclusion reste indéterminée.
                    </>
                  ) : backtestVerdict.rejected.length === 0 ? (
                    <>
                      Test binomial exact unilatéral (n = {backtestResults.trials})
                      sur {backtestVerdict.testedCount} scénario(s) puis correction
                      FDR : la plus petite q-value observée est{" "}
                      {backtestVerdict.minQ?.toFixed(3)}, au-dessus de la tolérance
                      dérivée du jeu ({(NEUTRAL_FDR_TOLERANCE * 100).toFixed(2)}% =
                      proportion neutre 5/90). Aucun scénario ne se distingue
                      significativement du hasard sur cette fenêtre.
                    </>
                  ) : (
                    <>
                      Test binomial exact unilatéral (n = {backtestResults.trials})
                      puis correction FDR : {backtestVerdict.rejected.join(", ")}{" "}
                      passe(nt) sous la tolérance dérivée du jeu (
                      {(NEUTRAL_FDR_TOLERANCE * 100).toFixed(2)}% = 5/90). À confirmer
                      sur une fenêtre plus longue avant toute conclusion
                      opérationnelle.
                    </>
                  )}
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};
