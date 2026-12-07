'use client';

import dynamic from 'next/dynamic';
import { PageSkeleton } from '@/components/ui/skeleton';
import OperationsPageShell from '../operations-page-shell';

// Loaded on demand so the route shell and skeleton paint before this large chunk arrives.
const BusinessOperationsWizard = dynamic(() => import('../business-operations-wizard'), {
  loading: () => <PageSkeleton variant="form" label="Loading case workflow" />,
});

export default function BusinessOperationsPage() {
  return <OperationsPageShell Wizard={BusinessOperationsWizard} spinnerClass="border-blue-600" />;
}
