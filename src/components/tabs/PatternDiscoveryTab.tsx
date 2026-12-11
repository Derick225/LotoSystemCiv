import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { useNexusStore, useUnifiedEngineConfig } from '../../store/useNexusStore';
import {
  patternDiscoveryService,
  discoverMultiScalePatterns,
  evaluatePatternDiscoveryWalkForward,
  DEFAULT_STOUFFER_CHANNEL_WEIGHTS,
  type RecurringSequencePattern,
  type CyclePhase,
  type StoufferChannelWeights,
  type PatternWalkForwardResult,
} from '../../services/prediction/patternDiscoveryService';
import { refinalizePredictionSelection } from '../../services/prediction/predictionFinalize';
import { PREDICTION_SOURCE_LABELS } from '../../services/prediction/engineConfig';
import { savePredictionToHistory } from '../../services/predictionHistoryService';
import { saveTicket } from '../../services/userPreferencesService';
import { getDrawNetworkId, INTER_DRAW_NETWORKS } from '../../constants';
import { purifyHistoryForDraw } from '../../utils/arrayUtils';
import { NumberBall } from '../NumberBall';
import {
  Workflow,
  Search,
  Sliders,
  ShieldCheck,
  Zap,
  Clock,
  ArrowRight,
  Info,
  Copy,
  Filter,
  BrainCircuit,
  Sparkles,
  Target,
  BookmarkCheck,
  PlusCircle,
  RotateCcw,
  CheckCircle2,
  Send,
  Layers,
  Lock,
} from 'lucide-react';
import { audioEngine } from '../../utils/audioEngine';
import { useToast } from '../ui/Toast';
import { MultiScaleWalkForwardPanel } from './patternDiscovery/MultiScaleWalkForwardPanel';
import { PatternCandidateGrid } from './patternDiscovery/PatternCandidateGrid';
import { SignalOosBenchmarkPanel } from './backtest/SignalOosBenchmarkPanel';

interface PatternDiscoveryTabProps {
  drawName: string;
}

type FilterCategory =
  | 'ALL'
  | 'PAIR'
  | 'TRIPLET'
  | 'TRANSITION'
  | 'PHASE'
  | 'PRIMED'
  | 'PERIODIC';

type SortCriteria =
  | 'compositeScore'
  | 'confidence'
  | 'pmi'
  | 'renewalHazard'
  | 'lift'
  | 'zScore'
  | 'support'
  | 'recency';

type DepthPreset = 'auto' | '60' | '100' | '160' | 'max';
type ResolutionMode = 'auto' | 'multiscale' | 5 | 8 | 10 | 15 | 20;
type ConsoleView = 'patterns' | 'multiscale_oos';

export const PatternDiscoveryTab: React.FC<PatternDiscoveryTabProps> = ({ drawName }) => {
  const history = useNexusStore((state) => state.history);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const setActivePrediction = useNexusStore((state) => state.setActivePrediction);
  const engineConfig = useUnifiedEngineConfig();
  const { showToast } = useToast();

  const [depthPreset, setDepthPreset] = useState<DepthPreset>('max');
  const [resolutionMode, setResolutionMode] = useState<ResolutionMode>('auto');
  const [consoleView, setConsoleView] = useState<ConsoleView>('patterns');
  const [activeCategory, setActiveCategory] = useState<FilterCategory>('ALL');
  const [onlyFdrProven, setOnlyFdrProven] = useState<boolean>(false);
  const [searchBall, setSearchBall] = useState<string>('');
  const [sortBy, setSortBy] = useState<SortCriteria>('compositeScore');
  const [selectedPattern, setSelectedPattern] = useState<RecurringSequencePattern | null>(null);
  const [customSelection, setCustomSelection] = useState<number[]>([]);
  const [isSavingTicket, setIsSavingTicket] = useState<boolean>(false);
  const [isPromotingTicket, setIsPromotingTicket] = useState<boolean>(false);

  const [channelWeights, setChannelWeights] = useState<StoufferChannelWeights>(
    DEFAULT_STOUFFER_CHANNEL_WEIGHTS
  );
  const [hasOosCalibratedWeights, setHasOosCalibratedWeights] = useState<boolean>(false);

  const [wfSteps, setWfSteps] = useState<number>(8);
  const [wfMode, setWfMode] = useState<'active' | 'auto' | 'multiscale'>('multiscale');
  const [walkForwardResult, setWalkForwardResult] = useState<PatternWalkForwardResult | null>(null);
  const [isRunningWalkForward, setIsRunningWalkForward] = useState<boolean>(false);

  const purifiedHistory = useMemo(
    () => purifyHistoryForDraw(drawName, history),
    [drawName, history]
  );

  const effectiveDepth = useMemo(() => {
    const total = purifiedHistory.length;
    if (total === 0) return 0;
    if (depthPreset === 'max') return total;
    const requested =
      depthPreset === 'auto'
        ? Math.max(25, engineConfig.temporalDepth || 100)
        : Number(depthPreset);
    return Math.min(total, Math.max(20, requested));
  }, [depthPreset, engineConfig.temporalDepth, purifiedHistory.length]);

  const scopedHistory = useMemo(
    () =>
      purifiedHistory.length > effectiveDepth && effectiveDepth > 0
        ? purifiedHistory.slice(0, effectiveDepth)
        : purifiedHistory,
    [purifiedHistory, effectiveDepth]
  );

  const networkId = useMemo(() => getDrawNetworkId(drawName), [drawName]);
  const networkMeta = networkId ? INTER_DRAW_NETWORKS[networkId] : null;

  // Multi-scale analysis across [5, 8, 10, 15, 20]
  const multiScale = useMemo(() => {
    return discoverMultiScalePatterns(drawName, scopedHistory, {
      maxPatternsPerCategory: 40,
      channelWeights,
    });
  }, [drawName, scopedHistory, channelWeights]);

  const activeCycleLength = useMemo(() => {
    if (typeof resolutionMode === 'number') return resolutionMode;
    return multiScale.optimalCycleLength || 10;
  }, [resolutionMode, multiScale.optimalCycleLength]);

  // Single-resolution analysis for the active or optimal cycleLength
  const analysis = useMemo(() => {
    return patternDiscoveryService.discoverPatterns(drawName, scopedHistory, {
      cycleLength: activeCycleLength,
      maxPatternsPerCategory: 40,
      channelWeights,
    });
  }, [drawName, scopedHistory, activeCycleLength, channelWeights]);

  const isMultiScaleMode = resolutionMode === 'multiscale';

  const displayedOptimalFive = useMemo(() => {
    if (isMultiScaleMode && multiScale.fusedOptimalFive.length > 0) {
      return multiScale.fusedOptimalFive;
    }
    return analysis.recommendedSelection?.optimalFive || [];
  }, [isMultiScaleMode, multiScale.fusedOptimalFive, analysis.recommendedSelection]);

  const displayedReserveNumbers = useMemo(() => {
    if (isMultiScaleMode && multiScale.fusedReserveNumbers.length > 0) {
      return multiScale.fusedReserveNumbers;
    }
    return analysis.recommendedSelection?.reserveNumbers || [];
  }, [isMultiScaleMode, multiScale.fusedReserveNumbers, analysis.recommendedSelection]);

  const displayedCandidates = useMemo(() => {
    if (isMultiScaleMode && multiScale.fusedCandidateRankings.length > 0) {
      return multiScale.fusedCandidateRankings;
    }
    return analysis.candidateRankings || [];
  }, [isMultiScaleMode, multiScale.fusedCandidateRankings, analysis.candidateRankings]);

  const displayedTicketZ = isMultiScaleMode
    ? multiScale.fusedTicketStoufferZ
    : analysis.recommendedSelection?.ticketStoufferZScore;

  const displayedConfidence = isMultiScaleMode
    ? multiScale.fusedSelectionConfidence
    : analysis.recommendedSelection?.selectionConfidence ?? 25.4;

  const displayedRationale = isMultiScaleMode
    ? multiScale.fusedRationale
    : analysis.recommendedSelection?.selectionRationale || [];

  // Initialize tactical selection with the active synthesis
  useEffect(() => {
    if (displayedOptimalFive.length > 0) {
      setCustomSelection(displayedOptimalFive);
    } else {
      setCustomSelection([]);
    }
  }, [drawName, resolutionMode, effectiveDepth, displayedOptimalFive]);

  // Reset OOS walk-forward report when draw or depth changes
  useEffect(() => {
    setWalkForwardResult(null);
  }, [drawName, effectiveDepth]);

  const maxWfSteps = Math.max(0, scopedHistory.length - 20);

  const handleRunWalkForward = useCallback(() => {
    if (maxWfSteps < 1) {
      showToast('Historique insuffisant pour exécuter un audit Walk-Forward OOS.', 'error');
      return;
    }
    setIsRunningWalkForward(true);
    setTimeout(() => {
      try {
        const res = evaluatePatternDiscoveryWalkForward(drawName, scopedHistory, {
          steps: Math.min(wfSteps, maxWfSteps),
          cycleLength: wfMode === 'active' ? activeCycleLength : wfMode,
        });
        setWalkForwardResult(res);
        showToast(
          `Audit Walk-Forward OOS terminé (${res.evaluatedDraws} pas, ${res.elapsedMs}ms).`,
          'success'
        );
      } catch {
        showToast("Erreur lors de l'audit Walk-Forward OOS.", 'error');
      } finally {
        setIsRunningWalkForward(false);
      }
    }, 10);
  }, [drawName, scopedHistory, wfSteps, maxWfSteps, wfMode, activeCycleLength, showToast]);

  const handleApplyOosWeights = useCallback(
    (calibrated: StoufferChannelWeights) => {
      audioEngine.play('click');
      setChannelWeights(calibrated);
      setHasOosCalibratedWeights(true);
      showToast('Poids bayésiens OOS appliqués aux canaux Stouffer.', 'success');
    },
    [showToast]
  );

  const handleResetWeights = useCallback(() => {
    audioEngine.play('click');
    setChannelWeights(DEFAULT_STOUFFER_CHANNEL_WEIGHTS);
    setHasOosCalibratedWeights(false);
    showToast('Poids des canaux Stouffer réinitialisés à 1.00×.', 'info');
  }, [showToast]);

  // Aggregate and filter patterns
  const filteredPatterns = useMemo(() => {
    let list: RecurringSequencePattern[] = [];

    if (activeCategory === 'ALL') {
      list = [
        ...analysis.topRecurringPairs,
        ...analysis.topRecurringTriplets,
        ...analysis.topCrossCycleTransitions,
      ];
    } else if (activeCategory === 'PAIR') {
      list = analysis.topRecurringPairs;
    } else if (activeCategory === 'TRIPLET') {
      list = analysis.topRecurringTriplets;
    } else if (activeCategory === 'TRANSITION') {
      list = analysis.topCrossCycleTransitions;
    } else if (activeCategory === 'PHASE') {
      list = analysis.topPhaseMotifs;
    } else if (activeCategory === 'PRIMED') {
      list = analysis.activePrimedPatterns;
    } else if (activeCategory === 'PERIODIC') {
      list = analysis.topPeriodicResonancePatterns ?? [];
    }

    if (onlyFdrProven) {
      list = list.filter((p) => (p.ebCredibility ?? (p.hasEmpiricalProof ? 1 : 0)) >= 0.5);
    }

    if (searchBall.trim() !== '') {
      const targetNum = parseInt(searchBall.trim(), 10);
      if (!isNaN(targetNum)) {
        list = list.filter(
          (p) =>
            p.sequence.includes(targetNum) ||
            (p.targetSequence && p.targetSequence.includes(targetNum)) ||
            (p.completionCandidates && p.completionCandidates.includes(targetNum))
        );
      }
    }

    return [...list].sort((a, b) => {
      if (sortBy === 'compositeScore') {
        return (b.reasoning?.compositeScore ?? b.confidence) - (a.reasoning?.compositeScore ?? a.confidence);
      }
      if (sortBy === 'confidence') return b.confidence - a.confidence;
      if (sortBy === 'pmi') return (b.reasoning?.pmi ?? 0) - (a.reasoning?.pmi ?? 0);
      if (sortBy === 'renewalHazard') {
        return (b.reasoning?.renewalHazard ?? 0) - (a.reasoning?.renewalHazard ?? 0);
      }
      if (sortBy === 'lift') return b.lift - a.lift;
      if (sortBy === 'zScore') return b.zScore - a.zScore;
      if (sortBy === 'support') return b.cycleSupport - a.cycleSupport;
      if (sortBy === 'recency') return a.lastSeenCycle - b.lastSeenCycle;
      return 0;
    });
  }, [analysis, activeCategory, onlyFdrProven, searchBall, sortBy]);

  const handleCopyPattern = (seq: number[]) => {
    audioEngine.play('click');
    navigator.clipboard.writeText(seq.join(' - '));
    showToast(`Séquence copiée : [ ${seq.join(' - ')} ]`, 'success');
  };

  const toggleBallInSelection = (num: number) => {
    audioEngine.play('click');
    setCustomSelection((prev) => {
      if (prev.includes(num)) {
        return prev.filter((n) => n !== num);
      }
      if (prev.length >= 5) {
        showToast('Sélection limitée à 5 numéros. Retirez un numéro ou remplacez-le.', 'info');
        return prev;
      }
      return [...prev, num].sort((a, b) => a - b);
    });
  };

  const injectPatternIntoSelection = (pat: RecurringSequencePattern) => {
    audioEngine.play('click');
    const priorityBalls =
      pat.completionCandidates && pat.completionCandidates.length > 0
        ? pat.completionCandidates
        : pat.targetSequence && pat.targetSequence.length > 0
          ? pat.targetSequence
          : pat.sequence;

    setCustomSelection((prev) => {
      const merged = [...prev];
      for (const b of priorityBalls) {
        if (!merged.includes(b) && merged.length < 5) {
          merged.push(b);
        }
      }
      if (merged.length < 5) {
        for (const b of pat.sequence) {
          if (!merged.includes(b) && merged.length < 5) {
            merged.push(b);
          }
        }
      }
      return merged.sort((a, b) => a - b);
    });
    showToast('Candidats du motif injectés dans le panier tactique.', 'success');
  };

  const handlePromoteToActivePrediction = async () => {
    if (customSelection.length !== 5) {
      showToast('Sélectionnez exactement 5 numéros pour définir la Prédiction Active.', 'error');
      return;
    }
    setIsPromotingTicket(true);
    try {
      audioEngine.play('click');
      const modeDesc = isMultiScaleMode
        ? `Multi-Échelles 5T–20T (${multiScale.optimalCycleLength}T opt.)`
        : `${activeCycleLength}T (${resolutionMode === 'auto' ? 'Auto Optimal' : 'Fixe'})`;

      const refinalized = await refinalizePredictionSelection({
        drawName,
        history: scopedHistory,
        selection: customSelection,
        weights: globalWeights,
        config: {
          temporalDepth: effectiveDepth || engineConfig.temporalDepth,
          isForensicOptimized: engineConfig.isForensicOptimized,
          useSpatioTemporalHawkes: engineConfig.useSpatioTemporalHawkes,
          adversarialMode: engineConfig.adversarialMode,
          forcedOutsiderCount: engineConfig.forcedOutsiderCount,
          useCloudEngine: engineConfig.useCloudEngine,
        },
        sourceModule: 'pattern_discovery',
        sourceLabel: `${PREDICTION_SOURCE_LABELS.pattern_discovery} • ${modeDesc}`,
        candidates: displayedCandidates.map((c) => c.number).slice(0, 12),
        analysisOverride: `Synthèse Stouffer Motifs Répétitifs (${modeDesc}${hasOosCalibratedWeights ? ', poids OOS calibrés' : ''}) : Z_ticket=${displayedTicketZ !== undefined ? `${displayedTicketZ >= 0 ? '+' : ''}${displayedTicketZ.toFixed(2)}σ` : 'n/d'}, confiance EB ${displayedConfidence}%.`,
      });

      await savePredictionToHistory(drawName, refinalized, undefined, undefined, scopedHistory);
      setActivePrediction(refinalized, {
        sourceModule: 'pattern_discovery',
        sourceLabel: refinalized.sourceLabel,
      });

      showToast(
        `Ticket [${customSelection.join(' - ')}] promu comme Prédiction Active.`,
        'success'
      );
    } catch {
      showToast("Erreur lors de la promotion en Prédiction Active.", 'error');
    } finally {
      setIsPromotingTicket(false);
    }
  };

  const handleSaveSelectionTicket = async () => {
    if (customSelection.length < 3) {
      showToast('Sélectionnez au moins 3 numéros pour enregistrer un ticket.', 'error');
      return;
    }
    setIsSavingTicket(true);
    try {
      audioEngine.play('click');
      const modeLabel = isMultiScaleMode ? '5T-20T' : `${activeCycleLength}T`;
      await saveTicket({
        numbers: customSelection,
        drawName,
        strategy: `Motifs Répétitifs (${modeLabel} · C:${displayedConfidence}%)`,
      });
      showToast('Sélection Multi-Motifs enregistrée dans le Portefeuille.', 'success');
    } catch {
      showToast("Erreur lors de l'enregistrement du ticket.", 'error');
    } finally {
      setIsSavingTicket(false);
    }
  };

  const getPhaseBadge = (phase: CyclePhase) => {
    if (phase === 'EARLY') {
      return (
        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">
          Phase Début
        </span>
      );
    }
    if (phase === 'MID') {
      return (
        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/10 text-amber-400 border border-amber-500/20">
          Phase Milieu
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-purple-500/10 text-purple-400 border border-purple-500/20">
        Phase Clôture
      </span>
    );
  };

  const getDriverBadge = (pat: RecurringSequencePattern) => {
    const driver = pat.reasoning?.dominantDriver;
    if (driver === 'PRECURSOR_PRIMED') {
      return (
        <span className="px-2 py-0.5 rounded text-[10px] font-black bg-amber-500/15 text-amber-300 border border-amber-500/30">
          Précurseur Amorcé
        </span>
      );
    }
    if (driver === 'MARKOV_TRANSITION') {
      return (
        <span className="px-2 py-0.5 rounded text-[10px] font-black bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
          Transition Markov
        </span>
      );
    }
    if (driver === 'PERIODIC_RESONANCE') {
      return (
        <span className="px-2 py-0.5 rounded text-[10px] font-black bg-fuchsia-500/15 text-fuchsia-300 border border-fuchsia-500/30">
          Résonance Cyclique
        </span>
      );
    }
    if (driver === 'PHASE_LOCK') {
      return (
        <span className="px-2 py-0.5 rounded text-[10px] font-black bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
          Verrouillage Phase
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 rounded text-[10px] font-black bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
        Synergie PMI
      </span>
    );
  };

  const recSelection = analysis.recommendedSelection;

  return (
    <div className="w-full space-y-6 animate-fade-in font-sans">
      {/* Top Telemetry Ribbon & Controls */}
      <div className="bg-slate-900/85 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono uppercase tracking-wider">
              <span className="inline-flex items-center gap-1.5 text-indigo-300 font-bold">
                <Workflow size={15} className="text-indigo-400" />
                Inférence Séquentielle · Inclusion-Exclusion &amp; Apriori 1–90
              </span>
              <span className="text-slate-600">·</span>
              <span className="text-emerald-400 font-bold">{drawName}</span>
              {networkMeta && (
                <>
                  <span className="text-slate-600">·</span>
                  <span className="inline-flex items-center gap-1 text-slate-400">
                    <Lock size={10} /> {networkMeta.label}
                  </span>
                </>
              )}
              <span className="text-slate-600">·</span>
              <span
                className={
                  analysis.hasMachineChannel ? 'text-cyan-300 font-bold' : 'text-slate-500'
                }
              >
                {analysis.hasMachineChannel
                  ? '● Canal Machine→Gagnants ACTIF'
                  : '○ Sans boules Machine'}
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl font-black text-white uppercase tracking-tight">
              Motifs Répétitifs <span className="text-indigo-400">&amp; Synthèse Multi-Échelles</span>
            </h1>
          </div>

          {/* Telemetry KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 shrink-0">
            <div className="bg-slate-950/80 px-3.5 py-2.5 rounded-xl border border-slate-800">
              <span className="text-[10px] font-bold uppercase text-slate-400 block">Cycles / Résol.</span>
              <div className="text-base font-black font-mono tabular-nums text-indigo-400">
                {analysis.totalCycles} <span className="text-[11px] text-slate-400">({activeCycleLength}T)</span>
              </div>
            </div>

            <div className="bg-slate-950/80 px-3.5 py-2.5 rounded-xl border border-slate-800">
              <span className="text-[10px] font-bold uppercase text-slate-400 block">Amorcés / FDR</span>
              <div className="text-base font-black font-mono tabular-nums text-amber-400 flex items-center gap-1.5">
                <Zap size={14} /> {analysis.activePrimedPatterns.length}
                <span className="text-[11px] text-emerald-400">/ {analysis.validatedFdrCount ?? 0}</span>
              </div>
            </div>

            <div className="bg-slate-950/80 px-3.5 py-2.5 rounded-xl border border-slate-800">
              <span className="text-[10px] font-bold uppercase text-slate-400 block">Entropie Cycle</span>
              <div className="text-base font-black font-mono tabular-nums text-fuchsia-400 flex items-center gap-1.5">
                <Clock size={14} />
                {analysis.overallCycleEntropy !== null ? analysis.overallCycleEntropy.toFixed(3) : 'n/d'}
              </div>
            </div>

            <div className="bg-slate-950/80 px-3.5 py-2.5 rounded-xl border border-slate-800">
              <span className="text-[10px] font-bold uppercase text-slate-400 block">Cycle en Cours</span>
              <div className="text-base font-black font-mono tabular-nums text-cyan-400">
                {analysis.activeCycleDrawsCount}/{analysis.cycleLength}
                <span className="text-[10px] text-slate-500 ml-1">({scopedHistory.length}T)</span>
              </div>
            </div>
          </div>
        </div>

        {/* Dynamic Controls Bar */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 pt-4 border-t border-slate-800/80">
          {/* Resolution & Multi-Scale Selector */}
          <div className="lg:col-span-5 bg-slate-950/60 p-3 rounded-xl border border-slate-800/70 space-y-2">
            <div className="flex justify-between items-center text-[11px]">
              <span className="text-slate-400 font-bold flex items-center gap-1.5">
                <Sliders size={13} className="text-indigo-400" /> Résolution &amp; Multi-Échelles
              </span>
              <span className="font-mono tabular-nums text-cyan-300">
                Opt: {multiScale.optimalCycleLength}T · {isMultiScaleMode ? 'Fusion 5T–20T' : `${activeCycleLength}T`}
              </span>
            </div>
            <div className="grid grid-cols-7 gap-1">
              <button
                onClick={() => {
                  setResolutionMode('auto');
                  audioEngine.play('click');
                }}
                className={`py-1.5 rounded text-[11px] font-mono font-bold transition-colors cursor-pointer ${
                  resolutionMode === 'auto'
                    ? 'bg-cyan-600 text-white'
                    : 'bg-slate-900 text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                }`}
              >
                Auto
              </button>
              {[5, 8, 10, 15, 20].map((len) => (
                <button
                  key={len}
                  onClick={() => {
                    setResolutionMode(len as ResolutionMode);
                    audioEngine.play('click');
                  }}
                  className={`py-1.5 rounded text-[11px] font-mono font-bold transition-colors cursor-pointer ${
                    resolutionMode === len
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-900 text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                  }`}
                >
                  {len}T
                </button>
              ))}
              <button
                onClick={() => {
                  setResolutionMode('multiscale');
                  audioEngine.play('click');
                }}
                className={`py-1.5 rounded text-[11px] font-mono font-bold transition-colors cursor-pointer ${
                  resolutionMode === 'multiscale'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-900 text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                }`}
              >
                Fusion
              </button>
            </div>
          </div>

          {/* Temporal Depth Selector */}
          <div className="lg:col-span-3 bg-slate-950/60 p-3 rounded-xl border border-slate-800/70 space-y-2">
            <div className="flex justify-between items-center text-[11px]">
              <span className="text-slate-400 font-bold">Profondeur Historique</span>
              <span className="font-mono tabular-nums text-slate-300">{scopedHistory.length}T</span>
            </div>
            <div className="grid grid-cols-5 gap-1">
              {(
                [
                  { id: 'auto', label: 'Auto' },
                  { id: '60', label: '60' },
                  { id: '100', label: '100' },
                  { id: '160', label: '160' },
                  { id: 'max', label: 'Max' },
                ] as Array<{ id: DepthPreset; label: string }>
              ).map((p) => (
                <button
                  key={p.id}
                  onClick={() => {
                    setDepthPreset(p.id);
                    audioEngine.play('click');
                  }}
                  className={`py-1.5 rounded text-[11px] font-mono font-bold transition-colors cursor-pointer ${
                    depthPreset === p.id
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-900 text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* Search & FDR Proof Filter */}
          <div className="lg:col-span-4 bg-slate-950/60 p-3 rounded-xl border border-slate-800/70 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400 font-bold text-[11px] flex items-center gap-1.5">
                <Search size={12} className="text-indigo-400" /> Filtre Numéro &amp; Preuve FDR
              </span>
              <button
                onClick={() => {
                  setOnlyFdrProven((v) => !v);
                  audioEngine.play('click');
                }}
                className={`px-2 py-0.5 rounded border text-[10px] font-mono font-bold transition-colors cursor-pointer ${
                  onlyFdrProven
                    ? 'bg-emerald-600/20 border-emerald-500/50 text-emerald-300'
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                {onlyFdrProven ? '✓ Preuve EB ≥ 50%' : 'Preuve EB ≥ 50%'}
              </button>
            </div>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  type="number"
                  min="1"
                  max="90"
                  placeholder="Boule (1-90)..."
                  value={searchBall}
                  onChange={(e) => setSearchBall(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700/80 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500 font-mono tabular-nums"
                />
                {searchBall && (
                  <button
                    onClick={() => setSearchBall('')}
                    className="absolute right-2 top-1.5 text-slate-500 hover:text-white text-xs cursor-pointer"
                  >
                    ✕
                  </button>
                )}
              </div>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortCriteria)}
                aria-label="Critère de classement"
                className="bg-slate-900 border border-slate-700/80 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500 cursor-pointer"
              >
                <option value="compositeScore">Score Composite</option>
                <option value="confidence">Confiance Bayes</option>
                <option value="pmi">Synergie PMI</option>
                <option value="renewalHazard">Tension Retour</option>
                <option value="lift">Lift H0</option>
                <option value="zScore">Preuve Z</option>
                <option value="support">Support Cycles</option>
                <option value="recency">Récence</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* SYNTHÈSE DÉCISIONNELLE & SÉLECTION MULTI-MOTIFS */}
      {(recSelection?.optimalFive.length || displayedOptimalFive.length) > 0 && (
        <div className="bg-slate-900/90 border border-indigo-500/30 rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono uppercase tracking-wider">
                <span className="inline-flex items-center gap-1.5 text-emerald-400 font-bold">
                  <BrainCircuit size={14} /> Convergence Sous-Modulaire Stouffer
                </span>
                <span className="text-slate-600">·</span>
                <span className="text-indigo-300 font-bold">
                  {recSelection?.currentPhaseLabel || 'Cycle Actif'}
                </span>
                <span className="text-slate-600">·</span>
                <span className={hasOosCalibratedWeights ? 'text-emerald-300 font-bold' : 'text-slate-400'}>
                  Poids Stouffer : {hasOosCalibratedWeights ? 'Calibrés OOS' : 'Unitaires'}
                </span>
              </div>
              <h2 className="text-lg font-black text-white uppercase tracking-tight">
                {isMultiScaleMode
                  ? 'Sélection Fusionnée Multi-Échelles (5T · 8T · 10T · 15T · 20T)'
                  : `Sélection Optimale Stouffer (${activeCycleLength}T${resolutionMode === 'auto' ? ' · Auto Optimal' : ''})`}
              </h2>
            </div>

            <div className="grid grid-cols-3 gap-2.5 shrink-0 font-mono tabular-nums">
              <div className="bg-slate-950/80 px-3 py-2 rounded-xl border border-slate-800 text-center">
                <span className="text-[9px] font-sans font-bold uppercase text-slate-400 block">
                  Confiance / Z_ticket
                </span>
                <span className="text-base font-black text-emerald-400">{displayedConfidence}%</span>
                {displayedTicketZ !== undefined && (
                  <span className="text-[10px] text-indigo-300 block">
                    {displayedTicketZ >= 0 ? '+' : ''}
                    {displayedTicketZ.toFixed(2)}σ
                  </span>
                )}
              </div>
              <div className="bg-slate-950/80 px-3 py-2 rounded-xl border border-slate-800 text-center">
                <span className="text-[9px] font-sans font-bold uppercase text-slate-400 block">
                  Motifs Couverts
                </span>
                <span className="text-base font-black text-indigo-400">
                  {recSelection?.coveredPatternsCount ?? 0}
                </span>
                <span className="text-[10px] text-slate-400 block">
                  FDR: {analysis.validatedFdrCount ?? 0}
                </span>
              </div>
              <div className="bg-slate-950/80 px-3 py-2 rounded-xl border border-slate-800 text-center">
                <span className="text-[9px] font-sans font-bold uppercase text-slate-400 block">
                  Cohésion PMI
                </span>
                <span className="text-base font-black text-amber-400">
                  {isMultiScaleMode
                    ? multiScale.fusedPairwiseSynergyScore
                    : recSelection?.pairwiseSynergyScore ?? 50}
                  %
                </span>
                <span className="text-[10px] text-cyan-300 block">
                  Phase {isMultiScaleMode ? multiScale.fusedPhaseCoherenceScore : recSelection?.phaseCoherenceScore ?? 50}%
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left: Selection Tray & Ecosystem Actions */}
            <div className="lg:col-span-5 bg-slate-950/70 border border-slate-800 rounded-xl p-4 space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black uppercase tracking-wider text-slate-200 flex items-center gap-2">
                  <Target size={14} className="text-emerald-400" />
                  Panier Tactique ({customSelection.length}/5)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => {
                      audioEngine.play('click');
                      setCustomSelection(displayedOptimalFive);
                    }}
                    className="px-2 py-1 rounded bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 text-[10px] font-bold flex items-center gap-1 cursor-pointer transition"
                  >
                    <Sparkles size={11} /> Auto-5
                  </button>
                  <button
                    onClick={() => {
                      audioEngine.play('click');
                      setCustomSelection([]);
                    }}
                    title="Vider la sélection"
                    className="p-1 rounded bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-rose-400 cursor-pointer transition"
                  >
                    <RotateCcw size={13} />
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 py-2.5 px-3 bg-slate-900/90 rounded-xl border border-slate-800">
                <div className="flex items-center gap-2 flex-wrap">
                  {customSelection.map((num) => (
                    <div
                      key={num}
                      onClick={() => toggleBallInSelection(num)}
                      title="Cliquer pour retirer"
                      className="cursor-pointer transition-transform hover:scale-105"
                    >
                      <NumberBall number={num} size="md" selected glow />
                    </div>
                  ))}
                  {Array.from({ length: Math.max(0, 5 - customSelection.length) }).map((_, i) => (
                    <div
                      key={`empty-${i}`}
                      className="w-10 h-10 rounded-lg border border-dashed border-slate-700 flex items-center justify-center text-xs font-mono text-slate-600"
                    >
                      +
                    </div>
                  ))}
                </div>

                {displayedReserveNumbers.length > 0 && (
                  <div className="pl-3 border-l border-slate-800 flex flex-col items-center gap-1">
                    <span className="text-[9px] font-bold uppercase text-slate-400">Réserves</span>
                    <div className="flex gap-1.5">
                      {displayedReserveNumbers.map((rNum) => (
                        <button
                          key={rNum}
                          onClick={() => toggleBallInSelection(rNum)}
                          title="Ajouter/retirer la réserve"
                          className="w-7 h-7 rounded-md bg-slate-800 hover:bg-indigo-600 text-slate-300 hover:text-white border border-slate-700 text-[11px] font-mono tabular-nums font-bold flex items-center justify-center cursor-pointer transition"
                        >
                          {rNum}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <span className="text-[10px] font-black uppercase tracking-wider text-indigo-400 block">
                  Justification Statistique
                </span>
                {displayedRationale.map((line, idx) => (
                  <div key={idx} className="flex items-start gap-2 text-[11px] text-slate-300 leading-relaxed">
                    <CheckCircle2 size={13} className="text-emerald-400 shrink-0 mt-0.5" />
                    <span>{line}</span>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                <button
                  onClick={handlePromoteToActivePrediction}
                  disabled={customSelection.length !== 5 || isPromotingTicket}
                  className="sm:col-span-2 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer transition"
                >
                  <Send size={14} />
                  {isPromotingTicket ? 'Calibration...' : 'Définir en Prédiction Active'}
                </button>
                <button
                  onClick={handleSaveSelectionTicket}
                  disabled={customSelection.length < 3 || isSavingTicket}
                  className="py-2 px-3 rounded-xl bg-emerald-600/90 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  <BookmarkCheck size={14} />
                  Portefeuille
                </button>
                <button
                  onClick={() => handleCopyPattern(customSelection)}
                  disabled={customSelection.length === 0}
                  className="py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  <Copy size={14} />
                  Copier
                </button>
              </div>
            </div>

            {/* Right: Top Candidate Grid with 5/6-Channel Z Breakdown */}
            <div className="lg:col-span-7">
              <PatternCandidateGrid
                candidates={displayedCandidates}
                customSelection={customSelection}
                activeCycleNumbers={analysis.activeCycleNumbers}
                hasMachineChannel={Boolean(analysis.hasMachineChannel)}
                onToggleBall={toggleBallInSelection}
              />
            </div>
          </div>
        </div>
      )}

      {/* Primed Alert Banner */}
      {analysis.activePrimedPatterns.length > 0 && (
        <div className="bg-slate-900/80 border border-amber-500/30 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="p-2 rounded-lg bg-amber-500/15 text-amber-400 border border-amber-500/25">
                <Zap size={16} />
              </span>
              <div>
                <h3 className="text-xs font-black uppercase tracking-wider text-amber-300">
                  Motifs Actifs Amorcés ({analysis.activeCycleDrawsCount}/{analysis.cycleLength} tirages)
                </h3>
                <p className="text-[11px] text-slate-400">
                  Précurseurs présents dans le cycle en cours : cliquez pour injecter les complétions conditionnelles.
                </p>
              </div>
            </div>
            <button
              onClick={() => {
                setConsoleView('patterns');
                setActiveCategory('PRIMED');
              }}
              className="px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 text-xs font-bold transition-colors cursor-pointer"
            >
              Voir les {analysis.activePrimedPatterns.length} alertes
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {analysis.activePrimedPatterns.slice(0, 3).map((pat) => (
              <div
                key={pat.id}
                onClick={() => injectPatternIntoSelection(pat)}
                title="Cliquer pour injecter ce motif"
                className="bg-slate-950/80 p-3.5 rounded-xl border border-amber-500/20 hover:border-amber-400/50 space-y-2.5 cursor-pointer transition"
              >
                <div className="flex justify-between items-center text-[10px] font-mono tabular-nums">
                  <span className="font-bold uppercase text-amber-400">
                    Complétion : {pat.completionProbability}%
                  </span>
                  <span className="text-slate-400">
                    PMI{' '}
                    <strong className="text-emerald-400">
                      {typeof pat.reasoning?.pmi === 'number' ? `+${pat.reasoning.pmi}b` : 'n/d'}
                    </strong>{' '}
                    · Lift <strong className="text-emerald-400">{pat.lift}x</strong>
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="flex gap-1">
                      {pat.sequence.map((num) => (
                        <span
                          key={num}
                          className={`w-7 h-7 rounded-md flex items-center justify-center text-xs font-bold font-mono tabular-nums border ${
                            analysis.activeCycleNumbers.includes(num)
                              ? 'bg-emerald-600/25 text-emerald-300 border-emerald-500/40'
                              : 'bg-slate-800 text-slate-400 border-slate-700'
                          }`}
                        >
                          {num}
                        </span>
                      ))}
                    </div>

                    {pat.completionCandidates && pat.completionCandidates.length > 0 && (
                      <>
                        <ArrowRight size={13} className="text-amber-400" />
                        <div className="flex gap-1">
                          {pat.completionCandidates.map((cand) => (
                            <span
                              key={cand}
                              className="w-7 h-7 rounded-md flex items-center justify-center text-xs font-black font-mono tabular-nums bg-amber-500 text-slate-950"
                            >
                              {cand}
                            </span>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                  <PlusCircle size={15} className="text-amber-400 shrink-0" />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Workspace Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              setConsoleView('patterns');
              audioEngine.play('click');
            }}
            className={`px-4 py-2 rounded-lg text-xs font-black uppercase tracking-wider flex items-center gap-2 cursor-pointer transition-colors ${
              consoleView === 'patterns'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-900 text-slate-400 hover:text-slate-200 border border-slate-800'
            }`}
          >
            <Filter size={13} /> Catalogue des Motifs ({filteredPatterns.length})
          </button>
          <button
            onClick={() => {
              setConsoleView('multiscale_oos');
              audioEngine.play('click');
            }}
            className={`px-4 py-2 rounded-lg text-xs font-black uppercase tracking-wider flex items-center gap-2 cursor-pointer transition-colors ${
              consoleView === 'multiscale_oos'
                ? 'bg-cyan-600 text-white'
                : 'bg-slate-900 text-slate-400 hover:text-slate-200 border border-slate-800'
            }`}
          >
            <Layers size={13} /> Spectre Multi-Échelles &amp; Backtest OOS
          </button>
        </div>

        <span className="text-[11px] font-mono tabular-nums text-slate-400">
          {analysis.lastDrawNumbers?.length
            ? `Dernier tirage : [${analysis.lastDrawNumbers.join(' · ')}]`
            : null}
        </span>
      </div>

      {consoleView === 'multiscale_oos' ? (
        <MultiScaleWalkForwardPanel
          activeCycleLength={activeCycleLength}
          isMultiScaleMode={isMultiScaleMode}
          multiScale={multiScale}
          hasOosCalibratedWeights={hasOosCalibratedWeights}
          activeChannelWeights={channelWeights}
          onSelectResolution={(cLen) => {
            setResolutionMode(cLen as ResolutionMode);
            audioEngine.play('click');
          }}
          onApplyTicket={(nums, label) => {
            setCustomSelection(nums);
            showToast(`${label} chargé dans le panier tactique.`, 'success');
          }}
          walkForwardResult={walkForwardResult}
          isRunningWalkForward={isRunningWalkForward}
          wfSteps={wfSteps}
          maxWfSteps={maxWfSteps}
          wfMode={wfMode}
          onChangeWfSteps={setWfSteps}
          onChangeWfMode={setWfMode}
          onRunWalkForward={handleRunWalkForward}
          onApplyOosWeights={handleApplyOosWeights}
          onResetWeights={handleResetWeights}
        />
      ) : (
        <>
          {/* Navigation Sub-Tabs by Pattern Type */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1 custom-scrollbar">
            {[
              {
                id: 'ALL',
                label: 'Tous',
                count:
                  analysis.topRecurringPairs.length +
                  analysis.topRecurringTriplets.length +
                  analysis.topCrossCycleTransitions.length,
              },
              { id: 'PRIMED', label: 'Amorcés', count: analysis.activePrimedPatterns.length },
              {
                id: 'PERIODIC',
                label: 'Résonance Cyclique',
                count: analysis.topPeriodicResonancePatterns?.length || 0,
              },
              { id: 'PAIR', label: 'Paires', count: analysis.topRecurringPairs.length },
              { id: 'TRIPLET', label: 'Triplets 1–90', count: analysis.topRecurringTriplets.length },
              {
                id: 'TRANSITION',
                label: 'Transitions A➔B',
                count: analysis.topCrossCycleTransitions.length,
              },
              { id: 'PHASE', label: 'Phase χ²', count: analysis.topPhaseMotifs.length },
            ].map((tab) => {
              const isActive = activeCategory === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => {
                    setActiveCategory(tab.id as FilterCategory);
                    audioEngine.play('click');
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider whitespace-nowrap flex items-center gap-2 transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-900 text-slate-400 hover:text-slate-200 border border-slate-800'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono tabular-nums text-[10px] opacity-80">
                    ({tab.count})
                  </span>
                </button>
              );
            })}
          </div>

          {/* Main Patterns Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {filteredPatterns.length === 0 ? (
              <div className="col-span-2 bg-slate-900/40 border border-slate-800 rounded-2xl p-10 text-center space-y-2.5">
                <Info size={24} className="mx-auto text-slate-500" />
                <h3 className="text-sm font-bold text-slate-300">Aucun motif récurrent correspondant</h3>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Ajustez le filtre Preuve EB ≥ 50%, la résolution du cycle ou le numéro recherché.
                </p>
              </div>
            ) : (
              filteredPatterns.map((pat) => {
                const isTransition = pat.type === 'TRANSITION_CHAIN';
                const isPrimed = pat.activeAlertStatus === 'PRIMED';
                const ebPct = (pat.ebCredibility ?? (pat.hasEmpiricalProof ? 1 : 0)) * 100;
                const qText = pat.qValue !== undefined ? ` · q=${pat.qValue.toFixed(3)}` : '';
                const ebTone =
                  ebPct >= 50
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25'
                    : ebPct > 0
                      ? 'bg-cyan-500/10 text-cyan-300 border-cyan-500/20'
                      : 'bg-slate-800/80 text-slate-400 border-slate-700/60';

                return (
                  <div
                    key={pat.id}
                    onClick={() => setSelectedPattern(pat)}
                    className={`bg-slate-900/75 border rounded-2xl p-5 space-y-3.5 hover:border-indigo-500/50 transition-colors cursor-pointer ${
                      isPrimed ? 'border-amber-500/40' : 'border-slate-800'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[10px] font-black font-mono uppercase tracking-wider text-slate-400 bg-slate-800/80 px-2 py-0.5 rounded">
                          {pat.type.replace('_', ' ')}
                        </span>
                        {getDriverBadge(pat)}
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-mono tabular-nums font-bold ${ebTone}`}
                        >
                          {ebPct >= 50 && <ShieldCheck size={11} />}
                          EB {ebPct.toFixed(1)}% · Z={pat.zScore >= 0 ? `+${pat.zScore}` : pat.zScore}
                          {qText}
                        </span>
                      </div>

                      {getPhaseBadge(pat.cyclePhasePreference)}
                    </div>

                    <div className="flex items-center justify-between gap-3 py-1">
                      <div className="flex items-center gap-3">
                        <div className="flex gap-1.5">
                          {pat.sequence.map((n) => (
                            <NumberBall
                              key={n}
                              number={n}
                              size="md"
                              glow={analysis.activeCycleNumbers.includes(n)}
                              selected={analysis.activeCycleNumbers.includes(n)}
                            />
                          ))}
                        </div>

                        {isTransition && pat.targetSequence && (
                          <div className="flex items-center gap-2.5">
                            <div className="flex flex-col items-center">
                              <ArrowRight size={15} className="text-indigo-400" />
                              <span className="text-[9px] font-mono text-slate-500">+1 cyc</span>
                            </div>
                            <div className="flex gap-1.5">
                              {pat.targetSequence.map((tn) => (
                                <NumberBall
                                  key={tn}
                                  number={tn}
                                  size="md"
                                  glow={analysis.activeCycleNumbers.includes(tn)}
                                  selected={analysis.activeCycleNumbers.includes(tn)}
                                />
                              ))}
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            injectPatternIntoSelection(pat);
                          }}
                          title="Injecter les candidats"
                          className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/30 text-[10px] font-bold flex items-center gap-1 transition-colors cursor-pointer"
                        >
                          <PlusCircle size={12} /> Sélectionner
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            const fullSeq =
                              isTransition && pat.targetSequence
                                ? [...pat.sequence, ...pat.targetSequence]
                                : pat.sequence;
                            handleCopyPattern(fullSeq);
                          }}
                          title="Copier"
                          className="p-2 rounded-lg bg-slate-800/70 hover:bg-indigo-600 text-slate-400 hover:text-white transition-colors cursor-pointer"
                        >
                          <Copy size={14} />
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-5 gap-1.5 bg-slate-950/60 p-2.5 rounded-xl border border-slate-800/70 text-center font-mono tabular-nums">
                      <div>
                        <span className="text-[9px] text-slate-500 uppercase block font-sans">Support</span>
                        <span className="text-xs font-bold text-slate-200">
                          {pat.cycleSupport}/{pat.totalCycles}
                        </span>
                      </div>
                      <div>
                        <span className="text-[9px] text-slate-500 uppercase block font-sans">PMI</span>
                        <span className="text-xs font-black text-emerald-400">
                          {typeof pat.reasoning?.pmi === 'number'
                            ? `${pat.reasoning.pmi >= 0 ? '+' : ''}${pat.reasoning.pmi}b`
                            : 'n/d'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[9px] text-slate-500 uppercase block font-sans">Score</span>
                        <span className="text-xs font-black text-indigo-400">
                          {pat.reasoning?.compositeScore ?? pat.confidence}%
                        </span>
                      </div>
                      <div>
                        <span className="text-[9px] text-slate-500 uppercase block font-sans">Retour</span>
                        <span className="text-xs font-bold text-fuchsia-400">
                          {typeof pat.reasoning?.renewalHazard === 'number'
                            ? `${pat.reasoning.renewalHazard}%`
                            : 'n/d'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[9px] text-slate-500 uppercase block font-sans">Période</span>
                        <span className="text-xs font-bold text-amber-400">~{pat.meanCycleInterval}c</span>
                      </div>
                    </div>

                    {pat.reasoning?.verdict && (
                      <div className="text-[11px] text-slate-300 bg-slate-950/40 px-3 py-2 rounded-lg border border-slate-800/60 flex items-center justify-between gap-2">
                        <span className="truncate">{pat.reasoning.verdict}</span>
                        {pat.reasoning.sameDrawOccurrences > 0 && (
                          <span className="shrink-0 text-[10px] font-mono tabular-nums font-bold text-cyan-400">
                            {pat.reasoning.sameDrawOccurrences}× simultané
                          </span>
                        )}
                      </div>
                    )}

                    <div className="space-y-1">
                      <div className="flex justify-between text-[10px] text-slate-400 font-mono tabular-nums">
                        <span>Historique ({pat.totalCycles} cycles)</span>
                        <span>Vu il y a {pat.lastSeenCycle} cycle(s)</span>
                      </div>
                      <div className="flex gap-1 h-2 w-full bg-slate-950 rounded p-0.5 overflow-hidden">
                        {Array.from({ length: Math.min(30, Math.max(1, pat.totalCycles)) }).map((_, idx) => {
                          const cycleNum = pat.totalCycles - 1 - idx;
                          const hasOccurrence = pat.cycleOccurrences.includes(cycleNum);
                          return (
                            <div
                              key={idx}
                              title={`Cycle #${cycleNum + 1}: ${hasOccurrence ? 'Présent' : 'Absent'}`}
                              className={`flex-1 rounded-xs ${
                                hasOccurrence ? 'bg-indigo-500' : 'bg-slate-800/40'
                              }`}
                            />
                          );
                        })}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}

      {/* Deep Modal for Selected Pattern */}
      {selectedPattern && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 max-w-xl w-full space-y-5 shadow-2xl animate-scale-in">
            <div className="flex justify-between items-start">
              <div>
                <span className="text-[10px] font-black uppercase tracking-widest text-indigo-400">
                  Audit Forensique &amp; Raisonnement Séquentiel
                </span>
                <h3 className="text-lg font-black text-white uppercase mt-1">
                  Séquence {selectedPattern.sequence.join(' - ')}
                  {selectedPattern.targetSequence ? ` ➔ ${selectedPattern.targetSequence.join(' - ')}` : ''}
                </h3>
              </div>
              <button
                onClick={() => setSelectedPattern(null)}
                className="text-slate-400 hover:text-white text-lg p-1.5 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="flex justify-center gap-3 py-2">
              {selectedPattern.sequence.map((n) => (
                <NumberBall key={n} number={n} size="lg" />
              ))}
              {selectedPattern.targetSequence && (
                <>
                  <div className="flex items-center justify-center">
                    <ArrowRight size={20} className="text-indigo-400" />
                  </div>
                  {selectedPattern.targetSequence.map((tn) => (
                    <NumberBall key={tn} number={tn} size="lg" />
                  ))}
                </>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs font-mono tabular-nums">
              <div className="bg-slate-950 p-3 rounded-xl border border-slate-800">
                <span className="text-slate-400 block text-[10px] uppercase font-sans">Répétitions</span>
                <strong className="text-white text-sm">
                  {selectedPattern.cycleSupport} / {selectedPattern.totalCycles} cycles
                </strong>
              </div>
              <div className="bg-slate-950 p-3 rounded-xl border border-slate-800">
                <span className="text-slate-400 block text-[10px] uppercase font-sans">Lift &amp; PMI</span>
                <strong className="text-emerald-400 text-sm">
                  {selectedPattern.lift}x (
                  {typeof selectedPattern.reasoning?.pmi === 'number'
                    ? `${selectedPattern.reasoning.pmi}b`
                    : 'n/d'}
                  )
                </strong>
              </div>
              <div className="bg-slate-950 p-3 rounded-xl border border-slate-800">
                <span className="text-slate-400 block text-[10px] uppercase font-sans">Tension Retour</span>
                <strong className="text-fuchsia-400 text-sm">
                  {typeof selectedPattern.reasoning?.renewalHazard === 'number'
                    ? `${selectedPattern.reasoning.renewalHazard}%`
                    : 'n/d'}{' '}
                  (~{selectedPattern.meanCycleInterval}c)
                </strong>
              </div>
              <div className="bg-slate-950 p-3 rounded-xl border border-slate-800 col-span-2">
                <span className="text-slate-400 block text-[10px] uppercase font-sans">Distribution Phase</span>
                <strong className="text-indigo-400 text-sm">
                  {selectedPattern.phaseDistribution.early}% Déb · {selectedPattern.phaseDistribution.mid}% Mil ·{' '}
                  {selectedPattern.phaseDistribution.late}% Fin
                  {selectedPattern.phaseChiSquare !== undefined
                    ? ` (χ²=${selectedPattern.phaseChiSquare})`
                    : ''}
                </strong>
              </div>
              <div className="bg-slate-950 p-3 rounded-xl border border-slate-800">
                <span className="text-slate-400 block text-[10px] uppercase font-sans">Crédibilité EB &amp; Z</span>
                <strong className="text-amber-400 text-sm">
                  {((selectedPattern.ebCredibility ?? (selectedPattern.hasEmpiricalProof ? 1 : 0)) * 100).toFixed(1)}% · Z={selectedPattern.zScore}
                </strong>
                {selectedPattern.qValue !== undefined && (
                  <span className="block text-[10px] text-slate-400 mt-0.5">
                    q_BH={selectedPattern.qValue.toFixed(4)}
                  </span>
                )}
              </div>
            </div>

            {selectedPattern.reasoning?.factors && selectedPattern.reasoning.factors.length > 0 && (
              <div className="bg-slate-950/90 p-3.5 rounded-xl border border-slate-800 space-y-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-emerald-400 block">
                  Chaîne de Raisonnement Analytique
                </span>
                {selectedPattern.reasoning.factors.map((factor, i) => (
                  <div key={i} className="flex items-start gap-2 text-xs text-slate-300">
                    <CheckCircle2 size={14} className="text-emerald-400 shrink-0 mt-0.5" />
                    <span>{factor}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="flex gap-2.5">
              <button
                onClick={() => {
                  injectPatternIntoSelection(selectedPattern);
                  setSelectedPattern(null);
                }}
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer transition-colors"
              >
                <PlusCircle size={14} /> Injecter
              </button>
              <button
                onClick={() => {
                  handleCopyPattern(selectedPattern.sequence);
                  setSelectedPattern(null);
                }}
                className="py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer transition-colors"
              >
                <Copy size={14} /> Copier
              </button>
              <button
                onClick={() => setSelectedPattern(null)}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold cursor-pointer"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      <SignalOosBenchmarkPanel
        drawName={drawName}
        domain="patterns"
        title="Contrat OOS Unifié · Motifs Répétitifs & Séquences"
        subtitle="Benchmark causal des canaux de motifs récurrents, transitions Markov et co-occurrences Jaccard face à l'hypothèse nulle H₀, avec export et transfert What-If."
      />
    </div>
  );
};
