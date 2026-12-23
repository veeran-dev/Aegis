/** Small helpers for NSE's RSS feeds (plain `<item>` lists, no namespaces). */

/** Headers for the NSE archive host, which serves RSS without cookies. */
export const NSE_RSS_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.8',
};

function decodeXml(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

/** Decoded text of the first `<name>` inside an item; '' when absent. */
export function rssTag(item: string, name: string): string {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(item);
  return match ? decodeXml(match[1]) : '';
}

/** The inside of every `<item>`. */
export function rssItems(xml: string): string[] {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
}

/** Downloads a feed. Throws a plain message naming `label` on any failure. */
export async function fetchRss(
  url: string,
  label: string,
  timeoutMs: number,
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: NSE_RSS_HEADERS,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const reason =
      typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      error.name === 'TimeoutError'
        ? `timed out after ${timeoutMs}ms`
        : `failed: ${error instanceof Error ? error.message : String(error)}`;
    const failure = new Error(`${label} ${reason}`);
    Object.defineProperty(failure, 'cause', { value: error });
    throw failure;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${label} returned HTTP ${response.status}`);
  }
  const xml = await response.text();
  if (!xml.includes('<rss')) {
    throw new Error(`${label} returned something other than RSS`);
  }
  return xml;
}
