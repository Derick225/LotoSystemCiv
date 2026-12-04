import { describe, it, expect } from 'vitest';
import { useNexusStore } from '../src/store/useNexusStore';
import { ALL_DRAWS, getNumberColor } from '../src/constants';
import { getNextScheduledDraw } from '../src/services/lotteryService';

describe('CONTRAT NAVIGATION & ADAPTATION MOBILE ANDROID', () => {
  it('garantit la disponibilite des tirages du programme pour le tiroir mobile', () => {
    expect(ALL_DRAWS.length).toBeGreaterThanOrEqual(4);
    ALL_DRAWS.forEach((draw) => {
      expect(draw.name).toBeDefined();
      expect(draw.name.length).toBeGreaterThan(0);
      expect(draw.time).toBeDefined();
    });

    const next = getNextScheduledDraw();
    if (next) {
      expect(next.name).toBeDefined();
      expect(next.time).toBeDefined();
    }
  });

  it('verifie le bon routage vers les hubs majeurs via navigateToModule (Predictions, Labo, Genes, Flux)', () => {
    const store = useNexusStore.getState();

    // 1. Navigation vers Predictions
    store.navigateToModule('Oracle', 'stacking');
    expect(useNexusStore.getState().activeMainTab).toBe('Predictions');
    expect(useNexusStore.getState().activeSubTab).toBe('stacking');

    // 2. Navigation vers Labo / Foret de Decision
    store.navigateToModule('Topologie', 'decision_forest');
    expect(useNexusStore.getState().activeMainTab).toBe('Labo');
    expect(useNexusStore.getState().activeSubTab).toBe('decision_forest');

    // 3. Navigation vers Genes / Autopsie ADN
    store.navigateToModule('Forensic', 'autopsy');
    expect(useNexusStore.getState().activeMainTab).toBe('Genes');
    expect(useNexusStore.getState().activeSubTab).toBe('autopsy');

    // 4. Navigation vers Flux / Station
    store.navigateToModule('Flux');
    expect(useNexusStore.getState().activeMainTab).toBe('Flux');

    // 5. Normalisation des onglets Admin (suppression des doublons tuning / telemetry)
    store.navigateToModule('admin', 'tuning');
    expect(useNexusStore.getState().activeMainTab).toBe('admin');
    expect(useNexusStore.getState().activeSubTab).toBe('fusion');

    store.navigateToModule('admin', 'telemetry');
    expect(useNexusStore.getState().activeMainTab).toBe('admin');
    expect(useNexusStore.getState().activeSubTab).toBe('database');

    store.navigateToModule('admin', 'management');
    expect(useNexusStore.getState().activeSubTab).toBe('management');
  });

  it('valide la colorisation continue et deterministe des 90 boules pour les ecrans tactiles', () => {
    for (let num = 1; num <= 90; num++) {
      const colorClass = getNumberColor(num);
      expect(colorClass).toBeDefined();
      expect(colorClass.length).toBeGreaterThan(0);
    }
  });

  it('preserve l integrite du mode Focus lors du masquage de la barre de navigation', () => {
    const store = useNexusStore.getState();

    store.setFocusMode(true);
    expect(useNexusStore.getState().isFocusMode).toBe(true);

    store.setFocusMode(false);
    expect(useNexusStore.getState().isFocusMode).toBe(false);
  });
});
