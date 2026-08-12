"use client";

import { Mode } from "@/lib/types";

interface ModeSelectorProps {
  mode: Mode;
  onChange: (mode: Mode) => void;
  disabled?: boolean;
}

export default function ModeSelector({ mode, onChange, disabled }: ModeSelectorProps) {
  return (
    <div className="mode" role="group" aria-label="Choose a generator mode">
      <button
        type="button"
        className={`mode__card ${mode === "stamp" ? "mode__card--active" : ""}`}
        onClick={() => onChange("stamp")}
        disabled={disabled}
        aria-pressed={mode === "stamp"}
      >
        <span className="mode__stamp">
          FRAME <em>Stamp</em>
        </span>
        <span className="mode__tag">PFP · PORTRAIT</span>
        <span className="mode__desc">
          Your face becomes an HH Goa 2026 collectible builder stamp. Portrait
          4:5, built for your profile picture.
        </span>
      </button>

      <button
        type="button"
        className={`mode__card ${mode === "builder" ? "mode__card--active" : ""}`}
        onClick={() => onChange("builder")}
        disabled={disabled}
        aria-pressed={mode === "builder"}
      >
        <span className="mode__stamp">
          BUILDER <em>ID</em>
        </span>
        <span className="mode__tag">PORTRAIT · CARD</span>
        <span className="mode__desc">
          Add your name + role and get a collectible event identity card for
          HH Goa 2026.
        </span>
      </button>
    </div>
  );
}
