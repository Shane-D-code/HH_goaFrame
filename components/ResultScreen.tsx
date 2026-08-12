"use client";

import { GeneratedResult, Mode } from "@/lib/types";
import { downloadBlob } from "@/lib/renderer/exportImage";
import ShareButtons from "./ShareButtons";

interface ResultScreenProps {
  result: GeneratedResult;
  mode: Mode;
  blob: Blob | null;
  onCreateAnother: () => void;
}

export default function ResultScreen({ result, mode, blob, onCreateAnother }: ResultScreenProps) {
  const isStamp = mode === "stamp";

  const handleDownload = () => {
    if (blob) downloadBlob(blob, result.downloadName);
  };

  return (
    <div className="result">
      <div className={`result__image ${result.isPortrait ? "result__image--portrait" : ""}`}>
        <img
          src={result.url}
          alt={isStamp ? "Your HH Goa 2026 builder stamp" : "Your HH Goa 2026 builder ID card"}
        />
      </div>

      <div className="result__panel">
        <p className="step-label" aria-live="assertive">
          DONE <em>/ READY TO SHIP</em>
        </p>
        <h2 className="stage-heading">
          YOUR HH GOA <em>{isStamp ? "STAMP" : "BUILDER ID"}</em>
        </h2>

        <div className="stage-actions">
          <button type="button" className="btn btn--yellow btn--lg" onClick={handleDownload}>
            <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M12 4v11m0 0l-4-4m4 4l4-4M5 20h14"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            DOWNLOAD PNG
          </button>

          <ShareButtons />

          <button type="button" className="btn btn--cream" onClick={onCreateAnother}>
            CREATE ANOTHER
          </button>
        </div>

        <div className="x-note" role="note">
          <strong>X note:</strong> browsers can&apos;t auto-attach files to X
          posts. Use the X intent for the caption, then download the PNG and
          attach it manually if you want the image on your post.
        </div>
      </div>
    </div>
  );
}
