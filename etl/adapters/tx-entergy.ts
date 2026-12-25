/**
 * Entergy Texas Outage Adapter
 *
 * Official public ArcGIS FeatureServer (no auth):
 *   https://arcgis.entergy.datacapable.com/arcgis/rest/services/Public/FeatureServer
 *
 * Layer 1: Outages (points)
 * Multi-state feed — filter state='TX'
 *
 * ArcGisAdapter requests outSR=4326 so geometry arrives in WGS84.
 * Always poll the official source every cycle. No aggregators. powercut.io excluded.
 */

import { ArcGisAdapter } from './arcgis.ts';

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

export class TxEntergyAdapter extends ArcGisAdapter {
  constructor() {
    super({
      utility_id: 'tx-entergy',
      utility_name: 'Entergy Texas',
      country: 'US',
      region: 'US-TX',
      layers: [
        {
          featureLayerUrl:
            'https://arcgis.entergy.datacapable.com/arcgis/rest/services/Public/FeatureServer/1',
          where: "state='TX'",
          fields: ENTERGY_FIELDS,
          defaultOutageType: 'unplanned',
        },
      ],
    });
  }
}
