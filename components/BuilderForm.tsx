"use client";

import { CropTransformState } from "@/lib/image/cropTransform";
import { DrawSource } from "@/lib/image/resize";
import BuilderIDPortrait from "./BuilderIDPortrait";

interface BuilderFormProps {
  source: DrawSource | null;
  cropState: CropTransformState | null;
  ready: boolean;
  /** Camera selfies are auto-framed (no manual adjust); uploads are adjustable. */
  readOnly?: boolean;
  manualAdjustment?: boolean;
  name: string;
  stack: string;
  builderClass: string;
  /** True while the portrait pipeline (face analysis + treatment) is running. */
  processing?: boolean;
  onNameChange: (v: string) => void;
  onStackChange: (v: string) => void;
  onChangeCrop: (s: CropTransformState) => void;
  onBuild: () => void;
  onBack: () => void;
  busy?: boolean;
}

export default function BuilderForm({
  source,
  cropState,
  ready,
  readOnly = false,
  manualAdjustment = false,
  name,
  stack,
  builderClass,
  processing = false,
  onNameChange,
  onStackChange,
  onChangeCrop,
  onBuild,
  onBack,
  busy,
}: BuilderFormProps) {
  return (
    <div className="preview-stage">
      <div className="preview-stage__left">
        <BuilderIDPortrait
          source={source}
          cropState={cropState}
          ready={ready}
          readOnly={readOnly}
          manualAdjustment={manualAdjustment}
          builderFrame={{ name, stack, builderClass }}
          processing={processing}
          onChange={onChangeCrop}
        />
      </div>

      <div className="preview-stage__right">
        <p className="step-label">
          STEP 02 <em>/ BUILDER DETAILS</em>
        </p>
        <h2 className="stage-heading">
          NAME YOUR <em>BUILD</em>
        </h2>
        <p className="stage-copy">
          This is a collectible event ID card — your name and role become the
          card.
        </p>

        <div className="field">
          <label className="field__label" htmlFor="name">
            NAME <em>*</em>
          </label>
          <input
            id="name"
            className="field__input"
            type="text"
            value={name}
            maxLength={34}
            placeholder="Shantanu Singh"
            onChange={(e) => onNameChange(e.target.value)}
            autoComplete="name"
          />
        </div>

        <div className="field">
          <label className="field__label" htmlFor="stack">
            ROLE
          </label>
          <input
            id="stack"
            className="field__input"
            type="text"
            value={stack}
            maxLength={48}
            placeholder="AI / Full Stack"
            onChange={(e) => onStackChange(e.target.value)}
          />
        </div>

        <p className="builder-class-preview" aria-live="polite">
          BUILDER CLASS → <strong>{builderClass}</strong>
        </p>

        <div className="stage-actions">
          <button
            type="button"
            className="btn btn--yellow btn--lg"
            onClick={onBuild}
            disabled={!ready || busy || !name.trim()}
          >
            {busy ? "BUILDING…" : "BUILD MY CARD"}
          </button>
          <button type="button" className="btn btn--cream" onClick={onBack} disabled={busy}>
            CHANGE PHOTO
          </button>
        </div>
      </div>
    </div>
  );
}
