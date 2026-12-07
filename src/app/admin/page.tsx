'use client';

import dynamic from 'next/dynamic';
import { PageSkeleton } from '@/components/ui/skeleton';
import UsageHistoryCard from '@/components/dashboard/UsageHistoryCard';

// Loaded on demand so the route shell and skeleton paint before this large chunk arrives.
const LeadAppointmentDashboard = dynamic(() => import('@/components/dashboard/LeadAppointmentDashboard'), {
  loading: () => <PageSkeleton variant="dashboard" label="Loading dashboard" />,
});



export default function AdminDashboard() {
  

  return (
   
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        {/* Lead + Appointment Dashboard */}
        <div className="mb-8">
          <LeadAppointmentDashboard />
        </div>

        <div className="mb-8 max-w-xl">
          <UsageHistoryCard />
        </div>

        {/* Stats Grid */}
        </main>
  );
}
