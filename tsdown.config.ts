import { defineConfig } from 'tsdown'

// Entry points: the library (`.`) and the installer (`./installer`, package.json
// `strutvane.installer`). The CLI commands (`strutvane.commands`) get their own entry when
// `src/commands.ts` exists (NEXT.md). The framework is a peer dependency and stays external.
export default defineConfig({
  entry: {
    index: 'src/index.ts',
    installer: 'src/installer.ts',
  },
  format: 'esm',
  platform: 'node',
  fixedExtension: true,
  target: 'es2024',
  dts: true,
  sourcemap: true,
  clean: true,
})
