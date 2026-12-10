import { Navigate, useLocation } from 'react-router-dom';

/** Keep old saved links and existing notifications working after consolidation. */
export function LegacyOfficeRedirect({ variant }: { variant: 'staff' | 'admin' }) {
  const { search, hash } = useLocation();
  const params = new URLSearchParams(search);
  params.set('tab', 'tickets');
  return <Navigate replace to={{ pathname: `/${variant}/automation`, search: `?${params.toString()}`, hash }} />;
}
