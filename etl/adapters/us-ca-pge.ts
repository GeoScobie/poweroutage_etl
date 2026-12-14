/**
 * PG&E (Pacific Gas and Electric) Outage Adapter
 * Direct official ArcGIS MapServer from pgealerts / outage map:
 * https://ags.pge.esriemcs.com/arcgis/rest/services/43/outages/MapServer
 * Layer 5: Outage Locations without Polygons (points)
 * Layer 8: Outage Polygon (polygons)
 * Always poll the official source. No aggregators.
 */

import { ArcGisAdapter } from './arcgis.ts';

const PGE_FIELDS = {
  id: 'F_OUTAGE_ID',
  customersAffected: 'EST_CUSTOMERS',
  cause: 'OUTAGE_CAUSE',
  crewStatus: 'CREW_CURRENT_STATUS',
  municipality: 'COUNTY',
  startTime: 'OUTAGE_START',
  etr: 'CURRENT_ETOR',
  updatedAt: 'LAST_UPDATE',
};

const PGE_POLY_FIELDS = {
  id: 'OUTAGE_ID',
  customersAffected: 'EST_CUSTOMERS',
  cause: 'OUTAGE_CAUSE',
  crewStatus: 'CREW_CURRENT_STATUS',
  startTime: 'OUTAGE_START',
  etr: 'CURRENT_ETOR',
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
          isPlanned: (props) => /planned|psps|scheduled/i.test(String(props.OUTAGE_CAUSE ?? '')),
        },
        {
          featureLayerUrl:
            'https://ags.pge.esriemcs.com/arcgis/rest/services/43/outages/MapServer/8',
          fields: PGE_POLY_FIELDS,
          isPlanned: (props) => /planned|psps|scheduled/i.test(String(props.OUTAGE_CAUSE ?? '')),
        },
      ],
    });
  }
}
