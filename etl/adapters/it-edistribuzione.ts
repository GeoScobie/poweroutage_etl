/**
 * e-distribuzione (Enel, Italy) Outage Adapter
 *
 * Official public ArcGIS FeatureServer (no auth):
 *   https://dpa-portalgis.enel.com/server/rest/services/Hosted/ITA_power_cut_map_layer_View/FeatureServer/0
 *
 * Returns GeoJSON points. Always poll the official source every cycle. No aggregators.
 */

import { ArcGisAdapter } from './arcgis.ts';

export class ItEdistribuzioneAdapter extends ArcGisAdapter {
  constructor() {
    super({
      utility_id: 'it-edistribuzione',
      utility_name: 'e-distribuzione (Enel)',
      country: 'IT',
      region: 'IT-ALL',
      featureLayerUrl:
        'https://dpa-portalgis.enel.com/server/rest/services/Hosted/ITA_power_cut_map_layer_View/FeatureServer/0',
      isPlanned: (props) =>
        String(props.causa_disalimentazione ?? '')
          .toLowerCase()
          .includes('programm'),
      fields: {
        id: 'objectid',
        customersAffected: 'num_cli_disalim',
        cause: 'causa_disalimentazione',
        subCause: 'causa_interruzione',
        municipality: 'comune',
        area: 'provincia',
        startTime: 'data_interruzione',
        etr: 'data_prev_ripristino',
        updatedAt: 'dataultimoaggiornamento',
      },
    });
  }
}
