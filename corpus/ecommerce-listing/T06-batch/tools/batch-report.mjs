#!/usr/bin/env node
// batch-report.mjs — T06 batch acceptance: independently re-verify every
// batch deliverable with white-bg.mjs (correct per-material bg fingerprint)
// and compile batch-report.json. The stored run verdicts are advisory; this
// re-pass is authoritative.
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");
const WORK = process.env.WORK || join(process.env.TEMP || "", "compo-t01");
const MATERIALS = {
  "perfume-pink-bg":        { hue: [244, 125, 141], tol: 60 },
  "headphones-yellow-bg":   { hue: [224, 186, 46],  tol: 60 },
  "sneaker-red-bg":         { hue: [203, 4, 27],    tol: 40 },
  "sneaker-soft-bg":        { hue: [237, 228, 225], tol: 45 },
  "display-multi-object":   { hue: [182, 164, 144], tol: 45, multiOk: true, bgMax: 1 }, /* cream products ≡ warm bg — the documented undecidable case */
};
const sha256 = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

const outDir = join(REPO, "corpus", "ecommerce-listing", "T06-batch", "deliverables");
const rows = [];
for (const [stem, m] of Object.entries(MATERIALS)) {
  const { hue, tol } = m;
  const src = join(WORK, stem, "deliverable.jpg");
  if (!statSync(src, { throwIfNoEntry: false })?.isFile()) {
    rows.push({ material: stem, pass: false, failures: ["batch: no deliverable produced"] });
    continue;
  }
  const dst = join(outDir, `${stem}.jpg`);
  writeFileSync(dst, readFileSync(src));
  // independent re-verification: white-bg.mjs on the batched file (exit 1
  // on fail — parse the verdict either way, the report IS the QC record)
  let out = "{}";
  try {
    out = execFileSync("node", [
      join(REPO, "corpus", "ecommerce-listing", "accept", "white-bg.mjs"),
      dst, "--bg", hue.join(","), "--bg-tol", String(tol), ...(m.multiOk ? ["--multi-ok"] : []), ...(m.bgMax != null ? ["--bg-max", String(m.bgMax)] : []),
    ], { encoding: "utf8" });
  } catch (e) { out = e.stdout || "{}"; }
  const verdict = JSON.parse(out);
  const img = await loadImage(dst);
  rows.push({
    material: stem,
    pass: verdict.pass,
    size: `${img.width}x${img.height}`,
    bytes: statSync(dst).size,
    inputSha256: sha256(join(REPO, "corpus", "ecommerce-listing", "materials", "raw", `${stem}.jpg`)),
    outputSha256: sha256(dst),
    bgClueFrac: verdict.bgClue?.frac,
    failures: verdict.failures,
  });
}
const report = {
  generated: new Date().toISOString(),
  task: "T06 batch normalize",
  pipeline: "run-material.sh TARGET=white → white-bg.mjs re-verification",
  rows,
  pass: rows.every((r) => r.pass),
};
writeFileSync(join(REPO, "corpus", "ecommerce-listing", "T06-batch", "batch-report.json"), JSON.stringify(report, null, 2));
console.log(`batch: ${rows.filter((r) => r.pass).length}/${rows.length} pass`);
rows.forEach((r) => console.log(`  ${r.material}: ${r.pass ? "pass" : "FAIL"} ${r.size || ""} ${r.bytes ? `(${(r.bytes / 1024).toFixed(0)}KB)` : ""}`));
if (!report.pass) process.exit(1);
