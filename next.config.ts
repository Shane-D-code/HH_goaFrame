import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Cross-origin isolation: enables SharedArrayBuffer so onnxruntime-web's
  // WASM runs multithreaded (the imgly isnet cutout would otherwise fall back
  // to single-threading and take ~6s per photo). The app is fully self-hosted
  // (models, wasm, fonts, artwork, chunks all same-origin; user photos are
  // local blobs), so COOP/COEP cannot block any subresource.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
        ],
      },
      // Model / wasm assets are content-hashed (immutable) — the browser may
      // cache them for a year without revalidating. Before this the imgly
      // chunks (~95MB) were sent with `no-cache, must-revalidate` and no ETag,
      // so every fresh visit re-downloaded the whole model (measured ~9s of
      // the ~10s upload pipeline).
      {
        source: "/imgly-data/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/models/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/mediapipe/wasm/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
    ];
  },
};

export default nextConfig;
