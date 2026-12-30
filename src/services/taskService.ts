import { apiClient } from './apiClient';

export interface TaskItem {
  id: string | number;
  taskId: number;
  taskCode: string;
  taskName: string;
  shotId?: number;
  shotCode: string;
  sequenceCode?: string;
  reelId?: number;
  reelCode?: string;
  reelName?: string;
  projectId?: number;
  projectCode?: string;
  projectName?: string;
  workflowStageId?: number;
  stageId?: number;
  stageName?: string;
  stage?: string;
  departmentName?: string;
  estimatedHours: number | null;
  estimatedBid?: number | null;
  targetHours?: number;
  targetBid?: number;
  actualHours?: number;
  actualBid?: number;
  actualMinutes?: number;
  remainingHours?: number;
  remainingBid?: number;
  startDate?: string | null;
  dueDate?: string | null;
  priority?: string | null;
  priorityId?: number | null;
  status: string;
  statusId?: number | null;
  workflowStatus?: string | null;
  holdReason?: string | null;
  omitReason?: string | null;
  leadKbCount?: number;
  supKbCount?: number;
  legacyInternalKbCount?: number;
  internalKbCount?: number;
  clientKbCount?: number;
  assignedArtistId?: number | null;
  assignedArtist?: string | null;
  assignedDate?: string | null;
  remarks?: string | null;
  complexity?: string;
  assignmentsJson?: string;
  sessionCount?: number;
  hasActiveSession?: boolean;
  activeTimeLogId?: number | null;
  activeSessionStartTime?: string | null;
  activeElapsedSeconds?: number;
  isPaused?: boolean;
  progressPercent?: number;
  reworkRound?: number | null;
  reworkReason?: string | null;
  reworkRemarks?: string | null;
  reworkRequestedDate?: string | null;
}

export interface TaskDeleteDependencies {
  assignmentCount: number;
  assignmentHistoryCount: number;
  timeLogCount: number;
  loggedHours: number;
  reviewCount: number;
  reworkCount: number;
  historyCount: number;
  commentCount: number;
  attachmentCount: number;
  transferCount: number;
  workStatusLogCount: number;
  notificationCount: number;
}

export interface TaskDeletePreview {
  exists: boolean;
  isActive: boolean;
  isDeleted: boolean;
  taskId: number;
  taskCode: string;
  taskName: string;
  shotId: number;
  shotCode: string;
  projectId?: number | null;
  projectName: string;
  reelName: string;
  stageId?: number | null;
  stage: string;
  statusId: number | null;
  statusName: string;
  estimatedHours: number;
  estimatedBid: number;
  createdDate: string;
  creationSource: string;
  canDelete: boolean;
  blockingReasons: string[];
  dependencies: TaskDeleteDependencies;
}

export interface ActiveTaskSession {
  timeLogId: number | null;
  taskId: number;
  taskCode: string;
  taskName: string;
  shotCode?: string | null;
  projectId?: number | null;
  projectName?: string | null;
  startTime: string;
  elapsedSeconds: number;
}

export interface DailyWorkLimitSummary {
  limitSeconds: number;
  limitHours: number;
  workingSeconds?: number;
  workingHours?: number;
  workingDisplay?: string;
  idleSeconds?: number;
  idleHours?: number;
  idleDisplay?: string;
  breakSeconds?: number;
  breakHours?: number;
  breakDisplay?: string;
  totalSeconds?: number;
  usedSeconds: number;
  usedHours: number;
  remainingSeconds: number;
  remainingHours: number;
  utilizationPercent: number;
  limitReached: boolean;
  roleEnforced: boolean;
  workDate: string;
  timezone: string;
  shiftStartTime: string;
  nextResetAt: string;
  nextResetDisplay: string;
  usedDisplay: string;
  limitDisplay: string;
  remainingDisplay: string;
  autoPausedTask?: {
    timeLogId: number;
    taskId: number;
    taskCode: string;
    taskName: string;
    startTime: string;
    endTime: string;
    hoursWorked: number;
  } | null;
}

export interface UserItem {
  id: number;
  userId: number;
  fullName: string;
  employeeCode: string;
  email: string;
  roleId: number;
  roleName: string;
  homeDepartmentId?: number;
  departmentName?: string;
  homeTeamId?: number;
  teamName?: string;
  isActive: boolean;
}

export interface DepartmentItem {
  id: number;
  name: string;
}

export interface AssignmentPayload {
  taskId: number;
  userId: number;
  targetBid?: number;
  targetHours?: number;
  remarks?: string;
}

export interface AssignmentHistoryItem {
  assignmentId: number;
  taskId: number;
  assignedToUserId: number;
  assignedArtistName: string;
  assignedByUserId: number;
  assignedByName: string;
  assignmentType: string;
  assignedDate: string;
  dueDate?: string | null;
  estimatedHours?: number | null;
  priority?: string | null;
  status?: string | null;
  remarks?: string | null;
}

export interface WorkloadResponse {
  success: boolean;
  artistId: number;
  artistName: string;
  allocatedHours: number;
  assignedTaskCount: number;
}

export interface DepartmentProgressItem {
  stageId: number;
  department: string;
  stageName: string;
  totalTasks: number;
  unassigned: number;
  assigned: number;
  inProgress: number;
  review: number;
  rework: number;
  completed: number;
  completionRate: number;
  estimatedHours: number;
  targetHours: number;
  actualHours: number;
  estimatedBid: number;
  targetBid: number;
  actualBid: number;
  remainingBid: number;
}

export interface ArtistWorkloadReportItem {
  artist: UserItem;
  taskCount: number;
  activeTaskCount: number;
  assignedCount: number;
  inProgressCount: number;
  reviewCount: number;
  reworkCount: number;
  completedCount: number;
  overdueCount: number;
  reviewSubmissions?: number;
  historicalReworkCount?: number;
  taskComplexities: string;
  allocatedBids: number;
  targetBid: number;
  actualBid: number;
  remainingBid: number;
  estimatedHours?: number;
  targetHours?: number;
  actualHours?: number;
}

export interface OverdueTaskItem {
  taskId: number;
  taskCode: string;
  taskName: string;
  projectId?: number;
  projectName?: string;
  shotCode: string;
  stageName: string;
  status: string;
  dueDate: string;
  assignedArtist?: string | null;
  assignedArtistId?: number | null;
  estimatedHours: number | null;
  estimatedBid: number | null;
  targetHours?: number;
  targetBid?: number;
  actualHours?: number;
  actualBid?: number;
  remainingBid?: number;
}

export interface TimeLogPayload {
  taskId: number;
  userId?: number;
  workDate?: string;
  hoursWorked: number;
  remarks?: string;
  startTime?: string;
  endTime?: string;
}

export interface TimeLogItem {
  timeLogId: number;
  id: number;
  taskId: number;
  userId: number;
  userName?: string;
  artistName?: string;
  workDate?: string;
  startTime?: string;
  endTime?: string;
  hoursWorked: number;
  totalMinutes?: number;
  remarks?: string;
  createdDate?: string;
}

export interface ActiveSessionInfo {
  timeLogId: number;
  userId: number;
  startTime: string;
  elapsedSeconds: number;
}

export interface TaskTimeSummary {
  success: boolean;
  taskId: number;
  estimatedHours: number | null;
  estimatedBid: number | null;
  targetHours: number;
  targetBid: number;
  actualWorkedHours: number;
  actualWorkedMinutes: number;
  remainingHours: number;
  sessionCount: number;
  activeSession: ActiveSessionInfo | null;
}

export interface DepartmentQueueReelOption {
  id: number;
  projectId: number;
  reelName: string;
}

export interface DepartmentQueueBatchOption {
  value: string;
  label: string;
  batchCode: string | null;
  importBatchId: number;
  batchNo: string;
  batchName: string;
}

export interface DepartmentQueueWithOptionsResponse {
  items: TaskItem[];
  filterOptions: {
    reels: DepartmentQueueReelOption[];
    batches: DepartmentQueueBatchOption[];
  };
}

export const taskService = {
  getAllTasks: async (params?: { shotId?: number; projectId?: string; stageId?: string; statusId?: string; artistId?: string; search?: string }): Promise<TaskItem[]> => {
    try {
      const res = await apiClient.get('/tasks', { params });
      return res.data.items || [];
    } catch (err) {
      console.error('[taskService.getAllTasks] Error:', err);
      return [];
    }
  },

  getDepartmentQueue: async (stageId: string | number, params?: { projectId?: string; reelId?: string; batch?: string; statusId?: string; artistId?: string; search?: string }): Promise<TaskItem[]> => {
    try {
      const res = await apiClient.get(`/tasks/department-queue/${stageId}`, { params });
      return res.data.items || [];
    } catch (err) {
      console.error('[taskService.getDepartmentQueue] Error:', err);
      return [];
    }
  },

  getDepartmentQueueWithOptions: async (
    stageId: string | number,
    params?: { projectId?: string; reelId?: string; batch?: string; statusId?: string; artistId?: string; search?: string },
    signal?: AbortSignal
  ): Promise<DepartmentQueueWithOptionsResponse> => {
    const res = await apiClient.get(`/tasks/department-queue/${stageId}`, { params, signal });
    return {
      items: res.data?.items || [],
      filterOptions: res.data?.filterOptions || { reels: [], batches: [] }
    };
  },

  getByArtist: async (artistId: number | string, filters?: { startDate?: string; endDate?: string }): Promise<TaskItem[]> => {
    try {
      const params: Record<string, string> = {};
      if (filters?.startDate) params.startDate = filters.startDate;
      if (filters?.endDate) params.endDate = filters.endDate;
      const res = await apiClient.get(`/tasks/artist/${artistId}`, { params });
      return res.data.items || [];
    } catch (err) {
      console.error('[taskService.getByArtist] Error:', err);
      return [];
    }
  },

  getArtistWorkbenchData: async (
    artistId: number | string,
    filters?: { startDate?: string; endDate?: string }
  ): Promise<{
    items: TaskItem[];
    activeTask: ActiveTaskSession | null;
    dailyLimit: DailyWorkLimitSummary | null;
    todayLeave: any | null;
    todayHoliday: any | null;
  }> => {
    try {
      const params: Record<string, string> = {};
      if (filters?.startDate) params.startDate = filters.startDate;
      if (filters?.endDate) params.endDate = filters.endDate;
      const res = await apiClient.get(`/tasks/artist/${artistId}`, { params });
      return {
        items: res.data?.items || [],
        activeTask: res.data?.activeTask || null,
        dailyLimit: res.data?.dailyLimit || null,
        todayLeave: res.data?.todayLeave || null,
        todayHoliday: res.data?.todayHoliday || null,
      };
    } catch (err) {
      console.error('[taskService.getArtistWorkbenchData] Error:', err);
      return { items: [], activeTask: null, dailyLimit: null, todayLeave: null, todayHoliday: null };
    }
  },

  async assignTask(payload: AssignmentPayload) {
    try {
      const response = await apiClient.post('/assignments', payload);
      return response.data;
    } catch (err: any) {
      console.error('[taskService] assignTask error:', err);
      const message = err.response?.data?.message || err.message || 'Failed to assign task';
      throw new Error(message);
    }
  },

  async unassignTask(assignmentId: number) {
    try {
      const response = await apiClient.delete(`/assignments/${assignmentId}`);
      return response.data;
    } catch (err: any) {
      console.error('[taskService] unassignTask error:', err);
      const message = err.response?.data?.message || err.message || 'Failed to unassign task';
      throw new Error(message);
    }
  },

  async reassignRemainingBid(assignmentId: number, newUserId: number) {
    try {
      const response = await apiClient.post(`/assignments/${assignmentId}/reassign`, { newUserId });
      return response.data;
    } catch (err: any) {
      console.error('[taskService] reassignRemainingBid error:', err);
      const message = err.response?.data?.message || err.message || 'Failed to reassign remaining bid';
      throw new Error(message);
    }
  },

  async completeZeroBidAssignment(assignmentId: number, payload?: { taskId?: number; remarks?: string }) {
    try {
      const response = await apiClient.post(`/assignments/${assignmentId}/complete-zero-bid`, payload || {});
      return response.data;
    } catch (err: any) {
      console.error('[taskService] completeZeroBidAssignment error:', err);
      const message = err.response?.data?.message || err.message || 'Failed to mark zero-Bid assignment as Completed';
      throw new Error(message);
    }
  },

  async completeUnassignedTask(taskId: number, payload?: { remarks?: string }) {
    try {
      const response = await apiClient.post(`/tasks/${taskId}/complete-unassigned`, payload || {});
      return response.data;
    } catch (err: any) {
      console.error('[taskService] completeUnassignedTask error:', err);
      const message = err.response?.data?.message || err.message || 'Failed to mark unassigned task as Completed';
      throw new Error(message);
    }
  },

  async getTaskDeletePreview(taskId: number | string): Promise<TaskDeletePreview> {
    try {
      const response = await apiClient.get(`/tasks/${taskId}/delete-preview`);
      return response.data?.data;
    } catch (err: any) {
      const message = err.response?.data?.message || err.message || 'Failed to verify task dependencies';
      throw new Error(message);
    }
  },

  async deleteTask(taskId: number | string, reason: string) {
    try {
      const response = await apiClient.delete(`/tasks/${taskId}`, { data: { reason } });
      return response.data;
    } catch (err: any) {
      const message = err.response?.data?.message || err.message || 'Failed to delete task';
      throw new Error(message);
    }
  },

  async adjustTarget(taskId: number, payload: { userId?: number; targetBid?: number; targetHours?: number; remarks?: string }) {
    try {
      const response = await apiClient.put(`/assignments/${taskId}/target`, payload);
      return response.data;
    } catch (err: any) {
      console.error('[taskService] adjustTarget error:', err);
      const message = err.response?.data?.message || err.message || 'Failed to adjust target';
      throw new Error(message);
    }
  },

  createTask: async (payload: any): Promise<{ success: boolean; message: string; taskId?: number }> => {
    try {
      const res = await apiClient.post('/tasks', payload);
      return { success: true, message: res.data.message || 'Task created successfully', taskId: res.data.taskId };
    } catch (err: any) {
      const message = err.response?.data?.message || err.message || 'Failed to create task';
      return { success: false, message };
    }
  },

  getEligibleArtists: async (taskId: number | string): Promise<any[]> => {
    try {
      const res = await apiClient.get(`/assignments/eligible-artists?taskId=${taskId}`);
      return res.data.items || [];
    } catch (err) {
      console.error('[taskService.getEligibleArtists] Error:', err);
      return [];
    }
  },

  getAssignmentHistory: async (taskId: number | string): Promise<AssignmentHistoryItem[]> => {
    try {
      const res = await apiClient.get(`/assignments/history/${taskId}`);
      return res.data.items || [];
    } catch (err) {
      console.error('[taskService.getAssignmentHistory] Error:', err);
      return [];
    }
  },

  getArtistWorkload: async (artistId: number | string): Promise<WorkloadResponse | null> => {
    try {
      const res = await apiClient.get(`/assignments/workload/${artistId}`);
      return res.data;
    } catch (err) {
      console.error('[taskService.getArtistWorkload] Error:', err);
      return null;
    }
  },

  getDepartmentProgressReport: async (params?: { projectId?: string; dateRange?: string; startDate?: string; endDate?: string }): Promise<DepartmentProgressItem[]> => {
    try {
      const res = await apiClient.get('/reports/department-progress', { params });
      return res.data.items || [];
    } catch (err) {
      console.error('[taskService.getDepartmentProgressReport] Error:', err);
      return [];
    }
  },

  getDepartmentProgressWithMeta: async (params?: { projectId?: string; dateRange?: string; startDate?: string; endDate?: string }): Promise<{
    items: DepartmentProgressItem[];
    projectsList: { id: string; projectCode: string; projectName: string }[];
    scope?: string;
    authorizedDepartment?: string;
  }> => {
    const res = await apiClient.get('/reports/department-progress', { params });
    return {
      items: res.data?.items || [],
      projectsList: res.data?.projectsList || [],
      scope: res.data?.scope,
      authorizedDepartment: res.data?.authorizedDepartment,
    };
  },

  getArtistWorkloadReport: async (params?: { departmentId?: string; searchQuery?: string }): Promise<ArtistWorkloadReportItem[]> => {
    try {
      const res = await apiClient.get('/reports/artist-workload', { params });
      return res.data.items || [];
    } catch (err) {
      console.error('[taskService.getArtistWorkloadReport] Error:', err);
      return [];
    }
  },

  getOverdueTasks: async (params?: { projectId?: string; stageId?: string }): Promise<OverdueTaskItem[]> => {
    try {
      const res = await apiClient.get('/reports/overdue-tasks', { params });
      return res.data.items || [];
    } catch (err) {
      console.error('[taskService.getOverdueTasks] Error:', err);
      return [];
    }
  },

  getById: async (id: string | number): Promise<TaskItem | null> => {
    try {
      const res = await apiClient.get(`/tasks/${id}`);
      if (res.data && res.data.item) {
        return res.data.item;
      }
      const parsedId = parseInt(String(id), 10);
      const allTasks = await taskService.getAllTasks();
      return allTasks.find(t => t.taskId === parsedId || String(t.id) === String(id)) || null;
    } catch {
      const parsedId = parseInt(String(id), 10);
      const allTasks = await taskService.getAllTasks();
      return allTasks.find(t => t.taskId === parsedId || String(t.id) === String(id)) || null;
    }
  },

  getTimeLogs: async (taskId: string | number): Promise<TimeLogItem[]> => {
    try {
      const res = await apiClient.get(`/time-logs/task/${taskId}`);
      return res.data.items || [];
    } catch (err) {
      console.error('[taskService.getTimeLogs] Error:', err);
      return [];
    }
  },

  getTaskTimeSummary: async (taskId: string | number, userId?: string | number): Promise<TaskTimeSummary | null> => {
    try {
      const url = userId ? `/time-logs/task/${taskId}/summary?userId=${userId}` : `/time-logs/task/${taskId}/summary`;
      const res = await apiClient.get(url);
      return res.data;
    } catch (err) {
      console.error('[taskService.getTaskTimeSummary] Error:', err);
      return null;
    }
  },

  startWorkSession: async (taskId: number | string): Promise<{ success: boolean; error?: string; message?: string; activeSession?: any; activeTask?: ActiveTaskSession; dailyLimit?: DailyWorkLimitSummary; timeLog?: any }> => {
    try {
      const res = await apiClient.post('/time-logs/start', { taskId: Number(taskId) });
      return { success: true, message: res.data.message, timeLog: res.data.timeLog, dailyLimit: res.data.dailyLimit };
    } catch (err: any) {
      const error = err.response?.data?.error || 'START_FAILED';
      const message = err.response?.data?.message || err.message || 'Failed to start session';
      const activeSession = err.response?.data?.activeSession;
      const activeTask = err.response?.data?.activeTask;
      const dailyLimit = err.response?.data?.dailyLimit;
      return { success: false, error, message, activeSession, activeTask, dailyLimit };
    }
  },

  getDailyWorkStatus: async (): Promise<DailyWorkLimitSummary | null> => {
    try {
      const res = await apiClient.get('/time-logs/daily-status');
      return res.data?.dailyLimit || null;
    } catch (err) {
      console.error('[taskService.getDailyWorkStatus] Error:', err);
      return null;
    }
  },

  enforceDailyLimit: async (): Promise<DailyWorkLimitSummary | null> => {
    try {
      const res = await apiClient.post('/time-logs/enforce-daily-limit');
      return res.data?.dailyLimit || null;
    } catch (err) {
      console.error('[taskService.enforceDailyLimit] Error:', err);
      return null;
    }
  },

  getActiveWorkSession: async (): Promise<ActiveTaskSession | null> => {
    try {
      const res = await apiClient.get('/time-logs/active');
      return res.data?.activeTask || null;
    } catch (err) {
      console.error('[taskService.getActiveWorkSession] Error:', err);
      return null;
    }
  },

  stopWorkSession: async (taskId: number | string, timeLogId?: number | string): Promise<{ success: boolean; error?: string; message?: string; timeLog?: any }> => {
    try {
      const payload: { taskId: number; timeLogId?: number } = { taskId: Number(taskId) };
      if (timeLogId !== undefined && timeLogId !== null && !isNaN(Number(timeLogId))) {
        payload.timeLogId = Number(timeLogId);
      }
      const res = await apiClient.post('/time-logs/stop', payload);
      return { success: true, message: res.data.message, timeLog: res.data.timeLog };
    } catch (err: any) {
      const error = err.response?.data?.error || 'STOP_FAILED';
      const message = err.response?.data?.message || err.message || 'Failed to stop session';
      return { success: false, error, message };
    }
  },

  createTimeLog: async (payload: TimeLogPayload): Promise<{ success: boolean; message: string; error?: string; timeLog?: any }> => {
    try {
      const res = await apiClient.post('/time-logs', payload);
      return { success: true, message: res.data.message || 'Time log recorded successfully', timeLog: res.data.timeLog };
    } catch (err: any) {
      const error = err.response?.data?.error || 'LOG_FAILED';
      const message = err.response?.data?.message || err.message || 'Failed to record time log';
      return { success: false, error, message };
    }
  },

  getVersions: async (taskId?: string | number): Promise<any[]> => {
    return [];
  },

  getUsers: async (): Promise<UserItem[]> => {
    try {
      const res = await apiClient.get('/users');
      return res.data.items || res.data || [];
    } catch (err) {
      console.error('[taskService.getUsers] Error:', err);
      return [];
    }
  },

  getDepartments: async (): Promise<DepartmentItem[]> => {
    try {
      const res = await apiClient.get('/departments');
      return res.data.items || [];
    } catch (err) {
      console.error('[taskService.getDepartments] Error:', err);
      return [];
    }
  },

  submitTaskForReview: async (taskId: number | string, remarks?: string): Promise<{ success: boolean; message: string; error?: string; reviewId?: number; statusId?: number }> => {
    try {
      const res = await apiClient.post(`/tasks/${taskId}/submit-review`, { remarks });
      return { success: true, message: res.data.message, reviewId: res.data.reviewId, statusId: res.data.statusId };
    } catch (err: any) {
      const error = err.response?.data?.error || 'SUBMIT_FAILED';
      const message = err.response?.data?.message || err.message || 'Failed to submit task for review';
      return { success: false, error, message };
    }
  },

  getReviewQueue: async (stageId?: string): Promise<TaskReviewQueueItem[] & { department?: string; isStudioManagement?: boolean; stageId?: number | null }> => {
    try {
      const url = stageId && stageId !== 'all' ? `/reviews/queue?stageId=${stageId}` : '/reviews/queue';
      const res = await apiClient.get(url);
      const tasks = res.data.tasks || [];
      return Object.assign(tasks, {
        department: res.data.department,
        isStudioManagement: res.data.isStudioManagement,
        stageId: res.data.stageId
      });
    } catch (err) {
      console.error('[taskService.getReviewQueue] Error:', err);
      return Object.assign([], { department: undefined, isStudioManagement: false, stageId: null });
    }
  },

  getTaskReviewHistory: async (taskId: number | string): Promise<{ reviews: TaskReviewItem[]; reworks: TaskReworkItem[] }> => {
    try {
      const res = await apiClient.get(`/tasks/${taskId}/reviews`);
      return { reviews: res.data.reviews || [], reworks: res.data.reworks || [] };
    } catch (err) {
      console.error('[taskService.getTaskReviewHistory] Error:', err);
      return { reviews: [], reworks: [] };
    }
  },

  approveReview: async (reviewId: number | string, rating?: number, remarks?: string): Promise<{ success: boolean; message: string; error?: string; statusId?: number }> => {
    try {
      const res = await apiClient.post(`/reviews/${reviewId}/approve`, { rating, remarks });
      return { success: true, message: res.data.message, statusId: res.data.statusId };
    } catch (err: any) {
      const error = err.response?.data?.error || 'APPROVE_FAILED';
      const message = err.response?.data?.message || err.message || 'Failed to approve review';
      return { success: false, error, message };
    }
  },

  requestRework: async (reviewId: number | string, reason: string, reviewerRemarks?: string): Promise<{ success: boolean; message: string; error?: string; statusId?: number; reworkRound?: number }> => {
    try {
      const res = await apiClient.post(`/reviews/${reviewId}/rework`, { reason, reviewerRemarks });
      return { success: true, message: res.data.message, statusId: res.data.statusId, reworkRound: res.data.reworkRound };
    } catch (err: any) {
      const error = err.response?.data?.error || 'REWORK_FAILED';
      const message = err.response?.data?.message || err.message || 'Failed to request rework';
      return { success: false, error, message };
    }
  },

  getTimeline: async (taskId: number | string): Promise<any[]> => {
    try {
      const res = await apiClient.get(`/tasks/${taskId}/timeline`);
      return res.data.items || [];
    } catch (err) {
      console.error('[taskService.getTimeline] Error:', err);
      return [];
    }
  },

  reopenForClientRevision: async (taskId: number | string): Promise<{ success: boolean; message: string; error?: string; statusId?: number }> => {
    try {
      const res = await apiClient.post(`/tasks/${taskId}/client-revision`);
      return { success: true, message: res.data.message, statusId: res.data.statusId };
    } catch (err: any) {
      const error = err.response?.data?.error || 'REOPEN_FAILED';
      const message = err.response?.data?.message || err.message || 'Failed to reopen task for client revision';
      return { success: false, error, message };
    }
  },

  getUnifiedReviewQueue: async (params?: {
    stageFilter?: string;
    stageId?: string | number;
    projectId?: string | number;
    search?: string;
  }): Promise<UnifiedReviewQueueResponse> => {
    const res = await apiClient.get('/reviews/queue', { params });
    return res.data;
  },

  transitionWorkflow: async (payload: {
    action: string;
    assignmentId?: number | null;
    taskId?: number | null;
    targetAssignmentIds?: number[];
    reason?: string;
    remarks?: string;
    rating?: number | null;
    clientId?: number | null;
    versionLabel?: string;
    deliveryReference?: string;
    startTimer?: boolean;
  }): Promise<{
    success: boolean;
    message: string;
    action?: string;
    taskId?: number;
    assignmentId?: number | null;
    newWorkflowStatus?: string;
    previousWorkflowStatus?: string;
    clientSubmissionId?: number | null;
  }> => {
    try {
      const res = await apiClient.post('/reviews/workflow/transition', payload);
      return res.data;
    } catch (err: any) {
      return {
        success: false,
        message: err?.response?.data?.message || err?.message || 'Workflow action failed',
      };
    }
  },

  getInlineClients: async (): Promise<InlineClientItem[]> => {
    try {
      const res = await apiClient.get('/reviews/clients');
      return res.data?.clients || res.data?.items || [];
    } catch (err) {
      console.error('[taskService.getInlineClients] Error:', err);
      return [];
    }
  },

  createInlineClient: async (payload: {
    clientName: string;
    contactPerson?: string;
    email?: string;
    phone?: string;
  }): Promise<{ success: boolean; message?: string; item?: InlineClientItem }> => {
    try {
      const res = await apiClient.post('/reviews/clients', payload);
      return {
        success: Boolean(res.data?.success),
        message: res.data?.message,
        item: res.data?.client || res.data?.item,
      };
    } catch (err: any) {
      return {
        success: false,
        message: err?.response?.data?.message || err?.message || 'Failed to create client',
      };
    }
  },

  getTaskKbHistory: async (taskId: number | string): Promise<TaskKbHistoryResponse | null> => {
    try {
      const res = await apiClient.get(`/tasks/${taskId}/kb-history`);
      return res.data;
    } catch (err) {
      console.error('[taskService.getTaskKbHistory] Error:', err);
      return null;
    }
  }
};

export interface InlineClientItem {
  clientId: number;
  clientName: string;
  clientCode?: string | null;
  contactPerson?: string | null;
  email?: string | null;
  phone?: string | null;
}

export interface UnifiedReviewQueueAssignment {
  assignmentId: number;
  userId: number;
  artistName: string;
  targetHours: number;
  targetBid: number;
  statusId: number;
  workflowStatus: string;
  holdReason?: string | null;
  omitReason?: string | null;
}

export interface UnifiedReviewQueueItem {
  assignmentId: number | null;
  taskId: number;
  taskCode: string;
  taskName: string;
  shotId: number;
  shotCode: string;
  reel?: string | null;
  sequence?: string | null;
  projectId: number;
  projectCode?: string | null;
  projectName: string;
  stageId: number;
  stageName: string;
  assignedUserId?: number | null;
  assignedArtistName?: string | null;
  leadNames?: string | null;
  statusId: number;
  statusName: string;
  workflowStatus: string;
  previousWorkflowStatus?: string | null;
  holdReason?: string | null;
  omitReason?: string | null;
  estimatedHours?: number | null;
  estimatedBid?: number | null;
  targetHours: number;
  targetBid: number;
  actualWorkedHours: number;
  actualWorkedBid: number;
  leadKbCount: number;
  supKbCount: number;
  legacyInternalKbCount: number;
  internalKbCount: number;
  clientKbCount: number;
  reviewId?: number | null;
  submissionDate?: string | null;
  submissionRemarks?: string | null;
  latestReviewerName?: string | null;
  latestReviewStatus?: string | null;
  latestClientSubmissionId?: number | null;
  latestClientId?: number | null;
  latestClientName?: string | null;
  latestVersionLabel?: string | null;
  latestClientStatus?: string | null;
  taskAssignments: UnifiedReviewQueueAssignment[];
  availableActions: string[];
}

export interface UnifiedReviewQueueResponse {
  success: boolean;
  count: number;
  items: UnifiedReviewQueueItem[];
  tasks: UnifiedReviewQueueItem[];
  department?: string | null;
  stageId?: number | null;
  isStudioManagement?: boolean;
  roleContext?: {
    userId: number;
    fullName?: string;
    roleName: string;
    stageId?: number | null;
    isSuperAdmin?: boolean;
    isProduction?: boolean;
    isSupervisorQc?: boolean;
    isLead?: boolean;
    isArtist?: boolean;
  };
}

export interface TaskKbHistoryEvent {
  reworkId: number;
  taskId: number;
  shotId?: number | null;
  assignmentId?: number | null;
  artistUserId?: number | null;
  artistName?: string | null;
  requestedBy?: number | null;
  issuedByName?: string | null;
  issuedByRole?: string | null;
  kbSource: string;
  reworkRound: number;
  reason: string;
  reviewerRemarks?: string | null;
  previousStatus?: string | null;
  newStatus?: string | null;
  clientSubmissionId?: number | null;
  isCompleted: boolean;
  requestedDate?: string | null;
  completedDate?: string | null;
}

export interface TaskKbHistoryResponse {
  success: boolean;
  task: {
    taskId: number;
    taskCode: string;
    taskName: string;
    shotId: number;
    shotCode: string;
    projectName: string;
    departmentName: string;
    workflowStatus: string;
    holdReason?: string | null;
    omitReason?: string | null;
  };
  summary: {
    leadKbCount: number;
    supKbCount: number;
    legacyInternalKbCount: number;
    totalInternalKbCount: number;
    clientKbCount: number;
  };
  events: TaskKbHistoryEvent[];
  reviews: Array<{
    reviewId: number;
    assignmentId?: number | null;
    reviewStage?: string | null;
    reviewStatus: string;
    reviewerName?: string | null;
    artistName?: string | null;
    rating?: number | null;
    remarks?: string | null;
    reviewDate?: string | null;
    previousWorkflowStatus?: string | null;
    newWorkflowStatus?: string | null;
  }>;
  clientSubmissions: Array<{
    submissionId: number;
    clientId?: number | null;
    clientName?: string | null;
    versionLabel?: string | null;
    deliveryReference?: string | null;
    clientStatus: string;
    submittedDate?: string | null;
    reviewedDate?: string | null;
    feedbackRemarks?: string | null;
  }>;
  workflowAudit: Array<{
    auditId: number;
    assignmentId?: number | null;
    actionName: string;
    previousStatus?: string | null;
    newStatus: string;
    actorName?: string | null;
    actorRole?: string | null;
    remarks?: string | null;
    actionAt?: string | null;
  }>;
}

export interface TaskReviewItem {
  reviewId: number;
  taskId: number;
  reviewerId?: number | null;
  reviewerName?: string | null;
  artistName?: string | null;
  reviewDate?: string | null;
  reviewStatus: string;
  rating?: number | null;
  remarks?: string | null;
}

export interface TaskReworkItem {
  reworkId: number;
  taskId: number;
  requestedBy?: number | null;
  requestedByName?: string | null;
  requestedDate?: string | null;
  reason: string;
  reviewId?: number | null;
  assignedToUserId?: number | null;
  assignedToUserName?: string | null;
  assignedByUserId?: number | null;
  reworkRound: number;
  previousWorkedMinutes: number;
  additionalWorkedMinutes: number;
  totalWorkedMinutes: number;
  reviewerRemarks?: string | null;
  isCompleted: boolean;
  createdDate?: string | null;
}

export interface TaskReviewQueueItem {
  taskId: number;
  taskCode: string;
  taskName: string;
  estimatedHours: number | null;
  estimatedBid: number | null;
  targetHours: number;
  targetBid: number;
  statusId: number;
  statusName: string;
  stageId?: number;
  stageName?: string;
  assignedUserId?: number;
  assignedArtistName?: string;
  assignedArtistEmail?: string;
  shotId?: number;
  shotCode?: string;
  reel?: string;
  sequence?: string;
  projectId?: number;
  projectName?: string;
  reviewId?: number;
  submissionDate?: string;
  submissionRemarks?: string;
  actualWorkedHours: number;
  actualWorkedBid: number;
}
