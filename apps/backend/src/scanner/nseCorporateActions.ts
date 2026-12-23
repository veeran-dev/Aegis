import { scannerConfig } from '../config/scanner';
import { fetchRss, rssItems, rssTag } from '../shared/rss';
import type { CorporateAction, CorporateActionSource } from './ports';

/** NSE's corporate-actions RSS (today's and upcoming ex-dates). */
export const NSE_CORPORATE_ACTIONS_RSS =
  'https://nsearchives.nseindia.com/content/RSS/Corporate_action.xml';

const MONTHS = 'janfebmaraprmayjunjulaugsepoctnovdec';
const TITLE = /^(.*?)\s*-\s*Ex-Date:\s*(\d{1,2})-([A-Za-z]{3})-(\d{4})\s*$/;

/**
 * Parses the RSS. Each item: title = "Bosch Limited - Ex-Date: 23-Dec-2026",
 * description = "SERIES:EQ |PURPOSE:BONUS 2:1 |FACE VALUE:2 |...". Items that
 * do not parse are skipped.
 */
export function parseCorporateActions(xml: string): CorporateAction[] {
  const actions: CorporateAction[] = [];
  for (const item of rssItems(xml)) {
    const title = TITLE.exec(rssTag(item, 'title'));
    const purpose = /(?:^|\|)\s*PURPOSE:([^|]*)/.exec(
      rssTag(item, 'description'),
    );
    if (!title || !purpose) continue;
    const month = MONTHS.indexOf(title[3].toLowerCase());
    if (month < 0 || month % 3 !== 0) continue;
    const mm = String(month / 3 + 1).padStart(2, '0');
    actions.push({
      companyName: title[1],
      exDate: `${title[4]}-${mm}-${title[2].padStart(2, '0')}`,
      purpose: purpose[1].trim(),
    });
  }
  return actions;
}

export class NseCorporateActions implements CorporateActionSource {
  constructor(private readonly url: string = NSE_CORPORATE_ACTIONS_RSS) {}

  async fetch(): Promise<CorporateAction[]> {
    return parseCorporateActions(
      await fetchRss(
        this.url,
        'NSE corporate actions RSS',
        scannerConfig.corporateActions.fetchTimeoutMs,
      ),
    );
  }
}
