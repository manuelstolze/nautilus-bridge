import babelParser from "@babel/eslint-parser";
import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["node_modules/**"] },
  {
    ...js.configs.recommended,
    files: ["**/*.js"],
    languageOptions: {
      globals: globals.node,
    },
  },
  {
    files: ["**/*.ts"],
    languageOptions: {
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: {
          presets: ["@babel/preset-typescript"],
        },
      },
      globals: globals.node,
    },
    rules: {
      ...js.configs.recommended.rules,
      // TypeScript symbols need a TypeScript-aware parser for these checks.
      "no-undef": "off",
      "no-unused-vars": "off",
      // These rules reject escape-code and spacing patterns used in terminal tests.
      "no-control-regex": "off",
      "no-regex-spaces": "off",
      "no-useless-escape": "off",
    },
  },
];
