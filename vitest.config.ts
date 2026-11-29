import { configDefaults, defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['**/*.test.ts'],
    // .claude/ is gitignored per-developer tooling (it can hold extra git worktrees) — never tested.
    exclude: [...configDefaults.exclude, '.claude/**'],
  },
  resolve: {
    alias: {
      '@promptshield/core': r('./packages/core/src/index.ts'),
      '@promptshield/providers': r('./packages/providers/src/index.ts'),
      '@promptshield/shared': r('./packages/shared/src/index.ts'),
    },
  },
});
