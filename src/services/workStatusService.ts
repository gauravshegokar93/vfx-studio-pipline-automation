import { apiClient } from '@/services/apiClient';

export type WorkStatusCode = 'WORKING' | 'BREAK' | 'IDLE';

export interface ActiveWorkStatusSession {
  statusLogId: number;
  statusType: 'BREAK' | 'IDLE';
  statusLabel: string;
  workDate: string;
  startTime: string;
  elapsedSeconds: number;
  relatedTaskId: number | null;
  relatedTaskCode: string | null;
  relatedProjectId: number | null;
  relatedProjectName: string | null;
  notes: string | null;
}

export interface WorkStatusState {
  initialized: boolean;
  currentStatus: WorkStatusCode;
  statusLabel: 'Working' | 'On Break' | 'Idle';
  activeSession: ActiveWorkStatusSession | null;
  todayBreakSeconds: number;
  todayIdleSeconds: number;
  activeTaskTimer: {
    timeLogId: number;
    taskId: number;
    taskCode: string;
    taskName: string;
    projectId: number | null;
    projectCode: string | null;
    startTime: string;
    elapsedSeconds: number;
  } | null;
}

export interface WorkStatusMutationResponse extends WorkStatusState {
  success: boolean;
  message?: string;
  error?: string;
  alreadyWorking?: boolean;
  pausedTimers?: Array<{
    timeLogId: number;
    taskId: number;
    taskCode: string | null;
    projectId: number | null;
    hoursWorked: number;
  }>;
  closedSession?: {
    statusLogId: number;
    statusType: 'BREAK' | 'IDLE';
    statusLabel: string;
    durationSeconds: number;
  } | null;
}

export const workStatusService = {
  getMyStatus: async (): Promise<WorkStatusState | null> => {
    try {
      const res = await apiClient.get('/work-status/me');
      return res.data;
    } catch (err) {
      console.error('[workStatusService.getMyStatus] Error:', err);
      return null;
    }
  },

  startBreak: async (notes?: string): Promise<WorkStatusMutationResponse> => {
    try {
      const res = await apiClient.post('/work-status/break/start', notes ? { notes } : {});
      return res.data;
    } catch (err: any) {
      return {
        success: false,
        initialized: true,
        currentStatus: 'WORKING',
        statusLabel: 'Working',
        activeSession: err.response?.data?.activeSession || null,
        todayBreakSeconds: 0,
        todayIdleSeconds: 0,
        activeTaskTimer: null,
        error: err.response?.data?.error || 'BREAK_START_FAILED',
        message: err.response?.data?.message || err.message || 'Failed to start Break'
      };
    }
  },

  startIdle: async (notes?: string): Promise<WorkStatusMutationResponse> => {
    try {
      const res = await apiClient.post('/work-status/idle/start', notes ? { notes } : {});
      return res.data;
    } catch (err: any) {
      return {
        success: false,
        initialized: true,
        currentStatus: 'WORKING',
        statusLabel: 'Working',
        activeSession: err.response?.data?.activeSession || null,
        todayBreakSeconds: 0,
        todayIdleSeconds: 0,
        activeTaskTimer: null,
        error: err.response?.data?.error || 'IDLE_START_FAILED',
        message: err.response?.data?.message || err.message || 'Failed to start Idle'
      };
    }
  },

  resumeWork: async (): Promise<WorkStatusMutationResponse> => {
    try {
      const res = await apiClient.post('/work-status/resume', {});
      return res.data;
    } catch (err: any) {
      return {
        success: false,
        initialized: true,
        currentStatus: 'WORKING',
        statusLabel: 'Working',
        activeSession: null,
        todayBreakSeconds: 0,
        todayIdleSeconds: 0,
        activeTaskTimer: null,
        error: err.response?.data?.error || 'RESUME_FAILED',
        message: err.response?.data?.message || err.message || 'Failed to resume work'
      };
    }
  }
};
