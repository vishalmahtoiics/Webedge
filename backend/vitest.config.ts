import ts from 'typescript';
import { defineConfig, type Plugin } from 'vitest/config';

/**
 * Compiles decorated classes with TypeScript itself.
 *
 * Nest reads constructor types from metadata that only `emitDecoratorMetadata`
 * writes, and esbuild, which Vitest uses, does not implement it. Without this
 * the app starts with every injected dependency undefined: enough to walk the
 * router, but the first real request fails, and a class that also uses
 * `@Inject` hangs startup without an error.
 */
const decoratorMetadata = (): Plugin => ({
  name: 'decorator-metadata',
  enforce: 'pre',
  transform(code, id) {
    if (!id.endsWith('.ts') || id.includes('node_modules') || !/^\s*@[A-Z]\w*\(/m.test(code)) return null;
    const { outputText, sourceMapText } = ts.transpileModule(code, {
      fileName: id,
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2023,
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
        sourceMap: true,
      },
    });
    return { code: outputText, map: sourceMapText };
  },
});

export default defineConfig({
  plugins: [decoratorMetadata()],
  test: {
    globals: false,
    environment: 'node',
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts', 'test/**/*.e2e-spec.ts'],

    /**
     * One file at a time.
     *
     * Several suites here run against one real Postgres database and assert
     * properties of the whole table — that the invoice serial sequence has no
     * gaps, that the audit trail cannot be rewritten. Two such suites running at
     * once see each other's rows, and the failure looks like a defect in the
     * code rather than in the test setup: the invoice suite clears the invoice
     * table to make its audit exact, which deletes rows the isolation suite is
     * mid-way through checking.
     *
     * Running them in sequence costs a few seconds and removes the whole class.
     */
    fileParallelism: false,
  },
});
