"use client";

import React, { useState } from 'react';
import { Download, FileSpreadsheet, FileText, Loader2, Printer, CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/context/AuthContext';
import { useLuminaStore } from '@/lib/store';
import { resourceReportService } from '@/services/resourceReportService';
import type {
  ExportFormat,
  ResourceReportFilterOptions,
  ResourceReportFilterState,
  ResourceReportType,
} from '@/types/resourceReports';

interface Props {
  reportType: ResourceReportType;
  appliedFilters: ResourceReportFilterState;
  filterOptions?: ResourceReportFilterOptions | null;
  disabled?: boolean;
  onExportError?: (message: string | null) => void;
}

export function ResourceReportExportControls({
  reportType,
  appliedFilters,
  filterOptions,
  disabled = false,
  onExportError,
}: Props) {
  const { role: authRole, user: authUser } = useAuth();
  const { currentUser } = useLuminaStore();

  const effectiveRole = (currentUser as any)?.roleName || (authUser as any)?.roleName || authRole || '';
  const permissions: string[] = (currentUser as any)?.permissions || (authUser as any)?.permissions || [];
  const isSuperOrAdmin = effectiveRole === 'Super Admin' || effectiveRole === 'Admin';

  const canExport = isSuperOrAdmin || permissions.includes('reports.export');
  const canPrint = isSuperOrAdmin || permissions.includes('reports.print');

  const [busyAction, setBusyAction] = useState<'xlsx' | 'csv' | 'pdf' | 'print' | null>(null);
  const [lastDownloaded, setLastDownloaded] = useState<string | null>(null);

  if (!canExport && !canPrint) {
    return null;
  }

  const handleExport = async (format: ExportFormat) => {
    setBusyAction(format);
    setLastDownloaded(null);
    onExportError?.(null);
    try {
      const { filename } = await resourceReportService.downloadExport(
        reportType,
        format,
        appliedFilters,
        filterOptions
      );
      setLastDownloaded(filename);
    } catch (err: any) {
      onExportError?.(err?.message || `Failed to export ${format.toUpperCase()}.`);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePrint = async () => {
    setBusyAction('print');
    setLastDownloaded(null);
    onExportError?.(null);
    try {
      await resourceReportService.openPrintPdf(reportType, appliedFilters, filterOptions);
    } catch (err: any) {
      onExportError?.(err?.message || 'Failed to generate printable PDF.');
    } finally {
      setBusyAction(null);
    }
  };

  const isBusy = busyAction !== null;

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap items-center gap-2">
        {canExport && (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || isBusy}
              onClick={() => handleExport('xlsx')}
              className="bg-emerald-950/40 border-emerald-700/60 text-emerald-200 hover:bg-emerald-900/60 text-xs font-semibold gap-1.5"
              data-testid="export-xlsx-btn"
            >
              {busyAction === 'xlsx' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
              )}
              Excel (.xlsx)
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || isBusy}
              onClick={() => handleExport('csv')}
              className="bg-sidebar border-sidebar-border text-zinc-200 hover:bg-sidebar-accent text-xs font-semibold gap-1.5"
              data-testid="export-csv-btn"
            >
              {busyAction === 'csv' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5 text-sky-400" />
              )}
              CSV
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || isBusy}
              onClick={() => handleExport('pdf')}
              className="bg-sidebar border-sidebar-border text-zinc-200 hover:bg-sidebar-accent text-xs font-semibold gap-1.5"
              data-testid="export-pdf-btn"
            >
              {busyAction === 'pdf' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileText className="w-3.5 h-3.5 text-crimson" />
              )}
              PDF
            </Button>
          </>
        )}

        {canPrint && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || isBusy}
            onClick={handlePrint}
            className="bg-sidebar border-sidebar-border text-zinc-200 hover:bg-sidebar-accent text-xs font-semibold gap-1.5"
            data-testid="print-pdf-btn"
          >
            {busyAction === 'print' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Printer className="w-3.5 h-3.5 text-amber-400" />
            )}
            Print PDF
          </Button>
        )}
      </div>

      {lastDownloaded && (
        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
          <CheckCircle2 className="w-3 h-3" />
          Downloaded: <span className="font-mono">{lastDownloaded}</span>
        </span>
      )}
    </div>
  );
}
