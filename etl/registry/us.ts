/**
 * United States Utility Registry (Wave 1 — High-Impact Major Utilities)
 */

import { ArcGisAdapter } from '../adapters/arcgis.ts';
import { CalOesAdapter } from '../adapters/cal-oes.ts';
import { HawaiianElectricAdapter } from '../adapters/hawaiian-electric.ts';
import { IFactorStormCenterAdapter } from '../adapters/ifactor.ts';
import { KubraAdapter } from '../adapters/kubra.ts';
import { LumaPuertoRicoAdapter } from '../adapters/luma-pr.ts';
import { OdinAdapter } from '../adapters/odin.ts';
import { PugetSoundEnergyAdapter } from '../adapters/puget-sound-energy.ts';
import { TxEntergyAdapter } from '../adapters/tx-entergy.ts';
import { TxCenterPointAdapter } from '../adapters/tx-centerpoint.ts';
import { ViwapaAdapter } from '../adapters/viwapa.ts';
import type { OutageAdapter, RegionCoverage } from '../types.ts';

export const US_COVERAGE: RegionCoverage[] = [
  {
    country: 'US',
    region: 'US-TX',
    region_name: 'Texas',
    status: 'partial',
    estimated_customer_coverage_pct: 78,
    covered_utilities: ['Oncor', 'AEP Texas', 'CPS Energy', 'Austin Energy', 'Entergy Texas', 'TNMP', 'CenterPoint Energy'],
    known_gaps: ['Texas electric co-ops'],
  },
];

export function createUnitedStatesAdapters(): OutageAdapter[] {
  return [
    new TxEntergyAdapter(),
    new TxCenterPointAdapter(),
    new KubraAdapter({
      utility_id: 'us-tx-oncor',
      utility_name: 'Oncor',
      country: 'US',
      region: 'US-TX',
      instanceId: '560abba3-7881-4741-b538-ca416b58ba1e',
      viewId: 'ca124b24-9a06-4b19-aeb3-1841a9c962e1',
    }),
    new KubraAdapter({
      utility_id: 'us-tx-aeptexas',
      utility_name: 'AEP Texas',
      country: 'US',
      region: 'US-TX',
      instanceId: '3ff6812b-90d8-40cd-97a6-76633226f27b',
      viewId: '6022fe09-5259-4763-892f-5f57463fa6a5',
    }),
    new KubraAdapter({
      utility_id: 'us-tx-cpsenergy',
      utility_name: 'CPS Energy',
      country: 'US',
      region: 'US-TX',
      instanceId: '912c6202-c3f4-491c-a8c1-726157725e92',
      viewId: '812092c0-153f-4a7f-8c58-e1af1cb740b7',
    }),
    new KubraAdapter({
      utility_id: 'us-tx-austinenergy',
      utility_name: 'Austin Energy',
      country: 'US',
      region: 'US-TX',
      instanceId: 'dd9c446f-f6b8-43f9-8f80-83f5245c60a1',
      viewId: '76446308-a901-4fa3-849c-3dd569933a51',
    }),
    new KubraAdapter({
      utility_id: 'us-tx-tnmp',
      utility_name: 'TNMP',
      country: 'US',
      region: 'US-TX',
      instanceId: '6f00c909-0ab9-46c1-94c5-c07435d5baf6',
      viewId: '5bb75bf1-56fa-4d46-ac74-dd9b2106611a',
    }),
    new OdinAdapter(),
  ];
}
