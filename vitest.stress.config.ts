// Stress tests (minutes, not seconds): `npm run test:stress`. SEED, N and N_CAD vary the run.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["tests/stress/**/*.stress.ts"], environment: "node" },
});
