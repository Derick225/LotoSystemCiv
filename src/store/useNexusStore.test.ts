import { describe, it, expect, beforeEach } from "vitest";
import { useNexusStore } from "./useNexusStore";

describe("useNexusStore cross-module navigation & handoff state", () => {
  beforeEach(() => {
    useNexusStore.setState({
      activeMainTab: "Flux",
      activeSubTab: null,
      pendingCombinationPool: null,
    });
  });

  it("maps 'intelligence' alias to Oracle strategic synthesis", () => {
    useNexusStore.getState().navigateToModule("intelligence");
    const state = useNexusStore.getState();
    expect(state.activeMainTab).toBe("Oracle");
    expect(state.activeSubTab).toBe("strategic");
  });

  it("maps 'Combinations' to Topologie combinations view", () => {
    useNexusStore.getState().navigateToModule("Combinations");
    const state = useNexusStore.getState();
    expect(state.activeMainTab).toBe("Topologie");
    expect(state.activeSubTab).toBe("combinations");
  });

  it("allows navigating to admin and resetting cleanly back to Flux", () => {
    useNexusStore.getState().navigateToModule("admin", "training");
    expect(useNexusStore.getState().activeMainTab).toBe("admin");
    expect(useNexusStore.getState().activeSubTab).toBe("training");

    useNexusStore.getState().navigateToModule("Flux");
    expect(useNexusStore.getState().activeMainTab).toBe("Flux");
    expect(useNexusStore.getState().activeSubTab).toBeNull();
  });

  it("stores and clears transient pendingCombinationPool payloads", () => {
    useNexusStore.getState().setPendingCombinationPool({
      drawName: "National",
      primary: [5, 18, 27, 44, 71],
      secondary: [12, 33, 60, 82],
      sourceLabel: "Vecteur d'Inertie",
      timestamp: 1700000000000,
    });

    const loaded = useNexusStore.getState().pendingCombinationPool;
    expect(loaded).not.toBeNull();
    expect(loaded?.drawName).toBe("National");
    expect(loaded?.primary).toEqual([5, 18, 27, 44, 71]);
    expect(loaded?.secondary).toEqual([12, 33, 60, 82]);

    useNexusStore.getState().setPendingCombinationPool(null);
    expect(useNexusStore.getState().pendingCombinationPool).toBeNull();
  });
});
