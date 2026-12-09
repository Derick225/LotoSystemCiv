import React, { useState, useMemo, useEffect } from "react";
import { Prediction } from "../../types";
import { NumberBall } from "../NumberBall";
import { audioEngine } from "../../utils/audioEngine";
import { saveTicket } from "../../services/userPreferencesService";
import { useToast } from "../ui/Toast";
import {
  interpolatePredictionScenarios,
  SimulationScenarioItem,
  HONEST_NOTE,
} from "../../services/prediction/predictionScenarios";
import {
  Sparkles,
  ShieldCheck,
  Zap,
  Clock,
  Layers,
  CheckCircle2,
  Sliders,
  Info,
  BookmarkPlus,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

interface OracleScenarioMatrixDeckProps {
  prediction: Prediction;
  drawName: string;
  onAdoptTicket?: (numbers: number[], scenarioName: string) => void;
}

const formatCoherence = (value: number | null | undefined): string =>
  typeof value === "number" ? `${value}%` : "n/d";

export const OracleScenarioMatrixDeck: React.FC<OracleScenarioMatrixDeckProps> =
  React.memo(({ prediction, drawName, onAdoptTicket }) => {
    const { showToast } = useToast();

    const rawScenarios: SimulationScenarioItem[] = useMemo(
      () =>
        (prediction.simulationScenarios as
          | SimulationScenarioItem[]
          | undefined) ?? [],
      [prediction]
    );

    const scenarioKey = useMemo(
      () => rawScenarios.map((s) => s.scenarioId).join("|"),
      [rawScenarios]
    );

    const [activeScenarioId, setActiveScenarioId] = useState<string>(
      rawScenarios[0]?.scenarioId || ""
    );
    const [isMorphingOpen, setIsMorphingOpen] = useState(false);
    const [morphTargetId, setMorphTargetId] = useState<string>(
      rawScenarios[1]?.scenarioId || rawScenarios[0]?.scenarioId || ""
    );
    const [morphAlpha, setMorphAlpha] = useState<number>(0.5);
    const [isSavingTicket, setIsSavingTicket] = useState(false);

    useEffect(() => {
      setActiveScenarioId((prev) =>
        rawScenarios.some((s) => s.scenarioId === prev)
          ? prev
          : rawScenarios[0]?.scenarioId || ""
      );
      setMorphTargetId((prev) =>
        rawScenarios.some((s) => s.scenarioId === prev)
          ? prev
          : rawScenarios[1]?.scenarioId || rawScenarios[0]?.scenarioId || ""
      );
    }, [scenarioKey, rawScenarios]);

    const activeScenario = useMemo(() => {
      return (
        rawScenarios.find((s) => s.scenarioId === activeScenarioId) ||
        rawScenarios[0]
      );
    }, [rawScenarios, activeScenarioId]);

    const targetScenario = useMemo(() => {
      return (
        rawScenarios.find((s) => s.scenarioId === morphTargetId) ||
        rawScenarios[1] ||
        rawScenarios[0]
      );
    }, [rawScenarios, morphTargetId]);

    const morphedResult = useMemo(() => {
      if (!activeScenario || !targetScenario) return null;
      return interpolatePredictionScenarios(
        activeScenario,
        targetScenario,
        morphAlpha
      );
    }, [activeScenario, targetScenario, morphAlpha]);

    const getRiskBadge = (profile: string) => {
      switch (profile) {
        case "DEFENSIVE":
          return {
            label: "Défensif · Basse Variance",
            accent: "text-emerald-400",
            icon: <ShieldCheck size={12} />,
          };
        case "AGGRESSIVE":
          return {
            label: "Agressif · Lyapunov",
            accent: "text-rose-400",
            icon: <Zap size={12} />,
          };
        case "RECURRENT":
          return {
            label: "Temporel · Hawkes",
            accent: "text-cyan-400",
            icon: <Clock size={12} />,
          };
        case "ADVERSARIAL":
          return {
            label: "Anti-Leurres · Adversarial",
            accent: "text-amber-400",
            icon: <Layers size={12} />,
          };
        case "BALANCED":
        default:
          return {
            label: "Équilibré · Consensus",
            accent: "text-indigo-400",
            icon: <Sparkles size={12} />,
          };
      }
    };

    const handleApplyTicket = (ticketToApply: number[], name: string) => {
      audioEngine.play("success");
      onAdoptTicket?.(ticketToApply, name);
      showToast(
        `Vecteur « ${name} » appliqué comme combinaison principale.`,
        "success"
      );
    };

    const handleSaveScenarioTicket = async (
      ticketToSave: number[],
      name: string
    ) => {
      if (!ticketToSave.length) return;
      setIsSavingTicket(true);
      try {
        audioEngine.play("success");
        await saveTicket({
          drawName,
          numbers: [...ticketToSave].sort((a, b) => a - b),
          strategy: `Oracle Scénario · ${name}`,
        });
        showToast(
          `Scénario « ${name} » [${ticketToSave.join(" - ")}] enregistré au Portefeuille.`,
          "success"
        );
      } catch {
        showToast("Erreur lors de l'enregistrement du ticket.", "error");
      } finally {
        setIsSavingTicket(false);
      }
    };

    if (rawScenarios.length === 0) {
      return (
        <div className="bg-slate-950/95 rounded-2xl p-6 border border-slate-800 space-y-3">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-slate-900 text-slate-400 border border-slate-800 shrink-0">
              <Layers size={18} />
            </div>
            <div>
              <h3 className="text-sm font-black text-white uppercase tracking-wider">
                Matrice des Scénarios Probabilistes
              </h3>
              <p className="text-xs text-slate-400">
                Aucune matrice de scénarios n&apos;a été produite pour cette prédiction.
              </p>
            </div>
          </div>
          <p className="text-[11px] text-slate-500 leading-relaxed">
            Les profils sont synthétisés par le moteur local à partir du vecteur de
            scores débruité. Leur absence signifie que cette prédiction provient
            d&apos;une restauration antérieure ou d&apos;un mode externe.
          </p>
        </div>
      );
    }

    return (
      <section className="bg-slate-950/95 rounded-2xl p-6 sm:p-7 border border-slate-800 space-y-6">
        {/* En-tête console unboxed */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 pb-4 border-b border-slate-800">
          <div className="flex items-start sm:items-center gap-3">
            <div className="p-2.5 rounded-xl bg-indigo-950/60 text-indigo-400 border border-indigo-500/30 shrink-0">
              <Layers size={18} />
            </div>
            <div className="space-y-1">
              <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400 tabular-nums">
                {rawScenarios.length} profils déterministes · {drawName}
              </div>
              <h3 className="text-base sm:text-lg font-black text-white uppercase tracking-tight">
                Matrice des Scénarios Probabilistes
              </h3>
              <p className="text-xs text-slate-400">
                Exploration multi-régimes Oracle Base. Les pourcentages indiquent une
                cohérence interne sur le simplexe, jamais une cote de gain.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              audioEngine.play("click");
              setIsMorphingOpen(!isMorphingOpen);
            }}
            className={`px-3.5 py-2 rounded-xl text-xs font-mono font-bold uppercase tracking-wider inline-flex items-center gap-2 border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              isMorphingOpen
                ? "bg-indigo-600 text-white border-indigo-400/50"
                : "bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white border-slate-700"
            }`}
          >
            <Sliders size={14} />
            <span>
              {isMorphingOpen ? "Fermer Morphing" : "Morphing Continu (α)"}
            </span>
          </button>
        </div>

        {/* Grille des Scénarios */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {rawScenarios.map((sc) => {
            const isSelected = sc.scenarioId === activeScenarioId;
            const badge = getRiskBadge(sc.riskProfile);

            return (
              <button
                type="button"
                key={sc.scenarioId}
                onClick={() => {
                  audioEngine.play("click");
                  setActiveScenarioId(sc.scenarioId);
                }}
                className={`p-4 rounded-xl border transition-colors cursor-pointer flex flex-col justify-between gap-3 text-left ${
                  isSelected
                    ? "bg-indigo-950/35 border-indigo-500/70"
                    : "bg-slate-900/70 border-slate-800 hover:border-slate-700"
                }`}
              >
                <div className="space-y-2 w-full">
                  <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                    <span
                      className={`inline-flex items-center gap-1.5 font-bold uppercase tracking-wider ${badge.accent}`}
                    >
                      {badge.icon}
                      <span>{badge.label}</span>
                    </span>
                    <span
                      className="font-bold text-slate-200 tabular-nums"
                      title={HONEST_NOTE}
                    >
                      {formatCoherence(sc.coherenceScore)}
                    </span>
                  </div>

                  <h4 className="text-xs font-black text-white line-clamp-1">
                    {sc.scenarioName}
                  </h4>

                  <p className="text-[11px] text-slate-400 leading-snug line-clamp-2">
                    {sc.description}
                  </p>
                </div>

                <div className="pt-2.5 border-t border-slate-800/80 flex items-center justify-between gap-2 w-full">
                  <div className="flex items-center gap-1.5 font-mono tabular-nums">
                    {sc.ticket.map((num) => (
                      <span
                        key={num}
                        className="w-6 h-6 rounded-lg bg-slate-950 border border-slate-800 text-slate-200 text-[10px] font-black flex items-center justify-center"
                      >
                        {num}
                      </span>
                    ))}
                  </div>

                  {isSelected && (
                    <span className="text-[10px] font-mono font-bold uppercase text-indigo-400 inline-flex items-center gap-1">
                      <CheckCircle2 size={12} /> Actif
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* Panneau du Scénario Actif */}
        {activeScenario && !isMorphingOpen && (
          <div className="p-4 sm:p-5 rounded-xl bg-slate-900/80 border border-slate-800 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono uppercase tracking-wider">
                <span className="text-slate-400">Scénario sélectionné</span>
                <span aria-hidden="true" className="text-slate-600">
                  ·
                </span>
                <span className="text-indigo-400 font-bold">
                  {activeScenario.scenarioName}
                </span>
                <span aria-hidden="true" className="text-slate-600">
                  ·
                </span>
                <span className="text-slate-300 tabular-nums">
                  Cohérence {formatCoherence(activeScenario.coherenceScore)}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {activeScenario.ticket.map((num) => (
                  <NumberBall key={num} number={num} size="md" isAttractor={true} />
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 w-full md:w-auto justify-end">
              <button
                type="button"
                onClick={() =>
                  handleSaveScenarioTicket(
                    activeScenario.ticket,
                    activeScenario.scenarioName
                  )
                }
                disabled={isSavingTicket}
                className="px-4 py-2.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-emerald-500/35 text-emerald-300 font-mono font-bold text-xs uppercase tracking-wider inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              >
                <BookmarkPlus size={14} />
                <span>Sauver</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  handleApplyTicket(
                    activeScenario.ticket,
                    activeScenario.scenarioName
                  )
                }
                className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 border border-indigo-400/50 text-white font-mono font-bold text-xs uppercase tracking-wider inline-flex items-center gap-2 transition-colors cursor-pointer"
              >
                <CheckCircle2 size={14} />
                <span>Adopter ce Scénario</span>
              </button>
            </div>
          </div>
        )}

        {/* Morphing Continu α ∈ [0, 1] */}
        <AnimatePresence>
          {isMorphingOpen && activeScenario && targetScenario && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              className="p-5 rounded-xl bg-slate-900/90 border border-indigo-500/40 space-y-5"
            >
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 pb-3 border-b border-slate-800">
                <div className="flex items-center gap-2 text-xs font-mono font-bold uppercase tracking-wider text-white">
                  <Sliders size={15} className="text-indigo-400" />
                  <span>Morphing Continu d&apos;Inférence (Gradient α)</span>
                </div>
                <div className="text-xs font-mono text-cyan-300 tabular-nums">
                  α = {(morphAlpha * 100).toFixed(0)}% ·{" "}
                  {morphedResult?.dominantScenario}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-[10px] font-mono font-bold uppercase text-slate-400 block">
                    Pôle Initial (A : α = 0.0)
                  </label>
                  <select
                    value={activeScenarioId}
                    onChange={(e) => setActiveScenarioId(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                  >
                    {rawScenarios.map((s) => (
                      <option key={s.scenarioId} value={s.scenarioId}>
                        {s.scenarioName} — cohérence{" "}
                        {formatCoherence(s.coherenceScore)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-mono font-bold uppercase text-slate-400 block">
                    Pôle Cible (B : α = 1.0)
                  </label>
                  <select
                    value={morphTargetId}
                    onChange={(e) => setMorphTargetId(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
                  >
                    {rawScenarios.map((s) => (
                      <option key={s.scenarioId} value={s.scenarioId}>
                        {s.scenarioName} — cohérence{" "}
                        {formatCoherence(s.coherenceScore)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-2 pt-1">
                <div className="flex justify-between items-center text-[10px] font-mono uppercase text-slate-400 tabular-nums">
                  <span>100% {activeScenario.scenarioName}</span>
                  <span className="text-indigo-400 font-bold">
                    α = {(morphAlpha * 100).toFixed(0)}%
                  </span>
                  <span>100% {targetScenario.scenarioName}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={morphAlpha}
                  onChange={(e) => setMorphAlpha(parseFloat(e.target.value))}
                  className="w-full accent-indigo-500 cursor-pointer h-2 bg-slate-950 rounded-lg"
                />
              </div>

              {morphedResult && (
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums">
                      <span className="uppercase text-indigo-400 font-bold">
                        Vecteur Interpolé
                      </span>
                      <span className="text-slate-400">
                        (Cohérence :{" "}
                        {formatCoherence(morphedResult.interpolatedProbability)})
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {morphedResult.ticket.map((num) => (
                        <NumberBall
                          key={num}
                          number={num}
                          size="sm"
                          isAttractor={true}
                        />
                      ))}
                    </div>
                    <p className="text-[10px] text-slate-400 flex items-center gap-1.5 leading-snug max-w-lg">
                      <Info size={11} className="shrink-0 text-cyan-400" />
                      <span>
                        {morphedResult.interpolatedProbability === null
                          ? "Cohérence non mesurable : un des deux pôles n'a pas d'indicateur calculé."
                          : "Indicateur interne interpolé entre les deux pôles. " +
                            HONEST_NOTE}
                      </span>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto justify-end">
                    <button
                      type="button"
                      onClick={() =>
                        handleSaveScenarioTicket(
                          morphedResult.ticket,
                          `Morphing ${morphedResult.dominantScenario}`
                        )
                      }
                      disabled={isSavingTicket}
                      className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-emerald-500/35 text-emerald-300 text-xs font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <BookmarkPlus size={13} />
                      <span>Sauver</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleApplyTicket(
                          morphedResult.ticket,
                          `Morphing ${morphedResult.dominantScenario}`
                        )
                      }
                      className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 border border-indigo-400/50 text-white text-xs font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <CheckCircle2 size={14} />
                      <span>Adopter Vecteur</span>
                    </button>
                  </div>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </section>
    );
  });
