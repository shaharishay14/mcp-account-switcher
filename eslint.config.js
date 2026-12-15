import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/", "coverage/", "node_modules/", "promo/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // The landing page's small browser script.
    files: ["site/**/*.js"],
    languageOptions: {
      sourceType: "script",
      globals: { window: "readonly", document: "readonly", navigator: "readonly", setTimeout: "readonly", requestAnimationFrame: "readonly", IntersectionObserver: "readonly" },
    },
  },
);
