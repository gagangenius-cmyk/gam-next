'use client';

import dynamic from 'next/dynamic';
import { PageSkeleton } from '@/components/ui/skeleton';
import OperationsPageShell from '../operations-page-shell';

// Loaded on demand so the route shell and skeleton paint before this large chunk arrives.
const BusinessUkOperationsWizard = dynamic(() => import('../business-uk-operations-wizard'), {
  loading: () => <PageSkeleton variant="form" label="Loading case workflow" />,
});

export default function BusinessUkOperationsPage() {
  return <OperationsPageShell Wizard={BusinessUkOperationsWizard} spinnerClass="border-blue-600" />;
}
