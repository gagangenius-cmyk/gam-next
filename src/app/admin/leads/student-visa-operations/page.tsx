'use client';

import dynamic from 'next/dynamic';
import { PageSkeleton } from '@/components/ui/skeleton';
import OperationsPageShell from '../operations-page-shell';

// Loaded on demand so the route shell and skeleton paint before this large chunk arrives.
const StudentVisaOperationsWizard = dynamic(() => import('../student-visa-operations-wizard'), {
  loading: () => <PageSkeleton variant="form" label="Loading case workflow" />,
});

export default function StudentVisaOperationsPage() {
  return <OperationsPageShell Wizard={StudentVisaOperationsWizard} spinnerClass="border-green-600" />;
}
