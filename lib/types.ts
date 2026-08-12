import type { CropTransformState } from "@/lib/image/cropTransform";

export type Mode = "stamp" | "builder";

export type Stage = "idle" | "builder-form" | "crop" | "result" | "error";

export interface GeneratedResult {
  url: string;
  isPortrait: boolean;
  downloadName: string;
  mode: Mode;
  cropState: CropTransformState;
}
