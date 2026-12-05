import React from "react";
import { getNumberColor } from "../constants";
import { useNexusStore } from "../store/useNexusStore";

export interface NumberBallProps {
  number: number;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  glow?: boolean;
  confidence?: number;
  isAttractor?: boolean;
  selected?: boolean;
  preDrawRank?: number;
  isPromotedByInoculation?: boolean;
}

export const NumberBall: React.FC<NumberBallProps> = React.memo(
  ({
    number,
    size = "md",
    glow,
    confidence,
    isAttractor,
    selected,
    preDrawRank,
    isPromotedByInoculation,
  }) => {
    const sizes = {
      xs: "w-6 h-6 text-[10px]",
      sm: "w-8 h-8 text-xs",
      md: "w-10 h-10 md:w-12 md:h-12 text-base md:text-lg",
      lg: "w-12 h-12 md:w-16 md:h-16 text-xl md:text-2xl",
      xl: "w-14 h-14 sm:w-16 sm:h-16 md:w-24 md:h-24 text-2xl md:text-4xl",
    };

    return (
      <div
        className={`
        relative ${sizes[size]} ${getNumberColor(number)}
        rounded-full flex items-center justify-center font-black text-white
        border-2 shadow-xl transition-transform hover:scale-105 active:scale-95 cursor-pointer select-none touch-manipulation tabular-nums
        ${glow || isAttractor ? "ring-4 ring-indigo-500/45" : ""}
        ${isPromotedByInoculation ? "ring-2 ring-cyan-400" : ""}
        ${selected ? "ring-4 ring-white border-white" : ""}
        ${confidence && confidence > 80 ? "shadow-indigo-500/40" : ""}
      `}
        onClick={(e) => {
          e.stopPropagation();
          const setInspectingNumber =
            useNexusStore.getState().setInspectingNumber;
          setInspectingNumber(number);
        }}
      >
        {number}
        {confidence !== undefined && size !== "sm" && size !== "xs" && (
          <div className="absolute -top-1 -right-1 bg-white text-indigo-900 text-[10px] px-1 rounded-md font-bold shadow-sm font-mono tabular-nums">
            {Math.round(confidence)}%
          </div>
        )}
        {typeof preDrawRank === "number" &&
          Number.isFinite(preDrawRank) &&
          size !== "xs" && (
            <div
              className="absolute -bottom-1.5 -right-1.5 bg-slate-950/90 text-cyan-300 border border-cyan-500/40 text-[9px] px-1 rounded font-mono font-bold shadow-sm tabular-nums leading-tight"
              title={`Rang pré-tirage #${preDrawRank} / 90`}
            >
              #{preDrawRank}
            </div>
          )}
      </div>
    );
  },
);
