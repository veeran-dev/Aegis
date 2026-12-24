import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { istDate } from '../src/clock/ist';
import {
  loadReferenceData,
  REFERENCE_DATA_DIR,
} from '../src/config/referenceData';
import { fetchSurveillance } from '../src/reference-data/surveillance';

// Replaces data-ref/asm-gsm.json with NSE's latest ASM/GSM list. Run it each
// morning before starting Aegis, which reads the file once at start. On any
// error the old file stays.
//
//   npm run refdata:surveillance

async function main(): Promise<void> {
  const before = loadReferenceData().asmGsm;
  const latest = await fetchSurveillance(istDate(new Date()));
  const target = join(REFERENCE_DATA_DIR, 'asm-gsm.json');
  writeFileSync(`${target}.tmp`, `${JSON.stringify(latest, null, 2)}\n`);
  renameSync(`${target}.tmp`, target);

  const old = new Set(before.symbols);
  const now = new Set(latest.symbols);
  const added = latest.symbols.filter((s) => !old.has(s)).length;
  const removed = before.symbols.filter((s) => !now.has(s)).length;
  console.log(
    `ASM/GSM list of ${latest.asOf}: ${now.size} stocks (${added} added, ${removed} removed since ${before.asOf}).`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  console.error('data-ref/asm-gsm.json was not changed.');
  process.exitCode = 1;
});
