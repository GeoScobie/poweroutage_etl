/**
 * CenterPoint Energy Texas Outage Adapter
 *
 * NOTE: Current official tracker is DataCapable SPA at tracker.centerpointenergy.com.
 * No clean public live FeatureServer/JSON confirmed yet.
 * Using the last known public FeatureServer (stale as of July 2024) as placeholder.
 *
 * Endpoint: https://services1.arcgis.com/Z6SBWLWGRRejblAA/ArcGIS/rest/services/CenterPoint_Outage_Data/FeatureServer/0
 * Geometry: ZIP polygons with historical counts. Not live points.
 *
 * TODO: Replace with live DataCapable endpoint once discovered via browser network inspection.
 * Always prefer official sources. powercut.io excluded.
 */

import { ArcGisAdapter } from './arcgis.ts';

const CENTERPOINT_FIELDS = {
  id: 'OBJECTID',
  customersAffected: 'OUTAGE_COUNT',
  area: 'Zip_Code',
  // Dates and cause not reliably available in this snapshot layer
};

export class TxCenterpointAdapter extends ArcGisAdapter {
  constructor() {
    super({
      utility_id: 'tx-centerpoint',
      utility_name: 'CenterPoint Energy',
      country: 'US',
      region: 'US-TX',
      layers: [
        {
          featureLayerUrl:
            'https://services1.arcgis.com/Z6SBWLWGRRejblAA/ArcGIS/rest/services/CenterPoint_Outage_Data/FeatureServer/0',
          fields: CENTERPOINT_FIELDS,
          defaultOutageType: 'unplanned',
        },
      ],
    });
  }
}
