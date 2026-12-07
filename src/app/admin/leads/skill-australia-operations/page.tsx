'use client';

import dynamic from 'next/dynamic';
import { PageSkeleton } from '@/components/ui/skeleton';
import OperationsPageShell from '../operations-page-shell';

// Loaded on demand so the route shell and skeleton paint before this large chunk arrives.
const SkillAustraliaOperationsWizard = dynamic(() => import('../skill-australia-operations-wizard'), {
  loading: () => <PageSkeleton variant="form" label="Loading case workflow" />,
});

export default function SkillAustraliaOperationsPage() {
  return <OperationsPageShell Wizard={SkillAustraliaOperationsWizard} spinnerClass="border-yellow-600" />;
}
