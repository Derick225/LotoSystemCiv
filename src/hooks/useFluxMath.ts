import { useState, useEffect, useRef } from 'react';
import { DrawResult } from '../types';
import type { FluxMathResult } from '../services/workers/fluxMath.worker';

const initialMetrics: FluxMathResult = {
  entropyStats: { entropy: 0, normalized: 0, maxEntropy: 0 },
  hurstStats: { hurst: 0.5, interpretation: 'Neutre', color: 'text-slate-400' },
  speedStats: { topoSpeed: 0, meanSum: 0, stdSum: 0 },
  spectrumStats: { raw: [], maxCount: 1, avgOcc: 0 },
  topCorrelations: [],
  trajectoryPoints: []
};

export const useFluxMath = (filteredHistory: DrawResult[]) => {
  const [metrics, setMetrics] = useState<FluxMathResult>(initialMetrics);
  const [isCalculating, setIsCalculating] = useState(false);
  const workerRef = useRef<Worker | null>(null);
  const currentReqIdRef = useRef<number>(0);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    if (typeof Worker === 'undefined') {
      return () => {
        mountedRef.current = false;
      };
    }

    try {
      const worker = new Worker(
        new URL('../services/workers/fluxMath.worker.ts', import.meta.url),
        { type: 'module' }
      );
      workerRef.current = worker;

      worker.onmessage = (e) => {
        if (!mountedRef.current) return;
        if (e.data?.type === 'METRICS_RESULT' && e.data.reqId === currentReqIdRef.current) {
          if (timeoutRef.current) {
            clearTimeout(timeoutRef.current);
            timeoutRef.current = null;
          }
          setMetrics(e.data.payload);
          setIsCalculating(false);
        }
      };

      worker.onerror = () => {
        if (!mountedRef.current) return;
        if (timeoutRef.current) {
          clearTimeout(timeoutRef.current);
          timeoutRef.current = null;
        }
        setIsCalculating(false);
      };

      worker.onmessageerror = () => {
        if (!mountedRef.current) return;
        if (timeoutRef.current) {
          clearTimeout(timeoutRef.current);
          timeoutRef.current = null;
        }
        setIsCalculating(false);
      };
    } catch {
      workerRef.current = null;
    }

    return () => {
      mountedRef.current = false;
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      try {
        workerRef.current?.terminate();
      } catch {
        // Ignorer erreur terminaison
      }
      workerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }

    if (workerRef.current && filteredHistory.length > 0) {
      setIsCalculating(true);
      const reqId = ++currentReqIdRef.current;
      const drawsLite = filteredHistory.map(d => ({
        gagnants: d.gagnants || [],
        date: d.date || ""
      }));

      timeoutRef.current = setTimeout(() => {
        if (mountedRef.current && reqId === currentReqIdRef.current) {
          setIsCalculating(false);
        }
      }, 20000);

      try {
        workerRef.current.postMessage({
          type: 'CALCULATE_METRICS',
          reqId,
          payload: { draws: drawsLite }
        });
      } catch {
        if (timeoutRef.current) {
          clearTimeout(timeoutRef.current);
          timeoutRef.current = null;
        }
        setIsCalculating(false);
      }
    } else if (filteredHistory.length === 0) {
      currentReqIdRef.current++;
      setMetrics(initialMetrics);
      setIsCalculating(false);
    }
  }, [filteredHistory]);

  return { metrics, isCalculating };
};
