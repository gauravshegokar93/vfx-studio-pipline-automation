"use client";

import React, { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { ResourceReportsWorkspace } from '@/components/resource-reports/ResourceReportsWorkspace';
import type { ResourceReportType } from '@/types/resourceReports';

const VALID_TABS: ResourceReportType[] = [
  'resource-utilization',
  'artist-efficiency',
  'shot-utilization',
  'date-utilization',
  'show-utilization',
  'batch-utilization',
];

function ResourceReportsInner() {
  const searchParams = useSearchParams();
  const tabParam = searchParams.get('tab') as ResourceReportType | null;
  const initialTab: ResourceReportType =
    tabParam && VALID_TABS.includes(tabParam) ? tabParam : 'resource-utilization';

  return <ResourceReportsWorkspace initialReportType={initialTab} />;
}

export default function ResourceReportsPage() {
  return (
    <Suspense fallback={null}>
      <ResourceReportsInner />
    </Suspense>
  );
}
