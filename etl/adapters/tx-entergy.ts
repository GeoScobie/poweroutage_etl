/**
 * Entergy Multi-State Outage Adapter (TX, LA, AR, MS)
 *
 * Official public ArcGIS FeatureServer (no auth):
 *   https://arcgis.entergy.datacapable.com/arcgis/rest/services/Public/FeatureServer
 *
 * Layer 1: Outages (points)
 * Multi-state feed — filter by state='TX' | 'LA' | 'AR' | 'MS'.
 *
 * ArcGisAdapter requests outSR=4326 so geometry arrives in WGS84.
 * Always poll the official source every cycle. No aggregators. powercut.io excluded.
 */

import { ArcGisAdapter } from './arcgis.ts';

const ENTERGY_FEATURE_LAYER_URL =
  'https://arcgis.entergy.datacapable.com/arcgis/rest/services/Public/FeatureServer/1';

const ENTERGY_FIELDS = {
  id: 'OBJECTID',
  customersAffected: 'numpeople',
  cause: 'cause',
  crewStatus: 'status',
  municipality: 'city',
  area: 'county',
  startTime: 'startdate',
  etr: 'etrdate',
  updatedAt: 'lastupdated',
};

export interface EntergyAdapterConfig {
  utility_id: string;
  utility_name: string;
  region: string;
  stateCode: 'TX' | 'LA' | 'AR' | 'MS';
}

export class EntergyAdapter extends ArcGisAdapter {
  constructor(cfg: EntergyAdapterConfig) {
    super({
      utility_id: cfg.utility_id,
      utility_name: cfg.utility_name,
      country: 'US',
      region: cfg.region,
      layers: [
        {
          featureLayerUrl: ENTERGY_FEATURE_LAYER_URL,
          where: `state='${cfg.stateCode}'`,
          fields: ENTERGY_FIELDS,
          defaultOutageType: 'unplanned',
        },
      ],
    });
  }
}

export class TxEntergyAdapter extends EntergyAdapter {
  constructor() {
    super({
      utility_id: 'tx-entergy',
      utility_name: 'Entergy Texas',
      region: 'US-TX',
      stateCode: 'TX',
    });
  }
}
