import { Leave, LeaveFilterOptionsResponse, LeaveListParams, LeaveListResponse } from '@/lib/types';
import { apiClient } from './apiClient';

export const userService = {
  submitLeave: async (leave: any): Promise<boolean> => {
    try {
      await apiClient.post('/leaves', leave);
      return true;
    } catch (e) {
      console.error(e);
      return false;
    }
  },

  submitLeaveRequest: async (leave: {
    leaveType: string;
    fromDate: string;
    toDate: string;
    reason: string;
  }): Promise<{ success: boolean; message?: string; leaveId?: string; item?: Leave | null }> => {
    try {
      const res = await apiClient.post('/leaves', leave);
      return res.data;
    } catch (e: any) {
      throw new Error(e.response?.data?.message || 'Failed to submit leave request');
    }
  },

  getLeaves: async (): Promise<Leave[]> => {
    try {
      const res = await apiClient.get('/leaves');
      return res.data.items || [];
    } catch (e) {
      console.error(e);
      return [];
    }
  },

  getLeavesPaged: async (params: LeaveListParams = {}): Promise<LeaveListResponse> => {
    try {
      const searchParams = new URLSearchParams();
      if (params.scope) searchParams.set('scope', params.scope);
      if (params.status && params.status !== 'ALL') searchParams.set('status', params.status);
      if (params.leaveType && params.leaveType !== 'ALL') searchParams.set('leaveType', params.leaveType);
      if (params.departmentId && params.departmentId !== 'ALL') searchParams.set('departmentId', params.departmentId);
      if (params.userId && params.userId !== 'ALL') searchParams.set('userId', params.userId);
      if (params.search?.trim()) searchParams.set('search', params.search.trim());
      if (params.fromDate) searchParams.set('fromDate', params.fromDate);
      if (params.toDate) searchParams.set('toDate', params.toDate);
      if (params.page) searchParams.set('page', String(params.page));
      if (params.pageSize) searchParams.set('pageSize', String(params.pageSize));
      const qs = searchParams.toString();
      const res = await apiClient.get(qs ? `/leaves?${qs}` : '/leaves');
      return res.data;
    } catch (e: any) {
      throw new Error(e.response?.data?.message || 'Failed to load leave requests');
    }
  },

  getLeaveFilterOptions: async (): Promise<LeaveFilterOptionsResponse> => {
    try {
      const res = await apiClient.get('/leaves/filters');
      return res.data;
    } catch (e: any) {
      throw new Error(e.response?.data?.message || 'Failed to load leave filters');
    }
  },

  getLeaveById: async (id: string): Promise<Leave> => {
    try {
      const res = await apiClient.get(`/leaves/${id}`);
      return res.data.item;
    } catch (e: any) {
      throw new Error(e.response?.data?.message || 'Failed to load leave details');
    }
  },

  updateLeaveStatus: async (id: string, status: string, remarks?: string): Promise<boolean> => {
    try {
      await apiClient.put(`/leaves/${id}/status`, { status, remarks });
      return true;
    } catch (e) {
      console.error(e);
      return false;
    }
  },

  updateLeaveStatusWithResult: async (
    id: string,
    status: 'Approved' | 'Rejected' | 'Cancelled',
    remarks?: string
  ): Promise<{ success: boolean; message?: string; item?: Leave | null }> => {
    try {
      const res = await apiClient.put(`/leaves/${id}/status`, { status, remarks });
      return res.data;
    } catch (e: any) {
      throw new Error(e.response?.data?.message || 'Failed to update leave status');
    }
  },

  cancelLeaveRequest: async (
    id: string,
    remarks?: string
  ): Promise<{ success: boolean; message?: string; item?: Leave | null }> => {
    try {
      const res = await apiClient.post(`/leaves/${id}/cancel`, { remarks });
      return res.data;
    } catch (e: any) {
      throw new Error(e.response?.data?.message || 'Failed to cancel leave request');
    }
  },

  updateUserStatus: async (userId: string, isActive: boolean): Promise<{ success: boolean; message?: string }> => {
    try {
      const res = await apiClient.patch(`/users/${userId}/status`, { isActive });
      return res.data;
    } catch (e: any) {
      throw new Error(e.response?.data?.message || 'Failed to update user status');
    }
  },

  updateUser: async (userId: string, data: any): Promise<{ success: boolean; message?: string; user?: any }> => {
    try {
      const res = await apiClient.patch(`/users/${userId}`, data);
      return res.data;
    } catch (e: any) {
      throw new Error(e.response?.data?.message || 'Failed to update user');
    }
  },

  deleteUser: async (userId: string): Promise<{ success: boolean; message?: string }> => {
    try {
      const res = await apiClient.delete(`/users/${userId}`);
      return res.data;
    } catch (e: any) {
      const msg = e.response?.data?.message || 'Failed to delete user';
      const err: any = new Error(msg);
      err.status = e.response?.status;
      throw err;
    }
  },

  getReportingLeads: async (departmentId?: string, teamId?: string): Promise<any[]> => {
    try {
      let url = '/users/reporting-leads';
      const params: string[] = [];
      if (departmentId) params.push(`departmentId=${departmentId}`);
      if (teamId) params.push(`teamId=${teamId}`);
      if (params.length) url += '?' + params.join('&');
      const res = await apiClient.get(url);
      return res.data.items || [];
    } catch (e) {
      console.error('[getReportingLeads]', e);
      return [];
    }
  },

  getOrgHierarchy: async (): Promise<any> => {
    try {
      const res = await apiClient.get('/users/hierarchy');
      return res.data;
    } catch (e) {
      console.error('[getOrgHierarchy]', e);
      return { hierarchy: [] };
    }
  },

  getTeams: async (departmentId?: string): Promise<any[]> => {
    try {
      let url = '/teams';
      if (departmentId) url += `?departmentId=${departmentId}`;
      const res = await apiClient.get(url);
      return res.data.items || [];
    } catch (e) {
      console.error('[getTeams]', e);
      return [];
    }
  },

  createTeam: async (data: { teamName: string; departmentId: string; teamCode?: string }): Promise<any> => {
    try {
      const res = await apiClient.post('/teams', data);
      return res.data;
    } catch (e: any) {
      throw new Error(e.response?.data?.message || 'Failed to create team');
    }
  }
};
