// Bundles a source file (or its version at a git revision) into an importable module.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";

export function atRevision(revision) {
  return {
    name: "git-revision",
    setup(b) {
      b.onResolve({ filter: /^(\.\/|src\/)/ }, ({ path }) => ({ path: path.replace(/^(\.\/)?(src\/)?/, "").replace(/(\.ts)?$/, ".ts"), namespace: "git" }));
      b.onLoad({ filter: /.*/, namespace: "git" }, ({ path }) => ({ contents: execFileSync("git", ["show", `${revision}:src/${path}`]).toString(), loader: "ts" }));
    }
  };
}

export async function bundle(entry, options = {}) {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, format: "esm", logLevel: "silent", ...options });
  return result.outputFiles[0].text;
}

export const importText = (code) => import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
