'use client';

import dynamic from 'next/dynamic';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useState, useEffect } from 'react';

// Loaded on demand so the route shell and skeleton paint before this large chunk arrives.
const AgreementGenerator = dynamic(() => import('@/components/agreement/AgreementGenerator'), {
  loading: () => <PageSkeleton variant="form" label="Loading agreement generator" />,
});

export default function AgreementsPage() {
  return (
    <div className="p-6">
          <div className="mb-6">
            <h1 className="text-3xl font-bold text-gray-900">Agreement Generator</h1>
            <p className="text-gray-600 mt-2">Create and manage agreements with PDF export capabilities</p>
          </div>
          <AgreementGenerator />
        </div>
  );
}
