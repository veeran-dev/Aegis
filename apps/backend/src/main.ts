import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { static as serveStatic } from 'express';
import { join } from 'path';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.use('/chart', serveStatic(join(process.cwd(), 'public')));
  app.enableShutdownHooks();
  await app.listen(3000, '127.0.0.1');
}
bootstrap();
