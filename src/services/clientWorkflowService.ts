import { apiClient } from '@/services/apiClient';

export type ClientSubmissionStatus =
  | 'SENT'
  | 'REVIEW_PENDING'
  | 'CLIENT_REVISION'
  | 'ARTIST_RESUBMITTED'
  | 'LEAD_ACCEPTED'
  | 'APPROVED';

export type ManualClientReviewStatus =
  | 'CLIENT_REVISION'
  | 'ARTIST_RESUBMITTED'
  | 'LEAD_ACCEPTED'
  | 'APPROVED';

export interface ClientProjectLink {
  projectId: number;
  projectCode: string;
  projectName: string;
  clientId?: number | null;
  clientName?: string | null;
}

export interface ClientItem {
  clientId: number;
  clientName: string;
  contactPerson: string;
  email: string;
  phone: string;
  remarks: string;
  isActive: boolean;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string | null;
  projectCount: number;
  projects: ClientProjectLink[];
  totalSubmissions: number;
  sentShots: number;
  pendingCount: number;
  approvedCount: number;
  revisionCount: number;
}

export interface EligibleShotItem {
  taskId: number;
  taskCode: string;
  shotId: number;
  shotCode: string;
  projectId: number;
  projectCode: string;
  projectName: string;
  linkedClientId: number | null;
  linkedClientName: string | null;
  stageId: number;
  stageName: string;
  latestApprovalDate: string;
  latestSubmissionId: number | null;
  latestVersionLabel: string | null;
  latestClientStatus: ClientSubmissionStatus | null;
  latestRevisionRound: number;
  totalSubmittedVersions: number;
  suggestedVersion: string;
  isResubmission: boolean;
  isEligible: boolean;
  eligibilityReason: string;
}

export interface ClientDeliveryItem {
  submissionId: number;
  shotId: number;
  shotCode: string;
  taskId: number | null;
  taskCode: string | null;
  projectId: number;
  projectCode: string;
  projectName: string;
  stageId: number;
  stageName: string;
  clientId: number;
  clientName: string;
  versionLabel: string;
  clientStatus: ClientSubmissionStatus;
  revisionRound: number;
  isResubmission: boolean;
  previousSubmissionId: number | null;
  sentDate: string;
  clientReviewedDate: string | null;
  submittedById: number;
  submittedByName: string;
  reviewedById: number | null;
  reviewedByName: string | null;
  deliveryReference: string;
  remarks: string;
  clientFeedback: string;
  taskReworkId: number | null;
  totalVersions: number;
  isLatestVersion: boolean;
}

export interface SubmissionVersionItem {
  submissionId: number;
  versionLabel: string;
  clientStatus: ClientSubmissionStatus;
  revisionRound: number;
  isResubmission: boolean;
  previousSubmissionId: number | null;
  sentDate: string;
  clientReviewedDate: string | null;
  deliveryReference: string;
  remarks: string;
  clientFeedback: string;
  taskReworkId: number | null;
  reworkCompleted: boolean | null;
  submittedByName: string;
  reviewedByName: string | null;
}

export interface SubmissionAuditEvent {
  historyId: number;
  submissionId: number;
  versionLabel: string;
  actionType: string;
  fromStatus: string | null;
  toStatus: string;
  remarks: string;
  actionDate: string;
  actorName: string;
}

export interface SubmissionHistoryResponse {
  success: boolean;
  submission: {
    submissionId: number;
    shotId: number;
    shotCode: string;
    taskId: number | null;
    taskCode: string | null;
    projectId: number;
    projectCode: string;
    projectName: string;
    stageId: number;
    stageName: string;
    clientId: number;
    clientName: string;
    versionLabel: string;
    clientStatus: ClientSubmissionStatus;
    revisionRound: number;
    sentDate: string;
    clientReviewedDate: string | null;
    deliveryReference: string;
    remarks: string;
    clientFeedback: string;
    submittedByName: string;
    reviewedByName: string | null;
  };
  versions: SubmissionVersionItem[];
  history: SubmissionAuditEvent[];
}

export const clientWorkflowService = {
  // Clients CRUD
  listClients: async (params?: { q?: string; status?: string }) => {
    const res = await apiClient.get<{ success: boolean; clients: ClientItem[]; projects: ClientProjectLink[] }>('/clients', { params });
    return res.data;
  },
  getClientDetails: async (clientId: number) => {
    const res = await apiClient.get<{ success: boolean; client: ClientItem; submissions: ClientDeliveryItem[] }>(`/clients/${clientId}`);
    return res.data;
  },
  createClient: async (payload: {
    clientName: string;
    contactPerson?: string;
    email?: string;
    phone?: string;
    remarks?: string;
    isActive?: boolean;
    projectIds?: number[];
  }) => {
    const res = await apiClient.post('/clients', payload);
    return res.data;
  },
  updateClient: async (
    clientId: number,
    payload: {
      clientName?: string;
      contactPerson?: string;
      email?: string;
      phone?: string;
      remarks?: string;
      isActive?: boolean;
      projectIds?: number[];
    }
  ) => {
    const res = await apiClient.put(`/clients/${clientId}`, payload);
    return res.data;
  },

  // Eligible shots & Client Deliveries
  getEligibleShots: async (params?: { projectId?: string; stageId?: string; q?: string }) => {
    const res = await apiClient.get<{ success: boolean; shots: EligibleShotItem[] }>('/client-deliveries/eligible-shots', { params });
    return res.data;
  },
  listDeliveries: async (params?: {
    clientId?: string;
    projectId?: string;
    stageId?: string;
    status?: string;
    dateRange?: string;
    startDate?: string;
    endDate?: string;
    q?: string;
  }) => {
    const res = await apiClient.get<{ success: boolean; submissions: ClientDeliveryItem[] }>('/client-deliveries', { params });
    return res.data;
  },
  createDeliveries: async (payload: {
    clientId: number;
    projectId?: string;
    stageId?: string;
    deliveryReference?: string;
    remarks?: string;
    items: { shotId: number; taskId?: number; stageId?: number; versionLabel: string }[];
  }) => {
    const res = await apiClient.post('/client-deliveries', payload);
    return res.data;
  },
  getDeliveryHistory: async (submissionId: number) => {
    const res = await apiClient.get<SubmissionHistoryResponse>(`/client-deliveries/${submissionId}/history`);
    return res.data;
  },

  // Client Reviews & Decisions
  listReviews: async (params?: {
    clientId?: string;
    projectId?: string;
    stageId?: string;
    status?: string;
    dateRange?: string;
    startDate?: string;
    endDate?: string;
    q?: string;
  }) => {
    const res = await apiClient.get<{ success: boolean; submissions: ClientDeliveryItem[] }>('/client-reviews', { params });
    return res.data;
  },
  recordDecision: async (
    submissionId: number,
    payload: { decision: 'REVIEW_PENDING' | 'APPROVED' | 'CLIENT_REVISION'; feedback?: string }
  ) => {
    const res = await apiClient.post<SubmissionHistoryResponse>(`/client-reviews/${submissionId}/decision`, payload);
    return res.data;
  },
  updateStatus: async (
    submissionId: number,
    payload: { status: ManualClientReviewStatus; remarks?: string }
  ) => {
    const res = await apiClient.patch<SubmissionHistoryResponse>(`/client-reviews/${submissionId}/status`, payload);
    return res.data;
  }
};
