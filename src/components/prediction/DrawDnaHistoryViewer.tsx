import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { DrawResult } from '../../types';
import { useNexusStore } from '../../store/useNexusStore';
import {
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Dna,
  Download,
  Layers,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  findMatchingAuditLogForDraw,
  getOrReconstructWinningNumbersDna,
  getPredictionDnaLogs,
  type NumberDnaAttribution,
  type PredictionDnaAuditLog,
} from '../../services/prediction/dnaAuditLogService';
import { formatDate } from '../../services/lotteryService';
import { purifyHistoryForDraw } from '../../utils/arrayUtils';
import { audioEngine } from '../../utils/audioEngine';
import { useToast } from '../ui/Toast';
import { DrawAggregateDnaSection } from './dnaHistory/DrawAggregateDnaSection';
import { BallMicroDnaInspector } from './dnaHistory/BallMicroDnaInspector';
import { MultiDrawDnaRetroAuditPanel } from './dnaHistory/MultiDrawDnaRetroAuditPanel';
import { exportDrawDnaCsv, exportDrawDnaJson } from './dnaHistory/dnaHistoryUtils';

interface DrawDnaHistoryViewerProps {
  drawName: string;
  history: DrawResult[];
  initialDrawId?: string;
  onClose?: () => void;
}

type ViewerMode = 'single' | 'multi';

export const DrawDnaHistoryViewer: React.FC<DrawDnaHistoryViewerProps> = ({
  drawName,
  history,
  initialDrawId,
  onClose,
}) => {
  const { showToast } = useToast();
  const globalWeights = useNexusStore((state) => state.globalWeights);

  const cleanHistory = useMemo(() => {
    return purifyHistoryForDraw(drawName, history);
  }, [drawName, history]);

  const hasAnyMachine = useMemo(() => {
    return cleanHistory.some(
      (d) => Array.isArray(d.machine) && d.machine.some((m) => m >= 1 && m <= 90)
    );
  }, [cleanHistory]);

  const [viewMode, setViewMode] = useState<ViewerMode>('single');
  const [selectedDrawIndex, setSelectedDrawIndex] = useState<number>(0);
  const [selectedNumber, setSelectedNumber] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [attributions, setAttributions] = useState<Record<number, NumberDnaAttribution>>({});
  const [dnaLogs, setDnaLogs] = useState<PredictionDnaAuditLog[]>([]);
  const [filterText, setFilterText] = useState('');
  const [machineOnlyFilter, setMachineOnlyFilter] = useState<boolean>(false);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const itemsPerPage = 15;

  // Reset draw index cleanly if drawName changes or initialDrawId is provided
  useEffect(() => {
    if (initialDrawId && cleanHistory.length > 0) {
      const idx = cleanHistory.findIndex((d) => d.id === initialDrawId);
      if (idx >= 0) {
        setSelectedDrawIndex(idx);
        return;
      }
    }
    setSelectedDrawIndex((prev) => (prev < cleanHistory.length ? prev : 0));
  }, [initialDrawId, cleanHistory]);

  const selectedDraw = cleanHistory[selectedDrawIndex] || cleanHistory[0];
  const fetchSeqRef = useRef(0);

  const fetchAttribution = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    if (!selectedDraw) {
      setAttributions({});
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const logs = await getPredictionDnaLogs(drawName);
      if (seq !== fetchSeqRef.current) return;
      setDnaLogs(logs);

      const attr = await getOrReconstructWinningNumbersDna(
        drawName,
        selectedDraw,
        cleanHistory,
        globalWeights
      );
      if (seq !== fetchSeqRef.current) return;
      setAttributions(attr);

      if (selectedDraw.gagnants && selectedDraw.gagnants.length > 0) {
        setSelectedNumber((prev) =>
          prev && selectedDraw.gagnants.includes(prev) ? prev : selectedDraw.gagnants[0]
        );
      }
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      console.error('[DrawDnaHistoryViewer] Erreur:', err);
      showToast("Erreur de chargement de l'ADN prédictif", 'error');
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [drawName, selectedDraw, cleanHistory, globalWeights, showToast]);

  useEffect(() => {
    fetchAttribution();
    return () => {
      fetchSeqRef.current += 1;
    };
  }, [fetchAttribution]);

  // Correspondance stricte : aucun repli vers dnaLogs[0]
  const matchedAuditLog = useMemo(() => {
    if (!selectedDraw || dnaLogs.length === 0) return null;
    return findMatchingAuditLogForDraw(dnaLogs, selectedDraw);
  }, [selectedDraw, dnaLogs]);

  // Filtrage sidebar : date brute/formatée + numéros gagnants + machine + filtre machine
  const allFilteredDraws = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const numericQuery = /^\d+$/.test(q) ? parseInt(q, 10) : null;

    return cleanHistory.filter((d) => {
      if (machineOnlyFilter && (!Array.isArray(d.machine) || d.machine.length === 0)) {
        return false;
      }
      if (!q) return true;

      const rawDate = (d.date || '').toLowerCase();
      const formattedDate = formatDate(d.date).toLowerCase();
      if (rawDate.includes(q) || formattedDate.includes(q)) return true;

      if (numericQuery !== null) {
        if (d.gagnants.includes(numericQuery)) return true;
        if (Array.isArray(d.machine) && d.machine.includes(numericQuery)) return true;
      }
      return false;
    });
  }, [cleanHistory, filterText, machineOnlyFilter]);

  const totalPages = Math.max(1, Math.ceil(allFilteredDraws.length / itemsPerPage));
  const safePage = Math.min(currentPage, totalPages);

  const paginatedDraws = useMemo(() => {
    const start = (safePage - 1) * itemsPerPage;
    return allFilteredDraws.slice(start, start + itemsPerPage);
  }, [allFilteredDraws, safePage, itemsPerPage]);

  const handleFilterChange = (val: string) => {
    setFilterText(val);
    setCurrentPage(1);
  };

  const activeAttr = selectedNumber ? attributions[selectedNumber] : null;

  return (
    <div className="bg-slate-950 border border-slate-800 rounded-3xl p-5 md:p-7 space-y-6 text-slate-100">
      {/* En-tête principal */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 pb-5 border-b border-slate-800">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-purple-300">
            <Dna size={14} className="text-purple-400" />
            <span>Observatoire ADN Post-Tirage</span>
            <span className="text-slate-600">·</span>
            <span className="font-mono text-slate-400">{drawName}</span>
            <span className="text-slate-600">·</span>
            <span className="font-mono text-slate-400 tabular-nums">
              {cleanHistory.length} tirages
            </span>
          </div>
          <h3 className="text-xl md:text-2xl font-bold tracking-tight text-white">
            ADN Gagnants par Tirage
          </h3>
          <p className="text-xs text-slate-400 max-w-2xl">
            Décomposition causale anté-tirage des numéros gagnants, comparaison aux poids
            actifs du modèle et rétro-audit de capture multi-tirages.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Sélecteur de vue */}
          <div className="inline-flex items-center bg-slate-900 border border-slate-800 rounded-xl p-1">
            <button
              type="button"
              onClick={() => {
                audioEngine.play('click');
                setViewMode('single');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                viewMode === 'single'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Dna size={13} />
              <span>Inspection Tirage</span>
            </button>
            <button
              type="button"
              onClick={() => {
                audioEngine.play('click');
                setViewMode('multi');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                viewMode === 'multi'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <BarChart3 size={13} />
              <span>Rétro-Audit Multi-Tirages</span>
            </button>
          </div>

          {viewMode === 'single' && selectedDraw && !loading && (
            <>
              <button
                type="button"
                onClick={() => {
                  exportDrawDnaCsv(drawName, selectedDraw, attributions);
                  showToast('Rapport ADN exporté en CSV', 'success');
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-900 hover:bg-slate-800 border border-slate-800 rounded-xl text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
              >
                <Download size={13} />
                <span>CSV</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  exportDrawDnaJson(drawName, selectedDraw, attributions, matchedAuditLog);
                  showToast('Rapport ADN exporté en JSON', 'success');
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-900 hover:bg-slate-800 border border-slate-800 rounded-xl text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
              >
                <Download size={13} />
                <span>JSON</span>
              </button>
            </>
          )}

          {viewMode === 'single' && (
            <button
              type="button"
              onClick={() => {
                audioEngine.play('click');
                fetchAttribution();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-900 hover:bg-slate-800 border border-slate-800 rounded-xl text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
              <span>Actualiser</span>
            </button>
          )}

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 bg-slate-900 hover:bg-rose-950/50 border border-slate-800 hover:border-rose-700/50 text-slate-400 hover:text-rose-300 rounded-xl text-xs font-semibold cursor-pointer"
            >
              Fermer
            </button>
          )}
        </div>
      </div>

      {/* Corps selon le mode actif */}
      {viewMode === 'multi' ? (
        <MultiDrawDnaRetroAuditPanel
          drawName={drawName}
          history={cleanHistory}
          activeWeights={globalWeights}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Colonne Gauche : Navigateur de tirages archivés (4 cols) */}
          <div className="lg:col-span-4 space-y-3">
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                  <Layers size={13} className="text-indigo-400" />
                  Tirages Archivés
                </span>
                <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                  {allFilteredDraws.length} / {cleanHistory.length}
                </span>
              </div>

              <div className="relative">
                <Search
                  size={13}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                />
                <input
                  type="text"
                  placeholder="Date (ex: 12/05) ou boule..."
                  value={filterText}
                  onChange={(e) => handleFilterChange(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                />
              </div>

              {hasAnyMachine && (
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-400">Filtre plateau :</span>
                  <button
                    type="button"
                    onClick={() => {
                      setMachineOnlyFilter((prev) => !prev);
                      setCurrentPage(1);
                    }}
                    className={`px-2.5 py-1 rounded-lg border font-semibold cursor-pointer ${
                      machineOnlyFilter
                        ? 'bg-indigo-600/25 border-indigo-500/50 text-indigo-200'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {machineOnlyFilter ? 'Avec Machine uniquement' : 'Tous les tirages'}
                  </button>
                </div>
              )}

              <div className="space-y-2 max-h-[480px] overflow-y-auto pr-1 scrollbar-thin scrollbar-thumb-slate-800">
                {paginatedDraws.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500">
                    Aucun tirage ne correspond à ce filtre.
                  </div>
                ) : (
                  paginatedDraws.map((draw, idx) => {
                    const realIndex = cleanHistory.findIndex((d) => d.id === draw.id);
                    const isSelected = realIndex === selectedDrawIndex;
                    const seq = cleanHistory.length - realIndex;
                    const drawLog = findMatchingAuditLogForDraw(dnaLogs, draw);

                    return (
                      <button
                        key={draw.id || `${draw.date}-${idx}`}
                        type="button"
                        onClick={() => {
                          audioEngine.play('click');
                          setSelectedDrawIndex(realIndex >= 0 ? realIndex : 0);
                        }}
                        className={`w-full text-left p-3 rounded-xl border transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-indigo-600/20 border-indigo-500/60'
                            : 'bg-slate-950/70 border-slate-800 hover:bg-slate-800/50 hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1.5">
                          <div className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums">
                            <span className="font-bold text-indigo-300">#T-{seq}</span>
                            {drawLog && (
                              <span className="text-emerald-400 text-[10px] font-sans font-semibold">
                                · Log vérifié
                              </span>
                            )}
                          </div>
                          <span className="text-xs font-semibold text-slate-300">
                            {formatDate(draw.date)}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 flex-wrap">
                          {draw.gagnants.map((n, i) => (
                            <span
                              key={`${n}-${i}`}
                              className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-mono font-bold tabular-nums ${
                                isSelected
                                  ? 'bg-indigo-600 text-white'
                                  : 'bg-slate-800 text-slate-300'
                              }`}
                            >
                              {n}
                            </span>
                          ))}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {totalPages > 1 && (
                <div className="flex items-center justify-between pt-2 border-t border-slate-800 text-[11px] text-slate-400">
                  <button
                    type="button"
                    onClick={() => {
                      audioEngine.play('click');
                      setCurrentPage((p) => Math.max(1, p - 1));
                    }}
                    disabled={safePage <= 1}
                    className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed flex items-center gap-1 cursor-pointer text-slate-300"
                  >
                    <ChevronLeft size={12} /> Préc.
                  </button>
                  <span className="font-mono text-xs text-slate-300 tabular-nums">
                    Page {safePage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      audioEngine.play('click');
                      setCurrentPage((p) => Math.min(totalPages, p + 1));
                    }}
                    disabled={safePage >= totalPages}
                    className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed flex items-center gap-1 cursor-pointer text-slate-300"
                  >
                    Suiv. <ChevronRight size={12} />
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Colonne Droite : Synthèse Tirage + Inspecteur Micro-ADN (8 cols) */}
          <div className="lg:col-span-8 space-y-5">
            {selectedDraw ? (
              <>
                <DrawAggregateDnaSection
                  drawName={drawName}
                  draw={selectedDraw}
                  sequenceNumber={cleanHistory.length - selectedDrawIndex}
                  attributions={attributions}
                  matchedAuditLog={matchedAuditLog}
                  selectedNumber={selectedNumber}
                  onSelectNumber={(num) => {
                    audioEngine.play('click');
                    setSelectedNumber(num);
                  }}
                />

                {activeAttr ? (
                  <BallMicroDnaInspector
                    attr={activeAttr}
                    drawDateFormatted={formatDate(selectedDraw.date)}
                    hasExactLog={Boolean(matchedAuditLog)}
                  />
                ) : (
                  <div className="p-8 text-center bg-slate-900 border border-slate-800 rounded-2xl text-xs text-slate-400">
                    {loading
                      ? 'Calcul du vecteur Micro-ADN anté-tirage…'
                      : 'Sélectionnez un numéro gagnant pour inspecter son profil Micro-ADN.'}
                  </div>
                )}
              </>
            ) : (
              <div className="p-12 text-center bg-slate-900 border border-slate-800 rounded-2xl text-sm text-slate-400">
                Aucun tirage disponible pour ce jeu.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default DrawDnaHistoryViewer;

