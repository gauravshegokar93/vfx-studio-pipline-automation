"use client";

import React from 'react';
import { useParams, notFound } from 'next/navigation';
import { ResourceReportsWorkspace } from '@/components/resource-reports/ResourceReportsWorkspace';
import type { ResourceReportType } from '@/types/resourceReports';

const VALID_TYPES: ResourceReportType[] = [
  'resource-utilization',
  'artist-efficiency',
  'shot-utilization',
  'date-utilization',
  'show-utilization',
  'batch-utilization',
];

export default function ResourceReportTypePage() {
  const params = useParams<{ reportType: string }>();
  const reportType = params?.reportType as ResourceReportType;

  if (!VALID_TYPES.includes(reportType)) {
    notFound();
  }

  return <ResourceReportsWorkspace initialReportType={reportType} usePathRouting />;
}
