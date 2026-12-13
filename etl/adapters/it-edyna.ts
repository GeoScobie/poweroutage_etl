/**
 * Edyna (Alto Adige / South Tyrol, Italy) Outage Adapter
 *
 * Official public ArcGIS MapServer (no auth):
 *   https://portal.sir.edyna.net/server/rest/services/Mappe_Pubbliche/WEB_Servizi_Pubblici/MapServer
 *
 * Layer 5: live faults (int_guasto_in_corso)
 * Layer 16: scheduled (int_programmate in corso)
 * Always poll the official source every cycle. No aggregators.
 */

import { ArcGisAdapter } from './arcgis.ts';

export class ItEdynaAdapter extends ArcGisAdapter {
  constructor() {
    super({
      utility_id: 'it-edyna',
      utility_name: 'Edyna (Alto Adige)',
      country: 'IT',
      region: 'IT-BZ',
      layers: [
        {
          featureLayerUrl:
            'https://portal.sir.edyna.net/server/rest/services/Mappe_Pubbliche/WEB_Servizi_Pubblici/MapServer/5',
          defaultOutageType: 'unplanned',
          fields: {
            id: 'id',
            customersAffected: 'clienti',
            cause: 'causa',
            municipality: 'comune',
            area: 'nomelinea',
            startTime: 'iniziointerruzione',
            updatedAt: 'lastupdate',
          },
        },
        {
          featureLayerUrl:
            'https://portal.sir.edyna.net/server/rest/services/Mappe_Pubbliche/WEB_Servizi_Pubblici/MapServer/16',
          defaultOutageType: 'planned',
          fields: {
            id: 'id',
            customersAffected: 'clienti',
            cause: 'titolo',
            municipality: 'comune',
            area: 'descrizione',
            startTime: 'datai',
            etr: 'dataf',
            updatedAt: 'lastupdate',
          },
        },
      ],
    });
  }
}
