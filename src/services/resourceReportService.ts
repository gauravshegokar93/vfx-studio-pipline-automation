import { apiClient } from './apiClient';
import type {
  ExportFormat,
  FilterOptionsApiResponse,
  ResourceReportFilterOptions,
  ResourceReportFilterState,
  ResourceReportType,
  ResourceUtilizationResponse,
  ArtistEfficiencyResponse,
  ShotUtilizationResponse,
  DateUtilizationResponse,
  ShowUtilizationResponse,
  BatchUtilizationResponse,
  AnyResourceReportResponse,
} from '@/types/resourceReports';

export function getDefaultFilters(reportType?: ResourceReportType): ResourceReportFilterState {
  const now = new Date();
  const isMonthlyDefault = reportType === 'artist-efficiency' || reportType === 'date-utilization';
  return {
    dateRange: reportType === 'artist-efficiency' ? 'month' : reportType === 'date-utilization' ? 'this_month' : 'all',
    month: isMonthlyDefault ? String(now.getMonth() + 1) : 'all',
    year: isMonthlyDefault ? String(now.getFullYear()) : 'all',
    startDate: '',
    endDate: '',
    availabilityMode: 'mtd',
    asOfDate: '',
    includeLeads: false,
    periodType: 'daily',
    departmentId: 'all',
    stageId: 'all',
    projectId: 'all',
    sequenceId: 'all',
    shotCode: '',
    artistId: 'all',
    leadId: 'all',
    importBatchId: 'all',
    statusId: 'all',
    search: '',
  };
}

export function buildReportQueryParams(
  reportType: ResourceReportType,
  filters: ResourceReportFilterState,
  options?: { page?: number; pageSize?: number; filterOptions?: ResourceReportFilterOptions | null }
): Record<string, string | number | boolean> {
  const params: Record<string, string | number | boolean> = {};

  if (filters.projectId && filters.projectId !== 'all') params.projectId = filters.projectId;
  if (filters.departmentId && filters.departmentId !== 'all') {
    params.departmentId = filters.departmentId;
    const deptMatch = options?.filterOptions?.departments.find((d) => String(d.id) === filters.departmentId);
    if (deptMatch?.stageId) {
      params.stageId = deptMatch.stageId;
    }
  } else if (filters.stageId && filters.stageId !== 'all') {
    params.stageId = filters.stageId;
  }

  if (filters.sequenceId && filters.sequenceId !== 'all') params.sequenceId = filters.sequenceId;
  if (filters.artistId && filters.artistId !== 'all') params.artistId = filters.artistId;
  if (filters.leadId && filters.leadId !== 'all') params.leadId = filters.leadId;
  if (filters.importBatchId && filters.importBatchId !== 'all') params.importBatchId = filters.importBatchId;
  if (filters.statusId && filters.statusId !== 'all') params.statusId = filters.statusId;

  if (filters.shotCode.trim()) params.shotCode = filters.shotCode.trim();
  if (filters.search.trim()) params.search = filters.search.trim();

  if (filters.dateRange === 'custom' && filters.startDate && filters.endDate) {
    params.dateRange = 'custom';
    params.startDate = filters.startDate;
    params.endDate = filters.endDate;
  } else if (filters.month !== 'all' || filters.year !== 'all') {
    if (filters.month !== 'all') params.month = filters.month;
    if (filters.year !== 'all') params.year = filters.year;
    if (filters.month !== 'all') params.dateRange = 'month';
  } else if (filters.dateRange && filters.dateRange !== 'all') {
    params.dateRange = filters.dateRange;
  } else {
    params.dateRange = 'all';
  }

  params.availabilityMode = filters.availabilityMode || 'mtd';
  if (filters.asOfDate) params.asOfDate = filters.asOfDate;
  if (filters.includeLeads) params.includeLeads = true;

  if (reportType === 'date-utilization') {
    params.periodType = filters.periodType || 'daily';
  }

  if (options?.page) params.page = options.page;
  if (options?.pageSize) params.pageSize = options.pageSize;

  return params;
}

async function extractApiErrorMessage(err: any, fallback: string): Promise<string> {
  if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') {
    throw err;
  }
  const respData = err?.response?.data;
  if (respData instanceof Blob) {
    try {
      const text = await respData.text();
      const parsed = JSON.parse(text);
      return parsed?.message || parsed?.error || fallback;
    } catch {
      return fallback;
    }
  }
  return respData?.message || respData?.error || err?.message || fallback;
}

function parseFilenameFromContentDisposition(headerValue: string | undefined, fallbackName: string): string {
  if (!headerValue) return fallbackName;
  const match = /filename\*?=(?:UTF-8'')?"?([^";\r\n]+)"?/i.exec(headerValue);
  if (!match?.[1]) return fallbackName;
  const sanitized = match[1].replace(/[\\/:*?"<>|]/g, '_').trim();
  return sanitized || fallbackName;
}

export const resourceReportService = {
  async getFilterOptions(signal?: AbortSignal): Promise<FilterOptionsApiResponse> {
    const res = await apiClient.get<FilterOptionsApiResponse>('/resource-reports/filters', { signal });
    return res.data;
  },

  async fetchReport<T extends AnyResourceReportResponse = AnyResourceReportResponse>(
    reportType: ResourceReportType,
    filters: ResourceReportFilterState,
    options?: { page?: number; pageSize?: number; filterOptions?: ResourceReportFilterOptions | null; signal?: AbortSignal }
  ): Promise<T> {
    try {
      const params = buildReportQueryParams(reportType, filters, options);
      const res = await apiClient.get<T>(`/resource-reports/${reportType}`, {
        params,
        signal: options?.signal,
      });
      return res.data;
    } catch (err: any) {
      const msg = await extractApiErrorMessage(err, `Failed to load ${reportType} report.`);
      throw new Error(msg);
    }
  },

  getResourceUtilization: (
    filters: ResourceReportFilterState,
    options?: { page?: number; pageSize?: number; filterOptions?: ResourceReportFilterOptions | null; signal?: AbortSignal }
  ) => resourceReportService.fetchReport<ResourceUtilizationResponse>('resource-utilization', filters, options),

  getArtistEfficiency: (
    filters: ResourceReportFilterState,
    options?: { page?: number; pageSize?: number; filterOptions?: ResourceReportFilterOptions | null; signal?: AbortSignal }
  ) => resourceReportService.fetchReport<ArtistEfficiencyResponse>('artist-efficiency', filters, options),

  getShotUtilization: (
    filters: ResourceReportFilterState,
    options?: { page?: number; pageSize?: number; filterOptions?: ResourceReportFilterOptions | null; signal?: AbortSignal }
  ) => resourceReportService.fetchReport<ShotUtilizationResponse>('shot-utilization', filters, options),

  getDateUtilization: (
    filters: ResourceReportFilterState,
    options?: { page?: number; pageSize?: number; filterOptions?: ResourceReportFilterOptions | null; signal?: AbortSignal }
  ) => resourceReportService.fetchReport<DateUtilizationResponse>('date-utilization', filters, options),

  getShowUtilization: (
    filters: ResourceReportFilterState,
    options?: { page?: number; pageSize?: number; filterOptions?: ResourceReportFilterOptions | null; signal?: AbortSignal }
  ) => resourceReportService.fetchReport<ShowUtilizationResponse>('show-utilization', filters, options),

  getBatchUtilization: (
    filters: ResourceReportFilterState,
    options?: { page?: number; pageSize?: number; filterOptions?: ResourceReportFilterOptions | null; signal?: AbortSignal }
  ) => resourceReportService.fetchReport<BatchUtilizationResponse>('batch-utilization', filters, options),

  async downloadExport(
    reportType: ResourceReportType,
    format: ExportFormat,
    filters: ResourceReportFilterState,
    filterOptions?: ResourceReportFilterOptions | null
  ): Promise<{ filename: string }> {
    try {
      const params = buildReportQueryParams(reportType, filters, { filterOptions });
      params.format = format;

      const res = await apiClient.get(`/resource-reports/${reportType}/export`, {
        params,
        responseType: 'blob',
      });

      const contentType =
        format === 'xlsx'
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : format === 'csv'
          ? 'text/csv;charset=utf-8'
          : 'application/pdf';

      const fallbackName = `sm-rolling-fx-${reportType}.${format}`;
      const filename = parseFilenameFromContentDisposition(
        res.headers?.['content-disposition'] as string | undefined,
        fallbackName
      );

      const blob = new Blob([res.data], { type: contentType });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => window.URL.revokeObjectURL(url), 1500);

      return { filename };
    } catch (err: any) {
      const msg = await extractApiErrorMessage(err, `Failed to export ${reportType} as ${format.toUpperCase()}.`);
      throw new Error(msg);
    }
  },

  async openPrintPdf(
    reportType: ResourceReportType,
    filters: ResourceReportFilterState,
    filterOptions?: ResourceReportFilterOptions | null
  ): Promise<void> {
    try {
      const params = buildReportQueryParams(reportType, filters, { filterOptions });
      const res = await apiClient.get(`/resource-reports/${reportType}/print`, {
        params,
        responseType: 'blob',
      });

      const blob = new Blob([res.data], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const win = window.open(url, '_blank', 'noopener,noreferrer');
      if (!win) {
        // Fallback if pop-up blocker prevents new tab: download inline
        const link = document.createElement('a');
        link.href = url;
        link.download = `sm-rolling-fx-${reportType}-print.pdf`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }
      setTimeout(() => window.URL.revokeObjectURL(url), 60000);
    } catch (err: any) {
      const msg = await extractApiErrorMessage(err, `Failed to prepare print view for ${reportType}.`);
      throw new Error(msg);
    }
  },
};
