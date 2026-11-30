// Frontend boundary rules (§8.3): a module's frontend may import only @aayama/sdk, @aayama/ui,
// third-party packages, and its own files. Never another module, never app internals.
import { FlatCompat } from "@eslint/eslintrc";
import boundaries from "eslint-plugin-boundaries";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const web = path.join(root, "apps/web");
const compat = new FlatCompat({ baseDirectory: web });

export default [
  { ignores: ["**/.next/**", "**/node_modules/**", "apps/web/src/generated/**", "**/next-env.d.ts", "**/playwright-report/**", "apps/api/**", "scripts/**", "**/*.mjs"] },
  { settings: { next: { rootDir: "apps/web/" } } },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    files: ["apps/web/src/**/*.{ts,tsx}", "modules/*/frontend/**/*.{ts,tsx}", "packages/ui/src/**/*.{ts,tsx}"],
    plugins: { boundaries },
    settings: {
      "import/resolver": { typescript: { project: path.join(web, "tsconfig.json") } },
      "boundaries/root-path": root,
      "boundaries/include": ["apps/web/src/**/*", "modules/*/frontend/**/*", "packages/ui/src/**/*"],
      "boundaries/elements": [
        { type: "module", pattern: "modules/*/frontend", capture: ["moduleKey"], mode: "folder" },
        { type: "sdk", pattern: "apps/web/src/sdk", mode: "folder" },
        { type: "ui", pattern: "packages/ui/src", mode: "folder" },
        { type: "app", pattern: "apps/web/src", mode: "folder" },
      ],
    },
    rules: {
      "boundaries/element-types": ["error", {
        default: "allow",
        rules: [
          {
            from: "module",
            disallow: ["app", ["module", { moduleKey: "!${from.moduleKey}" }]],
            message: "A module may import only @aayama/sdk, @aayama/ui and its own files (§8.3).",
          },
          { from: "ui", disallow: ["app", "sdk", "module"], message: "@aayama/ui must not depend on the app or modules." },
        ],
      }],
      "no-console": ["error", { allow: ["warn", "error"] }],
      "@typescript-eslint/no-non-null-assertion": "off",
      "@next/next/no-img-element": "off",
      "react/no-unescaped-entities": "off",
    },
  },
];
