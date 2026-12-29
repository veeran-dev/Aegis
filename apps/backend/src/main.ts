import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { static as serveStatic } from 'express';
import { join } from 'path';
import { RealClock } from './clock/realClock';
import { dayWindow } from './config/dayWindow';
import { exitsAfterClose } from './config/env';
import { marketConfig } from './config/market';
import { exitAfterClose, isAfterClose } from './orchestrator/afterCloseExit';
import { TradingRuntime } from './orchestrator/trading.runtime';

const EXIT_TEXT = {
  DAY_SAVED: 'The market is closed and nothing is left to save.',
  TIME_LIMIT: `It is past ${dayWindow.exitLatest}; anything still running is dropped.`,
  NEW_DATE: 'This is a new day; start Aegis again for it.',
};

async function bootstrap() {
  const logger = new Logger('Aegis');
  const clock = new RealClock();
  const { close } = marketConfig.session;
  const autoExit = exitsAfterClose();
  if (autoExit && isAfterClose(clock.now(), close)) {
    logger.log(
      `Not started: the market closed at ${close}. To look at the screens, use npm run start:prod.`,
    );
    return;
  }
  const app = await NestFactory.create(AppModule, {
    // An open dashboard tab keeps its connection; without this it would hold
    // up the shutdown, and with it the last saves.
    forceCloseConnections: true,
  });
  app.use('/chart', serveStatic(join(process.cwd(), 'public')));
  app.enableShutdownHooks();
  await app.listen(3000, '127.0.0.1');
  if (!autoExit) return;
  const runtime = app.get(TradingRuntime);
  logger.log(`Aegis closes by itself after ${close}, once the day is saved.`);
  exitAfterClose({
    clock,
    close,
    exitLatest: dayWindow.exitLatest,
    checkEveryMs: dayWindow.checkEveryMs,
    isBusy: () => runtime.busy,
    exit: (reason) => {
      logger.log(`Closing Aegis. ${EXIT_TEXT[reason]}`);
      clock.after(dayWindow.shutdownLimitMs, () => process.exit(1));
      app.close().then(
        () => process.exit(0),
        (error: unknown) => {
          logger.error(
            `Shutdown failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          process.exit(1);
        },
      );
    },
  });
}
bootstrap();
