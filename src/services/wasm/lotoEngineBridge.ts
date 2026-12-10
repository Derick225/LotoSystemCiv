/**
 * PONT D'INTÉGRATION HAUTE PERFORMANCE (HPC) - LOTO-ENGINE RUST/WASM
 *
 * Façade modulaire unifiée réexportant l'ensemble des bridges spécialisés :
 * - Runtime & télémétrie ABI (`wasmRuntime`)
 * - Noyaux spectraux, stochastiques & co-occurrences (`spectralStochasticBridge`)
 * - Physique inter-tirages, réseau & dyades bivariées (`interDrawPhysicsBridge`)
 * - ACO, régimes hybrides & comptages (`optimizationRegimeBridge`)
 * - InMemoryDrawStore & timelines (`inMemoryStoreBridge`)
 * - Inférence native & portefeuille diversifié (`nativeInferenceBridge`)
 * - Calibration Walk-Forward OOF & stacking L2 (`calibrationStackingBridge`)
 * - Gap/Range, EpiGenome-SQ, Autopsie/BCE & Tenseurs spatiaux
 */

export {
  isLotoEngineWasmReady,
  getHpcEngineMode,
  initializeLotoEngineWasm,
  initLotoEngineWasm,
  getWasmFallbackCount,
  resetWasmFallbackCount,
  recordWasmFallback,
  getEngineVersion,
  getAbiHash,
  readWasmField,
} from './wasmRuntime';

export * from './spectralStochasticBridge';
export * from './interDrawPhysicsBridge';
export * from './optimizationRegimeBridge';
export {
  type StoreTelemetry,
  getOrCreateNativeStoreInstance,
  clearStoreTimeline,
  clearAndReloadStore,
  bootstrapStoreFromJson,
  appendSingleDrawToStore,
  getStoreFrequencies,
  getStoreCurrentGaps,
  getStoreDrawCount,
  getStoreTelemetry,
} from './inMemoryStoreBridge';
export * from './nativeInferenceBridge';
export * from './calibrationStackingBridge';
export * from './gapRangePatternBridge';
export * from './epigenomeBridge';
export * from './simulationAutopsyBridge';
export * from './forensicAutopsyBridge';
export * from './spatialTensorBridge';
