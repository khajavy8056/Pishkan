import type { ServiceSeoMap, SeedServiceSeo } from './types.js';
import { insuranceHealthSeo } from './insurance-health.js';
import { companiesInstitutionsSeo } from './companies-institutions.js';
import { subsidyWelfareSeo } from './subsidy-welfare.js';
import { vehicleServicesSeo } from './vehicle-services.js';
import { taxServicesSeo } from './tax-services.js';
import { judicialServicesSeo } from './judicial-services.js';
import { policeServicesSeo } from './police-services.js';
import { housingLandSeo } from './housing-land.js';
import { bankingServicesSeo } from './banking-services.js';
import { examsEmploymentSeo } from './exams-employment.js';
import { universityStudentsSeo } from './university-students.js';
import { businessLicensesSeo } from './business-licenses.js';
import { schoolServicesSeo } from './school-services.js';
import { consultingSeo } from './consulting.js';
import { otherServicesSeo } from './other-services.js';
import { laborOfficeSeo } from './labor-office.js';
import { waterServicesSeo } from './water-services.js';
import { gasServicesSeo } from './gas-services.js';
import { electricityServicesSeo } from './electricity-services.js';
import { setadServicesSeo } from './setad-services.js';
import { municipalServicesSeo } from './municipal-services.js';
import { isaarServicesSeo } from './isaar-services.js';
import { heritageServicesSeo } from './heritage-services.js';

/**
 * One flat map keyed by service slug. Category files are purely organisational:
 * a slug that appears in two files would be a content bug, which the catalogue
 * tests catch (one entry per authored slug, no duplicate keys).
 */
export const SEED_SERVICE_SEO: ServiceSeoMap = {
  ...insuranceHealthSeo,
  ...companiesInstitutionsSeo,
  ...subsidyWelfareSeo,
  ...vehicleServicesSeo,
  ...taxServicesSeo,
  ...judicialServicesSeo,
  ...policeServicesSeo,
  ...housingLandSeo,
  ...bankingServicesSeo,
  ...examsEmploymentSeo,
  ...universityStudentsSeo,
  ...businessLicensesSeo,
  ...schoolServicesSeo,
  ...consultingSeo,
  ...otherServicesSeo,
  ...laborOfficeSeo,
  ...waterServicesSeo,
  ...gasServicesSeo,
  ...electricityServicesSeo,
  ...setadServicesSeo,
  ...municipalServicesSeo,
  ...isaarServicesSeo,
  ...heritageServicesSeo,
};

export function seedSeoFor(slug: string): SeedServiceSeo | undefined {
  return Object.prototype.hasOwnProperty.call(SEED_SERVICE_SEO, slug) ? SEED_SERVICE_SEO[slug] : undefined;
}

export type { SeedServiceSeo, ServiceSeoMap };
