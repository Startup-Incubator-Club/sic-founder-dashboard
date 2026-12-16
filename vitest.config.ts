import path from "node:path";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => {
  // Load .env.local (if present) into process.env for tests; absent file is fine.
  Object.assign(process.env, loadEnv(mode, process.cwd(), ""));
  return {
    resolve: {
      alias: { "@": path.resolve(__dirname, "src") },
    },
    test: {
      environment: "node",
      include: ["tests/**/*.test.ts"],
      fileParallelism: false,
    },
  };
});
