import { DaySectors } from './staticInputs';

describe('DaySectors', () => {
  it('uses the universe sectors with sectors.json on top', () => {
    const sectors = new DaySectors({ 'NSE:TCS': 'INFORMATION TECHNOLOGY' });
    expect(sectors.sectorOf('NSE:HAL')).toBeUndefined();

    sectors.setUniverse({
      'NSE:HAL': 'CAPITAL GOODS',
      'NSE:TCS': 'SOMETHING ELSE',
    });

    expect(sectors.sectorOf('NSE:HAL')).toBe('CAPITAL GOODS');
    expect(sectors.sectorOf('NSE:TCS')).toBe('INFORMATION TECHNOLOGY');
  });

  it('a new day replaces the previous universe', () => {
    const sectors = new DaySectors({});
    sectors.setUniverse({ 'NSE:HAL': 'CAPITAL GOODS' });
    sectors.setUniverse({ 'NSE:INFY': 'INFORMATION TECHNOLOGY' });
    expect(sectors.sectorOf('NSE:HAL')).toBeUndefined();
    expect(sectors.sectorOf('NSE:INFY')).toBe('INFORMATION TECHNOLOGY');
  });
});
