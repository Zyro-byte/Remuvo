// Downloads the pinned High and Extra high files (about 650 MB) and checks their SHA-256,
// and reports whether `main` upstream has moved past the pinned commit.
import { createHash } from "node:crypto";
import { bundle, importText } from "./load.mjs";

const { HIGH_MODEL, EXTRA_MODEL } = await importText(await bundle("src/models.ts"));
let failed = false;
for (const { id, revision, sha256 } of [HIGH_MODEL, EXTRA_MODEL]) {
  const info = await (await fetch(`https://huggingface.co/api/models/${id}`)).json();
  console.log(`${id}: main is ${info.sha}${info.sha === revision ? " (the pinned commit)" : " (NOT the pinned commit)"}`);
  const response = await fetch(`https://huggingface.co/${id}/resolve/${revision}/onnx/model_fp16.onnx`);
  if (!response.ok) throw new Error(`${id}: HTTP ${response.status}`);
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of response.body) { hash.update(chunk); bytes += chunk.length; }
  const found = hash.digest("hex");
  console.log(`  model_fp16.onnx ${bytes} bytes, sha256 ${found} ${found === sha256 ? "OK" : `MISMATCH, expected ${sha256}`}`);
  if (found !== sha256) failed = true;
  for (const name of ["config.json", "preprocessor_config.json"]) {
    const file = await fetch(`https://huggingface.co/${id}/resolve/${revision}/${name}`);
    console.log(`  ${name}: HTTP ${file.status}`);
    if (!file.ok) failed = true;
  }
}
process.exit(failed ? 1 : 0);
