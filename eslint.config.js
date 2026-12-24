import js from "@eslint/js";

export default [
  js.configs.recommended,
  {
    languageOptions: {
      globals: {
        // Browser globals
        document: "readonly",
        window: "readonly",
        HTMLElement: "readonly",
        Node: "readonly",
        NodeFilter: "readonly",
        CSSStyleSheet: "readonly",
        getComputedStyle: "readonly",
        customElements: "readonly",
        requestAnimationFrame: "readonly",
        location: "readonly",
        fetch: "readonly",
        DocumentFragment: "readonly",
        DOMParser: "readonly",
        URL: "readonly",
        performance: "readonly",
        CSSLayerBlockRule: "readonly",
        CSSLayerStatementRule: "readonly",
        CSSPageRule: "readonly",
        CustomEvent: "readonly",
        ResizeObserver: "readonly",
        MutationObserver: "readonly",
        queueMicrotask: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        AbortController: "readonly",
        URLSearchParams: "readonly",
        history: "readonly",
        CSSRule: "readonly",
        CSSStyleRule: "readonly",
        CSSUnitValue: "readonly",
        CSSNumericValue: "readonly",
        CSSFontFaceRule: "readonly",
        Element: "readonly",
        FontFace: "readonly",
        Image: "readonly",
        AbortSignal: "readonly",
        DOMException: "readonly",
        devicePixelRatio: "readonly",
        navigator: "readonly",
        // Node.js test globals
        console: "readonly",
        process: "readonly",
      },
    },
    rules: {
      quotes: ["error", "double", { avoidEscape: true }],
      "no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
      "no-underscore-dangle": [
        "error",
        {
          enforceInClassFields: true,
          enforceInMethodNames: true,
          allowAfterThis: false,
          allowFunctionParams: true,
          allowInArrayDestructuring: true,
          allowInObjectDestructuring: true,
        },
      ],
    },
  },
  {
    ignores: ["**", "!src/**", "!test/**", "!specs/**", "!debug/**"],
  },
];
