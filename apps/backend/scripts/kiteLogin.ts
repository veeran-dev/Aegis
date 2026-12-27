import { createServer } from 'node:http';
import {
  KiteAuthService,
  type MarketDataClient,
} from '../src/market-data/kite-auth/kite-auth.service';

const PORT = 3000;

/**
 * Same login as the app, on the redirect address Kite already knows. Stop Aegis
 * first: this needs its port, and a second Kite login ends the first one.
 */
export function login(): Promise<MarketDataClient> {
  const auth = new KiteAuthService();
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
      const reply = (status: number, text: string) => {
        res.writeHead(status, {
          'Content-Type': 'text/plain',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        });
        res.end(text);
      };
      const handle = async () => {
        if (url.pathname === '/kite/login') {
          res.writeHead(302, {
            Location: auth.loginUrl(),
            'Cache-Control': 'no-store',
          });
          res.end();
        } else if (url.pathname === '/kite/callback') {
          await auth.completeLogin(
            url.searchParams.get('state'),
            url.searchParams.get('request_token'),
            url.searchParams.get('status'),
          );
          reply(200, 'Kite login completed. Go back to the terminal.');
          server.close();
          resolve(auth.marketDataClient());
        } else {
          reply(404, 'Not found');
        }
      };
      handle().catch((error: unknown) =>
        reply(400, error instanceof Error ? error.message : 'Login failed'),
      );
    });
    server.on('error', (error: NodeJS.ErrnoException) =>
      reject(
        error.code === 'EADDRINUSE'
          ? new Error(`Port ${PORT} is in use. Stop Aegis first, then retry.`)
          : error,
      ),
    );
    server.listen(PORT, '127.0.0.1', () =>
      process.stdout.write(
        `Open http://127.0.0.1:${PORT}/kite/login and log in to Kite.\n`,
      ),
    );
  });
}

/** NSE trading symbol (without "NSE:") -> Kite instrument token. */
export async function instrumentTokens(
  client: MarketDataClient,
): Promise<Map<string, number>> {
  const rows = await client.getInstruments('NSE');
  return new Map(
    rows.map((r) => [String(r.tradingsymbol), Number(r.instrument_token)]),
  );
}
