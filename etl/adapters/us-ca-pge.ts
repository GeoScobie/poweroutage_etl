/**
 * PG&E (Pacific Gas & Electric) Outage Adapter
 * Direct from official public ArcGIS MapServer (no auth, no aggregators):
 * - Layer 5: Outage Locations without Polygons (points)
 * - Layer 8: Outage Polygon (polygons)
 * https://ags.pge.esriemcs.com/arcgis/rest/services/43/outages/MapServer
 * Always poll the official source every cycle.
 */
import { ArcGisAdapter } from './arcgis.ts';

const PGE_FIELDS = {
  id: 'F_OUTAGE_ID',
  customersAffected: 'EST_CUSTOMERS',
  cause: 'OUTAGE_CAUSE',
  crewStatus: 'CREW_CURRENT_STATUS',
  startTime: 'OUTAGE_START',
  etr: 'CURRENT_ETOR',
  municipality: 'COUNTY',
  updatedAt: 'LAST_UPDATE',
};

const PGE_POLYGON_FIELDS = {
  ...PGE_FIELDS,
  id: 'OUTAGE_ID',
};

export class UsCaPgeAdapter extends ArcGisAdapter {
  constructor() {
    super({
      utility_id: 'us-ca-pge',
      utility_name: 'PG&E',
      country: 'US',
      region: 'US-CA',
      layers: [
        {
          featureLayerUrl:
            'https://ags.pge.esriemcs.com/arcgis/rest/services/43/outages/MapServer/5',
          fields: PGE_FIELDS,
        },
        {
          featureLayerUrl:
            'https://ags.pge.esriemcs.com/arcgis/rest/services/43/outages/MapServer/8',
          fields: PGE_POLYGON_FIELDS,
        },
      ],
    });
  }
}
