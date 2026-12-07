'use client';

import dynamic from 'next/dynamic';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useState, useEffect } from 'react';

// Loaded on demand so the route shell and skeleton paint before this large chunk arrives.
const PerformanceReportGenerator = dynamic(() => import('@/components/reports/PerformanceReportGenerator'), {
  loading: () => <PageSkeleton variant="form" label="Loading report generator" />,
});

export default function ReportGeneratorPage() {
  return (
    <div className="p-6">
          <div className="mb-6">
            <h1 className="text-3xl font-bold text-gray-900">Performance Report Generator</h1>
            <p className="text-gray-600 mt-2">Generate comprehensive performance reports with detailed analytics and export options</p>
          </div>
          <PerformanceReportGenerator />
        </div>
  );
}
