import React, { useMemo } from "react";
import { useNexusStore } from "../store/useNexusStore";
import { motion, AnimatePresence } from "framer-motion";
import { X, Network, Atom, ShieldAlert, Cpu } from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";

import { LABELS_MAP } from "../hooks/useAlgorithmSync";

export const ExplainabilityDrawer: React.FC = () => {
  const inspectingNumber = useNexusStore((state) => state.inspectingNumber);
  const setInspectingNumber = useNexusStore(
    (state) => state.setInspectingNumber
  );
  const lastPrediction = useNexusStore((state) => state.lastPrediction);

  const resolvedData = useMemo(() => {
    if (!inspectingNumber || !lastPrediction) return null;
    const directExp = lastPrediction.explainabilityData?.[inspectingNumber];
    if (directExp) {
      return {
        shapValues: directExp.shapValues || {},
        topologicalTension: directExp.topologicalTension,
        dnaOrbitingIndex: directExp.dnaOrbitingIndex,
        physicsArchetype: directExp.physicsArchetype,
        narrativeInterpretation: directExp.narrativeInterpretation,
      };
    }

    const xapEntry = lastPrediction.xapExp?.find(
      (x) => x.number === inspectingNumber
    );
    const bd = lastPrediction.breakdown?.[inspectingNumber];
    if (!xapEntry && !bd) return null;

    return {
      shapValues: xapEntry?.shapleyValues || bd || {},
      topologicalTension: null as number | null,
      dnaOrbitingIndex: null as number | null,
      physicsArchetype: xapEntry?.dominantAlgo
        ? (LABELS_MAP as Record<string, string>)[String(xapEntry.dominantAlgo)] ||
          String(xapEntry.dominantAlgo)
        : undefined,
      narrativeInterpretation: undefined as string | undefined,
    };
  }, [inspectingNumber, lastPrediction]);

  const shapData = useMemo(() => {
    if (!resolvedData?.shapValues) return [];
    const entries = Object.entries(resolvedData.shapValues)
      .map(([algo, val]) => {
        const friendlyName =
          (LABELS_MAP as Record<string, string>)[algo] || algo;
        return {
          algo: friendlyName,
          rawKey: algo,
          val: Math.max(0, Number(val) || 0),
        };
      })
      .sort((a, b) => b.val - a.val);
    return entries.slice(0, 10);
  }, [resolvedData]);

  if (!inspectingNumber || !resolvedData) return null;

  return (
    <AnimatePresence>
      <motion.div
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ type: "spring", damping: 25, stiffness: 200 }}
        className="fixed bottom-0 left-0 right-0 z-50 bg-slate-950/95 backdrop-blur-xl border-t border-slate-800 shadow-2xl p-6 rounded-t-2xl max-h-[85vh] overflow-y-auto text-slate-100"
      >
        <div className="max-w-5xl mx-auto">
          <div className="flex justify-between items-start mb-6 border-b border-slate-800 pb-4">
            <div>
              <h2 className="text-xl font-bold text-white flex items-center gap-3">
                <span className="w-10 h-10 bg-indigo-600 border border-indigo-400 text-white flex items-center justify-center rounded-full text-lg font-mono tabular-nums">
                  {inspectingNumber}
                </span>
                <span>XAP · Diagnostic d'Attribution</span>
              </h2>
              <p className="text-slate-400 text-xs mt-1">
                Décomposition des canaux déterministes ayant contribué au score du numéro {inspectingNumber}.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setInspectingNumber(null)}
              className="p-2 hover:bg-slate-800 rounded-lg border border-slate-800 transition-colors cursor-pointer"
              aria-label="Fermer l'inspecteur XAP"
            >
              <X size={18} className="text-slate-400" />
            </button>
          </div>

          <div className="grid md:grid-cols-2 gap-6">
            <div className="space-y-3">
              <h3 className="text-xs font-mono uppercase tracking-wider text-slate-400 flex items-center gap-2">
                <Network size={14} className="text-cyan-400" />
                <span>Contributions par Canal (Top {shapData.length})</span>
              </h3>
              <div className="h-64 w-full bg-slate-900 rounded-xl p-4 border border-slate-800">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={shapData}
                    layout="vertical"
                    margin={{ top: 0, right: 12, left: 20, bottom: 0 }}
                  >
                    <XAxis
                      type="number"
                      tick={{ fontSize: 10, fill: "#64748b" }}
                    />
                    <YAxis
                      dataKey="algo"
                      type="category"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fontSize: 10, fill: "#94a3b8" }}
                      width={120}
                    />
                    <Tooltip
                      cursor={{ fill: "rgba(255,255,255,0.04)" }}
                      contentStyle={{
                        backgroundColor: "#0f172a",
                        borderColor: "#334155",
                        borderRadius: "8px",
                        fontSize: "11px",
                        color: "#f8fafc",
                      }}
                    />
                    <Bar dataKey="val" radius={[0, 4, 4, 0]}>
                      {shapData.map((_entry, index) => (
                        <Cell
                          key={`cell-${index}`}
                          fill={
                            index < 2
                              ? "#06b6d4"
                              : index < 5
                                ? "#6366f1"
                                : "#475569"
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="bg-slate-900 p-4 rounded-xl border border-slate-800 space-y-1">
                  <div className="text-[11px] font-mono uppercase text-slate-400 flex items-center gap-1.5">
                    <ShieldAlert size={13} className="text-indigo-400" />
                    <span>Tension Topologique</span>
                  </div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-indigo-400">
                    {typeof resolvedData.topologicalTension === "number"
                      ? resolvedData.topologicalTension.toFixed(2)
                      : "n/d"}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Stabilité locale aux perturbations
                  </div>
                </div>

                <div className="bg-slate-900 p-4 rounded-xl border border-slate-800 space-y-1">
                  <div className="text-[11px] font-mono uppercase text-slate-400 flex items-center gap-1.5">
                    <Atom size={13} className="text-emerald-400" />
                    <span>Indice d'Orbitale ADN</span>
                  </div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-emerald-400">
                    {typeof resolvedData.dnaOrbitingIndex === "number"
                      ? resolvedData.dnaOrbitingIndex.toFixed(4)
                      : "n/d"}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Alignement spectral continu
                  </div>
                </div>
              </div>

              <div className="bg-slate-900 p-4 rounded-xl border border-slate-800 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-mono uppercase tracking-wider text-cyan-400 flex items-center gap-1.5">
                    <Cpu size={13} />
                    <span>Synthèse XAP Déterministe</span>
                  </h3>
                  {resolvedData.physicsArchetype && (
                    <span className="text-[11px] font-mono text-indigo-300">
                      {resolvedData.physicsArchetype}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  {resolvedData.narrativeInterpretation ||
                    `Le numéro ${inspectingNumber} est principalement porté par ${
                      shapData[0]?.algo || "n/d"
                    }${shapData[1] ? ` et ${shapData[1].algo}` : ""}. Valeurs strictement issues du tenseur de score du tirage actif.`}
                </p>
              </div>
            </div>
          </div>
        </div>
      </motion.div>
    </AnimatePresence>
  );
};
