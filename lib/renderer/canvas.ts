/**
 * Canvas helpers: surface creation and runtime font resolution.
 * Fonts are loaded via next/font (self-hosted) and exposed through CSS
 * variables. We resolve them at runtime so the canvas uses the exact same
 * typefaces as the UI.
 */

export interface CanvasFonts {
  display: string;
  mono: string;
}

export function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export function getCanvasFonts(): CanvasFonts {
  const styles = getComputedStyle(document.documentElement);
  const displayRaw =
    styles.getPropertyValue("--font-bodoni").trim() || "Bodoni Moda";
  const monoRaw =
    styles.getPropertyValue("--font-space").trim() || "Space Mono";

  const familyList = (raw: string, generic: string): string =>
    raw.includes(",") ? `${raw}, ${generic}` : `"${raw}", ${generic}`;

  return {
    display: familyList(displayRaw, "Georgia, 'Times New Roman', serif"),
    mono: familyList(monoRaw, "ui-monospace, 'SF Mono', Menlo, monospace"),
  };
}

/**
 * Ensure the display + mono fonts are ready before drawing text to canvas.
 * Font loading is async; without this, canvas text would render in a fallback
 * face on first generation.
 */
export async function ensureFontsLoaded(fonts?: CanvasFonts): Promise<CanvasFonts> {
  const f = fonts ?? getCanvasFonts();
  try {
    await Promise.all([
      document.fonts.load(`900 120px ${f.display}`),
      document.fonts.load(`700 120px ${f.display}`),
      document.fonts.load(`italic 700 80px ${f.display}`),
      document.fonts.load(`italic 500 60px ${f.display}`),
      document.fonts.load(`400 32px ${f.mono}`),
      document.fonts.load(`700 32px ${f.mono}`),
    ]);
  } catch {
    // Fonts are best-effort; rendering continues with fallbacks.
  }
  return f;
}
