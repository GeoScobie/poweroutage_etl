/**
 * Entergy Texas Outage Adapter
 *
 * Official public ArcGIS FeatureServer (no auth):
 *   https://arcgis.entergy.datacapable.com/arcgis/rest/services/Public/FeatureServer/1
 *
 * Layer 1: Outages (points, SR 4326). Filter state='TX' for Texas only.
 * Fields include numpeople (customers), status, startdate, etrdate, cause, city/county/zip.
 * Always poll the official source every cycle. No aggregators. powercut.io excluded.
 */

import { ArcGisAdapter } from './arcgis.ts';

export class EntergyTexasAdapter extends ArcGisAdapter {
  constructor() {
    super({
      utility_id: 'us-tx-entergy',
      utility_name: 'Entergy Texas',
      country: 'US',
      region: 'US-TX',
      featureLayerUrl:
        'https://arcgis.entergy.datacapable.com/arcgis/rest/services/Public/FeatureServer/1',
      where: "state='TX'",
      fields: {
        id: 'OBJECTID',
        customersAffected: 'numpeople',
        cause: 'cause',
        crewStatus: 'status',
        startTime: 'startdate',
        etr: 'etrdate',
        municipality: 'city',
        area: 'county',
      },
    });
  }
}
