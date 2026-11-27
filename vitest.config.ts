import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@grid-fun\/core\/(.+)$/,
        replacement: `${fileURLToPath(new URL("./packages/core/src/", import.meta.url))}$1.ts`,
      },
    ],
  },
  test: { include: ["tests/**/*.test.ts"], environment: "node" },
});
