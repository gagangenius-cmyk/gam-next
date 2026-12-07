'use client';

import dynamic from 'next/dynamic';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useState, useEffect } from 'react';

// Loaded on demand so the route shell and skeleton paint before this large chunk arrives.
const LeadTransferManager = dynamic(() => import('@/components/transfer/LeadTransferManager'), {
  loading: () => <PageSkeleton variant="table" label="Loading lead transfers" />,
});

export default function LeadTransfersPage() {
  return (
    <div className="p-6">
          <div className="mb-6">
            <h1 className="text-3xl font-bold text-gray-900">Lead Transfer Requests</h1>
            <p className="text-gray-600 mt-1">Counselor requests for lead transfers to branch managers with approval workflow</p>
          </div>
          <LeadTransferManager />
        </div>
  );
}
