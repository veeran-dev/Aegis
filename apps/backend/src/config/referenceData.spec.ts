import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadReferenceData, REFERENCE_DATA_DIR } from './referenceData';
import { ConfigRestrictedList } from '../risk-manager/quotes';

describe('reference data loader', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'aegis-reference-'));
    writeFileSync(join(directory, 'sectors.json'), '{"NSE:TCS":"IT"}');
    writeFileSync(
      join(directory, 'events.json'),
      '[{"name":"Results","at":"2026-12-17T10:00:00+05:30","scope":"NSE:TCS"}]',
    );
    writeFileSync(
      join(directory, 'asm-gsm.json'),
      '{"asOf":"2026-12-16","symbols":["NSE:TCS"]}',
    );
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('groups.json is optional', () => {
    expect(loadReferenceData(directory).groups).toEqual({});
    writeFileSync(join(directory, 'groups.json'), '{"NSE:ADANIENT":"ADANI"}');
    expect(loadReferenceData(directory).groups['NSE:ADANIENT']).toBe('ADANI');
  });

  it('rejects an invalid groups.json', () => {
    writeFileSync(join(directory, 'groups.json'), '{"ADANIENT":"ADANI"}');
    expect(() => loadReferenceData(directory)).toThrow(/groups\.json/);
  });

  it('the shipped reference files agree with the Nifty 100 sector names', () => {
    const shipped = loadReferenceData();
    const csv = readFileSync(
      join(REFERENCE_DATA_DIR, 'ind_nifty100list.csv'),
      'utf8',
    );
    const industries = new Set(
      csv
        .split('\n')
        .slice(1)
        .map((line) => line.split(',')[1]?.trim().toUpperCase())
        .filter(Boolean),
    );
    for (const name of Object.values(shipped.sectors)) {
      expect(industries.has(name)).toBe(true);
    }
    expect(Object.keys(shipped.groups).length).toBeGreaterThan(0);
  });

  it('the shipped event and surveillance lists are filled', () => {
    const shipped = loadReferenceData();
    expect(shipped.events.length).toBeGreaterThan(0);
    expect(shipped.asmGsm.symbols.length).toBeGreaterThan(0);
    expect(shipped.asmGsm.asOf >= '2026-12-23').toBe(true);
  });

  it('loads and deeply freezes a valid snapshot', () => {
    const data = loadReferenceData(directory);
    expect(data.sectors['NSE:TCS']).toBe('IT');
    expect(data.events[0].scope).toBe('NSE:TCS');
    expect(data.asmGsm.symbols).toEqual(['NSE:TCS']);
    const restricted = new ConfigRestrictedList({
      asmGsm: data.asmGsm.symbols,
    });
    expect(restricted.isRestricted('NSE:TCS')).toBe(true);
    expect(restricted.isRestricted('NSE:INFY')).toBe(false);
    expect(Object.isFrozen(data.events[0])).toBe(true);
    expect(Object.isFrozen(data.asmGsm.symbols)).toBe(true);
  });

  it.each([
    '2026-12-17T10:00:00Z',
    '2026-02-30T10:00:00+05:30',
    '2026-12-17T25:00:00+05:30',
  ])('rejects invalid event time %s with file and field', (at) => {
    writeFileSync(
      join(directory, 'events.json'),
      JSON.stringify([{ name: 'Event', at }]),
    );
    expect(() => loadReferenceData(directory)).toThrow(/events\.json.*0\.at/);
  });

  it('rejects an unknown scope without echoing its value', () => {
    writeFileSync(
      join(directory, 'events.json'),
      JSON.stringify([
        { name: 'Event', at: '2026-12-17T10:00:00+05:30', scope: 'secret' },
      ]),
    );
    expect(() => loadReferenceData(directory)).toThrow(
      /events\.json.*0\.scope/,
    );
    expect(() => loadReferenceData(directory)).not.toThrow(/secret/);
  });

  it('names a missing file', () => {
    rmSync(join(directory, 'asm-gsm.json'));
    expect(() => loadReferenceData(directory)).toThrow(/asm-gsm\.json.*read/);
  });

  it('rejects invalid symbols and dates', () => {
    writeFileSync(
      join(directory, 'asm-gsm.json'),
      '{"asOf":"2026-02-30","symbols":["TCS"]}',
    );
    expect(() => loadReferenceData(directory)).toThrow(
      /asm-gsm\.json.*asOf.*symbols\.0/,
    );
  });

  it('does not echo invalid sector keys in validation errors', () => {
    writeFileSync(join(directory, 'sectors.json'), '{"secret":"IT"}');
    expect(() => loadReferenceData(directory)).toThrow(
      /sectors\.json.*<entry>/,
    );
    expect(() => loadReferenceData(directory)).not.toThrow(/secret/);
  });
});
