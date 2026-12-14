/**
 * Elvia (Norway) Outage Adapter
 *
 * Official public ArcGIS FeatureServer (no auth):
 *   https://services-eu1.arcgis.com/AcdYbPzrkOfBOQDL/arcgis/rest/services/avbrudd2_offentlig_visning/FeatureServer
 *
 * Layer 0: points
 * Layer 1: polygons (view definition query already filters active deenergized + customers > 0)
 *
 * ArcGisAdapter requests outSR=4326 so geometry arrives in WGS84.
 * Always poll the official source every cycle. No aggregators. powercut.io excluded.
 */

import { ArcGisAdapter } from './arcgis.ts';

const ELVIA_FIELDS = {
  id: 'OBJECTID',
  customersAffected: 'antallkunder',
  cause: 'avbruddstype',
  crewStatus: 'statusavbrudd',
  municipality: 'kommune',
  area: 'poststed',
  startTime: 'strombruddoppdaget',
  etr: 'utkoblingslutt',
  updatedAt: 'geoevent_receivedtime',
};

export class NoElviaAdapter extends ArcGisAdapter {
  constructor() {
    super({
      utility_id: 'no-elvia',
      utility_name: 'Elvia',
      country: 'NO',
      region: 'NO-EAST',
      layers: [
        {
          featureLayerUrl:
            'https://services-eu1.arcgis.com/AcdYbPzrkOfBOQDL/arcgis/rest/services/avbrudd2_offentlig_visning/FeatureServer/0',
          fields: ELVIA_FIELDS,
          isPlanned: (props) =>
            /plan|planlagt|scheduled|arbeid|utkobling/i.test(String(props.avbruddstype ?? '')),
        },
        {
          featureLayerUrl:
            'https://services-eu1.arcgis.com/AcdYbPzrkOfBOQDL/arcgis/rest/services/avbrudd2_offentlig_visning/FeatureServer/1',
          fields: ELVIA_FIELDS,
          isPlanned: (props) =>
            /plan|planlagt|scheduled|arbeid|utkobling/i.test(String(props.avbruddstype ?? '')),
        },
      ],
    });
  }
}
