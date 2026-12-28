// Node 22 `--import` preload entrypoint that installs the PDNC offline guard
// before `scripts/pdnc-run.mjs` or `src/analysis/index.ts` is evaluated.
import { installPdncOfflineGuard } from './pdnc-offline-guard.mjs';

installPdncOfflineGuard();
