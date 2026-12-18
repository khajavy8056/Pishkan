import type { SeedService } from '../seed-parts.js';
import { laborOfficeServices } from './labor-office.js';
import { waterServicesServices } from './water-services.js';
import { setadServices } from './setad-services.js';
import { municipalServices } from './municipal-services.js';
import { isaarServices } from './isaar-services.js';
import { heritageServices } from './heritage-services.js';
import { gasServicesServices } from './gas-services.js';
import { electricityServicesServices } from './electricity-services.js';
import { vehicleServicesNew } from './vehicle-services.js';
import { taxServicesNew } from './tax-services.js';
import { businessLicensesNew } from './business-licenses.js';
import { timedDeadlineServices } from './timed-deadline-services.js';

/**
 * The Book3 catalogue import: services that arrived as a CSV price list
 * (`docs/service-import/Book3.csv`) and were written out as full catalogue
 * entries. Split per destination category so the 91 additions stay reviewable,
 * and appended to `SEED_SERVICES` in `seed-data.ts` — the seeding loop, the
 * SEO map and the artwork resolvers all key on the slug, so living in a
 * separate file changes nothing about how they are installed.
 */
export const NEW_SEED_SERVICES: SeedService[] = [
  ...laborOfficeServices,
  ...waterServicesServices,
  ...setadServices,
  ...municipalServices,
  ...isaarServices,
  ...heritageServices,
  ...gasServicesServices,
  ...electricityServicesServices,
  ...vehicleServicesNew,
  ...taxServicesNew,
  ...businessLicensesNew,
  ...timedDeadlineServices,
];
