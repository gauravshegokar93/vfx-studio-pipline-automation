import { apiClient } from '@/services/apiClient';

export interface MonitoringOverviewFilters {
  departmentId?: string;
  artistId?: string;
  projectId?: string;
  startDate?: string;
  endDate?: string;
  loginStatus?: string;
  workStatus?: string;
  taskStatus?: string;
  includeInactive?: string;
  search?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface ArtistMonitoringRow {
  userId: number;
  employeeCode: string;
  fullName: string;
  email: string;
  departmentId: number | null;
  departmentName: string;
  isActive: boolean;
  isOnline: boolean;
  firstLoginAt: string | null;
  lastActivityAt: string | null;
  lastLogoutAt: string | null;
  totalLoginSeconds: number;
  sessionCount: number;
  activeTabCount: number;
  totalAssignments: number;
  uniqueTasks: number;
  completedTasks: number;
  inProgressTasks: number;
  reviewTasks: number;
  reworkTasks: number;
  pendingTasks: number;
  activeAssignments: number;
  estimatedBid: number;
  targetBid: number;
  utilizedBid: number;
  remainingBid: number;
  utilizationPercent: number;
  completionPercent: number;
  actualWorkingHours: number;
  todayWorkingHours: number;
  timeLogCount: number;
  hasActiveTimer: boolean;
  activeTimer: {
    taskId: number;
    taskCode: string;
    startTime: string;
  } | null;
  workStatus?: 'Working' | 'On Break' | 'Idle' | 'Offline';
  workStatusCode?: 'WORKING' | 'BREAK' | 'IDLE' | 'OFFLINE';
  workStatusStartedAt?: string | null;
  workStatusDurationSeconds?: number;
  todayBreakSeconds?: number;
  todayIdleSeconds?: number;
}

export interface MonitoringOverviewResponse {
  success: boolean;
  scope: {
    isStudioWide: boolean;
    departmentId: number | null;
    departmentName: string;
  };
  config: {
    heartbeatIntervalSec: number;
    staleTimeoutSec: number;
  };
  kpis: {
    totalArtists: number;
    onlineArtists: number;
    offlineArtists: number;
    workingArtists?: number;
    onBreakArtists?: number;
    idleArtists?: number;
    totalTodayBreakSeconds?: number;
    totalTodayIdleSeconds?: number;
    totalTasksAssigned: number;
    totalUniqueTasks: number;
    completedTasks: number;
    inProgressTasks: number;
    reviewTasks: number;
    reworkTasks: number;
    pendingTasks: number;
    totalEstimatedBid: number;
    totalTargetBid: number;
    totalUtilizedBid: number;
    remainingBid: number;
    totalActualWorkingHours: number;
  };
  filters: {
    departments: { id: number; name: string; code: string }[];
    projects: { id: number; projectCode: string; projectName: string }[];
  };
  items: ArtistMonitoringRow[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

export interface ArtistDetailResponse {
  success: boolean;
  profile: {
    userId: number;
    employeeCode: string;
    fullName: string;
    email: string;
    departmentId: number | null;
    departmentName: string;
    roleName: string;
    isActive: boolean;
    joiningDate: string | null;
  };
  attendance: {
    isOnline: boolean;
    activeTabCount: number;
    todayDate: string;
    firstLoginAt: string | null;
    lastActivityAt: string | null;
    lastLogoutAt: string | null;
    totalLoginSecondsToday: number;
    sessionHistory: {
      loginHistoryId: number;
      loginDateTime: string;
      logoutDateTime: string | null;
      loginStatus: string;
      ipAddress: string;
      browserName: string;
      durationSeconds: number;
    }[];
    dailyHistory: {
      date: string;
      firstLoginAt: string;
      lastLogoutAt: string | null;
      sessionCount: number;
      totalLoginSeconds: number;
    }[];
  };
  taskStats: {
    totalAssignments: number;
    uniqueTasks: number;
    completed: number;
    inProgress: number;
    review: number;
    rework: number;
    pending: number;
    activeAssignments: number;
  };
  bidSummary: {
    estimatedBid: number;
    targetBid: number;
    utilizedBid: number;
    remainingBid: number;
    utilizationPercent: number;
    completionPercent: number;
  };
  timeTracking: {
    totalActualHours: number;
    todayWorkingHours: number;
    timeLogCount: number;
    activeTimer: {
      timeLogId: number;
      taskId: number;
      taskCode: string;
      startTime: string;
      elapsedHours: number;
    } | null;
    taskBreakdown: {
      assignmentId: number;
      taskId: number;
      taskCode: string;
      taskName: string;
      shotCode: string;
      projectName: string;
      stageName: string;
      statusId: number;
      statusName: string;
      estimatedBid: number;
      targetBid: number;
      utilizedBid: number;
      remainingBid: number;
      actualHours: number;
      todayHours: number;
      timeLogCount: number;
      hasActiveTimer: boolean;
    }[];
    recentLogs: {
      timeLogId: number;
      taskId: number;
      taskCode: string;
      workDate: string;
      startTime: string;
      endTime: string | null;
      hoursWorked: number;
      remarks: string | null;
      isActive: boolean;
    }[];
  };
  projectPerformance: {
    projectId: number | null;
    projectCode: string;
    projectName: string;
    totalAssignments: number;
    completed: number;
    inProgress: number;
    review: number;
    rework: number;
    pending: number;
    targetBid: number;
    utilizedBid: number;
    remainingBid: number;
    actualHours: number;
    completionPercent: number;
  }[];
  workStatus?: {
    currentStatus: 'Working' | 'On Break' | 'Idle' | 'Offline';
    statusCode: 'WORKING' | 'BREAK' | 'IDLE' | 'OFFLINE';
    startedAt: string | null;
    elapsedSeconds: number;
    todayBreakSeconds: number;
    todayIdleSeconds: number;
    history: {
      statusLogId: number;
      statusType: 'BREAK' | 'IDLE';
      workDate: string;
      startTime: string;
      endTime: string | null;
      durationSeconds: number;
      relatedTaskCode: string | null;
      relatedProjectName: string | null;
      closeReason: string | null;
      isActive: boolean;
    }[];
  };
}

export interface MonitoringReportResponse {
  success: boolean;
  type: 'morning' | 'evening';
  date: string;
  isToday: boolean;
  departmentAvailability: {
    departmentName: string;
    totalArtists: number;
    loggedIn: number;
    notLoggedIn: number;
    online: number;
    pendingWorkload: number;
    activeTasks: number;
  }[];
  summary: {
    totalArtists: number;
    loggedInCount: number;
    notLoggedInCount: number;
    onlineCount: number;
    loggedOutCount: number;
    pendingWorkloadTotal: number;
    activeTasksTotal: number;
    completedTodayTotal: number;
    submittedReviewTodayTotal: number;
    reworkTotal: number;
    totalWorkedHoursToday: number;
    totalUtilizedBidToday: number;
    totalTargetBid: number;
    hasAttendanceRecords: boolean;
  };
  artists: {
    userId: number;
    employeeCode: string;
    fullName: string;
    departmentId: number | null;
    departmentName: string;
    hasLoggedIn: boolean;
    isOnline: boolean;
    hasLoggedOut: boolean;
    firstLoginAt: string | null;
    lastActivityAt: string | null;
    lastLogoutAt: string | null;
    totalLoginSeconds: number;
    totalAssigned: number;
    pendingWorkload: number;
    activeTasks: number;
    reviewTasks: number;
    reworkTasks: number;
    completedToday: number;
    submittedReviewToday: number;
    workedHoursToday: number;
    utilizedBidToday: number;
    targetBid: number;
  }[];
}

export const artistMonitoringService = {
  getOverview: async (filters: MonitoringOverviewFilters): Promise<MonitoringOverviewResponse> => {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') {
        params.set(k, String(v));
      }
    });
    const res = await apiClient.get(`/artist-monitoring/overview?${params.toString()}`);
    return res.data;
  },

  getArtistDetails: async (artistId: number): Promise<ArtistDetailResponse> => {
    const res = await apiClient.get(`/artist-monitoring/artists/${artistId}`);
    return res.data;
  },

  getReports: async (params: { type: 'morning' | 'evening'; date?: string; departmentId?: string }): Promise<MonitoringReportResponse> => {
    const q = new URLSearchParams();
    q.set('type', params.type);
    if (params.date) q.set('date', params.date);
    if (params.departmentId && params.departmentId !== 'all') q.set('departmentId', params.departmentId);
    const res = await apiClient.get(`/artist-monitoring/reports?${q.toString()}`);
    return res.data;
  }
};
