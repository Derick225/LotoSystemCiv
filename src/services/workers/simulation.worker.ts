import {
  runAlternativeRealitiesCore,
  runDNAComparisonCore,
  runSimulationCore,
  SimulationConfig,
} from "../simulationCore";
import { unpackHistory } from "./zeroCopy";

const ctx = self as unknown as Worker;

ctx.onmessage = async (e: MessageEvent) => {
  try {
    const rawData = e.data;
    
    // Support Zero-Copy binary buffer or fallback to array
    const history = rawData.historyBuffer
      ? unpackHistory(rawData.historyBuffer, rawData.drawCount, rawData.winningCount, rawData.totalCols)
      : (Array.isArray(rawData.history) ? rawData.history : []);

    // 1. Validation déterministe et stricte des paramètres d'entrée
    if (!rawData || !Array.isArray(history) || history.length === 0) {
      throw new Error("Historique manquant ou invalide pour la simulation.");
    }
    if (!rawData.depth || rawData.depth <= 0) {
      throw new Error("La profondeur de simulation doit être strictement positive.");
    }

    const onProgress = (percent: number) => {
      const safePercent = Math.min(100, Math.max(0, Math.round(percent)));
      ctx.postMessage({ type: 'progress', percent: safePercent });
    };

    let report: unknown;

    if (rawData.mode === 'alternative_realities') {
      if (!rawData.weights || typeof rawData.weights !== 'object') {
        throw new Error("Les poids des algorithmes (weights) sont requis et doivent être un objet.");
      }
      report = await runAlternativeRealitiesCore({
        ...rawData,
        history,
        onProgress,
      });
    } else if (rawData.mode === 'dna_comparison') {
      if (!rawData.originalWeights || !rawData.optimizedWeights) {
        throw new Error("Les poids originaux et optimisés sont requis pour la comparaison ADN.");
      }
      report = await runDNAComparisonCore({
        drawName: rawData.drawName,
        history,
        originalWeights: rawData.originalWeights,
        optimizedWeights: rawData.optimizedWeights,
        depth: rawData.depth,
        temporalDepth: rawData.temporalDepth,
        isForensicOptimized: rawData.isForensicOptimized,
        useSpatioTemporalHawkes: rawData.useSpatioTemporalHawkes,
        adversarialMode: rawData.adversarialMode,
        forcedOutsiderCount: rawData.forcedOutsiderCount,
      });
    } else {
      const config: SimulationConfig = {
        ...rawData,
        history,
        onProgress,
      };
      if (!config.weights || typeof config.weights !== 'object') {
        throw new Error("Les poids des algorithmes (weights) sont requis et doivent être un objet.");
      }
      report = await runSimulationCore(config);
    }

    // Résultat final avec transfert zéro-copie pour les ArrayBuffers
    const transferables: Transferable[] = [];
    if (report && typeof report === 'object') {
      const { collectTransferables } = await import('./zeroCopy');
      collectTransferables(report, transferables);
    }

    ctx.postMessage({ type: 'progress', percent: 100 });
    if (transferables.length > 0) {
      ctx.postMessage({ type: 'result', report }, transferables);
    } else {
      ctx.postMessage({ type: 'result', report });
    }
    
  } catch (err: unknown) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    ctx.postMessage({ 
      type: 'error', 
      error: `Simulation Worker Error: ${errorMessage}` 
    });
  }
};
