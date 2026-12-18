import 'dotenv/config';
import { SimClock } from '../src/clock/simClock';
import { newsConfig } from '../src/config/news';
import { evalSet } from '../src/news/evalSet';
import { AnthropicClient } from '../src/news/anthropicClient';
import { NewsScorer } from '../src/news/scorer';
import type { AppLogger } from '../src/logger/appLogger';

// Scores the evaluation set with the real model and reports accuracy.
// Run after every prompt or model change:  npm run news:eval
// Needs ANTHROPIC_API_KEY (a billed API key; each run makes one call per case).

const quiet: AppLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
};

async function main(): Promise<void> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY is not set');
  const model = process.env.ANTHROPIC_MODEL ?? newsConfig.llm.model;
  const scorer = new NewsScorer(
    new AnthropicClient(key, model),
    new SimClock(new Date('2026-12-17T05:00:00.000Z')),
    quiet,
  );

  let category = 0;
  let impact = 0;
  let neutral = 0;
  for (const [index, item] of evalSet.entries()) {
    const { score } = await scorer.score(
      {
        id: `eval-${index}`,
        exchange: 'NSE',
        symbol: 'EVAL',
        companyName: 'Eval Company Ltd',
        subject: item.subject,
        body: item.body,
        publishedAt: new Date('2026-12-17T04:45:00.000Z'),
      },
      'NSE:EVAL',
      item.context,
    );
    const categoryOk = score.category === item.expected.category;
    const impactOk = score.impact === item.expected.impact;
    category += categoryOk ? 1 : 0;
    impact += impactOk ? 1 : 0;
    neutral += score.confidence === 0 ? 1 : 0;
    if (!categoryOk || !impactOk) {
      console.log(
        `#${index} ${item.subject}: expected ${item.expected.category}/${item.expected.impact}, got ${score.category}/${score.impact}`,
      );
    }
  }
  const pct = (n: number) => `${((n / evalSet.length) * 100).toFixed(0)}%`;
  console.log(
    `model ${model}: category ${pct(category)}, impact ${pct(
      impact,
    )}, unscored ${neutral}/${evalSet.length} (${evalSet.length} cases)`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
