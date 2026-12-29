import { outageAreaId } from './countyIds.ts';
import type { CountyAreaSummary } from '../types.ts';

// Internal attribution; not serialized into outages-latest.json or outages-summary.json.
const countyIds = new WeakMap<CountyAreaSummary, string[]>();

export function setCountyUtilityIds(county: CountyAreaSummary, ids: Iterable<string>): void {
  countyIds.set(county, [...new Set(ids)].filter(Boolean));
}

export function getCountyUtilityIds(county: CountyAreaSummary): string[] | undefined {
  return countyIds.get(county);
}

/** Pepco DC is a separate row in by_utility. */
export function utilityRowId(utilityId: string, region?: string): string {
  return utilityId === 'us-md-pepco' && region === 'US-DC' ? 'us-dc-pepco' : utilityId;
}

export function outageCountyKey(o: { country: string; region: string; municipality: string | null }): string | null {
  return outageAreaId(o);
}
