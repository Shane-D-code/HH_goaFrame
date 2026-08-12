/**
 * Deterministic, fully offline builder-class title generator.
 * Maps user-provided role keywords to an HH Goa style builder title.
 * No AI, no network — same input always produces the same title.
 */

export interface BuilderClassResult {
  title: string;
  label: string;
}

interface Rule {
  keywords: string[];
  title: string;
}

const RULES: Rule[] = [
  {
    keywords: ["ai", "ml", "model", "nlp", "llm", "vision", "machine learning", "deep", "gpt", "genai", "agent"],
    title: "MODEL WHISPERER",
  },
  {
    keywords: ["backend", "back-end", "api", "server", "systems", "system", "db", "database", "postgres", "sql", "distributed", "microservice", "scala", "go", "rust", "graphql"],
    title: "SYSTEMS ALCHEMIST",
  },
  {
    keywords: ["frontend", "front-end", "react", "ui", "ux", "design", "css", "web", "interface", "interaction", "visual", "animat", "three", "webgl", "figma"],
    title: "INTERFACE ARCHITECT",
  },
  {
    keywords: ["security", "sec", "ctf", "crypto", "exploit", "pentest", "audit", "privacy", "cryptography", "zero-knowledge", "zk", "solidity", "web3", "blockchain", "smart contract", "defi"],
    title: "SIGNAL HUNTER",
  },
  {
    keywords: ["fullstack", "full-stack", "full stack", "product", "saas", "startup", "indie", "founder", "next", "javascript", "typescript", "node", "python", "mobile", "app", "ios", "android", "flutter"],
    title: "PRODUCT SHIPPER",
  },
  {
    keywords: ["devops", "dev-ops", "cloud", "deploy", "ci/cd", "ci", "cd", "k8s", "kubernetes", "docker", "terraform", "aws", "infra", "infrastructure", "sre", "platform", "oncall"],
    title: "INFRASTRUCTURE WIZARD",
  },
  {
    keywords: ["robotics", "hardware", "iot", "embedded", "arduino", "esp", "mechatronics", "raspberry", "firmware", "sensor", "robots"],
    title: "MACHINE BUILDER",
  },
];

const DEFAULT_TITLE = "GOA BUILDER";

export function generateBuilderClass(stack: string): BuilderClassResult {
  const normalized = stack.toLowerCase().replace(/[^a-z0-9/+.\s-]/g, " ");

  for (const rule of RULES) {
    const hit = rule.keywords.some((k) => normalized.includes(k));
    if (hit) {
      return { title: rule.title, label: "BUILDER CLASS" };
    }
  }

  return { title: DEFAULT_TITLE, label: "BUILDER CLASS" };
}

/**
 * Fallback label logic when the user leaves the stack empty.
 */
export function builderClassForEmpty(): BuilderClassResult {
  return { title: "GOA BUILDER", label: "BUILDER CLASS" };
}
