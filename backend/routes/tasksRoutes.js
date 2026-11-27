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
const { logTaskHistory, logTaskAssignmentHistory, createNotification } = require('../utils/historyHelper');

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
        where.push('ta_agg.TaskID IS NULL');
      } else {
        const parsedStatusId = parseInt(statusId, 10);
        if (!isNaN(parsedStatusId)) {
          request.input('StatusId', sql.BigInt, parsedStatusId);
          where.push('t.StatusID = @StatusId');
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
          WHEN ta_agg.anyUserId IS NULL THEN 'Unassigned'
          ELSE ISNULL(st.StatusName, 'Assigned')
        END AS status,
        CASE
          WHEN ta_agg.anyUserId IS NULL THEN NULL
          ELSE t.StatusID
        END AS statusId,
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
          ISNULL((
            SELECT TOP 1 ibr.Complexity
            FROM ImportBatchRow ibr
            JOIN ImportBatch ib ON ib.ImportBatchID = ibr.ImportBatchID
            WHERE ib.ProjectID = pm.ProjectId
            AND (ibr.ShotName = s.ShotCode OR ibr.ClientShotName = s.ShotCode)
            AND (ibr.Episode = seq.SequenceCode OR ibr.Episode = r.ReelName OR ibr.Episode IS NULL OR ibr.Episode = '')
            AND ib.ImportStatus = 'APPROVED'
            ORDER BY ibr.CreatedDate DESC, ibr.BatchRowID DESC
          ), 'Unknown') AS complexity
      FROM TaskMaster t
      INNER JOIN ShotMaster s ON t.ShotID = s.ShotId
      LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
      LEFT JOIN StatusMaster st ON t.StatusID = st.StatusId
      LEFT JOIN PriorityMaster prm ON t.PriorityID = prm.PriorityId
      LEFT JOIN (
        SELECT ta.TaskID,
               (
                 SELECT ta_inner.AssignmentID as assignmentId,
                        ta_inner.UserID as userId,
                        u_inner.FullName as artistName,
                        ta_inner.TargetHours as targetHours,
                        ta_inner.StatusID as statusId,
                        ta_inner.AssignedDate as assignedDate
                 FROM TaskAssignment ta_inner
                 JOIN UserMaster u_inner ON ta_inner.UserID = u_inner.UserId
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
    const { projectId, statusId, artistId, search } = req.query || {};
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

    if (projectId && projectId !== 'all') {
      const parsedProjId = parseInt(projectId, 10);
      if (!isNaN(parsedProjId)) {
        request.input('ProjectId', sql.BigInt, parsedProjId);
        where.push('pm.ProjectId = @ProjectId');
      }
    }

    if (statusId && statusId !== 'all') {
      if (statusId === 'unassigned') {
        where.push('ta_agg.TaskID IS NULL');
      } else {
        const parsedStatusId = parseInt(statusId, 10);
        if (!isNaN(parsedStatusId)) {
          request.input('StatusId', sql.BigInt, parsedStatusId);
          where.push('t.StatusID = @StatusId');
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
          WHEN ta_agg.anyUserId IS NULL THEN 'Unassigned'
          ELSE ISNULL(st.StatusName, 'Assigned')
        END AS status,
        CASE
          WHEN ta_agg.anyUserId IS NULL THEN NULL
          ELSE t.StatusID
        END AS statusId,
        ta_agg.anyArtistName AS assignedArtist,
        ta_agg.anyUserId AS assignedArtistId,
        ta_agg.anyAssignmentId AS assignmentId,
        ta_agg.assignmentsJson AS assignmentsJson,
          (
            SELECT TOP 1 ibr.Complexity
            FROM ImportBatchRow ibr
            JOIN ImportBatch ib ON ib.ImportBatchID = ibr.ImportBatchID
            WHERE ib.ProjectID = pm.ProjectId
            AND (ibr.ShotName = s.ShotCode OR ibr.ClientShotName = s.ShotCode)
            AND (ibr.Episode = seq.SequenceCode OR ibr.Episode = r.ReelName OR ibr.Episode IS NULL OR ibr.Episode = '')
            AND ib.ImportStatus = 'APPROVED'
            ORDER BY ibr.CreatedDate DESC, ibr.BatchRowID DESC
          ) AS complexity
      FROM TaskMaster t
      INNER JOIN ShotMaster s ON t.ShotID = s.ShotId
      LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
      LEFT JOIN StatusMaster st ON t.StatusID = st.StatusId
      LEFT JOIN PriorityMaster prm ON t.PriorityID = prm.PriorityId
      LEFT JOIN (
        SELECT ta.TaskID,
               (
                 SELECT ta_inner.AssignmentID as assignmentId,
                        ta_inner.UserID as userId,
                        u_inner.FullName as artistName,
                        ta_inner.TargetHours as targetHours,
                        ta_inner.StatusID as statusId,
                        ta_inner.AssignedDate as assignedDate,
                        (SELECT ISNULL(SUM(HoursWorked), 0) FROM TimeLog WHERE TaskID = ta_inner.TaskID AND UserID = ta_inner.UserID) as actualHours
                 FROM TaskAssignment ta_inner
                 JOIN UserMaster u_inner ON ta_inner.UserID = u_inner.UserId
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
    console.error('[getDepartmentQueue] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch department queue tasks', error: err.message });
  }
}

// 3. GET /api/tasks/artist/:artistId - Fetch assigned tasks for specific artist
async function getArtistTasks(req, res) {
  try {
    const { artistId } = req.params;
    const parsedArtistId = parseInt(artistId, 10);

    if (isNaN(parsedArtistId)) {
      return res.status(400).json({ success: false, message: 'Invalid artistId. Must be a bigint number.' });
    }

    const pool = await sql.connect(config);
    const request = pool.request();
    request.input('ArtistId', sql.BigInt, parsedArtistId);

    const query = `
      WITH ActiveAssignments AS (
        SELECT * FROM (
            SELECT TaskID, UserID, TargetHours, AssignedDate, Remarks, AssignmentID, StatusID,
                   ROW_NUMBER() OVER (PARTITION BY TaskID, UserID ORDER BY AssignmentID DESC) as rn
            FROM TaskAssignment
        ) t WHERE rn = 1
      ),
      TimeLogStats AS (
        SELECT TaskID, UserID, SUM(
          CASE
            WHEN EndTime IS NOT NULL THEN HoursWorked
            ELSE DATEDIFF(SECOND, StartTime, GETDATE()) / 3600.0
          END
        ) AS actualHours
        FROM TimeLog
        WHERE UserID = @ArtistId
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
        ISNULL(
          (
            SELECT TOP 1 ibr.Complexity
            FROM ImportBatchRow ibr
            JOIN ImportBatch ib ON ib.ImportBatchID = ibr.ImportBatchID
            WHERE ib.ProjectID = pm.ProjectId
            AND (ibr.ShotName = s.ShotCode OR ibr.ClientShotName = s.ShotCode)
            AND (ibr.Episode = seq.SequenceCode OR ibr.Episode = r.ReelName OR ibr.Episode IS NULL OR ibr.Episode = '')
            AND ib.ImportStatus = 'APPROVED'
            ORDER BY ibr.CreatedDate DESC, ibr.BatchRowID DESC
          ), 'Unknown'
        ) AS complexity
      FROM TaskMaster t
      INNER JOIN ActiveAssignments ta ON t.TaskID = ta.TaskID
      INNER JOIN ShotMaster s ON t.ShotID = s.ShotId
      LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
      LEFT JOIN StatusMaster st ON ta.StatusID = st.StatusId
      LEFT JOIN TimeLogStats tl ON t.TaskID = tl.TaskID AND ta.UserID = tl.UserID
      WHERE ta.UserID = @ArtistId AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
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
    return res.json({ success: true, items });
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
        ISNULL(st.StatusName, 'Unassigned') AS status,
        t.StatusID AS statusId,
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
          ISNULL((
            SELECT TOP 1 ibr.Complexity
            FROM ImportBatchRow ibr
            JOIN ImportBatch ib ON ib.ImportBatchID = ibr.ImportBatchID
            WHERE ib.ProjectID = pm.ProjectId
            AND (ibr.ShotName = s.ShotCode OR ibr.ClientShotName = s.ShotCode)
            AND (ibr.Episode = seq.SequenceCode OR ibr.Episode = r.ReelName OR ibr.Episode IS NULL OR ibr.Episode = '')
            AND ib.ImportStatus = 'APPROVED'
            ORDER BY ibr.CreatedDate DESC, ibr.BatchRowID DESC
          ), 'Unknown') AS complexity
      FROM TaskMaster t
      INNER JOIN ShotMaster s ON t.ShotID = s.ShotId
      LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
      LEFT JOIN StatusMaster st ON t.StatusID = st.StatusId
      LEFT JOIN PriorityMaster prm ON t.PriorityID = prm.PriorityId
      LEFT JOIN (
        SELECT ta.TaskID,
               (
                 SELECT ta_inner.AssignmentID as assignmentId,
                        ta_inner.UserID as userId,
                        u_inner.FullName as artistName,
                        ta_inner.TargetHours as targetHours,
                        ta_inner.StatusID as statusId,
                        ta_inner.AssignedDate as assignedDate
                 FROM TaskAssignment ta_inner
                 JOIN UserMaster u_inner ON ta_inner.UserID = u_inner.UserId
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
  try {
    const { shotId, taskCode, taskName, estimatedHours, dueDate, priorityId, stageId, assignedArtistId } = req.body;

    if (!shotId || !taskName) {
      return res.status(400).json({ success: false, message: 'Missing required fields: shotId, taskName' });
    }

    const pool = await sql.connect(config);
    const request = pool.request();

    request.input('ShotID', sql.BigInt, shotId);
    request.input('TaskCode', sql.VarChar, taskCode || taskName.substring(0, 10).toUpperCase());
    request.input('TaskName', sql.VarChar, taskName);
    request.input('WorkflowStageID', sql.BigInt, stageId || null);
    request.input('PriorityID', sql.BigInt, priorityId || null);
    request.input('StatusID', sql.BigInt, assignedArtistId ? 1 : null); // 1 = Assigned
    request.input('EstimatedHours', sql.Decimal, estimatedHours || 0);
    request.input('StartDate', sql.Date, new Date());
    request.input('DueDate', sql.Date, dueDate ? new Date(dueDate) : null);
    request.input('IsActive', sql.Bit, 1);
    request.input('IsDeleted', sql.Bit, 0);
    request.input('CreatedDate', sql.DateTime2, new Date());

    const insertQuery = `
      INSERT INTO TaskMaster (ShotID, TaskCode, TaskName, WorkflowStageID, PriorityID, StatusID, EstimatedHours, StartDate, DueDate, IsActive, IsDeleted, CreatedDate)
      OUTPUT INSERTED.TaskID
      VALUES (@ShotID, @TaskCode, @TaskName, @WorkflowStageID, @PriorityID, @StatusID, @EstimatedHours, @StartDate, @DueDate, @IsActive, @IsDeleted, @CreatedDate);
    `;

    // Use transaction for safer history insertion
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
      const result = await (new sql.Request(transaction)).query(`
        INSERT INTO TaskMaster (ShotID, TaskCode, TaskName, WorkflowStageID, PriorityID, StatusID, EstimatedHours, StartDate, DueDate, IsActive, IsDeleted, CreatedDate)
        OUTPUT INSERTED.TaskID
        VALUES (@ShotID, @TaskCode, @TaskName, @WorkflowStageID, @PriorityID, @StatusID, @EstimatedHours, @StartDate, @DueDate, @IsActive, @IsDeleted, @CreatedDate);
      `);
      const taskId = result.recordset[0].TaskID;

      if (assignedArtistId) {
        const assignReq = new sql.Request(transaction);
        assignReq.input('TaskID', sql.BigInt, taskId);
        assignReq.input('UserID', sql.BigInt, assignedArtistId);
        assignReq.input('AssignedBy', sql.BigInt, req.user?.userId || null);
        assignReq.input('AssignedDate', sql.DateTime2, new Date());
        assignReq.input('TargetHours', sql.Decimal, estimatedHours || 0);
        assignReq.input('StatusID', sql.BigInt, 1);

        await assignReq.query(`
          INSERT INTO TaskAssignment (TaskID, UserID, AssignedBy, AssignedDate, TargetHours, StatusID)
          VALUES (@TaskID, @UserID, @AssignedBy, @AssignedDate, @TargetHours, @StatusID);
        `);

        await logTaskHistory(transaction, taskId, null, 1, req.user?.userId || null, 'Task created and assigned');
        await logTaskAssignmentHistory(transaction, taskId, assignedArtistId, req.user?.userId || null, 'Assign', estimatedHours);
        await createNotification(transaction, assignedArtistId, 'NEW_ASSIGNMENT', 'New Assignment', `You have been assigned to new task ${taskCode || taskName.substring(0, 10).toUpperCase()}.`, taskId);
      }

      await transaction.commit();
      return res.json({ success: true, message: 'Task created successfully', taskId });
    } catch (txErr) {
      await transaction.rollback();
      throw txErr;
    }
  } catch (err) {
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
        SELECT t.TaskID, t.StatusID, t.TaskCode, ta.UserID AS AssignedToUserID, ta.AssignedBy AS AssignedByUserID
        FROM TaskMaster t WITH (UPDLOCK, HOLDLOCK)
        LEFT JOIN TaskAssignment ta ON t.TaskID = ta.TaskID
        WHERE t.TaskID = @TaskId AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
      `);

      if (!taskRes.recordset || taskRes.recordset.length === 0) {
        await transaction.rollback();
        return res.status(404).json({ error: 'TASK_NOT_FOUND', message: `Task ${taskId} not found.` });
      }

      const task = taskRes.recordset[0];
      if (parseInt(task.StatusID, 10) !== 4) {
        await transaction.rollback();
        return res.status(400).json({ error: 'INVALID_STATUS', message: 'Task must be in Completed status to reopen for client revision.' });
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
      insertRewReq.input('AssignedToUserID', sql.BigInt, task.AssignedToUserID || authUserId);
      insertRewReq.input('AssignedByUserID', sql.BigInt, task.AssignedByUserID || authUserId);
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

      // 5. Update TaskMaster StatusID = 5
      const updateTaskReq = new sql.Request(transaction);
      updateTaskReq.input('TaskId', sql.BigInt, taskId);
      await updateTaskReq.query(`
        UPDATE TaskMaster
        SET StatusID = 5
        WHERE TaskID = @TaskId
      `);

      // 6. Log History & Notify
      await logTaskHistory(transaction, taskId, 4, 5, authUserId, 'Reopened for Client Revision');
      if (task.AssignedToUserID) {
        await createNotification(transaction, task.AssignedToUserID, 'CLIENT_REVISION', 'Client Revision', `Task ${task.TaskCode} has been reopened for Client Revision.`, taskId);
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

router.get('/', secured(listTasks));
router.post('/', securedAny(createTask));
router.get('/department-queue', secured(getDepartmentQueue));
router.get('/department-queue/:stageId', secured(getDepartmentQueue));
router.get('/artist/:artistId', secured(getArtistTasks));
router.post('/:id/submit-review', securedAny(submitTaskForReview));
router.post('/:id/client-revision', securedProduction(reopenForClientRevision));
router.get('/:id/reviews', securedAny(getTaskReviews));
router.get('/:id/timeline', securedAny(getTaskTimeline));
router.get('/:id', secured(getTaskById));

module.exports = router;
