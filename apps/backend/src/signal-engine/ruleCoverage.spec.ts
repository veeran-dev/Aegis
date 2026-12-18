import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  breakoutInput,
  exampleOneInput,
  orbInput,
} from '../../test/factories/signals';
import { evaluateStock } from './evaluate';
import { EXTERNALLY_ENFORCED_RULES } from './ruleOwnership';

/** Rule IDs defined by the tables in docs/rules.md (e.g. "| G1 |", "| A3 |"). */
function documentedRuleIds(): string[] {
  const doc = readFileSync(
    join(__dirname, '..', '..', '..', '..', 'docs', 'rules.md'),
    'utf8',
  );
  const ids = new Set<string>();
  for (const match of doc.matchAll(/^\| ((?:[GABCFSTM])\d{1,2}) \|/gm)) {
    ids.add(match[1]);
  }
  return [...ids].sort();
}

describe('rule coverage (docs/rules.md)', () => {
  const evaluated = new Set<string>();
  beforeAll(() => {
    for (const input of [exampleOneInput(), orbInput(), breakoutInput()]) {
      const { evaluation } = evaluateStock(input);
      evaluation.results.forEach((r) => evaluated.add(r.id));
    }
  });

  it('finds the rule tables in the document (guards against a parsing regression)', () => {
    const ids = documentedRuleIds();

    for (const id of [
      'G1',
      'G8',
      'A1',
      'A6',
      'B1',
      'B7',
      'C1',
      'C7',
      'F1',
      'F8',
      'S1',
      'S7',
      'T1',
      'T4',
      'M1',
      'M10',
    ]) {
      expect(ids).toContain(id);
    }
  });

  it('every documented rule ID appears in a RuleResult or is owned by another module', () => {
    const missing = documentedRuleIds().filter(
      (id) => !evaluated.has(id) && !(id in EXTERNALLY_ENFORCED_RULES),
    );

    expect(missing).toEqual([]);
  });

  it('every externally enforced rule is a documented rule', () => {
    const documented = new Set(documentedRuleIds());

    expect(
      Object.keys(EXTERNALLY_ENFORCED_RULES).filter(
        (id) => !documented.has(id),
      ),
    ).toEqual([]);
  });
});
