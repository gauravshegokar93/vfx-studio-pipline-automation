// Helper: Determine Lead department and mapped workflow stage
async function getLeadDepartment(pool, reqUser) {
  if (!reqUser) return null;
  const isLead = reqUser.roleName === 'Team Lead' || reqUser.roleName === 'Lead';
  if (!isLead) return null;

  let deptName = reqUser.departmentName;
  let deptId = reqUser.departmentId;

  if ((!deptName || !deptId) && reqUser.userId) {
    try {
      const res = await pool.request()
        .input('UserId', sql.BigInt, reqUser.userId)
        .query(`
          SELECT dm.DepartmentId, dm.DepartmentName
          FROM UserMaster um
          LEFT JOIN DepartmentMaster dm ON um.HomeDepartmentId = dm.DepartmentId
          WHERE um.UserId = @UserId
        `);
      if (res.recordset.length > 0) {
        deptId = res.recordset[0].DepartmentId;
        deptName = res.recordset[0].DepartmentName;
      }
    } catch (e) {
      console.error('[getLeadDepartment] Error fetching dept:', e);
    }
  }

  let stageId = null;
  const cleanName = (deptName || '').trim().toLowerCase();
  if (cleanName === 'roto') stageId = 1;
  else if (cleanName === 'paint') stageId = 2;
  else if (cleanName === 'comp' || cleanName === 'compositing') stageId = 3;
  else if (cleanName === 'cg') stageId = 4;

  return { deptId, deptName, stageId };
}

const express = require('express');
const router = express.Router();

const authMiddleware = require('../middleware/authMiddleware');
const { sql, config } = require('../config/db');
const { getUsersLeaveCoverageForDate } = require('../services/leaveHolidayService');
const { logTaskHistory, logTaskAssignmentHistory, createNotification } = require('../utils/historyHelper');
const {
  resolveEffectiveTaskStatusId,
  effectiveTaskStatusIdSql,
  TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL,
  syncTaskMasterStatusInTx
} = require('../utils/taskStatusHelper');
const { getTaskKbHistory } = require('../services/unifiedReviewWorkflowService');
const { checkAndEnforceDailyWorkLimit } = require('../services/dailyWorkLimitService');
const { buildComplexitySelectSql } = require('../utils/complexityHelper');

const TASK_COMPLEXITY_SQL = buildComplexitySelectSql();
const EFF_TASK_STATUS_SQL = effectiveTaskStatusIdSql('t', 'ta_agg');

function secured(handler) {
  return authMiddleware(['Super Admin', 'Admin', 'Production Head', 'Project Manager', 'Team Lead', 'Artist', 'QC Artist'], handler);
}

function securedProduction(handler) {
  return authMiddleware(['Super Admin', 'Production Head', 'Team Lead'], handler);
}

function shouldMaskEstimatedBid(reqUser) {
  const roleName = reqUser?.roleName;
  return roleName === 'Artist' || roleName === 'QC Artist';
}

// 1. GET /api/tasks - List all active tasks from TaskMaster
async function listTasks(req, res) {
  try {
    const pool = await sql.connect(config);
    const request = pool.request();
    const { shotId, projectId, stageId, statusId, artistId, search } = req.query || {};

    const where = ['t.IsActive = 1', '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)'];

    if (shotId) {
      const parsedShotId = parseInt(shotId, 10);
      if (!isNaN(parsedShotId)) {
        request.input('ShotId', sql.BigInt, parsedShotId);
        where.push('t.ShotID = @ShotId');
      }
    }

    if (projectId && projectId !== 'all') {
      const parsedProjId = parseInt(projectId, 10);
      if (!isNaN(parsedProjId)) {
        request.input('ProjectId', sql.BigInt, parsedProjId);
        where.push('pm.ProjectId = @ProjectId');
      }
    }

    if (stageId && stageId !== 'all') {
      const parsedStageId = parseInt(stageId, 10);
      if (!isNaN(parsedStageId)) {
        request.input('StageId', sql.BigInt, parsedStageId);
        where.push('t.WorkflowStageID = @StageId');
      }
    }

    if (statusId && statusId !== 'all') {
      if (statusId === 'unassigned') {
        where.push('(ta_agg.TaskID IS NULL AND ISNULL(t.StatusID, 1) != 4)');
      } else {
        const parsedStatusId = parseInt(statusId, 10);
        if (!isNaN(parsedStatusId)) {
          request.input('StatusId', sql.BigInt, parsedStatusId);
          where.push(`(${EFF_TASK_STATUS_SQL}) = @StatusId`);
        }
      }
    }

    if (artistId && artistId !== 'all') {
      const parsedArtistId = parseInt(artistId, 10);
      if (!isNaN(parsedArtistId)) {
        request.input('ArtistId', sql.BigInt, parsedArtistId);
        where.push('EXISTS (SELECT 1 FROM TaskAssignment WHERE TaskID = t.TaskID AND UserID = @ArtistId)');
      }
    }

    if (search && search.trim() !== '') {
      request.input('Search', sql.NVarChar, `%${search.trim()}%`);
      where.push('(t.TaskCode LIKE @Search OR s.ShotCode LIKE @Search OR t.TaskName LIKE @Search)');
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const query = `
      SELECT
        t.TaskID AS id,
        t.TaskID AS taskId,
        t.TaskCode AS taskCode,
        t.TaskName AS taskName,
        t.ShotID AS shotId,
        s.ShotCode AS shotCode,
        seq.SequenceCode AS sequenceCode,
        r.ReelId AS reelId,
        r.ReelName AS reelCode,
        r.ReelName AS reelName,
        pm.ProjectId AS projectId,
        pm.ProjectCode AS projectCode,
        pm.ProjectName AS projectName,
        t.WorkflowStageID AS workflowStageId,
        t.WorkflowStageID AS stageId,
        wsm.StageName AS stageName,
        wsm.StageName AS stage,
        wsm.StageName AS departmentName,
        t.EstimatedHours AS estimatedHours,
        ROUND(t.EstimatedHours / 8.0, 2) AS estimatedBid,
        t.StartDate AS startDate,
        t.DueDate AS dueDate,
        prm.PriorityName AS priority,
        prm.PriorityId AS priorityId,
        CASE
          WHEN ta_agg.anyUserId IS NULL AND (${EFF_TASK_STATUS_SQL}) = 4 THEN ISNULL(st.StatusName, 'Completed')
          WHEN ta_agg.anyUserId IS NULL THEN 'Unassigned'
          ELSE ISNULL(st.StatusName, 'Assigned')
        END AS status,
        ${EFF_TASK_STATUS_SQL} AS statusId,
        ta_agg.anyUserId AS assignedArtistId,
        ta_agg.anyArtistName AS assignedArtist,
        ta_agg.lastAssignedDate AS assignedDate,
        ISNULL(ta_agg.sumTargetHours, t.EstimatedHours) AS targetHours,
        ROUND(ISNULL(ta_agg.sumTargetHours, t.EstimatedHours) / 8.0, 2) AS targetBid,
        ISNULL(tl.actualHours, 0) AS actualHours,
        ROUND(ISNULL(tl.actualHours, 0) / 8.0, 2) AS actualBid,
        (ISNULL(tl.actualHours, 0) * 60) AS actualMinutes,
        ROUND((ISNULL(ta_agg.sumTargetHours, t.EstimatedHours) - ISNULL(tl.actualHours, 0)) / 8.0, 2) AS remainingBid,
        (ISNULL(ta_agg.sumTargetHours, t.EstimatedHours) - ISNULL(tl.actualHours, 0)) AS remainingHours,
        ta_agg.assignmentsJson AS assignmentsJson,
        ${TASK_COMPLEXITY_SQL} AS complexity,
        ISNULL(t.WorkflowStatus, CASE
          WHEN (${EFF_TASK_STATUS_SQL}) = 4 THEN 'INTERNAL_APPROVE'
          WHEN (${EFF_TASK_STATUS_SQL}) = 5 THEN 'LEAD_KB'
          WHEN (${EFF_TASK_STATUS_SQL}) = 3 THEN 'LEAD_REVIEW'
          WHEN (${EFF_TASK_STATUS_SQL}) = 2 THEN 'IN_PROGRESS'
          ELSE 'READY_TO_START'
        END) AS workflowStatus,
        t.HoldReason AS holdReason,
        t.OmitReason AS omitReason,
        ISNULL(kb.LeadKBCount, 0) AS leadKbCount,
        ISNULL(kb.SupKBCount, 0) AS supKbCount,
        ISNULL(kb.LegacyInternalKBCount, 0) AS legacyInternalKbCount,
        (ISNULL(kb.LeadKBCount, 0) + ISNULL(kb.SupKBCount, 0) + ISNULL(kb.LegacyInternalKBCount, 0)) AS internalKbCount,
        ISNULL(kb.ClientKBCount, 0) AS clientKbCount
      FROM TaskMaster t
      INNER JOIN ShotMaster s ON t.ShotID = s.ShotId
      LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
      LEFT JOIN PriorityMaster prm ON t.PriorityID = prm.PriorityId
      LEFT JOIN (
        SELECT ta.TaskID,
               ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL},
               (
                 SELECT ta_inner.AssignmentID as assignmentId,
                        ta_inner.UserID as userId,
                        u_inner.FullName as artistName,
                        ta_inner.TargetHours as targetHours,
                        ta_inner.StatusID as statusId,
                        st_inner.StatusName as status,
                        ISNULL(ta_inner.WorkflowStatus, CASE
                          WHEN ta_inner.StatusID = 4 THEN 'INTERNAL_APPROVE'
                          WHEN ta_inner.StatusID = 5 THEN 'LEAD_KB'
                          WHEN ta_inner.StatusID = 3 THEN 'LEAD_REVIEW'
                          WHEN ta_inner.StatusID = 2 THEN 'IN_PROGRESS'
                          ELSE 'READY_TO_START'
                        END) as workflowStatus,
                        ta_inner.AssignedDate as assignedDate,
                        CAST(CASE WHEN EXISTS (SELECT 1 FROM TimeLog tl_a WHERE tl_a.TaskID = ta_inner.TaskID AND tl_a.UserID = ta_inner.UserID AND tl_a.EndTime IS NULL) THEN 1 ELSE 0 END AS BIT) as hasActiveSession,
                        CAST(CASE WHEN ta_inner.StatusID = 2 AND NOT EXISTS (SELECT 1 FROM TimeLog tl_a WHERE tl_a.TaskID = ta_inner.TaskID AND tl_a.UserID = ta_inner.UserID AND tl_a.EndTime IS NULL) THEN 1 ELSE 0 END AS BIT) as isPaused
                 FROM TaskAssignment ta_inner
                 JOIN UserMaster u_inner ON ta_inner.UserID = u_inner.UserId
                 LEFT JOIN StatusMaster st_inner ON ta_inner.StatusID = st_inner.StatusId
                 WHERE ta_inner.TaskID = ta.TaskID
                 FOR JSON PATH
               ) as assignmentsJson,
               SUM(ta.TargetHours) as sumTargetHours,
               MAX(ta.AssignedDate) as lastAssignedDate,
               MAX(ta.UserID) as anyUserId,
               MAX(ta.AssignmentID) as anyAssignmentId,
               (SELECT TOP 1 u.FullName FROM TaskAssignment ta2 JOIN UserMaster u ON ta2.UserID = u.UserId WHERE ta2.TaskID = ta.TaskID ORDER BY ta2.AssignmentID DESC) as anyArtistName
        FROM TaskAssignment ta
        GROUP BY ta.TaskID
      ) ta_agg ON t.TaskID = ta_agg.TaskID
      LEFT JOIN StatusMaster st ON (${EFF_TASK_STATUS_SQL}) = st.StatusId
      LEFT JOIN (
        SELECT TaskID, SUM(
          CASE
            WHEN EndTime IS NOT NULL THEN HoursWorked
            ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
          END
        ) AS actualHours
        FROM TimeLog
        GROUP BY TaskID
      ) tl ON t.TaskID = tl.TaskID
      OUTER APPLY (
        SELECT
          SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND rw.KBSource = 'LEAD' THEN 1 ELSE 0 END) AS LeadKBCount,
          SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND rw.KBSource = 'SUPERVISOR' THEN 1 ELSE 0 END) AS SupKBCount,
          SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND rw.KBSource IS NULL AND (rw.ReviewID IS NOT NULL OR ISNULL(rw.Reason, '') <> 'Client Revision') THEN 1 ELSE 0 END) AS LegacyInternalKBCount,
          SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND (rw.KBSource = 'CLIENT' OR (rw.KBSource IS NULL AND rw.ReviewID IS NULL AND rw.Reason = 'Client Revision')) THEN 1 ELSE 0 END) AS ClientKBCount
        FROM TaskRework rw
        WHERE rw.TaskID = t.TaskID
      ) kb
      ${whereSql}
      ORDER BY t.TaskID ASC;
    `;

    const result = await request.query(query);
    const items = result.recordset || [];
    if (shouldMaskEstimatedBid(req.user)) {
      items.forEach(t => {
        t.estimatedHours = null;
        t.estimatedBid = null;
      });
    }
    return res.json({ success: true, items });
  } catch (err) {
    console.error('[listTasks] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch tasks', error: err.message });
  }
}

// 2. GET /api/tasks/department-queue/:stageId - Fetch unassigned / stage queue tasks with operational filters
async function getDepartmentQueue(req, res) {
  try {
    const { stageId } = req.params;
    const { projectId, reelId, reel, batch, importBatchId, statusId, artistId, search } = req.query || {};
    const pool = await sql.connect(config);
    const request = pool.request();

    const where = ['t.IsActive = 1', '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)'];

    // Verify Lead Permissions - restrict to own department stage
    const leadDept = await getLeadDepartment(pool, req.user);
    if (leadDept && leadDept.stageId) {
      request.input('LeadStageId', sql.BigInt, leadDept.stageId);
      where.push('t.WorkflowStageID = @LeadStageId');
    } else if (stageId && stageId.toLowerCase() !== 'all') {
      const parsedStageId = parseInt(stageId, 10);
      if (isNaN(parsedStageId)) {
        return res.status(400).json({ success: false, message: 'Invalid stageId. Must be a bigint number or "all".' });
      }
      request.input('StageId', sql.BigInt, parsedStageId);
      where.push('t.WorkflowStageID = @StageId');
    }

    let parsedProjId = null;
    if (projectId && projectId !== 'all') {
      const pId = parseInt(projectId, 10);
      if (isNaN(pId) || pId <= 0) {
        return res.status(400).json({ success: false, message: 'Invalid projectId. Must be a positive integer or "all".' });
      }
      parsedProjId = pId;
      request.input('ProjectId', sql.BigInt, parsedProjId);
      where.push('pm.ProjectId = @ProjectId');
    }

    if (reelId && String(reelId).toLowerCase() !== 'all') {
      const parsedReelId = parseInt(reelId, 10);
      if (isNaN(parsedReelId) || parsedReelId <= 0) {
        return res.status(400).json({ success: false, message: 'Invalid reelId. Must be a positive integer or "all".' });
      }
      request.input('ReelId', sql.BigInt, parsedReelId);
      where.push('r.ReelId = @ReelId');
    } else if (reel && String(reel).trim() !== '' && String(reel).toLowerCase() !== 'all') {
      request.input('ReelName', sql.NVarChar(100), String(reel).trim());
      where.push('LTRIM(RTRIM(r.ReelName)) = @ReelName');
    }

    if (importBatchId && String(importBatchId).toLowerCase() !== 'all') {
      const parsedBatchId = parseInt(importBatchId, 10);
      if (isNaN(parsedBatchId) || parsedBatchId <= 0) {
        return res.status(400).json({ success: false, message: 'Invalid importBatchId. Must be a positive integer or "all".' });
      }
      request.input('FilterImportBatchId', sql.BigInt, parsedBatchId);
      where.push(`
        EXISTS (
          SELECT 1
          FROM ImportBatchRow ibr_b
          INNER JOIN ImportBatch ib_b ON ib_b.ImportBatchID = ibr_b.ImportBatchID
          WHERE ib_b.ImportStatus = 'APPROVED'
            AND (ib_b.IsDeleted = 0 OR ib_b.IsDeleted IS NULL)
            AND ib_b.ProjectID = pm.ProjectId
            AND (ibr_b.ShotName = s.ShotCode OR ibr_b.ClientShotName = s.ShotCode)
            AND ib_b.ImportBatchID = @FilterImportBatchId
        )
      `);
    } else if (batch && String(batch).trim() !== '' && String(batch).toLowerCase() !== 'all') {
      const rawBatch = String(batch).trim();
      if (rawBatch.startsWith('id:')) {
        const parsedBatchId = parseInt(rawBatch.slice(3), 10);
        if (isNaN(parsedBatchId) || parsedBatchId <= 0) {
          return res.status(400).json({ success: false, message: 'Invalid batch ID filter.' });
        }
        request.input('FilterImportBatchId', sql.BigInt, parsedBatchId);
        where.push(`
          EXISTS (
            SELECT 1
            FROM ImportBatchRow ibr_b
            INNER JOIN ImportBatch ib_b ON ib_b.ImportBatchID = ibr_b.ImportBatchID
            WHERE ib_b.ImportStatus = 'APPROVED'
              AND (ib_b.IsDeleted = 0 OR ib_b.IsDeleted IS NULL)
              AND ib_b.ProjectID = pm.ProjectId
              AND (ibr_b.ShotName = s.ShotCode OR ibr_b.ClientShotName = s.ShotCode)
              AND ib_b.ImportBatchID = @FilterImportBatchId
          )
        `);
      } else {
        const cleanBatchCode = rawBatch.startsWith('code:') ? rawBatch.slice(5).trim() : rawBatch;
        request.input('FilterBatchCode', sql.NVarChar(255), cleanBatchCode);
        where.push(`
          EXISTS (
            SELECT 1
            FROM ImportBatchRow ibr_b
            INNER JOIN ImportBatch ib_b ON ib_b.ImportBatchID = ibr_b.ImportBatchID
            WHERE ib_b.ImportStatus = 'APPROVED'
              AND (ib_b.IsDeleted = 0 OR ib_b.IsDeleted IS NULL)
              AND ib_b.ProjectID = pm.ProjectId
              AND (ibr_b.ShotName = s.ShotCode OR ibr_b.ClientShotName = s.ShotCode)
              AND LTRIM(RTRIM(ISNULL(ibr_b.Batch, ''))) = @FilterBatchCode
          )
        `);
      }
    }

    if (statusId && statusId !== 'all') {
      if (statusId === 'unassigned') {
        where.push('(ta_agg.TaskID IS NULL AND ISNULL(t.StatusID, 1) != 4)');
      } else {
        const parsedStatusId = parseInt(statusId, 10);
        if (!isNaN(parsedStatusId)) {
          request.input('StatusId', sql.BigInt, parsedStatusId);
          where.push(`(${EFF_TASK_STATUS_SQL}) = @StatusId`);
        }
      }
    }

    if (artistId && artistId !== 'all') {
      const parsedArtistId = parseInt(artistId, 10);
      if (!isNaN(parsedArtistId)) {
        request.input('ArtistId', sql.BigInt, parsedArtistId);
        where.push('EXISTS (SELECT 1 FROM TaskAssignment WHERE TaskID = t.TaskID AND UserID = @ArtistId)');
      }
    }

    if (search && search.trim() !== '') {
      request.input('Search', sql.NVarChar, `%${search.trim()}%`);
      where.push('(t.TaskCode LIKE @Search OR s.ShotCode LIKE @Search OR t.TaskName LIKE @Search)');
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const query = `
      SELECT
        t.TaskID AS taskId,
        t.TaskID AS id,
        t.TaskCode AS taskCode,
        t.TaskName AS taskName,
        s.ShotCode AS shotCode,
        seq.SequenceCode AS sequenceCode,
        r.ReelId AS reelId,
        r.ReelName AS reelCode,
        r.ReelName AS reelName,
        pm.ProjectId AS projectId,
        pm.ProjectCode AS projectCode,
        pm.ProjectName AS projectName,
        t.WorkflowStageID AS stageId,
        ISNULL(wsm.StageName, 'General') AS stage,
        t.EstimatedHours AS estimatedHours,
        ROUND(t.EstimatedHours / 8.0, 2) AS estimatedBid,
        ISNULL(ta_agg.sumTargetHours, t.EstimatedHours) AS targetHours,
        ROUND(ISNULL(ta_agg.sumTargetHours, t.EstimatedHours) / 8.0, 2) AS targetBid,
        ISNULL(tl.actualHours, 0) AS actualHours,
        ROUND(ISNULL(tl.actualHours, 0) / 8.0, 2) AS actualBid,
        ROUND((ISNULL(ta_agg.sumTargetHours, t.EstimatedHours) - ISNULL(tl.actualHours, 0)) / 8.0, 2) AS remainingBid,
        t.DueDate AS dueDate,
        ISNULL(prm.PriorityName, 'Medium') AS priority,
        CASE
          WHEN ta_agg.anyUserId IS NULL AND (${EFF_TASK_STATUS_SQL}) = 4 THEN ISNULL(st.StatusName, 'Completed')
          WHEN ta_agg.anyUserId IS NULL THEN 'Unassigned'
          ELSE ISNULL(st.StatusName, 'Assigned')
        END AS status,
        ${EFF_TASK_STATUS_SQL} AS statusId,
        ta_agg.anyArtistName AS assignedArtist,
        ta_agg.anyUserId AS assignedArtistId,
        ta_agg.anyAssignmentId AS assignmentId,
        ta_agg.assignmentsJson AS assignmentsJson,
        ${TASK_COMPLEXITY_SQL} AS complexity,
        ISNULL(t.WorkflowStatus, CASE
          WHEN (${EFF_TASK_STATUS_SQL}) = 4 THEN 'INTERNAL_APPROVE'
          WHEN (${EFF_TASK_STATUS_SQL}) = 5 THEN 'LEAD_KB'
          WHEN (${EFF_TASK_STATUS_SQL}) = 3 THEN 'LEAD_REVIEW'
          WHEN (${EFF_TASK_STATUS_SQL}) = 2 THEN 'IN_PROGRESS'
          ELSE 'READY_TO_START'
        END) AS workflowStatus,
        t.HoldReason AS holdReason,
        t.OmitReason AS omitReason,
        ISNULL(kb.LeadKBCount, 0) AS leadKbCount,
        ISNULL(kb.SupKBCount, 0) AS supKbCount,
        ISNULL(kb.LegacyInternalKBCount, 0) AS legacyInternalKbCount,
        (ISNULL(kb.LeadKBCount, 0) + ISNULL(kb.SupKBCount, 0) + ISNULL(kb.LegacyInternalKBCount, 0)) AS internalKbCount,
        ISNULL(kb.ClientKBCount, 0) AS clientKbCount
      FROM TaskMaster t
      INNER JOIN ShotMaster s ON t.ShotID = s.ShotId
      LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
      LEFT JOIN PriorityMaster prm ON t.PriorityID = prm.PriorityId
      LEFT JOIN (
        SELECT ta.TaskID,
               ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL},
               (
                 SELECT ta_inner.AssignmentID as assignmentId,
                        ta_inner.UserID as userId,
                        u_inner.FullName as artistName,
                        ta_inner.TargetHours as targetHours,
                        ta_inner.StatusID as statusId,
                        st_inner.StatusName as status,
                        ISNULL(ta_inner.WorkflowStatus, CASE
                          WHEN ta_inner.StatusID = 4 THEN 'INTERNAL_APPROVE'
                          WHEN ta_inner.StatusID = 5 THEN 'LEAD_KB'
                          WHEN ta_inner.StatusID = 3 THEN 'LEAD_REVIEW'
                          WHEN ta_inner.StatusID = 2 THEN 'IN_PROGRESS'
                          ELSE 'READY_TO_START'
                        END) as workflowStatus,
                        ta_inner.AssignedDate as assignedDate,
                        (SELECT ISNULL(SUM(HoursWorked), 0) FROM TimeLog WHERE TaskID = ta_inner.TaskID AND UserID = ta_inner.UserID) as actualHours,
                        CAST(CASE WHEN EXISTS (SELECT 1 FROM TimeLog tl_a WHERE tl_a.TaskID = ta_inner.TaskID AND tl_a.UserID = ta_inner.UserID AND tl_a.EndTime IS NULL) THEN 1 ELSE 0 END AS BIT) as hasActiveSession,
                        CAST(CASE WHEN ta_inner.StatusID = 2 AND NOT EXISTS (SELECT 1 FROM TimeLog tl_a WHERE tl_a.TaskID = ta_inner.TaskID AND tl_a.UserID = ta_inner.UserID AND tl_a.EndTime IS NULL) THEN 1 ELSE 0 END AS BIT) as isPaused
                 FROM TaskAssignment ta_inner
                 JOIN UserMaster u_inner ON ta_inner.UserID = u_inner.UserId
                 LEFT JOIN StatusMaster st_inner ON ta_inner.StatusID = st_inner.StatusId
                 WHERE ta_inner.TaskID = ta.TaskID
                 FOR JSON PATH
               ) as assignmentsJson,
               SUM(ta.TargetHours) as sumTargetHours,
               MAX(ta.AssignedDate) as lastAssignedDate,
               MAX(ta.UserID) as anyUserId,
               MAX(ta.AssignmentID) as anyAssignmentId,
               (SELECT TOP 1 u.FullName FROM TaskAssignment ta2 JOIN UserMaster u ON ta2.UserID = u.UserId WHERE ta2.TaskID = ta.TaskID ORDER BY ta2.AssignmentID DESC) as anyArtistName
        FROM TaskAssignment ta
        GROUP BY ta.TaskID
      ) ta_agg ON t.TaskID = ta_agg.TaskID
      LEFT JOIN StatusMaster st ON (${EFF_TASK_STATUS_SQL}) = st.StatusId
      LEFT JOIN (
        SELECT TaskID, SUM(
          CASE
            WHEN EndTime IS NOT NULL THEN HoursWorked
            ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
          END
        ) AS actualHours
        FROM TimeLog
        GROUP BY TaskID
      ) tl ON t.TaskID = tl.TaskID
      OUTER APPLY (
        SELECT
          SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND rw.KBSource = 'LEAD' THEN 1 ELSE 0 END) AS LeadKBCount,
          SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND rw.KBSource = 'SUPERVISOR' THEN 1 ELSE 0 END) AS SupKBCount,
          SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND rw.KBSource IS NULL AND (rw.ReviewID IS NOT NULL OR ISNULL(rw.Reason, '') <> 'Client Revision') THEN 1 ELSE 0 END) AS LegacyInternalKBCount,
          SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND (rw.KBSource = 'CLIENT' OR (rw.KBSource IS NULL AND rw.ReviewID IS NULL AND rw.Reason = 'Client Revision')) THEN 1 ELSE 0 END) AS ClientKBCount
        FROM TaskRework rw
        WHERE rw.TaskID = t.TaskID
      ) kb
      ${whereSql}
      ORDER BY t.TaskID ASC;
    `;

    const result = await request.query(query);
    const items = result.recordset || [];
    if (shouldMaskEstimatedBid(req.user)) {
      items.forEach(t => {
        t.estimatedHours = null;
        t.estimatedBid = null;
      });
    }

    // Dynamic Reel & Batch filter options scoped cleanly to selected Project
    let reelOptions = [];
    let batchOptions = [];
    if (parsedProjId) {
      const reelOptReq = pool.request();
      reelOptReq.input('OptProjectId', sql.BigInt, parsedProjId);
      const reelOptRes = await reelOptReq.query(`
        SELECT r.ReelId AS id, r.ProjectId AS projectId, r.ReelName AS reelName
        FROM ReelMaster r
        WHERE r.ProjectId = @OptProjectId
        ORDER BY
          CASE WHEN r.ReelName LIKE 'R%' AND TRY_CAST(SUBSTRING(r.ReelName, 2, 20) AS INT) IS NOT NULL THEN 0 ELSE 1 END,
          TRY_CAST(SUBSTRING(r.ReelName, 2, 20) AS INT),
          r.ReelName ASC
      `);
      reelOptions = (reelOptRes.recordset || []).map((ro) => ({
        id: Number(ro.id),
        projectId: Number(ro.projectId),
        reelName: ro.reelName
      }));

      const batchOptReq = pool.request();
      batchOptReq.input('OptProjectId', sql.BigInt, parsedProjId);
      const batchOptRes = await batchOptReq.query(`
        SELECT
          CASE
            WHEN NULLIF(LTRIM(RTRIM(ibr.Batch)), '') IS NOT NULL
              THEN 'code:' + LTRIM(RTRIM(ibr.Batch))
            ELSE 'id:' + CAST(ib.ImportBatchID AS VARCHAR(30))
          END AS value,
          NULLIF(LTRIM(RTRIM(ibr.Batch)), '') AS batchCode,
          MIN(ib.ImportBatchID) AS importBatchId,
          MIN(ib.BatchNo) AS batchNo,
          MIN(ib.BatchName) AS batchName
        FROM ImportBatch ib
        INNER JOIN ImportBatchRow ibr ON ib.ImportBatchID = ibr.ImportBatchID
        WHERE ib.ImportStatus = 'APPROVED'
          AND (ib.IsDeleted = 0 OR ib.IsDeleted IS NULL)
          AND ib.ProjectID = @OptProjectId
        GROUP BY
          CASE
            WHEN NULLIF(LTRIM(RTRIM(ibr.Batch)), '') IS NOT NULL
              THEN 'code:' + LTRIM(RTRIM(ibr.Batch))
            ELSE 'id:' + CAST(ib.ImportBatchID AS VARCHAR(30))
          END,
          NULLIF(LTRIM(RTRIM(ibr.Batch)), '')
        ORDER BY
          CASE WHEN TRY_CAST(NULLIF(LTRIM(RTRIM(ibr.Batch)), '') AS INT) IS NOT NULL THEN 0 ELSE 1 END,
          TRY_CAST(NULLIF(LTRIM(RTRIM(ibr.Batch)), '') AS INT),
          NULLIF(LTRIM(RTRIM(ibr.Batch)), '') ASC,
          MIN(ib.ImportBatchID) ASC
      `);
      batchOptions = (batchOptRes.recordset || []).map((bo) => {
        const code = bo.batchCode ? String(bo.batchCode).trim() : null;
        const label = code
          ? (/^\d+$/.test(code) ? `Batch ${code}` : code)
          : (bo.batchName || bo.batchNo || `Batch #${bo.importBatchId}`);
        return {
          value: bo.value,
          label,
          batchCode: code,
          importBatchId: Number(bo.importBatchId),
          batchNo: bo.batchNo,
          batchName: bo.batchName
        };
      });
    }

    return res.json({
      success: true,
      items,
      filterOptions: {
        reels: reelOptions,
        batches: batchOptions
      }
    });
  } catch (err) {
    console.error('[getDepartmentQueue] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch department queue tasks', error: err.message });
  }
}

// 3. GET /api/tasks/artist/:artistId - Fetch assigned tasks for specific artist (with optional startDate/endDate filter)
async function getArtistTasks(req, res) {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const { artistId } = req.params;
    const parsedArtistId = parseInt(artistId, 10);

    if (isNaN(parsedArtistId)) {
      return res.status(400).json({ success: false, message: 'Invalid artistId. Must be a bigint number.' });
    }

    const callerRole = String(req.user?.roleName || '').trim();
    if ((callerRole === 'Artist' || callerRole === 'QC Artist') && Number(req.user?.userId) !== parsedArtistId) {
      return res.status(403).json({ success: false, message: 'Forbidden: You can only access your own assigned tasks.' });
    }

    const rawStart = req.query?.startDate ? String(req.query.startDate).trim() : '';
    const rawEnd = req.query?.endDate ? String(req.query.endDate).trim() : '';
    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if ((rawStart && !dateRegex.test(rawStart)) || (rawEnd && !dateRegex.test(rawEnd))) {
      return res.status(400).json({ success: false, message: 'Invalid date format. Use YYYY-MM-DD.' });
    }
    const filterStartDate = rawStart || rawEnd || null;
    const filterEndDate = rawEnd || rawStart || null;
    const hasDateFilter = Boolean(filterStartDate && filterEndDate);
    if (hasDateFilter && filterStartDate > filterEndDate) {
      return res.status(400).json({ success: false, message: 'startDate must be before or equal to endDate.' });
    }

    const pool = await sql.connect(config);
    let dailyLimit = null;
    try {
      dailyLimit = await checkAndEnforceDailyWorkLimit(parsedArtistId, pool);
    } catch (dlErr) {
      console.error('[getArtistTasks] dailyLimit check warning:', dlErr.message);
    }
    const request = pool.request();
    request.input('ArtistId', sql.BigInt, parsedArtistId);
    if (hasDateFilter) {
      request.input('StartDate', sql.Date, filterStartDate);
      request.input('EndDate', sql.Date, filterEndDate);
    }

    const timeLogDateWhere = hasDateFilter
      ? 'AND WorkDate BETWEEN @StartDate AND @EndDate'
      : '';
    const outerDateWhere = hasDateFilter
      ? 'AND (ISNULL(tl.sessionCount, 0) > 0 OR (CAST(ta.AssignedDate AS DATE) BETWEEN @StartDate AND @EndDate))'
      : '';

    const query = `
      WITH ActiveAssignments AS (
        SELECT * FROM (
            SELECT TaskID, UserID, TargetHours, AssignedDate, Remarks, AssignmentID, StatusID,
                   ROW_NUMBER() OVER (PARTITION BY TaskID, UserID ORDER BY AssignmentID DESC) as rn
            FROM TaskAssignment
        ) t WHERE rn = 1
      ),
      TimeLogStats AS (
        SELECT
          TaskID,
          UserID,
          COUNT(TimeLogID) AS sessionCount,
          MAX(CASE WHEN EndTime IS NULL THEN 1 ELSE 0 END) AS hasActiveSession,
          MAX(CASE WHEN EndTime IS NULL THEN TimeLogID ELSE NULL END) AS activeTimeLogId,
          MAX(CASE WHEN EndTime IS NULL THEN StartTime ELSE NULL END) AS activeSessionStartTime,
          MAX(CASE WHEN EndTime IS NULL THEN (CASE WHEN DATEDIFF(SECOND, StartTime, GETDATE()) > 0 THEN DATEDIFF(SECOND, StartTime, GETDATE()) ELSE 0 END) ELSE 0 END) AS activeElapsedSeconds,
          SUM(
            CASE
              WHEN EndTime IS NOT NULL THEN HoursWorked
              ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
            END
          ) AS actualHours
        FROM TimeLog
        WHERE UserID = @ArtistId
          ${timeLogDateWhere}
        GROUP BY TaskID, UserID
      )
      SELECT
        t.TaskID AS taskId,
        t.TaskID AS id,
        ta.AssignmentID AS assignmentId,
        t.TaskCode AS taskCode,
        t.TaskName AS taskName,
        s.ShotCode AS shotCode,
        seq.SequenceCode AS sequenceCode,
        r.ReelId AS reelId,
        r.ReelName AS reelCode,
        r.ReelName AS reelName,
        pm.ProjectId AS projectId,
        pm.ProjectCode AS projectCode,
        pm.ProjectName AS projectName,
        t.WorkflowStageID AS stageId,
        ISNULL(wsm.StageName, 'General') AS stage,
        t.EstimatedHours AS estimatedHours,
        ROUND(t.EstimatedHours / 8.0, 2) AS estimatedBid,
        ISNULL(ta.TargetHours, 0) AS targetHours,
        ROUND(ISNULL(ta.TargetHours, 0) / 8.0, 2) AS targetBid,
        ISNULL(tl.actualHours, 0) AS actualHours,
        ROUND(ISNULL(tl.actualHours, 0) / 8.0, 2) AS actualBid,
        (ISNULL(tl.actualHours, 0) * 60) AS actualMinutes,
        ROUND((CASE WHEN ISNULL(ta.TargetHours, 0) > ISNULL(tl.actualHours, 0) THEN ISNULL(ta.TargetHours, 0) - ISNULL(tl.actualHours, 0) ELSE 0 END) / 8.0, 2) AS remainingBid,
        (CASE WHEN ISNULL(ta.TargetHours, 0) > ISNULL(tl.actualHours, 0) THEN ISNULL(ta.TargetHours, 0) - ISNULL(tl.actualHours, 0) ELSE 0 END) AS remainingHours,
        t.DueDate AS dueDate,
        CASE
          WHEN ta.UserID IS NULL THEN 'Unassigned'
          ELSE ISNULL(st.StatusName, 'Assigned')
        END AS status,
        CASE
          WHEN ta.UserID IS NULL THEN NULL
          ELSE ta.StatusID
        END AS statusId,
        ta.AssignedDate AS assignedDate,
        ta.Remarks AS remarks,
        ISNULL(tl.sessionCount, 0) AS sessionCount,
        CAST(ISNULL(tl.hasActiveSession, 0) AS BIT) AS hasActiveSession,
        tl.activeTimeLogId AS activeTimeLogId,
        tl.activeSessionStartTime AS activeSessionStartTime,
        ISNULL(tl.activeElapsedSeconds, 0) AS activeElapsedSeconds,
        CAST(CASE WHEN ta.StatusID = 2 AND ISNULL(tl.hasActiveSession, 0) = 0 THEN 1 ELSE 0 END AS BIT) AS isPaused,
        CASE
          WHEN ISNULL(ta.TargetHours, 0) > 0 THEN ROUND(ISNULL(tl.actualHours, 0) * 100.0 / ta.TargetHours, 1)
          ELSE 0
        END AS progressPercent,
        rw.ReworkRound AS reworkRound,
        rw.Reason AS reworkReason,
        rw.ReviewerRemarks AS reworkRemarks,
        rw.RequestedDate AS reworkRequestedDate,
        (
            SELECT ta_inner.AssignmentID as assignmentId,
                   ta_inner.UserID as userId,
                   u_inner.FullName as artistName,
                   ta_inner.TargetHours as targetHours,
                   ta_inner.StatusID as statusId,
                   ta_inner.AssignedDate as assignedDate
            FROM TaskAssignment ta_inner
            JOIN UserMaster u_inner ON ta_inner.UserID = u_inner.UserId
            WHERE ta_inner.TaskID = t.TaskID
            FOR JSON PATH
        ) AS assignmentsJson,
        ${TASK_COMPLEXITY_SQL} AS complexity
      FROM TaskMaster t
      INNER JOIN ActiveAssignments ta ON t.TaskID = ta.TaskID
      INNER JOIN ShotMaster s ON t.ShotID = s.ShotId
      LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
      LEFT JOIN StatusMaster st ON ta.StatusID = st.StatusId
      LEFT JOIN TimeLogStats tl ON t.TaskID = tl.TaskID AND ta.UserID = tl.UserID
      OUTER APPLY (
        SELECT TOP 1
          trw.ReworkRound,
          trw.Reason,
          trw.ReviewerRemarks,
          trw.RequestedDate
        FROM TaskRework trw
        WHERE trw.TaskID = t.TaskID
          AND trw.AssignedToUserID = ta.UserID
          AND ISNULL(trw.IsCompleted, 0) = 0
          AND ISNULL(trw.IsDeleted, 0) = 0
        ORDER BY trw.ReworkID DESC
      ) rw
      WHERE ta.UserID = @ArtistId AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
        ${outerDateWhere}
      ORDER BY ta.AssignedDate DESC;
    `;

    const result = await request.query(query);
    const items = result.recordset || [];
    if (shouldMaskEstimatedBid(req.user)) {
      items.forEach(t => {
        t.estimatedHours = null;
        t.estimatedBid = null;
      });
    }
    const activeRow = items.find((t) => Boolean(t.hasActiveSession)) || null;
    let activeTask = activeRow ? {
      taskId: Number(activeRow.taskId),
      taskCode: activeRow.taskCode,
      taskName: activeRow.taskName,
      shotCode: activeRow.shotCode,
      timeLogId: activeRow.activeTimeLogId ? Number(activeRow.activeTimeLogId) : null,
      startTime: activeRow.activeSessionStartTime,
      elapsedSeconds: Number(activeRow.activeElapsedSeconds || 0)
    } : null;

    if (hasDateFilter && !activeTask) {
      const liveRes = await pool.request()
        .input('ArtistId', sql.BigInt, parsedArtistId)
        .query(`
          SELECT TOP 1
            tl.TaskID AS taskId, t.TaskCode AS taskCode, t.TaskName AS taskName,
            s.ShotCode AS shotCode, tl.TimeLogID AS timeLogId, tl.StartTime AS startTime,
            CASE WHEN DATEDIFF(SECOND, tl.StartTime, GETDATE()) > 0 THEN DATEDIFF(SECOND, tl.StartTime, GETDATE()) ELSE 0 END AS elapsedSeconds
          FROM TimeLog tl
          INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
          LEFT JOIN ShotMaster s ON t.ShotID = s.ShotId
          WHERE tl.UserID = @ArtistId AND tl.EndTime IS NULL AND t.IsActive = 1 AND ISNULL(t.IsDeleted, 0) = 0
          ORDER BY tl.StartTime DESC, tl.TimeLogID DESC
        `);
      const lr = liveRes.recordset?.[0];
      if (lr) {
        activeTask = {
          taskId: Number(lr.taskId),
          taskCode: lr.taskCode,
          taskName: lr.taskName,
          shotCode: lr.shotCode,
          timeLogId: Number(lr.timeLogId),
          startTime: lr.startTime,
          elapsedSeconds: Number(lr.elapsedSeconds || 0)
        };
      }
    }

    let todayLeave = null;
    let todayHoliday = null;
    try {
      const covRes = await getUsersLeaveCoverageForDate(pool, [parsedArtistId]);
      const userCov = covRes.coverageMap.get(parsedArtistId);
      if (userCov?.onLeave) {
        const primary = userCov.leaves?.[0] || {};
        todayLeave = {
          leaveId: primary.leaveId ? Number(primary.leaveId) : null,
          leaveType: primary.leaveType || 'Leave',
          dayPortion: userCov.dayPortion,
          dayPortionLabel: userCov.dayPortionLabel,
          fromDate: primary.startDate || userCov.date,
          toDate: primary.endDate || userCov.date,
          isFullDay: userCov.dayPortion === 'FULL_DAY'
        };
      }
      if (covRes.holidayInfo) {
        const h = covRes.holidayInfo.items?.[0];
        const holPortion = covRes.holidayInfo.firstHalf && covRes.holidayInfo.secondHalf
          ? 'FULL_DAY'
          : (covRes.holidayInfo.firstHalf ? 'FIRST_HALF' : 'SECOND_HALF');
        todayHoliday = {
          holidayId: h ? Number(h.HolidayId) : null,
          holidayName: covRes.holidayInfo.holidayNames.join(' / '),
          description: h?.Description || null,
          dayPortion: holPortion,
          dayPortionLabel: holPortion === 'FULL_DAY' ? 'Full Day' : (holPortion === 'FIRST_HALF' ? '1st Half' : '2nd Half')
        };
      }
    } catch (leaveErr) {
      console.warn('[getArtistTasks] Non-fatal leave/holiday lookup:', leaveErr?.message);
    }

    return res.json({
      success: true,
      items,
      activeTask,
      dailyLimit,
      todayLeave,
      todayHoliday,
      dateFilter: hasDateFilter ? { startDate: filterStartDate, endDate: filterEndDate } : null
    });
  } catch (err) {
    console.error('[getArtistTasks] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch artist tasks', error: err.message });
  }
}

// 4. GET /api/tasks/:id - Fetch single task details
async function getTaskById(req, res) {
  try {
    const { id } = req.params;
    const parsedTaskId = parseInt(id, 10);
    if (isNaN(parsedTaskId)) {
      return res.status(400).json({ success: false, message: 'Invalid taskId' });
    }
    const pool = await sql.connect(config);
    const request = pool.request();
    request.input('TaskId', sql.BigInt, parsedTaskId);

    const query = `
      SELECT
        t.TaskID AS id,
        t.TaskID AS taskId,
        t.TaskCode AS taskCode,
        t.TaskName AS taskName,
        t.ShotID AS shotId,
        s.ShotCode AS shotCode,
        seq.SequenceCode AS sequenceCode,
        r.ReelId AS reelId,
        r.ReelName AS reelCode,
        r.ReelName AS reelName,
        pm.ProjectId AS projectId,
        pm.ProjectCode AS projectCode,
        pm.ProjectName AS projectName,
        t.WorkflowStageID AS workflowStageId,
        t.WorkflowStageID AS stageId,
        wsm.StageName AS stageName,
        wsm.StageName AS stage,
        wsm.StageName AS departmentName,
        t.EstimatedHours AS estimatedHours,
        ROUND(t.EstimatedHours / 8.0, 2) AS estimatedBid,
        t.StartDate AS startDate,
        t.DueDate AS dueDate,
        prm.PriorityName AS priority,
        prm.PriorityId AS priorityId,
        CASE
          WHEN ta_agg.anyUserId IS NULL AND (${EFF_TASK_STATUS_SQL}) = 4 THEN ISNULL(st.StatusName, 'Completed')
          WHEN ta_agg.anyUserId IS NULL THEN 'Unassigned'
          ELSE ISNULL(st.StatusName, 'Assigned')
        END AS status,
        ${EFF_TASK_STATUS_SQL} AS statusId,
        ta_agg.anyUserId AS assignedArtistId,
        ta_agg.anyArtistName AS assignedArtist,
        ta_agg.lastAssignedDate AS assignedDate,
        ISNULL(ta_agg.sumTargetHours, t.EstimatedHours) AS targetHours,
        ROUND(ISNULL(ta_agg.sumTargetHours, t.EstimatedHours) / 8.0, 2) AS targetBid,
        ISNULL(tl.actualHours, 0) AS actualHours,
        ROUND(ISNULL(tl.actualHours, 0) / 8.0, 2) AS actualBid,
        (ISNULL(tl.actualHours, 0) * 60) AS actualMinutes,
        ROUND((ISNULL(ta_agg.sumTargetHours, t.EstimatedHours) - ISNULL(tl.actualHours, 0)) / 8.0, 2) AS remainingBid,
        (ISNULL(ta_agg.sumTargetHours, t.EstimatedHours) - ISNULL(tl.actualHours, 0)) AS remainingHours,
        ta_agg.assignmentsJson AS assignmentsJson,
        ${TASK_COMPLEXITY_SQL} AS complexity,
        ISNULL(t.WorkflowStatus, CASE
          WHEN (${EFF_TASK_STATUS_SQL}) = 4 THEN 'INTERNAL_APPROVE'
          WHEN (${EFF_TASK_STATUS_SQL}) = 5 THEN 'LEAD_KB'
          WHEN (${EFF_TASK_STATUS_SQL}) = 3 THEN 'LEAD_REVIEW'
          WHEN (${EFF_TASK_STATUS_SQL}) = 2 THEN 'IN_PROGRESS'
          ELSE 'READY_TO_START'
        END) AS workflowStatus,
        t.HoldReason AS holdReason,
        t.OmitReason AS omitReason,
        ISNULL(kb.LeadKBCount, 0) AS leadKbCount,
        ISNULL(kb.SupKBCount, 0) AS supKbCount,
        ISNULL(kb.LegacyInternalKBCount, 0) AS legacyInternalKbCount,
        (ISNULL(kb.LeadKBCount, 0) + ISNULL(kb.SupKBCount, 0) + ISNULL(kb.LegacyInternalKBCount, 0)) AS internalKbCount,
        ISNULL(kb.ClientKBCount, 0) AS clientKbCount
      FROM TaskMaster t
      INNER JOIN ShotMaster s ON t.ShotID = s.ShotId
      LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
      LEFT JOIN PriorityMaster prm ON t.PriorityID = prm.PriorityId
      LEFT JOIN (
        SELECT ta.TaskID,
               ${TASK_ASSIGNMENT_ROLLUP_COLUMNS_SQL},
               (
                 SELECT ta_inner.AssignmentID as assignmentId,
                        ta_inner.UserID as userId,
                        u_inner.FullName as artistName,
                        ta_inner.TargetHours as targetHours,
                        ta_inner.StatusID as statusId,
                        st_inner.StatusName as status,
                        ISNULL(ta_inner.WorkflowStatus, CASE
                          WHEN ta_inner.StatusID = 4 THEN 'INTERNAL_APPROVE'
                          WHEN ta_inner.StatusID = 5 THEN 'LEAD_KB'
                          WHEN ta_inner.StatusID = 3 THEN 'LEAD_REVIEW'
                          WHEN ta_inner.StatusID = 2 THEN 'IN_PROGRESS'
                          ELSE 'READY_TO_START'
                        END) as workflowStatus,
                        ta_inner.AssignedDate as assignedDate,
                        CAST(CASE WHEN EXISTS (SELECT 1 FROM TimeLog tl_a WHERE tl_a.TaskID = ta_inner.TaskID AND tl_a.UserID = ta_inner.UserID AND tl_a.EndTime IS NULL) THEN 1 ELSE 0 END AS BIT) as hasActiveSession,
                        CAST(CASE WHEN ta_inner.StatusID = 2 AND NOT EXISTS (SELECT 1 FROM TimeLog tl_a WHERE tl_a.TaskID = ta_inner.TaskID AND tl_a.UserID = ta_inner.UserID AND tl_a.EndTime IS NULL) THEN 1 ELSE 0 END AS BIT) as isPaused
                 FROM TaskAssignment ta_inner
                 JOIN UserMaster u_inner ON ta_inner.UserID = u_inner.UserId
                 LEFT JOIN StatusMaster st_inner ON ta_inner.StatusID = st_inner.StatusId
                 WHERE ta_inner.TaskID = ta.TaskID
                 FOR JSON PATH
               ) as assignmentsJson,
               SUM(ta.TargetHours) as sumTargetHours,
               MAX(ta.AssignedDate) as lastAssignedDate,
               MAX(ta.UserID) as anyUserId,
               MAX(ta.AssignmentID) as anyAssignmentId,
               (SELECT TOP 1 u.FullName FROM TaskAssignment ta2 JOIN UserMaster u ON ta2.UserID = u.UserId WHERE ta2.TaskID = ta.TaskID ORDER BY ta2.AssignmentID DESC) as anyArtistName
        FROM TaskAssignment ta
        GROUP BY ta.TaskID
      ) ta_agg ON t.TaskID = ta_agg.TaskID
      LEFT JOIN StatusMaster st ON (${EFF_TASK_STATUS_SQL}) = st.StatusId
      LEFT JOIN (
        SELECT TaskID, SUM(
          CASE
            WHEN EndTime IS NOT NULL THEN HoursWorked
            ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
          END
        ) AS actualHours
        FROM TimeLog
        GROUP BY TaskID
      ) tl ON t.TaskID = tl.TaskID
      OUTER APPLY (
        SELECT
          SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND rw.KBSource = 'LEAD' THEN 1 ELSE 0 END) AS LeadKBCount,
          SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND rw.KBSource = 'SUPERVISOR' THEN 1 ELSE 0 END) AS SupKBCount,
          SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND rw.KBSource IS NULL AND (rw.ReviewID IS NOT NULL OR ISNULL(rw.Reason, '') <> 'Client Revision') THEN 1 ELSE 0 END) AS LegacyInternalKBCount,
          SUM(CASE WHEN ISNULL(rw.IsDeleted, 0) = 0 AND (rw.KBSource = 'CLIENT' OR (rw.KBSource IS NULL AND rw.ReviewID IS NULL AND rw.Reason = 'Client Revision')) THEN 1 ELSE 0 END) AS ClientKBCount
        FROM TaskRework rw
        WHERE rw.TaskID = t.TaskID
      ) kb
      WHERE t.TaskID = @TaskId AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL);
    `;

    const result = await request.query(query);
    if (!result.recordset || result.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'Task not found' });
    }
    const task = result.recordset[0];
    if (shouldMaskEstimatedBid(req.user)) {
      task.estimatedHours = null;
      task.estimatedBid = null;
    }
    return res.json({ success: true, item: task });
  } catch (err) {
    console.error('[getTaskById] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch task', error: err.message });
  }
}

const { submitTaskForReview, getTaskReviews, securedAny } = require('./reviewRoutes');

async function createTask(req, res) {
  let transaction = null;
  try {
    const {
      shotId,
      taskCode,
      taskName,
      estimatedHours,
      dueDate,
      priorityId,
      stageId,
      pipelineStep,
      assignedArtistId,
      description
    } = req.body || {};

    if (!shotId || !taskName) {
      return res.status(400).json({ success: false, message: 'Missing required fields: shotId, taskName' });
    }

    const parsedShotId = parseInt(shotId, 10);
    if (isNaN(parsedShotId) || parsedShotId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid shotId' });
    }

    const pool = await sql.connect(config);
    transaction = new sql.Transaction(pool);
    await transaction.begin();

    const createdBy = req.user?.userId ? Number(req.user.userId) : null;

    const shotRes = await new sql.Request(transaction)
      .input('ShotID', sql.BigInt, parsedShotId)
      .query(`SELECT ShotId, ShotCode FROM ShotMaster WITH (HOLDLOCK) WHERE ShotId = @ShotID`);
    if (!shotRes.recordset || shotRes.recordset.length === 0) {
      await transaction.rollback();
      return res.status(404).json({ success: false, message: `Shot ${parsedShotId} not found.` });
    }

    let resolvedStageId = stageId ? parseInt(stageId, 10) : null;
    if ((!resolvedStageId || isNaN(resolvedStageId)) && pipelineStep) {
      const stageRes = await new sql.Request(transaction)
        .input('StageName', sql.NVarChar(100), String(pipelineStep).trim())
        .query(`SELECT TOP 1 StageId FROM WorkflowStageMaster WHERE LOWER(LTRIM(RTRIM(StageName))) = LOWER(@StageName)`);
      if (stageRes.recordset && stageRes.recordset.length > 0) {
        resolvedStageId = Number(stageRes.recordset[0].StageId);
      }
    }

    const rawCode = (taskCode && String(taskCode).trim())
      ? String(taskCode).trim()
      : `${String(taskName).replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase().slice(0, 18) || 'MAN'}_${parsedShotId}`;
    let finalTaskCode = rawCode.slice(0, 30);
    for (let attempt = 0; attempt < 50; attempt++) {
      const candidate = attempt === 0
        ? finalTaskCode
        : `${finalTaskCode.slice(0, 30 - String(`_${attempt}`).length)}_${attempt}`;
      const dupRes = await new sql.Request(transaction)
        .input('TC', sql.VarChar(30), candidate)
        .query(`SELECT TOP 1 TaskID FROM TaskMaster WITH (UPDLOCK, HOLDLOCK) WHERE TaskCode = @TC`);
      if (!dupRes.recordset || dupRes.recordset.length === 0) {
        finalTaskCode = candidate;
        break;
      }
      if (attempt === 49) {
        finalTaskCode = `MAN_${Date.now()}`.slice(0, 30);
      }
    }

    const safeTaskName = String(taskName).trim().slice(0, 200);
    const parsedEstHours = Number(estimatedHours) || 0;
    const initialStatusId = assignedArtistId ? 1 : null;
    const safeDesc = description ? String(description).trim().slice(0, 1000) : null;

    const txReq = new sql.Request(transaction);
    txReq.input('ShotID', sql.BigInt, parsedShotId);
    txReq.input('TaskCode', sql.VarChar(30), finalTaskCode);
    txReq.input('TaskName', sql.VarChar(200), safeTaskName);
    txReq.input('WorkflowStageID', sql.BigInt, resolvedStageId || null);
    txReq.input('PriorityID', sql.BigInt, priorityId ? parseInt(priorityId, 10) : null);
    txReq.input('StatusID', sql.BigInt, initialStatusId);
    txReq.input('EstimatedHours', sql.Decimal(10, 2), parsedEstHours);
    txReq.input('StartDate', sql.Date, new Date());
    txReq.input('DueDate', sql.Date, dueDate ? new Date(dueDate) : null);
    txReq.input('Description', sql.VarChar(1000), safeDesc);
    txReq.input('CreatedBy', sql.BigInt, createdBy);

    const result = await txReq.query(`
      INSERT INTO TaskMaster (
        ShotID, TaskCode, TaskName, WorkflowStageID, PriorityID, StatusID,
        EstimatedHours, StartDate, DueDate, Description, IsActive, IsDeleted, CreatedBy, CreatedDate
      )
      OUTPUT INSERTED.TaskID
      VALUES (
        @ShotID, @TaskCode, @TaskName, @WorkflowStageID, @PriorityID, @StatusID,
        @EstimatedHours, @StartDate, @DueDate, @Description, 1, 0, @CreatedBy, GETDATE()
      );
    `);
    const taskId = result.recordset[0].TaskID;

    if (assignedArtistId) {
      const assignReq = new sql.Request(transaction);
      assignReq.input('TaskID', sql.BigInt, taskId);
      assignReq.input('UserID', sql.BigInt, assignedArtistId);
      assignReq.input('AssignedBy', sql.BigInt, createdBy);
      assignReq.input('TargetHours', sql.Decimal(10, 2), parsedEstHours);
      assignReq.input('StatusID', sql.BigInt, 1);

      await assignReq.query(`
        INSERT INTO TaskAssignment (TaskID, UserID, AssignedBy, AssignedDate, TargetHours, StatusID)
        VALUES (@TaskID, @UserID, @AssignedBy, GETDATE(), @TargetHours, @StatusID);
      `);

      await logTaskHistory(transaction, taskId, null, 1, createdBy, 'Task created manually and assigned');
      await logTaskAssignmentHistory(transaction, taskId, assignedArtistId, createdBy, 'Assign', parsedEstHours);
      await createNotification(transaction, assignedArtistId, 'NEW_ASSIGNMENT', 'New Assignment', `You have been assigned to new task ${finalTaskCode}.`, taskId);
    } else {
      await logTaskHistory(transaction, taskId, null, null, createdBy, 'Task created manually');
    }

    await new sql.Request(transaction)
      .input('TableName', sql.VarChar(200), 'TaskMaster')
      .input('RecordID', sql.BigInt, taskId)
      .input('ActionType', sql.VarChar(20), 'CREATE_MANUAL_TASK')
      .input('NewValue', sql.VarChar(sql.MAX), JSON.stringify({
        TaskID: Number(taskId),
        TaskCode: finalTaskCode,
        TaskName: safeTaskName,
        ShotID: parsedShotId,
        WorkflowStageID: resolvedStageId || null,
        EstimatedHours: parsedEstHours,
        CreatedBy: createdBy
      }))
      .input('ChangedBy', sql.BigInt, createdBy)
      .input('IPAddress', sql.VarChar(100), req.ip ? String(req.ip).slice(0, 100) : null)
      .input('MachineName', sql.VarChar(200), req.headers['x-machine-name'] ? String(req.headers['x-machine-name']).slice(0, 200) : null)
      .input('Remarks', sql.VarChar(1000), `Manual task ${finalTaskCode} created`.slice(0, 1000))
      .query(`
        INSERT INTO AuditLog (TableName, RecordID, ActionType, OldValue, NewValue, ChangedBy, ChangedDate, IPAddress, MachineName, Remarks)
        VALUES (@TableName, @RecordID, @ActionType, NULL, @NewValue, @ChangedBy, GETDATE(), @IPAddress, @MachineName, @Remarks)
      `);

    await transaction.commit();
    return res.json({ success: true, message: 'Task created successfully', taskId: Number(taskId), taskCode: finalTaskCode, isManualTask: true });
  } catch (err) {
    if (transaction) {
      try { await transaction.rollback(); } catch {}
    }
    console.error('[createTask] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to create task', error: err.message });
  }
}

// 5. GET /api/tasks/:id/timeline - Fetch unified activity timeline
async function getTaskTimeline(req, res) {
  try {
    const { id } = req.params;
    const taskId = parseInt(id, 10);
    if (isNaN(taskId)) return res.status(400).json({ success: false, message: 'Invalid taskId' });

    const pool = await sql.connect(config);
    const request = pool.request();
    request.input('TaskId', sql.BigInt, taskId);

    const query = `
      SELECT
        'assignment' as eventType,
        ah.CreatedOn as eventDate,
        u1.FullName as actorName,
        u2.FullName as targetName,
        'Assigned task' as action,
        ah.Remarks as details,
        NULL as statusName
      FROM TaskAssignmentHistory ah
      LEFT JOIN UserMaster u1 ON ah.AssignedByUserID = u1.UserId
      LEFT JOIN UserMaster u2 ON ah.AssignedToUserID = u2.UserId
      WHERE ah.TaskID = @TaskId

      UNION ALL

      SELECT
        'status_change' as eventType,
        th.ChangedDate as eventDate,
        u.FullName as actorName,
        NULL as targetName,
        'Changed status to ' + st.StatusName as action,
        th.Remarks as details,
        st.StatusName as statusName
      FROM TaskHistory th
      LEFT JOIN UserMaster u ON th.ChangedBy = u.UserId
      LEFT JOIN StatusMaster st ON th.NewStatusID = st.StatusId
      WHERE th.TaskID = @TaskId

      UNION ALL

      SELECT
        'review' as eventType,
        tr.ReviewDate as eventDate,
        u.FullName as actorName,
        NULL as targetName,
        'Reviewed task: ' + tr.ReviewStatus as action,
        tr.Remarks as details,
        tr.ReviewStatus as statusName
      FROM TaskReview tr
      LEFT JOIN UserMaster u ON tr.ReviewerID = u.UserId
      WHERE tr.TaskID = @TaskId

      UNION ALL

      SELECT
        'rework' as eventType,
        trw.RequestedDate as eventDate,
        u.FullName as actorName,
        u2.FullName as targetName,
        'Requested Rework (Round ' + CAST(trw.ReworkRound AS varchar) + ')' as action,
        trw.Reason as details,
        'Rework' as statusName
      FROM TaskRework trw
      LEFT JOIN UserMaster u ON trw.RequestedBy = u.UserId
      LEFT JOIN UserMaster u2 ON trw.AssignedToUserID = u2.UserId
      WHERE trw.TaskID = @TaskId

      UNION ALL

      SELECT
        'timelog' as eventType,
        tl.EndTime as eventDate,
        u.FullName as actorName,
        NULL as targetName,
        'Logged ' + CAST(tl.HoursWorked AS varchar) + ' hours' as action,
        tl.Remarks as details,
        NULL as statusName
      FROM TimeLog tl
      LEFT JOIN UserMaster u ON tl.UserID = u.UserId
      WHERE tl.TaskID = @TaskId AND tl.EndTime IS NOT NULL

      ORDER BY eventDate ASC;
    `;

    const result = await request.query(query);
    const items = result.recordset || [];
    if (shouldMaskEstimatedBid(req.user)) {
      items.forEach(t => {
        t.estimatedHours = null;
        t.estimatedBid = null;
      });
    }
    return res.json({ success: true, items });
  } catch (err) {
    console.error('[getTaskTimeline] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch timeline', error: err.message });
  }
}

async function reopenForClientRevision(req, res) {
  try {
    const taskId = parseInt(req.params.id, 10);
    const authUserId = parseInt(req.user?.userId, 10);
    const roleName = req.user?.roleName || '';
    const isManagementRole = ['Super Admin', 'Admin', 'Production Head', 'Team Lead', 'Lead'].includes(roleName);

    if (isNaN(taskId) || taskId <= 0) {
      return res.status(400).json({ error: 'INVALID_TASK_ID', message: 'Task ID must be a positive integer.' });
    }
    if (isNaN(authUserId) || authUserId <= 0) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid authenticated user.' });
    }

    const pool = await sql.connect(config);
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
      // 1. Lock and validate TaskMaster
      const taskReq = new sql.Request(transaction);
      taskReq.input('TaskId', sql.BigInt, taskId);
      const taskRes = await taskReq.query(`
        SELECT t.TaskID, t.StatusID, t.TaskCode
        FROM TaskMaster t WITH (UPDLOCK, HOLDLOCK)
        WHERE t.TaskID = @TaskId AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
      `);

      if (!taskRes.recordset || taskRes.recordset.length === 0) {
        await transaction.rollback();
        return res.status(404).json({ error: 'TASK_NOT_FOUND', message: `Task ${taskId} not found.` });
      }

      const task = taskRes.recordset[0];

      // Fetch and lock all TaskAssignment rows for this task
      const assignReq = new sql.Request(transaction);
      assignReq.input('TaskId', sql.BigInt, taskId);
      const assignRes = await assignReq.query(`
        SELECT ta.AssignmentID, ta.UserID, ta.AssignedBy, ta.StatusID
        FROM TaskAssignment ta WITH (UPDLOCK, HOLDLOCK)
        WHERE ta.TaskID = @TaskId
        ORDER BY ta.AssignmentID ASC
      `);
      const assignments = assignRes.recordset || [];

      let targetAssignment = null;
      if (!isManagementRole) {
        // Non-management caller (Artist): verify strict task ownership & completed assignment status
        targetAssignment = assignments.find((a) => Number(a.UserID) === authUserId) || null;
        if (!targetAssignment) {
          await transaction.rollback();
          return res.status(403).json({
            error: 'FORBIDDEN',
            message: 'Forbidden: You can only reopen tasks assigned to you.'
          });
        }
        if (parseInt(targetAssignment.StatusID, 10) !== 4) {
          await transaction.rollback();
          return res.status(400).json({
            error: 'INVALID_STATUS',
            message: 'Your task assignment must be in Completed status to reopen for client revision.'
          });
        }
      } else {
        // Management roles (Super Admin, Admin, Production Head, Team Lead): preserve effective Completed check
        const effectiveStatusId = resolveEffectiveTaskStatusId(assignments.map(a => a.StatusID), task.StatusID);
        if (effectiveStatusId !== 4) {
          await transaction.rollback();
          return res.status(400).json({ error: 'INVALID_STATUS', message: 'Task must be in Completed status to reopen for client revision.' });
        }
        targetAssignment = assignments[0] || null;
      }

      // 2. Fetch NextRound from TaskRework
      const roundReq = new sql.Request(transaction);
      roundReq.input('TaskId', sql.BigInt, taskId);
      const roundRes = await roundReq.query(`
        SELECT ISNULL(MAX(ReworkRound), 0) + 1 AS NextRound FROM TaskRework WHERE TaskID = @TaskId
      `);
      const nextRound = roundRes.recordset[0].NextRound;

      // 3. Insert TaskRework record
      const insertRewReq = new sql.Request(transaction);
      insertRewReq.input('TaskId', sql.BigInt, taskId);
      insertRewReq.input('RequestedBy', sql.BigInt, authUserId);
      insertRewReq.input('Reason', sql.VarChar(500), 'Client Revision');
      insertRewReq.input('AssignedToUserID', sql.BigInt, !isManagementRole ? authUserId : (targetAssignment?.UserID || authUserId));
      insertRewReq.input('AssignedByUserID', sql.BigInt, targetAssignment?.AssignedBy || authUserId);
      insertRewReq.input('ReworkRound', sql.Int, nextRound);
      insertRewReq.input('PreviousWorkedMinutes', sql.Int, 0);
      insertRewReq.input('TotalWorkedMinutes', sql.Int, 0);
      insertRewReq.input('CreatedBy', sql.BigInt, authUserId);

      await insertRewReq.query(`
        INSERT INTO TaskRework (
          TaskID, RequestedBy, RequestedDate, Reason, StatusID, ReviewID,
          AssignedToUserID, AssignedByUserID, ReworkRound,
          PreviousWorkedMinutes, AdditionalWorkedMinutes, TotalWorkedMinutes,
          ReviewerRemarks, IsCompleted, CreatedBy, CreatedDate, IsDeleted
        )
        VALUES (
          @TaskId, @RequestedBy, GETDATE(), @Reason, 5, NULL,
          @AssignedToUserID, @AssignedByUserID, @ReworkRound,
          @PreviousWorkedMinutes, 0, @TotalWorkedMinutes,
          NULL, 0, @CreatedBy, GETDATE(), 0
        )
      `);

      // 4. Update TaskAssignment.StatusID = 5 (only requesting artist's assignment for Artist; completed assignments for Management)
      if (!isManagementRole && targetAssignment) {
        const updateAssignReq = new sql.Request(transaction);
        updateAssignReq.input('AssignmentId', sql.BigInt, targetAssignment.AssignmentID);
        await updateAssignReq.query(`
          UPDATE TaskAssignment
          SET StatusID = 5
          WHERE AssignmentID = @AssignmentId
        `);
      } else {
        const updateAllAssignReq = new sql.Request(transaction);
        updateAllAssignReq.input('TaskId', sql.BigInt, taskId);
        await updateAllAssignReq.query(`
          UPDATE TaskAssignment
          SET StatusID = 5
          WHERE TaskID = @TaskId AND StatusID = 4
        `);
      }

      // 5. Synchronize TaskMaster StatusID via authoritative rollup
      const syncRes = await syncTaskMasterStatusInTx(transaction, taskId, authUserId);

      // 6. Log History & Notify
      const oldStatusId = parseInt(task.StatusID, 10) || 4;
      await logTaskHistory(transaction, taskId, oldStatusId, syncRes.newStatusId, authUserId, 'Reopened for Client Revision');
      if (!isManagementRole) {
        if (targetAssignment?.AssignedBy && Number(targetAssignment.AssignedBy) !== authUserId) {
          await createNotification(transaction, targetAssignment.AssignedBy, 'CLIENT_REVISION', 'Client Revision', `Task ${task.TaskCode} was reopened for Client Revision by the assigned artist.`, taskId);
        }
      } else if (targetAssignment?.UserID) {
        await createNotification(transaction, targetAssignment.UserID, 'CLIENT_REVISION', 'Client Revision', `Task ${task.TaskCode} has been reopened for Client Revision.`, taskId);
      }

      await transaction.commit();

      return res.status(200).json({
        success: true,
        message: 'Task reopened for Client Revision successfully.',
        taskId,
        statusId: 5
      });
    } catch (txErr) {
      await transaction.rollback();
      throw txErr;
    }
  } catch (err) {
    console.error('[reopenForClientRevision] Error:', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Failed to reopen task.', details: err.message });
  }
}

/**
 * POST /api/tasks/:id/complete-unassigned
 * Super Admin ONLY: Marks an unassigned task (regardless of EstimatedHours/Bid)
 * as Completed (StatusID = 4) without creating fake artist assignments, and
 * recalculates ShotMaster completion when all required tasks on the shot complete.
 */
async function completeUnassignedTask(req, res) {
  const adminUserId = req.user?.userId;
  const requesterRole = (req.user?.roleName || '').trim();

  if (!adminUserId || requesterRole !== 'Super Admin') {
    return res.status(403).json({
      success: false,
      message: 'Forbidden: Only Super Admin can mark unassigned tasks as Completed.'
    });
  }

  const taskId = parseInt(req.params.id, 10);
  if (isNaN(taskId) || taskId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid task ID.' });
  }

  const customRemarks = typeof req.body?.remarks === 'string' ? req.body.remarks.trim().slice(0, 300) : '';

  let transaction;
  try {
    const pool = await sql.connect(config);
    transaction = new sql.Transaction(pool);
    await transaction.begin();

    // Verify in DB that authenticated user is active Super Admin
    const roleCheckReq = new sql.Request(transaction);
    roleCheckReq.input('AdminUserId', sql.BigInt, adminUserId);
    const roleCheckRes = await roleCheckReq.query(`
      SELECT u.UserId, u.FullName, u.IsActive, r.RoleName
      FROM UserMaster u
      LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
      WHERE u.UserId = @AdminUserId
    `);

    if (roleCheckRes.recordset.length === 0) {
      await transaction.rollback();
      return res.status(403).json({ success: false, message: 'Forbidden: Authenticated user not found.' });
    }

    const dbUser = roleCheckRes.recordset[0];
    if (!dbUser.IsActive || (dbUser.RoleName || '').trim() !== 'Super Admin') {
      await transaction.rollback();
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Only an active Super Admin can mark unassigned tasks as Completed.'
      });
    }

    // Resolve Completed StatusId
    const statusReq = new sql.Request(transaction);
    const statusRes = await statusReq.query(`
      SELECT TOP 1 StatusId FROM StatusMaster WHERE StatusName = 'Completed'
    `);
    const completedStatusId = statusRes.recordset[0]?.StatusId || 4;

    // Fetch and lock TaskMaster + ShotMaster
    const taskReq = new sql.Request(transaction);
    taskReq.input('TaskId', sql.BigInt, taskId);
    const taskRes = await taskReq.query(`
      SELECT tm.TaskID,
             tm.TaskCode,
             tm.ShotID,
             tm.StatusID AS TaskStatusID,
             tm.EstimatedHours,
             tm.IsActive,
             tm.IsDeleted,
             sh.ShotId AS ShotExistsId,
             sh.ShotCode,
             sh.StatusId AS ShotStatusID
      FROM TaskMaster tm WITH (UPDLOCK, HOLDLOCK)
      LEFT JOIN ShotMaster sh WITH (UPDLOCK, HOLDLOCK) ON tm.ShotID = sh.ShotId
      WHERE tm.TaskID = @TaskId
    `);

    if (taskRes.recordset.length === 0) {
      await transaction.rollback();
      return res.status(404).json({ success: false, message: 'Task not found.' });
    }

    const row = taskRes.recordset[0];
    if (row.IsActive === false || row.IsDeleted === true) {
      await transaction.rollback();
      return res.status(404).json({ success: false, message: 'Task is inactive or deleted.' });
    }

    // Verify valid Task <-> Shot relationship
    if (!row.ShotID || !row.ShotExistsId) {
      await transaction.rollback();
      return res.status(400).json({ success: false, message: 'Task does not have a valid Shot relationship.' });
    }

    // Verify task is not already Completed
    if (Number(row.TaskStatusID) === Number(completedStatusId)) {
      await transaction.rollback();
      return res.status(409).json({ success: false, message: 'This task is already marked as Completed.' });
    }

    // Verify task has NO active artist assignments
    const assignReq = new sql.Request(transaction);
    assignReq.input('TaskId', sql.BigInt, taskId);
    const assignRes = await assignReq.query(`
      SELECT COUNT(*) AS AssignCount
      FROM TaskAssignment WITH (UPDLOCK, HOLDLOCK)
      WHERE TaskID = @TaskId
    `);
    const assignCount = Number(assignRes.recordset[0]?.AssignCount || 0);
    if (assignCount > 0) {
      await transaction.rollback();
      return res.status(409).json({
        success: false,
        message: 'Task has active artist assignment(s) and is not unassigned.'
      });
    }

    // Update ONLY this TaskMaster row to Completed (no fake TaskAssignment rows created)
    const updateTaskReq = new sql.Request(transaction);
    updateTaskReq.input('TaskId', sql.BigInt, taskId);
    updateTaskReq.input('CompletedStatusID', sql.BigInt, completedStatusId);
    updateTaskReq.input('ModifiedBy', sql.BigInt, adminUserId);
    await updateTaskReq.query(`
      UPDATE TaskMaster
      SET StatusID = @CompletedStatusID,
          ModifiedBy = @ModifiedBy,
          ModifiedDate = SYSDATETIME()
      WHERE TaskID = @TaskId
    `);

    const estHours = Number(row.EstimatedHours || 0);
    const estBid = (estHours / 8).toFixed(2);
    const baseRemark = `Unassigned task ${row.TaskCode || taskId} (${estBid} Bid) marked Completed by Super Admin (${dbUser.FullName || 'Super Admin'})`;
    const auditRemark = customRemarks ? `${baseRemark}: ${customRemarks}` : baseRemark;

    await logTaskHistory(
      transaction,
      taskId,
      row.TaskStatusID,
      completedStatusId,
      adminUserId,
      auditRemark.slice(0, 500)
    );

    // Recalculate ShotMaster completion: mark Completed ONLY when all active tasks (and assignments) on shot are Completed
    const pendingShotReq = new sql.Request(transaction);
    pendingShotReq.input('ShotID', sql.BigInt, row.ShotID);
    pendingShotReq.input('CompletedStatusID', sql.BigInt, completedStatusId);
    const pendingShotRes = await pendingShotReq.query(`
      SELECT COUNT(*) AS IncompleteTaskCount
      FROM TaskMaster tm WITH (UPDLOCK, HOLDLOCK)
      WHERE tm.ShotID = @ShotID
        AND ISNULL(tm.IsActive, 1) = 1
        AND ISNULL(tm.IsDeleted, 0) = 0
        AND (
          ISNULL(tm.StatusID, 1) != @CompletedStatusID
          OR EXISTS (
            SELECT 1
            FROM TaskAssignment ta2 WITH (UPDLOCK, HOLDLOCK)
            WHERE ta2.TaskID = tm.TaskID
              AND ISNULL(ta2.StatusID, 1) != @CompletedStatusID
          )
        )
    `);
    const incompleteTasksOnShot = Number(pendingShotRes.recordset[0]?.IncompleteTaskCount || 0);

    let shotStatusUpdated = false;
    let newShotStatusId = row.ShotStatusID !== null && row.ShotStatusID !== undefined ? Number(row.ShotStatusID) : null;

    if (incompleteTasksOnShot === 0 && Number(row.ShotStatusID) !== Number(completedStatusId)) {
      const updateShotReq = new sql.Request(transaction);
      updateShotReq.input('ShotID', sql.BigInt, row.ShotID);
      updateShotReq.input('CompletedStatusID', sql.BigInt, completedStatusId);
      await updateShotReq.query(`
        UPDATE ShotMaster
        SET StatusId = @CompletedStatusID
        WHERE ShotId = @ShotID
      `);
      newShotStatusId = Number(completedStatusId);
      shotStatusUpdated = true;
    }

    await transaction.commit();

    return res.json({
      success: true,
      message: `Unassigned task ${row.TaskCode || taskId} marked as Completed.`,
      taskId,
      taskCode: row.TaskCode,
      shotId: Number(row.ShotID),
      shotCode: row.ShotCode || null,
      estimatedHours: estHours,
      estimatedBid: Number(estBid),
      previousTaskStatusId: row.TaskStatusID !== null && row.TaskStatusID !== undefined ? Number(row.TaskStatusID) : null,
      taskStatusId: Number(completedStatusId),
      shotStatusUpdated,
      shotStatusId: newShotStatusId,
      completedBy: Number(adminUserId)
    });
  } catch (err) {
    if (transaction) {
      try {
        await transaction.rollback();
      } catch (rollbackErr) {
        console.error('[completeUnassignedTask] Rollback error:', rollbackErr);
      }
    }
    console.error('[completeUnassignedTask] Error:', err);
    return res.status(500).json({
      success: false,
      message: 'Failed to mark unassigned task as Completed.',
      error: err.message
    });
  }
}

async function inspectTaskDeletionEligibility(executor, taskId, withLocks = false) {
  const lockHint = withLocks ? 'WITH (UPDLOCK, HOLDLOCK)' : '';
  const req = new sql.Request(executor);
  req.input('TaskId', sql.BigInt, taskId);

  const res = await req.query(`
    SELECT
      t.TaskID,
      t.TaskCode,
      t.TaskName,
      t.ShotID,
      t.WorkflowStageID,
      t.StatusID,
      t.EstimatedHours,
      t.StartDate,
      t.DueDate,
      t.IsActive,
      t.IsDeleted,
      t.CreatedBy,
      t.CreatedDate,
      s.ShotCode,
      seq.SequenceId,
      seq.SequenceCode,
      r.ReelId,
      r.ReelName,
      pm.ProjectId,
      pm.ProjectCode,
      pm.ProjectName,
      ISNULL(wsm.StageName, 'General') AS StageName,
      ISNULL(sm.StatusName, 'Unassigned') AS StatusName,
      CASE WHEN EXISTS (
        SELECT 1 FROM ImportBatchDetail ibd ${lockHint}
        WHERE ibd.EntityType = 'TASK' AND ibd.ImportedRecordID = t.TaskID
      ) THEN 'Excel Import'
      WHEN t.StartDate IS NOT NULL OR EXISTS (
        SELECT 1 FROM TaskHistory th_o ${lockHint}
        WHERE th_o.TaskID = t.TaskID AND th_o.Remarks LIKE 'Task created manually%'
      ) THEN 'Manual Task'
      ELSE 'Excel Import / Historical' END AS CreationSource,
      (SELECT COUNT(*) FROM TaskAssignment ta ${lockHint} WHERE ta.TaskID = t.TaskID) AS AssignmentCount,
      (SELECT COUNT(*) FROM TaskAssignmentHistory tah ${lockHint} WHERE tah.TaskID = t.TaskID) AS AssignmentHistoryCount,
      (SELECT COUNT(*) FROM TimeLog tl ${lockHint} WHERE tl.TaskID = t.TaskID) AS TimeLogCount,
      (SELECT COALESCE(SUM(HoursWorked), 0) FROM TimeLog tl ${lockHint} WHERE tl.TaskID = t.TaskID) AS LoggedHours,
      (SELECT COUNT(*) FROM TaskReview tr ${lockHint} WHERE tr.TaskID = t.TaskID) AS ReviewCount,
      (SELECT COUNT(*) FROM TaskRework trw ${lockHint} WHERE trw.TaskID = t.TaskID AND ISNULL(trw.IsDeleted, 0) = 0) AS ReworkCount,
      (SELECT COUNT(*) FROM TaskHistory th ${lockHint} WHERE th.TaskID = t.TaskID AND ISNULL(th.Remarks, '') NOT LIKE 'Task created manually%') AS HistoryCount,
      (SELECT COUNT(*) FROM TaskComment tc ${lockHint} WHERE tc.TaskID = t.TaskID) AS CommentCount,
      (SELECT COUNT(*) FROM Attachment att ${lockHint} WHERE att.TaskId = t.TaskID) AS AttachmentCount,
      (SELECT COUNT(*) FROM TaskTransferHistory tth ${lockHint} WHERE tth.TaskID = t.TaskID) AS TransferCount,
      (SELECT COUNT(*) FROM ArtistWorkStatusLog aw ${lockHint} WHERE aw.RelatedTaskID = t.TaskID) AS WorkStatusLogCount,
      (SELECT COUNT(*) FROM Notification n ${lockHint} WHERE n.ReferenceID = t.TaskID AND n.NotificationType IN ('NEW_ASSIGNMENT', 'TASK_ASSIGNED', 'TASK_APPROVED', 'REWORK_REQUESTED', 'CLIENT_REWORK_REQUESTED')) AS NotificationCount
    FROM TaskMaster t ${lockHint}
    INNER JOIN ShotMaster s ${lockHint} ON t.ShotID = s.ShotId
    LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
    LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
    LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
    LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
    LEFT JOIN StatusMaster sm ON t.StatusID = sm.StatusId
    WHERE t.TaskID = @TaskId
  `);

  if (!res.recordset || res.recordset.length === 0) {
    return { exists: false };
  }

  const row = res.recordset[0];
  const isActive = row.IsActive !== false && row.IsActive !== 0;
  const isDeleted = row.IsDeleted === true || row.IsDeleted === 1;
  const rawStatusId = row.StatusID !== null && row.StatusID !== undefined ? Number(row.StatusID) : null;

  const dependencies = {
    assignmentCount: Number(row.AssignmentCount || 0),
    assignmentHistoryCount: Number(row.AssignmentHistoryCount || 0),
    timeLogCount: Number(row.TimeLogCount || 0),
    loggedHours: Number(row.LoggedHours || 0),
    reviewCount: Number(row.ReviewCount || 0),
    reworkCount: Number(row.ReworkCount || 0),
    historyCount: Number(row.HistoryCount || 0),
    commentCount: Number(row.CommentCount || 0),
    attachmentCount: Number(row.AttachmentCount || 0),
    transferCount: Number(row.TransferCount || 0),
    workStatusLogCount: Number(row.WorkStatusLogCount || 0),
    notificationCount: Number(row.NotificationCount || 0)
  };

  const blockingReasons = [];
  if (!isActive || isDeleted) {
    blockingReasons.push('Task is already inactive or soft-deleted.');
  }
  if (dependencies.assignmentCount > 0) blockingReasons.push(`${dependencies.assignmentCount} artist assignment(s) exist.`);
  if (dependencies.assignmentHistoryCount > 0) blockingReasons.push(`${dependencies.assignmentHistoryCount} assignment history record(s) exist.`);
  if (dependencies.timeLogCount > 0 || dependencies.loggedHours > 0) {
    blockingReasons.push(`${dependencies.timeLogCount} TimeLog entry/entries (${dependencies.loggedHours.toFixed(2)}h) exist.`);
  }
  if (dependencies.reviewCount > 0) blockingReasons.push(`${dependencies.reviewCount} review record(s) exist.`);
  if (dependencies.reworkCount > 0) blockingReasons.push(`${dependencies.reworkCount} rework record(s) exist.`);
  if (dependencies.historyCount > 0) blockingReasons.push(`${dependencies.historyCount} task workflow history entry/entries exist.`);
  if (dependencies.commentCount > 0) blockingReasons.push(`${dependencies.commentCount} task comment(s) exist.`);
  if (dependencies.attachmentCount > 0) blockingReasons.push(`${dependencies.attachmentCount} attachment/version file(s) exist.`);
  if (dependencies.transferCount > 0) blockingReasons.push(`${dependencies.transferCount} transfer history record(s) exist.`);
  if (dependencies.workStatusLogCount > 0) blockingReasons.push(`${dependencies.workStatusLogCount} artist work-status log(s) exist.`);
  if (dependencies.notificationCount > 0) blockingReasons.push(`${dependencies.notificationCount} task notification(s) exist.`);
  if (rawStatusId !== null && rawStatusId !== 1) blockingReasons.push(`Task status is '${row.StatusName}'.`);

  return {
    exists: true,
    isActive,
    isDeleted,
    taskId: Number(row.TaskID),
    taskCode: row.TaskCode,
    taskName: row.TaskName,
    shotId: Number(row.ShotID),
    shotCode: row.ShotCode,
    projectId: row.ProjectId ? Number(row.ProjectId) : null,
    projectName: row.ProjectName || row.ProjectCode || '',
    reelName: row.ReelName || row.SequenceCode || '',
    stageId: row.WorkflowStageID ? Number(row.WorkflowStageID) : null,
    stage: row.StageName,
    statusId: rawStatusId,
    statusName: row.StatusName,
    estimatedHours: Number(row.EstimatedHours || 0),
    estimatedBid: Number((Number(row.EstimatedHours || 0) / 8).toFixed(2)),
    createdDate: row.CreatedDate,
    creationSource: row.CreationSource,
    canDelete: blockingReasons.length === 0,
    blockingReasons,
    dependencies
  };
}

// GET /api/tasks/:id/delete-preview - Read-only dependency verification (Admin / Super Admin ONLY)
async function getTaskDeletePreview(req, res) {
  try {
    const taskId = parseInt(req.params.id, 10);
    if (isNaN(taskId) || taskId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid task ID.' });
    }

    const pool = await sql.connect(config);
    const preview = await inspectTaskDeletionEligibility(pool, taskId, false);
    if (!preview.exists) {
      return res.status(404).json({ success: false, message: `Task ${taskId} not found.` });
    }

    return res.json({ success: true, data: preview });
  } catch (err) {
    console.error('[getTaskDeletePreview] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to inspect task deletion eligibility.', error: err.message });
  }
}

// DELETE /api/tasks/:id - Safe transactional soft-delete for unused tasks (Admin / Super Admin ONLY)
async function deleteTask(req, res) {
  let transaction = null;
  try {
    const taskId = parseInt(req.params.id, 10);
    if (isNaN(taskId) || taskId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid task ID.' });
    }

    const cleanReason = String(req.body?.reason || '').trim();
    if (!cleanReason) {
      return res.status(400).json({ success: false, message: 'Deletion reason is mandatory.' });
    }
    if (cleanReason.length > 900) {
      return res.status(400).json({ success: false, message: 'Deletion reason cannot exceed 900 characters.' });
    }

    const adminUserId = req.user?.userId ? Number(req.user.userId) : null;
    if (!adminUserId) {
      return res.status(401).json({ success: false, message: 'Unauthorized.' });
    }

    const pool = await sql.connect(config);
    transaction = new sql.Transaction(pool);
    await transaction.begin();

    await new sql.Request(transaction)
      .input('Resource', sql.NVarChar(255), `TaskMaster:${taskId}`)
      .query(`
        DECLARE @lockResult INT;
        EXEC @lockResult = sp_getapplock
          @Resource = @Resource,
          @LockMode = 'Exclusive',
          @LockOwner = 'Transaction',
          @LockTimeout = 10000;
        IF @lockResult < 0
          THROW 51000, 'Another operation is currently modifying this task. Please retry.', 1;
      `);

    const audit = await inspectTaskDeletionEligibility(transaction, taskId, true);
    if (!audit.exists) {
      await transaction.rollback();
      return res.status(404).json({ success: false, message: `Task ${taskId} not found.` });
    }
    if (!audit.isActive || audit.isDeleted) {
      await transaction.rollback();
      return res.status(409).json({ success: false, message: `Task ${audit.taskCode} has already been deleted.`, details: audit });
    }
    if (!audit.canDelete) {
      await transaction.rollback();
      return res.status(409).json({
        success: false,
        message: `Cannot delete task "${audit.taskCode}": ${audit.blockingReasons.join(' ')}`,
        details: audit
      });
    }

    const updRes = await new sql.Request(transaction)
      .input('TaskId', sql.BigInt, taskId)
      .input('ModifiedBy', sql.BigInt, adminUserId)
      .query(`
        UPDATE TaskMaster
        SET IsActive = 0,
            IsDeleted = 1,
            ModifiedBy = @ModifiedBy,
            ModifiedDate = GETDATE()
        WHERE TaskID = @TaskId
          AND (IsActive = 1 OR IsActive IS NULL)
          AND (IsDeleted = 0 OR IsDeleted IS NULL)
      `);

    if (!updRes.rowsAffected || updRes.rowsAffected[0] !== 1) {
      await transaction.rollback();
      return res.status(409).json({ success: false, message: 'Concurrent modification prevented task deletion. Please refresh and retry.' });
    }

    const adminNameRes = await new sql.Request(transaction)
      .input('UID', sql.BigInt, adminUserId)
      .query(`SELECT FullName FROM UserMaster WHERE UserId = @UID`);
    const adminName = adminNameRes.recordset?.[0]?.FullName || `User #${adminUserId}`;

    await logTaskHistory(
      transaction,
      taskId,
      audit.statusId,
      audit.statusId,
      adminUserId,
      `Task soft-deleted by ${adminName}: ${cleanReason}`.slice(0, 500)
    );

    const oldValueJson = JSON.stringify({
      TaskID: audit.taskId,
      TaskCode: audit.taskCode,
      TaskName: audit.taskName,
      ShotID: audit.shotId,
      CreationSource: audit.creationSource,
      IsActive: 1,
      IsDeleted: 0,
      StatusID: audit.statusId,
      EstimatedHours: audit.estimatedHours
    });
    const newValueJson = JSON.stringify({
      TaskID: audit.taskId,
      TaskCode: audit.taskCode,
      IsActive: 0,
      IsDeleted: 1,
      DeletedBy: adminUserId,
      DeletedByName: adminName,
      Reason: cleanReason
    });

    await new sql.Request(transaction)
      .input('TableName', sql.VarChar(200), 'TaskMaster')
      .input('RecordID', sql.BigInt, taskId)
      .input('ActionType', sql.VarChar(20), 'DELETE_TASK')
      .input('OldValue', sql.VarChar(sql.MAX), oldValueJson)
      .input('NewValue', sql.VarChar(sql.MAX), newValueJson)
      .input('ChangedBy', sql.BigInt, adminUserId)
      .input('IPAddress', sql.VarChar(100), req.ip ? String(req.ip).slice(0, 100) : null)
      .input('MachineName', sql.VarChar(200), req.headers['x-machine-name'] ? String(req.headers['x-machine-name']).slice(0, 200) : null)
      .input('Remarks', sql.VarChar(1000), cleanReason.slice(0, 1000))
      .query(`
        INSERT INTO AuditLog (
          TableName, RecordID, ActionType, OldValue, NewValue,
          ChangedBy, ChangedDate, IPAddress, MachineName, Remarks
        ) VALUES (
          @TableName, @RecordID, @ActionType, @OldValue, @NewValue,
          @ChangedBy, GETDATE(), @IPAddress, @MachineName, @Remarks
        )
      `);

    await transaction.commit();

    return res.json({
      success: true,
      message: `Task ${audit.taskCode} has been soft-deleted and audit history preserved.`,
      taskId: audit.taskId,
      taskCode: audit.taskCode,
      deletedBy: adminUserId,
      deletedByName: adminName,
      reason: cleanReason
    });
  } catch (err) {
    if (transaction) {
      try { await transaction.rollback(); } catch {}
    }
    console.error('[deleteTask] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to delete task.', error: err.message });
  }
}

router.get('/', secured(listTasks));
router.post('/', securedAny(createTask));
router.get('/department-queue', secured(getDepartmentQueue));
router.get('/department-queue/:stageId', secured(getDepartmentQueue));
router.get('/artist/:artistId', secured(getArtistTasks));
router.post('/:id/submit-review', securedAny(submitTaskForReview));
router.post('/:id/client-revision', authMiddleware(['Super Admin', 'Admin', 'Production Head', 'Team Lead', 'Artist'], reopenForClientRevision));
router.post('/:id/complete-unassigned', authMiddleware(['Super Admin'], completeUnassignedTask));
router.get('/:id/delete-preview', authMiddleware(['Super Admin', 'Admin'], getTaskDeletePreview));
router.delete('/:id', authMiddleware(['Super Admin', 'Admin'], deleteTask));
router.get('/:id/kb-history', securedAny(async (req, res) => {
  try {
    const data = await getTaskKbHistory(req.params.id);
    return res.status(200).json(data);
  } catch (err) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    console.error('[getTaskKbHistory] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load task KB history.', error: err.message });
  }
}));
router.get('/:id/reviews', securedAny(getTaskReviews));
router.get('/:id/timeline', securedAny(getTaskTimeline));
router.get('/:id', secured(getTaskById));

module.exports = router;
module.exports.reopenForClientRevision = reopenForClientRevision;
module.exports.completeUnassignedTask = completeUnassignedTask;
module.exports.deleteTask = deleteTask;
module.exports.getTaskDeletePreview = getTaskDeletePreview;
