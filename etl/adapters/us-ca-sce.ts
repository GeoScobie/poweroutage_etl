/**
 * Southern California Edison (SCE) Outage Adapter
 * Direct official Esri EMCS ArcGIS MapServer from sce.com outage center:
 * https://sce-outage-ags.esriemcs.com/arcgis/rest/services/43/outage/MapServer/0
 * Layer 0: Active Outages (points). Layer 1 contains future scheduled maintenance weeks ahead and is excluded.
 * Always poll the official utility source. No aggregators.
 */

import { ArcGisAdapter } from './arcgis.ts';

const SCE_FIELDS = {
  id: 'IncidentId',
  customersAffected: 'NoOfAffectedCust_Inci',
  cause: 'MemoCauseCdDesc',
  crewStatus: 'CrewStatusCdDesc',
  municipality: 'CityName',
  area: 'CountyName',
  startTime: 'OutageStartDateTime',
  etr: 'ERT',
  updatedAt: 'LastChngDateTime',
};

export class UsCaSceAdapter extends ArcGisAdapter {
  constructor() {
    super({
      utility_id: 'us-ca-sce',
      utility_name: 'Southern California Edison',
      country: 'US',
      region: 'US-CA',
      featureLayerUrl:
        'https://sce-outage-ags.esriemcs.com/arcgis/rest/services/43/outage/MapServer/0',
      fields: SCE_FIELDS,
      isPlanned: (props) =>
        /planned|psps|scheduled|^po$/i.test(
          String(props.OutageType ?? '') + ' ' + String(props.IncidentType ?? '')
        ),
    });
  }
}
