/**
 * STRUCTURAL MASK-QUALITY TESTS — deterministic fixtures.
 *
 * Fetches app/api/mask-quality-test (the SAME validation code that gates the
 * real person-cutout pipeline) and asserts every hand-built fixture is
 * classified as expected:
 *
 *   A. valid centered person   -> VALID
 *   B. valid left person       -> VALID
 *   C. valid right person      -> VALID
 *   D. valid group             -> VALID
 *   E. full-frame rectangle    -> INVALID
 *   F. flat-bottom slab        -> INVALID
 *   G. left/right edge slab    -> INVALID
 *   H. no-person               -> INVALID
 *   I. real-portrait.jpg       -> INVALID
 *
 * Usage (dev server must be running):
 *   node scripts/test-mask-quality.js
 */
const BASE = process.env.BASE_URL || "http://localhost:3000";

function pass(name, extra) {
  console.log(`  PASS ${name}${extra ? " — " + extra : ""}`);
}

function fail(name, extra) {
  console.log(`  FAIL ${name}${extra ? " — " + extra : ""}`);
}

(async () => {
  const url = `${BASE}/api/mask-quality-test`;
  let json;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    json = await res.json();
  } catch (err) {
    console.error(`Could not reach ${url} — is the dev server running?`);
    console.error(err);
    process.exit(1);
  }

  console.log("=".repeat(72));
  console.log("STRUCTURAL MASK QUALITY — deterministic fixtures");
  console.log("=".repeat(72));

  let failures = 0;
  for (const r of json.results) {
    const ok = r.valid === r.expectedValid;
    if (!ok) failures++;
    const verdict = r.valid ? "VALID" : "INVALID";
    const expected = r.expectedValid ? "VALID" : "INVALID";
    const reason = r.reasons.length ? r.reasons.join(" | ") : "clean silhouette";
    const extra =
      `quality=${r.quality.toFixed(3)} expected=${expected} ` +
      `wFrac=${r.metrics.foregroundWidthRatio} ` +
      `bottomEdge=${r.metrics.bottomEdgeOccupancy} ` +
      `flat=${r.metrics.flatBottomRatio} ` +
      `fill=${r.metrics.boundsFillRatio} ` +
      `leftEdge=${r.metrics.leftEdgeOccupancy} ` +
      `rightEdge=${r.metrics.rightEdgeOccupancy} ` +
      (ok ? ` · ${reason}` : ` · REASONS: ${reason}`);
    if (ok) pass(`[${r.id}] ${r.label} -> ${verdict}`, extra);
    else fail(`[${r.id}] ${r.label} -> ${verdict}`, extra);
  }

  console.log("=".repeat(72));
  console.log(json.ok ? `ALL ${json.results.length} FIXTURES PASS` : `${failures} FIXTURE(S) FAILED`);
  console.log("=".repeat(72));
  process.exit(json.ok ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
