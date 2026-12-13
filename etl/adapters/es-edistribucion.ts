/**
 * e-distribución (Endesa, Spain) Outage Adapter
 *
 * Official public ArcGIS FeatureServer (no auth):
 *   https://dpa-portalgis.enel.com/server/rest/services/Hosted/ESP_Prod_power_cut_View/FeatureServer/0
 *
 * Returns GeoJSON points. Includes Avería MT (service_type="GM") and Avería BT ("GB").
 * Always poll the official source every cycle. No aggregators.
 */

import { ArcGisAdapter } from './arcgis.ts';

export class EsEdistribucionAdapter extends ArcGisAdapter {
  constructor() {
    super({
      utility_id: 'es-edistribucion',
      utility_name: 'e-distribución (Endesa)',
      country: 'ES',
      region: 'ES-ALL',
      featureLayerUrl:
        'https://dpa-portalgis.enel.com/server/rest/services/Hosted/ESP_Prod_power_cut_View/FeatureServer/0',
      fields: {
        id: 'objectid',
        customersAffected: 'affected_client',
        cause: 'des_cause_es',
        municipality: 'municipality',
        area: 'territory',
        startTime: 'interruption_date',
        etr: 'reposition_date',
        updatedAt: 'update_time',
      },
    });
  }
}
