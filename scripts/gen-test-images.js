/**
 * Generate realistic-ish test fixtures: a humanoid figure rendered at
 * different horizontal/vertical positions across a landscape frame, plus a
 * three-person group and a no-person scene. Each is a 1600x1000 SVG.
 */
const fs = require("fs");
const path = require("path");

const OUT = path.join(__dirname, "../test");

// Reusable figure. cx/cy = head centre. Scale the body proportionally.
function figure(cx, cy, scale = 1, tint = "#3a2b1f") {
  const r = 200 * scale;
  return `
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="#f3c9a0"/>
  <path d="M${cx - 240 * scale} ${cy + 120 * scale}
           Q${cx - 240 * scale} ${cy - 240 * scale} ${cx} ${cy - 240 * scale}
           Q${cx + 240 * scale} ${cy - 240 * scale} ${cx + 240 * scale} ${cy + 120 * scale}
           Q${cx + 200 * scale} ${cy + 260 * scale} ${cx + 140 * scale} ${cy + 300 * scale}
           L${cx + 140 * scale} ${cy + 580 * scale}
           Q${cx} ${cy + 660 * scale} ${cx - 140 * scale} ${cy + 580 * scale}
           L${cx - 140 * scale} ${cy + 300 * scale}
           Q${cx - 200 * scale} ${cy + 260 * scale} ${cx - 240 * scale} ${cy + 120 * scale} Z" fill="${tint}"/>
  <circle cx="${cx - 60 * scale}" cy="${cy + 20 * scale}" r="${26 * scale}" fill="#ffffff"/>
  <circle cx="${cx + 60 * scale}" cy="${cy + 20 * scale}" r="${26 * scale}" fill="#ffffff"/>
  <circle cx="${cx - 58 * scale}" cy="${cy + 22 * scale}" r="${13 * scale}" fill="#2b1f16"/>
  <circle cx="${cx + 58 * scale}" cy="${cy + 22 * scale}" r="${13 * scale}" fill="#2b1f16"/>
  <path d="M${cx - 40 * scale} ${cy + 110 * scale} Q${cx} ${cy + 140 * scale} ${cx + 40 * scale} ${cy + 110 * scale}" fill="none" stroke="#c2653a" stroke-width="14" stroke-linecap="round"/>
  <path d="M${cx - 140 * scale} ${cy + 300 * scale} Q${cx - 160 * scale} ${cy + 440 * scale} ${cx - 130 * scale} ${cy + 560 * scale}" fill="none" stroke="${tint}" stroke-width="18" stroke-linecap="round"/>
  <path d="M${cx + 140 * scale} ${cy + 300 * scale} Q${cx + 160 * scale} ${cy + 440 * scale} ${cx + 130 * scale} ${cy + 560 * scale}" fill="none" stroke="${tint}" stroke-width="18" stroke-linecap="round"/>
`;
}

function scene(inner) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" width="1600" height="1000">
  <rect width="1600" height="1000" fill="#d7e7da"/>
  <path d="M0 820 Q300 740 620 820 T1240 820 T1600 820 L1600 1000 L0 1000 Z" fill="#08713f"/>
  <path d="M0 900 Q400 830 800 900 T1600 900 L1600 1000 L0 1000 Z" fill="#056033"/>
  <circle cx="1400" cy="150" r="90" fill="#ffd400"/>
  ${inner}
</svg>
`;
}

fs.mkdirSync(OUT, { recursive: true });

fs.writeFileSync(path.join(OUT, "person-left.svg"), scene(figure(300, 420)));
fs.writeFileSync(path.join(OUT, "person-center.svg"), scene(figure(800, 420)));
fs.writeFileSync(path.join(OUT, "person-right.svg"), scene(figure(1300, 420)));

// Three people spread across the frame (group photo).
fs.writeFileSync(
  path.join(OUT, "group-3.svg"),
  scene(figure(300, 500, 0.8, "#3a2b1f") + figure(800, 480, 0.9, "#4a3628") + figure(1300, 500, 0.8, "#5c3a28"))
);

// Person near the top / near the bottom (portrait-ish feel but still 1600x1000).
fs.writeFileSync(path.join(OUT, "person-top.svg"), scene(figure(800, 260, 0.7)));
fs.writeFileSync(path.join(OUT, "person-bottom.svg"), scene(figure(800, 640, 0.7)));

// No person: pure landscape with buildings/trees.
fs.writeFileSync(
  path.join(OUT, "no-person.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" width="1600" height="1000">
  <rect width="1600" height="1000" fill="#8fc7e8"/>
  <circle cx="1300" cy="160" r="110" fill="#ffd400"/>
  <path d="M0 700 Q200 620 400 700 T800 700 T1200 700 T1600 700 L1600 1000 L0 1000 Z" fill="#08713f"/>
  <path d="M0 780 Q250 700 500 780 T1000 780 T1600 780 L1600 1000 L0 1000 Z" fill="#056033"/>
  <rect x="150" y="420" width="300" height="280" fill="#fff8e8" stroke="#062d22" stroke-width="10"/>
  <path d="M100 440 L300 280 L500 440 Z" fill="#ff007a" stroke="#062d22" stroke-width="10"/>
  <rect x="560" y="520" width="240" height="180" fill="#fff8e8" stroke="#062d22" stroke-width="10"/>
  <path d="M560 520 L680 430 L800 520 Z" fill="#08713f" stroke="#062d22" stroke-width="10"/>
  <path d="M900 1000 Q900 700 980 620 Q1060 700 1060 1000" fill="#08713f" stroke="#062d22" stroke-width="12"/>
</svg>
`
);

console.log("wrote", ["person-left", "person-center", "person-right", "group-3", "person-top", "person-bottom", "no-person"].length, "fixtures to", OUT);
