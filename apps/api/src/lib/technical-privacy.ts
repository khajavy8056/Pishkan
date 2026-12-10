// The technical role can work on assigned cases but must not receive structured
// office financial data. Free-form case notes/forms can still contain information
// entered by their authors; this is not a content-classification system.
export function technicalCase<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  const result: any = { ...value };
  for (const key of ['fee', 'discount', 'total', 'paymentMethod', 'paymentStatus', 'earnings']) delete result[key];
  if ('invoices' in result) result.invoices = [];
  if ('externalCosts' in result) delete result.externalCosts;
  if (result.snapshot && typeof result.snapshot === 'object') {
    const { service, customer, submittedAt } = result.snapshot;
    // Only operational snapshot fields are needed; default-deny new pricing fields.
    result.snapshot = { service: service ? {
      id: service.id, title: service.title, slug: service.slug, estimatedMinutes: service.estimatedMinutes,
      estimatedDays: service.estimatedDays, urgentMinutes: service.urgentMinutes, urgentDays: service.urgentDays,
      coverage: service.coverage, form: service.form, documents: service.documents, workflow: service.workflow,
      categoryTitle: service.categoryTitle,
    } : undefined, customer, submittedAt };
  }
  if (Array.isArray(result.events)) result.events = result.events
    .filter((event: any) => !['invoice', 'payment', 'discount', 'refund'].includes(event.type))
    .map((event: any) => ({ ...event, metadata: {} }));
  return result;
}

export function technicalStats<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  const result: any = { ...value };
  delete result.outstandingAmount;
  return result;
}
