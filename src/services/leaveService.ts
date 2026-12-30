import { apiClient } from './apiClient';
import type {
  LeaveDayPortion,
  LeaveRecord,
  StudioHoliday,
  HolidayAuditEntry,
  AttendanceLeaveConflict,
  LeaveDashboardResponse,
  LeaveCalendarResponse,
  LeaveScopeInfo,
  WeeklyOffOccurrence,
  WeeklyOffPolicyRow,
} from '@/lib/types';

export interface LeaveQueryFilters {
  scope?: 'mine' | 'team' | 'all';
  status?: string;
  departmentId?: string;
  userId?: string;
  leaveType?: string;
  fromDate?: string;
  toDate?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface LeaveListResponse {
  success: boolean;
  items: LeaveRecord[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  summary: {
    total?: number;
    pending?: number;
    approved?: number;
    rejected?: number;
    cancelled?: number;
    totalRequests?: number;
    pendingCount?: number;
    approvedCount?: number;
    rejectedCount?: number;
    cancelledCount?: number;
    totalApprovedDays?: number;
  };
  scope: LeaveScopeInfo;
}

export interface LeaveFiltersMetadata {
  success: boolean;
  departments: Array<{ id: string; name: string }>;
  employees: Array<{
    id: string;
    fullName: string;
    employeeCode?: string | null;
    departmentId: string | null;
    departmentName: string;
    roleName: string;
  }>;
  leaveTypes: string[];
  statuses: string[];
  dayPortions: Array<{ value: LeaveDayPortion; label: string }>;
  scope: LeaveScopeInfo;
}

function buildFilterQuery(filters?: LeaveQueryFilters): string {
  if (!filters) return '';
  const params = new URLSearchParams();
  if (filters.scope) params.set('scope', filters.scope);
  if (filters.status && filters.status !== 'ALL') params.set('status', filters.status);
  if (filters.departmentId && filters.departmentId !== 'ALL') params.set('departmentId', filters.departmentId);
  if (filters.userId && filters.userId !== 'ALL') params.set('userId', filters.userId);
  if (filters.leaveType && filters.leaveType !== 'ALL') params.set('leaveType', filters.leaveType);
  if (filters.fromDate) params.set('fromDate', filters.fromDate);
  if (filters.toDate) params.set('toDate', filters.toDate);
  if (filters.search) params.set('search', filters.search);
  if (filters.page) params.set('page', String(filters.page));
  if (filters.pageSize) params.set('pageSize', String(filters.pageSize));
  return params.toString();
}

export const leaveService = {
  async getFilterOptions(): Promise<LeaveFiltersMetadata> {
    const res = await apiClient.get('/leaves/filters');
    return res.data;
  },

  async getLeaves(filters?: LeaveQueryFilters): Promise<LeaveListResponse> {
    const qs = buildFilterQuery(filters);
    const res = await apiClient.get(qs ? `/leaves?${qs}` : '/leaves');
    return res.data;
  },

  async submitLeave(payload: {
    type: string;
    reason: string;
    startDate: string;
    endDate: string;
    dayPortion: LeaveDayPortion;
    attachment?: File | null;
  }) {
    if (payload.attachment) {
      const fd = new FormData();
      fd.append('type', payload.type);
      fd.append('reason', payload.reason);
      fd.append('startDate', payload.startDate);
      fd.append('endDate', payload.endDate);
      fd.append('dayPortion', payload.dayPortion);
      fd.append('attachment', payload.attachment);
      const res = await apiClient.post('/leaves', fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      return res.data;
    }
    const res = await apiClient.post('/leaves', {
      type: payload.type,
      reason: payload.reason,
      startDate: payload.startDate,
      endDate: payload.endDate,
      dayPortion: payload.dayPortion,
    });
    return res.data;
  },

  async updateStatus(id: string, status: 'Approved' | 'Rejected', remarks?: string) {
    const res = await apiClient.put(`/leaves/${id}/status`, { status, remarks });
    return res.data;
  },

  async cancelLeave(id: string, remarks?: string) {
    const res = await apiClient.post(`/leaves/${id}/cancel`, { remarks });
    return res.data;
  },

  async downloadAttachment(id: string, fallbackName?: string | null) {
    const res = await apiClient.get(`/leaves/${id}/attachment`, { responseType: 'blob' });
    const blob = new Blob([res.data], { type: res.headers['content-type'] || 'application/octet-stream' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fallbackName || `leave-${id}-attachment`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  },

  async getDashboard(): Promise<LeaveDashboardResponse> {
    const res = await apiClient.get('/leaves/dashboard');
    return res.data;
  },

  async getCalendar(params: {
    month: number;
    year: number;
    fullYear?: boolean;
    scope?: 'mine' | 'team' | 'all';
    departmentId?: string;
    userId?: string;
    status?: string;
    leaveType?: string;
    search?: string;
  }): Promise<LeaveCalendarResponse> {
    const sp = new URLSearchParams();
    sp.set('month', String(params.month));
    sp.set('year', String(params.year));
    if (params.fullYear) sp.set('fullYear', 'true');
    if (params.scope) sp.set('scope', params.scope);
    if (params.departmentId && params.departmentId !== 'ALL') sp.set('departmentId', params.departmentId);
    if (params.userId && params.userId !== 'ALL') sp.set('userId', params.userId);
    if (params.status && params.status !== 'ALL') sp.set('status', params.status);
    if (params.leaveType && params.leaveType !== 'ALL') sp.set('leaveType', params.leaveType);
    if (params.search) sp.set('search', params.search);
    const res = await apiClient.get(`/leaves/calendar?${sp.toString()}`);
    return res.data;
  },

  async downloadExport(format: 'csv' | 'xlsx', filters?: LeaveQueryFilters) {
    const qs = buildFilterQuery(filters);
    const url = qs ? `/leaves/export?format=${format}&${qs}` : `/leaves/export?format=${format}`;
    const res = await apiClient.get(url, { responseType: 'blob' });
    const blob = new Blob([res.data], { type: res.headers['content-type'] || 'application/octet-stream' });
    const dlUrl = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = dlUrl;
    a.download = format === 'xlsx' ? 'leave-requests-export.xlsx' : 'leave-requests-export.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(dlUrl);
  },

  async getStudioHolidays(params?: { status?: string; year?: number; includeAll?: boolean }): Promise<{
    success: boolean;
    todayDate: string;
    activeEmployeeCount: number;
    canManageHolidays: boolean;
    nextWeeklyOff?: WeeklyOffOccurrence | null;
    weeklyOffDays?: number[];
    weeklyOffPolicy?: WeeklyOffPolicyRow[];
    holidayTypes?: string[];
    items: StudioHoliday[];
  }> {
    const sp = new URLSearchParams();
    if (params?.status && params.status !== 'ALL') sp.set('status', params.status);
    if (params?.year) sp.set('year', String(params.year));
    if (params?.includeAll === false) sp.set('includeAll', 'false');
    const qs = sp.toString();
    const res = await apiClient.get(qs ? `/leaves/holidays?${qs}` : '/leaves/holidays');
    return res.data;
  },

  async createStudioHoliday(payload: {
    name: string;
    holidayType?: string;
    description?: string;
    startDate: string;
    endDate: string;
    dayPortion: LeaveDayPortion;
    publish: boolean;
  }) {
    const res = await apiClient.post('/leaves/holidays', payload);
    return res.data;
  },

  async updateStudioHoliday(
    holidayId: string,
    payload: {
      name: string;
      holidayType?: string;
      description?: string;
      startDate: string;
      endDate: string;
      dayPortion: LeaveDayPortion;
      publish: boolean;
      remarks?: string;
    }
  ) {
    const res = await apiClient.put(`/leaves/holidays/${holidayId}`, payload);
    return res.data;
  },

  async cancelStudioHoliday(holidayId: string, remarks: string) {
    const res = await apiClient.post(`/leaves/holidays/${holidayId}/cancel`, { remarks });
    return res.data;
  },

  async getHolidayAudit(holidayId: string): Promise<{ success: boolean; items: HolidayAuditEntry[] }> {
    const res = await apiClient.get(`/leaves/holidays/${holidayId}/audit`);
    return res.data;
  },

  async getWeeklyOffPolicy(): Promise<{
    success: boolean;
    weeklyOffDays: number[];
    policyRows: WeeklyOffPolicyRow[];
    canManageHolidays: boolean;
  }> {
    const res = await apiClient.get('/leaves/weekly-off-policy');
    return res.data;
  },

  async updateWeeklyOffPolicy(payload: { weeklyOffDays: number[]; policyLabel?: string }) {
    const res = await apiClient.put('/leaves/weekly-off-policy', payload);
    return res.data;
  },

  async getAttendanceConflicts(status?: string): Promise<{
    success: boolean;
    items: AttendanceLeaveConflict[];
    canResolveConflicts: boolean;
  }> {
    const qs = status && status !== 'ALL' ? `?status=${encodeURIComponent(status)}` : '';
    const res = await apiClient.get(`/leaves/conflicts${qs}`);
    return res.data;
  },

  async resolveAttendanceConflict(
    conflictId: string,
    status: 'RESOLVED' | 'DISMISSED',
    remarks: string
  ) {
    const res = await apiClient.put(`/leaves/conflicts/${conflictId}/resolve`, { status, remarks });
    return res.data;
  },
};
