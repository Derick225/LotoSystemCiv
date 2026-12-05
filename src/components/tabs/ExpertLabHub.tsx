import React, { useState, useEffect, Suspense } from "react";
import { Activity, Share2, GitBranch, FlaskConical, Sliders, RefreshCw } from "lucide-react";
import { useNexusStore } from "../../store/useNexusStore";
import { audioEngine } from "../../utils/audioEngine";
import { lazyWithRetry } from "../../utils/lazyWithRetry";
import { LocalErrorBoundary } from "../ui/LocalErrorBoundary";

const SignalHub = lazyWithRetry(() => import("./SignalHub").then((m) => ({ default: m.SignalHub })), "SignalHub");
const TopologyHub = lazyWithRetry(() => import("./TopologyHub").then((m) => ({ default: m.TopologyHub })), "TopologyHub");
const DecisionTreeTab = lazyWithRetry(() => import("./DecisionTreeTab").then((m) => ({ default: m.DecisionTreeTab })), "DecisionTreeTab");
const SimulationTab = lazyWithRetry(() => import("./SimulationTab").then((m) => ({ default: m.SimulationTab })), "SimulationTab");
const NeuralWeightsAuditDashboard = lazyWithRetry(
  () => import("../prediction/NeuralWeightsAuditDashboard").then((m) => ({ default: m.NeuralWeightsAuditDashboard })),
  "NeuralWeightsAuditDashboard",
);

type LabSection = "signals" | "topology" | "forest" | "simulation" | "weights_audit";

const LabLoader = () => (
  <div className="py-20 flex flex-col items-center justify-center gap-3 border border-slate-200 dark:border-slate-800 rounded-2xl bg-white/50 dark:bg-slate-900/40">
    <RefreshCw size={20} className="animate-spin text-indigo-500" />
    <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
      Chargement du laboratoire stochastique...
    </span>
  </div>
);

export const ExpertLabHub: React.FC<{ drawName: string }> = ({ drawName }) => {
  const activeSubTab = useNexusStore((s) => s.activeSubTab);
  const [section, setSection] = useState<LabSection>("signals");

  useEffect(() => {
    if (!activeSubTab) return;
    const sub = activeSubTab.toLowerCase();
    if (sub === "decision_forest" || sub === "forest" || sub === "decision" || sub === "tree") {
      setSection("forest");
    } else if (sub === "weights_audit") {
      setSection("weights_audit");
    } else if (
      sub === "simulation" ||
      sub === "backtest" ||
      sub === "replay" ||
      sub === "whatif" ||
      sub === "walkforward" ||
      sub === "kelly" ||
      sub === "comparative"
    ) {
      setSection("simulation");
    } else if (
      sub === "topology" ||
      sub === "spatial" ||
      sub === "neural" ||
      sub === "synergy" ||
      sub === "interdraw" ||
      sub === "combinations" ||
      sub === "python" ||
      sub === "kernel"
    ) {
      setSection("topology");
    } else if (
      sub === "signals" ||
      sub === "stats" ||
      sub === "patterns" ||
      sub === "gaps" ||
      sub === "spectral" ||
      sub === "fractal" ||
      sub === "math" ||
      sub === "temporal" ||
      sub === "cluster" ||
      sub === "machine" ||
      sub === "academy"
    ) {
      setSection("signals");
    }
  }, [activeSubTab]);

  const sections: { id: LabSection; label: string; icon: React.ComponentType<{ size?: number; className?: string }> }[] = [
    { id: "signals", label: "Signaux & Fractales", icon: Activity },
    { id: "topology", label: "Topologie & Inter-Tirages", icon: Share2 },
    { id: "forest", label: "Forêts de Décision", icon: GitBranch },
    { id: "simulation", label: "Backtest & What-If", icon: FlaskConical },
    { id: "weights_audit", label: "Registre des 25 Poids", icon: Sliders },
  ];

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto max-w-full w-fit">
        {sections.map((item) => {
          const Icon = item.icon;
          const active = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                audioEngine.play("click");
                setSection(item.id);
              }}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              <Icon size={14} className={active ? "text-indigo-600 dark:text-indigo-400" : ""} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      <LocalErrorBoundary key={section} name={`ExpertLab_${section}`}>
        <Suspense fallback={<LabLoader />}>
          {section === "signals" && <SignalHub />}
          {section === "topology" && <TopologyHub drawName={drawName} />}
          {section === "forest" && <DecisionTreeTab drawName={drawName} />}
          {section === "simulation" && <SimulationTab drawName={drawName} />}
          {section === "weights_audit" && <NeuralWeightsAuditDashboard />}
        </Suspense>
      </LocalErrorBoundary>
    </div>
  );
};

export default ExpertLabHub;
