// Bundles the local stdio entry (backend/api/src/local/main.ts) into one ESM file for the npm package (ABR-049).
// The workspaces export TypeScript sources and are private, so they are bundled in; the runtime libraries stay
// external and are the package's dependencies. The output sits two levels under backend/api/, like the source,
// so the relative paths to guide.md, guide-local.md and package.json resolve the same in both.
import { build } from 'esbuild';

await build({
  entryPoints: ['backend/api/src/local/main.ts'],
  outfile: 'backend/api/dist/npm/fronybrowser.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  packages: 'external',
  // the workspaces are not packages the consumer installs: bundle them
  alias: {
    '@autoro/core': './backend/core/src/index.ts',
    '@autoro/app': './backend/app/src/index.ts',
  },
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'warning',
});
