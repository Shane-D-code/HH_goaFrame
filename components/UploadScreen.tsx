"use client";

import { useRef } from "react";

interface UploadScreenProps {
  onFile: (file: File) => void;
  onTakePhoto: () => void;
  disabled?: boolean;
}

export default function UploadScreen({ onFile, onTakePhoto, disabled }: UploadScreenProps) {
  const fileRef = useRef<HTMLInputElement>(null);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) onFile(file);
    e.target.value = "";
  };

  return (
    <div>
      <div className="upload-actions">
        <button
          type="button"
          className="upload-action upload-action--camera"
          onClick={onTakePhoto}
          disabled={disabled}
        >
          <svg className="upload-action__icon" viewBox="0 0 48 48" aria-hidden="true">
            <rect x="4" y="10" width="40" height="28" rx="5" fill="none" stroke="currentColor" strokeWidth="3.5" />
            <path d="M17 10 l3 -5 h8 l3 5" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinejoin="round" />
            <circle cx="24" cy="24" r="8" fill="none" stroke="currentColor" strokeWidth="3.5" />
          </svg>
          <span className="upload-action__label">TAKE A PHOTO</span>
          <span className="upload-action__hint">USES YOUR CAMERA · FRONT-FACING</span>
        </button>

        <button
          type="button"
          className="upload-action upload-action--upload"
          onClick={() => fileRef.current?.click()}
          disabled={disabled}
        >
          <svg className="upload-action__icon" viewBox="0 0 48 48" aria-hidden="true">
            <path d="M24 34 V12 M15 20 l9 -9 9 9" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M10 40 h28" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
          </svg>
          <span className="upload-action__label">UPLOAD PHOTO</span>
        </button>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*,.heic,.heif"
        onChange={handleChange}
        className="sr-only"
        aria-label="Upload a photo"
        tabIndex={-1}
      />
    </div>
  );
}
