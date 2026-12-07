'use client';

import dynamic from 'next/dynamic';
import { PageSkeleton } from '@/components/ui/skeleton';

// Loaded on demand so the route shell and skeleton paint before this large chunk arrives.
const AppointmentScheduler = dynamic(() => import('@/components/appointments/AppointmentScheduler'), {
  loading: () => <PageSkeleton variant="table" label="Loading appointments" />,
});

export default function AppointmentsManagement() {
  const handleAppointmentSelect = (appointment: any) => {
    console.log('Selected appointment:', appointment);
    // Handle appointment selection - could open a modal or navigate to appointment details
  };

  return (
    <div className="p-6">
      <AppointmentScheduler onAppointmentSelect={handleAppointmentSelect} />
    </div>
  );
}