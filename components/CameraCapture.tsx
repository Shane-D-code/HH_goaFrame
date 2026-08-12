"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface CameraCaptureProps {
  onCapture: (blob: Blob) => void;
  onClose: () => void;
  onRequestFallback: () => void;
}

type CamState = "loading" | "live" | "captured" | "error";
type FacingMode = "user" | "environment";

export default function CameraCapture({
  onCapture,
  onClose,
  onRequestFallback,
}: CameraCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const facingRef = useRef<FacingMode>("user");
  // Generation token: every stopStream()/startCamera() bumps it so a stale
  // in-flight getUserMedia (e.g. React StrictMode's mount/unmount/remount in
  // dev, or a fast RETAKE/FLIP) can never install an orphaned stream that
  // would keep the camera light on.
  const camTokenRef = useRef(0);
  const [state, setState] = useState<CamState>("loading");
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoBlob, setPhotoBlob] = useState<Blob | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");
  // Front (selfie) previews are shown un-mirrored — exactly as the scene is.
  const [isFront, setIsFront] = useState(true);

  const stopStream = useCallback(() => {
    camTokenRef.current += 1;
    const video = videoRef.current;
    if (video) {
      video.pause();
      video.srcObject = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const startCamera = useCallback(async () => {
    stopStream();
    setState("loading");
    setErrorMsg("");
    setIsFront(facingRef.current === "user");
    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMsg("Your browser doesn't support the camera here.");
      setState("error");
      return;
    }
    const token = camTokenRef.current;
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: facingRef.current,
            width: { ideal: 1280 },
            height: { ideal: 1280 },
          },
          audio: false,
        });
      } catch {
        // Some desktop browsers reject facingMode constraints.
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }
      if (token !== camTokenRef.current) {
        // A newer start/stop happened while we were awaiting — discard this
        // stream so it never orphans the camera.
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      if (token !== camTokenRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        if (streamRef.current === stream) streamRef.current = null;
        if (videoRef.current) videoRef.current.srcObject = null;
        return;
      }
      setState("live");
    } catch (err) {
      if (token !== camTokenRef.current) return;
      const name = (err as DOMException)?.name;
      if (name === "NotAllowedError" || name === "SecurityError") {
        setErrorMsg("Camera permission was denied. You can use the file picker instead.");
      } else if (name === "NotFoundError" || name === "OverconstrainedError") {
        setErrorMsg("No camera was found. You can use the file picker instead.");
      } else {
        setErrorMsg("Couldn't start the camera. You can use the file picker instead.");
      }
      setState("error");
    }
  }, [stopStream]);

  const flipCamera = useCallback(() => {
    facingRef.current = facingRef.current === "user" ? "environment" : "user";
    stopStream();
    void startCamera();
  }, [startCamera, stopStream]);

  const capture = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return;

    const canvas = document.createElement("canvas");
    canvas.width = vw;
    canvas.height = vh;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    // The front-camera preview is CSS-flipped (scaleX(-1)); mirror the draw
    // too so the captured photo matches exactly what the user saw.
    if (facingRef.current === "user") {
      ctx.translate(vw, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, vw, vh);

    canvas.toBlob(
      (blob) => {
        if (!blob) {
          // Encode failed — no preview to show, so kill the camera here.
          stopStream();
          setErrorMsg("Couldn't read the camera frame. Try again.");
          setState("error");
          return;
        }
        // The photo preview is encoded and the RETAKE / USE PHOTO options
        // are about to appear — turn the camera off now.
        stopStream();
        setPhotoBlob(blob);
        setPhotoUrl(URL.createObjectURL(blob));
        setState("captured");
      },
      "image/jpeg",
      0.92
    );
  }, [stopStream]);

  const retake = useCallback(() => {
    if (photoUrl) {
      URL.revokeObjectURL(photoUrl);
      setPhotoUrl(null);
    }
    setPhotoBlob(null);
    void startCamera();
  }, [photoUrl, startCamera]);

  const usePhoto = useCallback(() => {
    if (photoBlob) {
      onCapture(photoBlob);
    }
  }, [photoBlob, onCapture]);

  useEffect(() => {
    void startCamera();
    return () => {
      stopStream();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return () => {
      if (photoUrl) URL.revokeObjectURL(photoUrl);
    };
  }, [photoUrl]);

  return (
    <div className="camera" role="dialog" aria-modal="true" aria-label="Camera">
      <p className="camera__label">TAKE A PHOTO</p>

      <div className="camera__view">
        {state === "loading" && <p className="camera__label">STARTING CAMERA…</p>}

        <video
          ref={videoRef}
          className={`camera__video${state === "live" ? "" : " camera__video--hidden"}${isFront ? " camera__video--mirror" : ""}`}
          playsInline
          muted
          aria-label="Camera preview"
        />
        {state === "live" && <div className="camera__scan" aria-hidden="true" />}

        {state === "live" && (
          <button
            type="button"
            className="camera__flip"
            onClick={flipCamera}
            aria-label="Flip camera"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
              <path d="M21 3v5h-5" />
              <path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
              <path d="M3 21v-5h5" />
            </svg>
          </button>
        )}

        {state === "captured" && photoUrl && (
          <img className="camera__photo" src={photoUrl} alt="Captured photo preview" />
        )}

        {state === "error" && (
          <div className="camera__error">
            <p>{errorMsg}</p>
          </div>
        )}
      </div>

      <div className="camera__controls">
        {state === "live" && (
          <button
            type="button"
            className="camera__shutter"
            onClick={capture}
            aria-label="Capture photo"
          >
            <span className="camera__shutter-dot" aria-hidden="true" />
          </button>
        )}

        {state === "captured" && (
          <>
            <button type="button" className="btn btn--cream" onClick={retake}>
              RETAKE
            </button>
            <button type="button" className="btn btn--yellow" onClick={usePhoto}>
              USE PHOTO
            </button>
          </>
        )}

        {state === "error" && (
          <>
            <button type="button" className="btn btn--yellow" onClick={startCamera}>
              TRY AGAIN
            </button>
            <button type="button" className="btn btn--cream" onClick={onRequestFallback}>
              USE FILE PICKER
            </button>
          </>
        )}

        <button type="button" className="btn btn--dark" onClick={onClose}>
          CANCEL
        </button>
      </div>
    </div>
  );
}
