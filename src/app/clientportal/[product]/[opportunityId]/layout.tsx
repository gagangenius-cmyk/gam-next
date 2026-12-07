'use client';

import { useEffect } from 'react';
import { useApiQuery } from '@/lib/apiQuery';
import { PanelLoader } from '@/components/ui/skeleton';
import { useParams, useRouter } from 'next/navigation';
import ProductPortalShell from '@/components/clientportal/ProductPortalShell';

interface ProductRow {
  key: string;
  label: string;
  status: 'active' | 'not_started';
  opportunityId: number | null;
}

// Confirms the :product URL segment actually matches this opportunity's real product_type
// before rendering anything - a client can't view one product's case data under another
// product's URL/nav context just by editing the address bar.
export default function ProductLayout({ children }: { children: React.ReactNode }) {
  const params = useParams<{ product: string; opportunityId: string }>();
  const router = useRouter();
  // Same query as the portal home page, so moving between them is instant.
  const productsQuery = useApiQuery<{ products?: ProductRow[] }>('/api/clientportal/products');
  const match = productsQuery.data
    ? (productsQuery.data.products || []).find((p) => p.status === 'active' && String(p.opportunityId) === params.opportunityId)
    : undefined;
  const state: 'checking' | 'redirect' | 'ok' | 'invalid' =
    productsQuery.isError ? 'invalid'
    : !productsQuery.data ? 'checking'
    : !match ? 'invalid'
    : match.key !== params.product ? 'redirect'
    : 'ok';
  const redirectTo = state === 'redirect' && match ? `/clientportal/${match.key}/${params.opportunityId}` : null;

  useEffect(() => {
    if (redirectTo) router.replace(redirectTo);
  }, [redirectTo, router]);

  if (state === 'checking' || state === 'redirect') {
    return <PanelLoader label="Loading your case" className="min-h-screen" />;
  }

  if (state === 'invalid') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md rounded-lg border border-slate-200 bg-white p-8 text-center">
          <h1 className="text-lg font-semibold text-slate-900">Case not found</h1>
          <p className="mt-2 text-sm text-slate-500">
            This case doesn&apos;t exist or isn&apos;t verified for your account.
          </p>
        </div>
      </div>
    );
  }

  return <ProductPortalShell>{children}</ProductPortalShell>;
}
