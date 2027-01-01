import { mkdir } from "node:fs/promises";
import { build } from "esbuild";

await mkdir("assets", { recursive: true });

// 1. Sandboxed Goja backend (IIFE, ES2015, linked v3 source map)
await build({
  entryPoints: ["src/backend.ts"],
  bundle: true,
  format: "iife",
  target: "es2015",
  sourcemap: "linked",
  outfile: "backend.js",
  minify: true,
});

// 2. Trusted React surfaces (ESM, uses host.React — never bundles react/react-dom)
const surfaces = [
  { entry: "src/ui/settings.tsx", out: "assets/settings.mjs" },
  { entry: "src/ui/item-actions.tsx", out: "assets/item-actions.mjs" },
  { entry: "src/ui/override-modal.tsx", out: "assets/override-modal.mjs" },
];

for (const s of surfaces) {
  await build({
    entryPoints: [s.entry],
    bundle: true,
    format: "esm",
    target: "es2022",
    jsxFactory: "React.createElement",
    jsxFragment: "React.Fragment",
    outfile: s.out,
    minify: true,
  });
}

console.log("Built backend.js (+ map) and trusted UI modules under assets/.");
