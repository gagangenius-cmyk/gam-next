'use client';

import dynamic from 'next/dynamic';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useState, useEffect } from 'react';
import EmailDeliveryLogPanel from '@/components/email/EmailDeliveryLogPanel';

// Loaded on demand so the route shell and skeleton paint before this large chunk arrives.
const EmailTemplateManager = dynamic(() => import('@/components/email/EmailTemplateManager'), {
  loading: () => <PageSkeleton variant="cards" label="Loading email templates" />,
});

export default function EmailTemplatesPage() {
  return (
    <div className="p-6">
          <div className="mb-6">
            <h1 className="text-3xl font-bold text-gray-900">Email Template System</h1>
            <p className="text-gray-600 mt-2">Create, manage, and send email templates to bulk users</p>
          </div>
          <EmailTemplateManager />
          <EmailDeliveryLogPanel />
        </div>
  );
}
