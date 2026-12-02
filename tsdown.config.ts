import { defineConfig } from 'tsdown'

// Entry points: the library (`.`). The CLI commands (`strutvane.commands`) and the installer
// (`strutvane.installer`) get their own entries when `src/commands.ts` and `src/installer.ts` exist
// (NEXT.md); they are not written yet. The framework is a peer dependency and stays external.
export default defineConfig({
  entry: {
    index: 'src/index.ts',
  },
  format: 'esm',
  platform: 'node',
  fixedExtension: true,
  target: 'es2024',
  dts: true,
  sourcemap: true,
  clean: true,
})
