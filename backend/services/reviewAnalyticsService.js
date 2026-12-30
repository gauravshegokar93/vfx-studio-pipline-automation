const { sql, config } = require('../config/db');

const IST_OFFSET_MS = 330 * 60 * 1000;
function pad2(n) { return String(n).padStart(2, '0'); }
function formatYmd(d) { return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`; }

function resolveIstRange({ dateRange, startDate, endDate } = {}) {
  if (!dateRange || dateRange === 'all') return { hasDateFilter: false, startDT: null, endDT: null };
  const nowIst = new Date(Date.now() + IST_OFFSET_MS);
  const y = nowIst.getUTCFullYear();
  const m = nowIst.getUTCMonth();
  const dom = nowIst.getUTCDate();
  const dow = nowIst.getUTCDay();

  let sYmd = null;
  let eYmd = null;
  if (dateRange === 'today') {
    sYmd = formatYmd(nowIst);
    eYmd = sYmd;
  } else if (dateRange === 'this_week') {
    const monOff = dow === 0 ? -6 : 1 - dow;
    sYmd = formatYmd(new Date(Date.UTC(y, m, dom + monOff)));
    eYmd = formatYmd(new Date(Date.UTC(y, m, dom + monOff + 6)));
  } else if (dateRange === 'this_month') {
    sYmd = formatYmd(new Date(Date.UTC(y, m, 1)));
    eYmd = formatYmd(new Date(Date.UTC(y, m + 1, 0)));
  } else if (dateRange === 'custom' && startDate && endDate) {
    const s = String(startDate).trim().slice(0, 10);
    const e = String(endDate).trim().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s) && /^\d{4}-\d{2}-\d{2}$/.test(e)) {
      sYmd = s <= e ? s : e;
      eYmd = s <= e ? e : s;
    }
  }
  if (!sYmd || !eYmd) return { hasDateFilter: false, startDT: null, endDT: null };
  return { hasDateFilter: true, startDT: `${sYmd} 00:00:00.000`, endDT: `${eYmd} 23:59:59.997` };
}

/**
 * Computes Artist, Lead, Supervisor/QC, and Production/Client performance metrics
 * strictly from event-level records (TaskReview, TaskRework, ShotClientSubmission, TaskAssignment).
 * Never guesses Lead vs Supervisor attribution for historical TaskRework rows (marks them LEGACY_INTERNAL).
 */
async function getReviewPerformanceAnalytics(filters = {}) {
  const { projectId, stageId, artistId, leadId, supervisorId, dateRange, startDate, endDate } = filters || {};
  const pool = await sql.connect(config);

  const hasProj = projectId && projectId !== 'all' && !isNaN(parseInt(projectId, 10));
  const hasStage = stageId && stageId !== 'all' && !isNaN(parseInt(stageId, 10));
  const hasArtist = artistId && artistId !== 'all' && !isNaN(parseInt(artistId, 10));
  const hasLead = leadId && leadId !== 'all' && !isNaN(parseInt(leadId, 10));
  const hasSup = supervisorId && supervisorId !== 'all' && !isNaN(parseInt(supervisorId, 10));
  const dw = resolveIstRange({ dateRange, startDate, endDate });

  const makeReq = () => {
    const r = pool.request();
    if (hasProj) r.input('ProjectId', sql.BigInt, parseInt(projectId, 10));
    if (hasStage) r.input('StageId', sql.BigInt, parseInt(stageId, 10));
    if (hasArtist) r.input('ArtistId', sql.BigInt, parseInt(artistId, 10));
    if (hasLead) r.input('LeadId', sql.BigInt, parseInt(leadId, 10));
    if (hasSup) r.input('SupervisorId', sql.BigInt, parseInt(supervisorId, 10));
    if (dw.hasDateFilter) {
      r.input('StartDTStr', sql.VarChar(30), dw.startDT);
      r.input('EndDTStr', sql.VarChar(30), dw.endDT);
    }
    return r;
  };

  const taskFilter = [
    '(t.IsActive = 1 OR t.IsActive IS NULL)',
    '(t.IsDeleted = 0 OR t.IsDeleted IS NULL)',
    hasProj ? 'pm.ProjectId = @ProjectId' : null,
    hasStage ? 't.WorkflowStageID = @StageId' : null
  ].filter(Boolean).join(' AND ');

  const rwDateCond = dw.hasDateFilter ? 'AND rw.RequestedDate >= CAST(@StartDTStr AS DATETIME2) AND rw.RequestedDate <= CAST(@EndDTStr AS DATETIME2)' : '';
  const trDateCond = dw.hasDateFilter ? 'AND tr.ReviewDate >= CAST(@StartDTStr AS DATETIME2) AND tr.ReviewDate <= CAST(@EndDTStr AS DATETIME2)' : '';

  const kbSourceExpr = `
    CASE
      WHEN rw.KBSource IS NOT NULL THEN rw.KBSource
      WHEN rw.ReviewID IS NULL AND rw.Reason = 'Client Revision' THEN 'CLIENT'
      ELSE 'LEGACY_INTERNAL'
    END
  `;

  const [lookupsRes, artistRowsRes, leadRowsRes, leadBreakdownRes, supRowsRes, clientRes, trendRes, eventsRes] = await Promise.all([
    pool.request().query(`
      SELECT
        (SELECT ProjectId AS id, ProjectCode AS code, ProjectName AS name FROM ProjectMaster ORDER BY ProjectName FOR JSON PATH) AS projectsJson,
        (SELECT StageId AS id, StageName AS name FROM WorkflowStageMaster ORDER BY StageId FOR JSON PATH) AS stagesJson,
        (SELECT u.UserId AS id, u.FullName AS name FROM UserMaster u INNER JOIN RoleMaster r ON u.RoleId=r.RoleId WHERE u.IsActive=1 AND r.RoleName='Artist' ORDER BY u.FullName FOR JSON PATH) AS artistsJson,
        (SELECT u.UserId AS id, u.FullName AS name FROM UserMaster u INNER JOIN RoleMaster r ON u.RoleId=r.RoleId WHERE u.IsActive=1 AND r.RoleName IN ('Team Lead','Lead','Department Supervisor','Super Admin') ORDER BY u.FullName FOR JSON PATH) AS leadsJson,
        (SELECT u.UserId AS id, u.FullName AS name FROM UserMaster u INNER JOIN RoleMaster r ON u.RoleId=r.RoleId WHERE u.IsActive=1 AND r.RoleName IN ('QC Artist','Production Head','Super Admin') ORDER BY u.FullName FOR JSON PATH) AS supervisorsJson
    `),

    // 1. Artist Performance
    makeReq().query(`
      ;WITH AssignAgg AS (
        SELECT
          ta.UserID AS ArtistUserID,
          COUNT(DISTINCT CASE WHEN ISNULL(ta.WorkflowStatus, '') <> 'OMIT' THEN ta.TaskID END) AS totalAssignedTasks,
          COUNT(DISTINCT CASE WHEN ta.StatusID = 4 OR ta.WorkflowStatus IN ('INTERNAL_APPROVE','CLIENT_REVIEW_PENDING','FINAL_APPROVE') THEN ta.TaskID END) AS completedTasks
        FROM TaskAssignment ta
        INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        WHERE ${taskFilter}
          ${dw.hasDateFilter ? 'AND ta.AssignedDate >= CAST(@StartDTStr AS DATETIME2) AND ta.AssignedDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
        GROUP BY ta.UserID
      ),
      SubAgg AS (
        SELECT
          COALESCE(ta.UserID, taSingle.UserID) AS ArtistUserID,
          COUNT(*) AS submissionEvents,
          COUNT(DISTINCT tr.TaskID) AS totalSubmittedTasks
        FROM TaskReview tr
        INNER JOIN TaskMaster t ON tr.TaskID = t.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        LEFT JOIN TaskAssignment ta ON tr.AssignmentID = ta.AssignmentID
        OUTER APPLY (
          SELECT TOP 1 ta2.UserID FROM TaskAssignment ta2
          WHERE tr.AssignmentID IS NULL AND ta2.TaskID = t.TaskID
          ORDER BY ta2.AssignmentID ASC
        ) taSingle
        WHERE ${taskFilter}
          AND tr.ReviewStatus = 'Submitted'
          AND COALESCE(ta.UserID, taSingle.UserID) IS NOT NULL
          ${trDateCond}
        GROUP BY COALESCE(ta.UserID, taSingle.UserID)
      ),
      KbAgg AS (
        SELECT
          rw.AssignedToUserID AS ArtistUserID,
          COUNT(DISTINCT CASE WHEN (${kbSourceExpr}) = 'LEAD' THEN rw.ReworkID END) AS leadKbReceived,
          COUNT(DISTINCT CASE WHEN (${kbSourceExpr}) = 'SUPERVISOR' THEN rw.ReworkID END) AS supKbReceived,
          COUNT(DISTINCT CASE WHEN (${kbSourceExpr}) = 'LEGACY_INTERNAL' THEN rw.ReworkID END) AS legacyInternalKbReceived,
          COUNT(DISTINCT CASE WHEN (${kbSourceExpr}) = 'CLIENT' THEN rw.ReworkID END) AS clientKbReceived
        FROM TaskRework rw
        INNER JOIN TaskMaster t ON rw.TaskID = t.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        WHERE ${taskFilter}
          AND ISNULL(rw.IsDeleted, 0) = 0
          AND rw.AssignedToUserID IS NOT NULL
          ${rwDateCond}
          ${hasLead ? 'AND rw.RequestedBy = @LeadId' : ''}
          ${hasSup ? 'AND rw.RequestedBy = @SupervisorId' : ''}
        GROUP BY rw.AssignedToUserID
      )
      SELECT
        u.UserId AS artistId,
        u.FullName AS artistName,
        u.EmployeeCode AS employeeCode,
        ISNULL(u.IsActive, 0) AS isActive,
        ISNULL(d.DepartmentName, 'General') AS departmentName,
        ISNULL(aa.totalAssignedTasks, 0) AS totalAssignedTasks,
        ISNULL(sa.totalSubmittedTasks, 0) AS totalSubmittedTasks,
        ISNULL(sa.submissionEvents, 0) AS submissionEvents,
        ISNULL(aa.completedTasks, 0) AS completedTasks,
        ISNULL(ka.leadKbReceived, 0) AS leadKbReceived,
        ISNULL(ka.supKbReceived, 0) AS supKbReceived,
        ISNULL(ka.legacyInternalKbReceived, 0) AS legacyInternalKbReceived,
        ISNULL(ka.clientKbReceived, 0) AS clientKbReceived
      FROM UserMaster u
      INNER JOIN RoleMaster rRole ON u.RoleId = rRole.RoleId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      LEFT JOIN AssignAgg aa ON u.UserId = aa.ArtistUserID
      LEFT JOIN SubAgg sa ON u.UserId = sa.ArtistUserID
      LEFT JOIN KbAgg ka ON u.UserId = ka.ArtistUserID
      WHERE rRole.RoleName IN ('Artist', 'Team Lead', 'Lead')
        ${hasArtist ? 'AND u.UserId = @ArtistId' : ''}
        AND (
          ISNULL(aa.totalAssignedTasks, 0) > 0
          OR ISNULL(sa.totalSubmittedTasks, 0) > 0
          OR ISNULL(ka.leadKbReceived, 0) > 0
          OR ISNULL(ka.supKbReceived, 0) > 0
          OR ISNULL(ka.legacyInternalKbReceived, 0) > 0
          OR ISNULL(ka.clientKbReceived, 0) > 0
        )
      ORDER BY (ISNULL(ka.leadKbReceived, 0) + ISNULL(ka.supKbReceived, 0) + ISNULL(ka.legacyInternalKbReceived, 0)) DESC, ISNULL(aa.totalAssignedTasks, 0) DESC, u.FullName ASC
    `),

    // 2. Lead Performance (explicit ReviewStage='LEAD' & KBSource='LEAD' only)
    makeReq().query(`
      ;WITH LeadReviews AS (
        SELECT
          tr.ReviewerID AS LeadUserID,
          COUNT(*) AS totalReviews,
          COUNT(DISTINCT COALESCE(CAST(tr.AssignmentID AS VARCHAR(30)), CONCAT('T', tr.TaskID))) AS totalTasksReviewed,
          SUM(CASE WHEN tr.ReviewStatus = 'Lead Approved' THEN 1 ELSE 0 END) AS leadApprovalsToSup
        FROM TaskReview tr
        INNER JOIN TaskMaster t ON tr.TaskID = t.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        WHERE ${taskFilter}
          AND tr.ReviewerID IS NOT NULL
          AND tr.ReviewStage = 'LEAD'
          AND tr.ReviewStatus IN ('Lead Approved', 'Rework')
          ${trDateCond}
          ${hasArtist ? 'AND EXISTS (SELECT 1 FROM TaskAssignment taF WHERE taF.TaskID=t.TaskID AND taF.UserID=@ArtistId)' : ''}
        GROUP BY tr.ReviewerID
      ),
      LeadKBs AS (
        SELECT
          rw.RequestedBy AS LeadUserID,
          COUNT(DISTINCT rw.ReworkID) AS leadKbIssued,
          COUNT(DISTINCT CASE WHEN rw.ReworkRound >= 2 THEN rw.ReworkID END) AS repeatedKbRounds
        FROM TaskRework rw
        INNER JOIN TaskMaster t ON rw.TaskID = t.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        WHERE ${taskFilter}
          AND ISNULL(rw.IsDeleted, 0) = 0
          AND rw.KBSource = 'LEAD'
          AND rw.RequestedBy IS NOT NULL
          ${rwDateCond}
          ${hasArtist ? 'AND rw.AssignedToUserID = @ArtistId' : ''}
        GROUP BY rw.RequestedBy
      )
      SELECT
        u.UserId AS leadId,
        u.FullName AS leadName,
        ISNULL(u.IsActive, 0) AS isActive,
        ISNULL(d.DepartmentName, 'General') AS departmentName,
        ISNULL(lr.totalTasksReviewed, 0) AS totalTasksReviewed,
        ISNULL(lr.totalReviews, 0) AS totalReviews,
        ISNULL(lk.leadKbIssued, 0) AS leadKbIssued,
        ISNULL(lr.leadApprovalsToSup, 0) AS leadApprovalsToSup,
        ISNULL(lk.repeatedKbRounds, 0) AS repeatedKbRounds
      FROM UserMaster u
      INNER JOIN RoleMaster rRole ON u.RoleId = rRole.RoleId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      LEFT JOIN LeadReviews lr ON u.UserId = lr.LeadUserID
      LEFT JOIN LeadKBs lk ON u.UserId = lk.LeadUserID
      WHERE (rRole.RoleName IN ('Team Lead', 'Lead', 'Department Supervisor', 'Super Admin') OR lr.LeadUserID IS NOT NULL OR lk.LeadUserID IS NOT NULL)
        ${hasLead ? 'AND u.UserId = @LeadId' : ''}
        AND (ISNULL(lr.totalReviews, 0) > 0 OR ISNULL(lk.leadKbIssued, 0) > 0)
      ORDER BY ISNULL(lk.leadKbIssued, 0) DESC, ISNULL(lr.totalTasksReviewed, 0) DESC, u.FullName ASC
    `),

    // 2b. Lead Project/Department Breakdown
    makeReq().query(`
      SELECT
        tr.ReviewerID AS leadId,
        pm.ProjectCode AS projectCode,
        ISNULL(w.StageName, 'General') AS departmentName,
        COUNT(*) AS totalReviews,
        SUM(CASE WHEN tr.ReviewStatus = 'Lead Approved' THEN 1 ELSE 0 END) AS leadApprovalsToSup,
        SUM(CASE WHEN tr.ReviewStatus = 'Rework' THEN 1 ELSE 0 END) AS leadKbIssued
      FROM TaskReview tr
      INNER JOIN TaskMaster t ON tr.TaskID = t.TaskID
      LEFT JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
      LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      WHERE ${taskFilter}
        AND tr.ReviewerID IS NOT NULL
        AND tr.ReviewStage = 'LEAD'
        AND tr.ReviewStatus IN ('Lead Approved', 'Rework')
        ${trDateCond}
        ${hasLead ? 'AND tr.ReviewerID = @LeadId' : ''}
      GROUP BY tr.ReviewerID, pm.ProjectCode, w.StageName
      ORDER BY pm.ProjectCode ASC, w.StageName ASC
    `),

    // 3. Supervisor / QC Performance (explicit ReviewStage='SUPERVISOR' & KBSource='SUPERVISOR')
    makeReq().query(`
      ;WITH SupReviews AS (
        SELECT
          tr.ReviewerID AS SupUserID,
          COUNT(*) AS totalReviews,
          SUM(CASE WHEN tr.ReviewStatus = 'Approved' THEN 1 ELSE 0 END) AS internalApprovals
        FROM TaskReview tr
        INNER JOIN TaskMaster t ON tr.TaskID = t.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        WHERE ${taskFilter}
          AND tr.ReviewerID IS NOT NULL
          AND tr.ReviewStage = 'SUPERVISOR'
          AND tr.ReviewStatus IN ('Approved', 'Rework')
          ${trDateCond}
          ${hasArtist ? 'AND EXISTS (SELECT 1 FROM TaskAssignment taF WHERE taF.TaskID=t.TaskID AND taF.UserID=@ArtistId)' : ''}
        GROUP BY tr.ReviewerID
      ),
      SupKBs AS (
        SELECT
          rw.RequestedBy AS SupUserID,
          COUNT(DISTINCT rw.ReworkID) AS supKbIssued
        FROM TaskRework rw
        INNER JOIN TaskMaster t ON rw.TaskID = t.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        WHERE ${taskFilter}
          AND ISNULL(rw.IsDeleted, 0) = 0
          AND rw.KBSource = 'SUPERVISOR'
          AND rw.RequestedBy IS NOT NULL
          ${rwDateCond}
          ${hasArtist ? 'AND rw.AssignedToUserID = @ArtistId' : ''}
        GROUP BY rw.RequestedBy
      )
      SELECT
        u.UserId AS supervisorId,
        u.FullName AS supervisorName,
        rRole.RoleName AS roleName,
        ISNULL(u.IsActive, 0) AS isActive,
        ISNULL(sr.totalReviews, 0) AS totalReviews,
        ISNULL(sk.supKbIssued, 0) AS supKbIssued,
        ISNULL(sr.internalApprovals, 0) AS internalApprovals
      FROM UserMaster u
      INNER JOIN RoleMaster rRole ON u.RoleId = rRole.RoleId
      LEFT JOIN SupReviews sr ON u.UserId = sr.SupUserID
      LEFT JOIN SupKBs sk ON u.UserId = sk.SupUserID
      WHERE (rRole.RoleName IN ('QC Artist', 'Production Head', 'Super Admin') OR sr.SupUserID IS NOT NULL OR sk.SupUserID IS NOT NULL)
        ${hasSup ? 'AND u.UserId = @SupervisorId' : ''}
        AND (ISNULL(sr.totalReviews, 0) > 0 OR ISNULL(sk.supKbIssued, 0) > 0)
      ORDER BY ISNULL(sk.supKbIssued, 0) DESC, ISNULL(sr.totalReviews, 0) DESC, u.FullName ASC
    `),

    // 4. Production / Client Metrics (event-level ShotClientSubmission + CLIENT KB)
    makeReq().query(`
      ;WITH LatestSub AS (
        SELECT
          s.SubmissionID, s.ShotID, s.WorkflowStageID, s.ClientStatus,
          ROW_NUMBER() OVER (PARTITION BY s.ShotID, s.WorkflowStageID ORDER BY s.SentDate DESC, s.SubmissionID DESC) AS rn
        FROM ShotClientSubmission s
        WHERE ISNULL(s.IsDeleted, 0) = 0
          ${hasProj ? 'AND s.ProjectID = @ProjectId' : ''}
          ${hasStage ? 'AND s.WorkflowStageID = @StageId' : ''}
          ${dw.hasDateFilter ? 'AND s.SentDate >= CAST(@StartDTStr AS DATETIME2) AND s.SentDate <= CAST(@EndDTStr AS DATETIME2)' : ''}
      )
      SELECT
        (SELECT COUNT(*) FROM LatestSub) AS clientSubmissions,
        (SELECT COUNT(*) FROM LatestSub WHERE rn = 1 AND ClientStatus = 'APPROVED') AS finalApprovals,
        (SELECT COUNT(*) FROM LatestSub WHERE rn = 1 AND ClientStatus IN ('SENT', 'REVIEW_PENDING', 'ARTIST_RESUBMITTED', 'LEAD_ACCEPTED')) AS pendingClientResponses,
        (SELECT COUNT(DISTINCT rw.ReworkID)
         FROM TaskRework rw
         INNER JOIN TaskMaster t ON rw.TaskID = t.TaskID
         LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
         LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
         LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
         LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
         WHERE ${taskFilter} AND ISNULL(rw.IsDeleted, 0) = 0
           AND ((${kbSourceExpr}) = 'CLIENT')
           ${rwDateCond}
           ${hasArtist ? 'AND rw.AssignedToUserID = @ArtistId' : ''}
        ) AS clientKbEvents
    `),

    // 5. Daily / Period Trend for performance improvement over time
    makeReq().query(`
      ;WITH KbTrend AS (
        SELECT
          CONVERT(VARCHAR(10), rw.RequestedDate, 23) AS periodDate,
          SUM(CASE WHEN (${kbSourceExpr}) = 'LEAD' THEN 1 ELSE 0 END) AS leadKbCount,
          SUM(CASE WHEN (${kbSourceExpr}) = 'SUPERVISOR' THEN 1 ELSE 0 END) AS supKbCount,
          SUM(CASE WHEN (${kbSourceExpr}) = 'LEGACY_INTERNAL' THEN 1 ELSE 0 END) AS legacyInternalKbCount,
          SUM(CASE WHEN (${kbSourceExpr}) = 'CLIENT' THEN 1 ELSE 0 END) AS clientKbCount
        FROM TaskRework rw
        INNER JOIN TaskMaster t ON rw.TaskID = t.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        WHERE ${taskFilter} AND ISNULL(rw.IsDeleted, 0) = 0
          ${rwDateCond}
          ${hasArtist ? 'AND rw.AssignedToUserID = @ArtistId' : ''}
          ${hasLead ? 'AND rw.RequestedBy = @LeadId' : ''}
          ${hasSup ? 'AND rw.RequestedBy = @SupervisorId' : ''}
        GROUP BY CONVERT(VARCHAR(10), rw.RequestedDate, 23)
      ),
      RevTrend AS (
        SELECT
          CONVERT(VARCHAR(10), tr.ReviewDate, 23) AS periodDate,
          SUM(CASE WHEN tr.ReviewStatus = 'Submitted' THEN 1 ELSE 0 END) AS submittedCount,
          SUM(CASE WHEN tr.ReviewStatus = 'Approved' THEN 1 ELSE 0 END) AS internalApprovalCount
        FROM TaskReview tr
        INNER JOIN TaskMaster t ON tr.TaskID = t.TaskID
        LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
        LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
        LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
        WHERE ${taskFilter} ${trDateCond}
        GROUP BY CONVERT(VARCHAR(10), tr.ReviewDate, 23)
      )
      SELECT
        COALESCE(kt.periodDate, rt.periodDate) AS period,
        ISNULL(kt.leadKbCount, 0) AS leadKbCount,
        ISNULL(kt.supKbCount, 0) AS supKbCount,
        ISNULL(kt.legacyInternalKbCount, 0) AS legacyInternalKbCount,
        ISNULL(kt.clientKbCount, 0) AS clientKbCount,
        ISNULL(rt.submittedCount, 0) AS submittedCount,
        ISNULL(rt.internalApprovalCount, 0) AS internalApprovalCount
      FROM KbTrend kt
      FULL OUTER JOIN RevTrend rt ON kt.periodDate = rt.periodDate
      WHERE COALESCE(kt.periodDate, rt.periodDate) IS NOT NULL
      ORDER BY COALESCE(kt.periodDate, rt.periodDate) ASC
    `),

    // 6. Drill-down KB events (latest 200 matching events)
    makeReq().query(`
      SELECT TOP 200
        rw.ReworkID AS reworkId,
        rw.TaskID AS taskId,
        t.TaskCode AS taskCode,
        COALESCE(rw.ShotID, t.ShotID) AS shotId,
        sm.ShotCode AS shotCode,
        pm.ProjectCode AS projectCode,
        ISNULL(w.StageName, 'General') AS departmentName,
        rw.AssignmentID AS assignmentId,
        rw.AssignedToUserID AS artistId,
        au.FullName AS artistName,
        rw.RequestedBy AS reviewerId,
        ru.FullName AS reviewerName,
        (${kbSourceExpr}) AS kbSource,
        rw.ReworkRound AS reworkRound,
        rw.Reason AS reason,
        rw.ReviewerRemarks AS reviewerRemarks,
        rw.PreviousStatus AS previousStatus,
        rw.NewStatus AS newStatus,
        rw.RequestedDate AS timestamp,
        rw.IsCompleted AS isCompleted
      FROM TaskRework rw
      INNER JOIN TaskMaster t ON rw.TaskID = t.TaskID
      INNER JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster r ON seq.ReelId = r.ReelId
      LEFT JOIN ProjectMaster pm ON r.ProjectId = pm.ProjectId
      LEFT JOIN WorkflowStageMaster w ON t.WorkflowStageID = w.StageId
      LEFT JOIN UserMaster au ON rw.AssignedToUserID = au.UserId
      LEFT JOIN UserMaster ru ON rw.RequestedBy = ru.UserId
      WHERE ${taskFilter}
        AND ISNULL(rw.IsDeleted, 0) = 0
        ${rwDateCond}
        ${hasArtist ? 'AND rw.AssignedToUserID = @ArtistId' : ''}
        ${hasLead ? 'AND rw.RequestedBy = @LeadId' : ''}
        ${hasSup ? 'AND rw.RequestedBy = @SupervisorId' : ''}
      ORDER BY rw.RequestedDate DESC, rw.ReworkID DESC
    `)
  ]);

  const lkp = lookupsRes.recordset?.[0] || {};
  const parseJson = (s) => { try { return s ? JSON.parse(s) : []; } catch { return []; } };

  const artists = (artistRowsRes.recordset || []).map((a) => {
    const leadKb = Number(a.leadKbReceived || 0);
    const supKb = Number(a.supKbReceived || 0);
    const legacyKb = Number(a.legacyInternalKbReceived || 0);
    const internalKb = leadKb + supKb + legacyKb;
    const clientKb = Number(a.clientKbReceived || 0);
    const submitted = Number(a.totalSubmittedTasks || 0);
    const assigned = Number(a.totalAssignedTasks || 0);
    const denom = submitted > 0 ? submitted : assigned;
    return {
      artistId: Number(a.artistId),
      artistName: a.artistName,
      employeeCode: a.employeeCode || '-',
      isActive: Boolean(a.isActive),
      departmentName: a.departmentName,
      totalAssignedTasks: assigned,
      totalSubmittedTasks: submitted,
      submissionEvents: Number(a.submissionEvents || 0),
      completedTasks: Number(a.completedTasks || 0),
      leadKbReceived: leadKb,
      supKbReceived: supKb,
      legacyInternalKbReceived: legacyKb,
      internalKbReceived: internalKb,
      clientKbReceived: clientKb,
      rateDenominator: denom,
      internalKbRate: denom > 0 ? Number(((internalKb * 100.0) / denom).toFixed(1)) : 0,
      clientKbRate: denom > 0 ? Number(((clientKb * 100.0) / denom).toFixed(1)) : 0
    };
  });

  const breakdownByLead = new Map();
  for (const b of leadBreakdownRes.recordset || []) {
    const lid = Number(b.leadId);
    if (!breakdownByLead.has(lid)) breakdownByLead.set(lid, []);
    const revCnt = Number(b.totalReviews || 0);
    const kbCnt = Number(b.leadKbIssued || 0);
    breakdownByLead.get(lid).push({
      projectCode: b.projectCode || '-',
      departmentName: b.departmentName,
      totalReviews: revCnt,
      leadApprovalsToSup: Number(b.leadApprovalsToSup || 0),
      leadKbIssued: kbCnt,
      leadKbRate: revCnt > 0 ? Number(((kbCnt * 100.0) / revCnt).toFixed(1)) : 0
    });
  }

  const leads = (leadRowsRes.recordset || []).map((l) => {
    const lid = Number(l.leadId);
    const totalReviews = Number(l.totalReviews || 0);
    const kbIssued = Number(l.leadKbIssued || 0);
    return {
      leadId: lid,
      leadName: l.leadName,
      isActive: Boolean(l.isActive),
      departmentName: l.departmentName,
      totalTasksReviewed: Number(l.totalTasksReviewed || 0),
      totalReviews,
      leadKbIssued: kbIssued,
      leadApprovalsToSup: Number(l.leadApprovalsToSup || 0),
      leadKbRate: totalReviews > 0 ? Number(((kbIssued * 100.0) / totalReviews).toFixed(1)) : 0,
      repeatedKbRounds: Number(l.repeatedKbRounds || 0),
      breakdown: breakdownByLead.get(lid) || []
    };
  });

  const supervisors = (supRowsRes.recordset || []).map((s) => {
    const totalReviews = Number(s.totalReviews || 0);
    const kbIssued = Number(s.supKbIssued || 0);
    return {
      supervisorId: Number(s.supervisorId),
      supervisorName: s.supervisorName,
      roleName: s.roleName,
      isActive: Boolean(s.isActive),
      totalReviews,
      supKbIssued: kbIssued,
      internalApprovals: Number(s.internalApprovals || 0),
      supKbRate: totalReviews > 0 ? Number(((kbIssued * 100.0) / totalReviews).toFixed(1)) : 0
    };
  });

  const cliRaw = clientRes.recordset?.[0] || {};
  const clientMetrics = {
    clientSubmissions: Number(cliRaw.clientSubmissions || 0),
    clientKbEvents: Number(cliRaw.clientKbEvents || 0),
    finalApprovals: Number(cliRaw.finalApprovals || 0),
    pendingClientResponses: Number(cliRaw.pendingClientResponses || 0)
  };

  const trend = (trendRes.recordset || []).map((trRow) => {
    const totalInternal = Number(trRow.leadKbCount || 0) + Number(trRow.supKbCount || 0) + Number(trRow.legacyInternalKbCount || 0);
    const subs = Number(trRow.submittedCount || 0);
    return {
      period: trRow.period,
      leadKbCount: Number(trRow.leadKbCount || 0),
      supKbCount: Number(trRow.supKbCount || 0),
      legacyInternalKbCount: Number(trRow.legacyInternalKbCount || 0),
      totalInternalKbCount: totalInternal,
      clientKbCount: Number(trRow.clientKbCount || 0),
      submittedCount: subs,
      internalApprovalCount: Number(trRow.internalApprovalCount || 0),
      internalKbRate: subs > 0 ? Number(((totalInternal * 100.0) / subs).toFixed(1)) : 0
    };
  });

  return {
    success: true,
    lookups: {
      projects: parseJson(lkp.projectsJson),
      stages: parseJson(lkp.stagesJson),
      artists: parseJson(lkp.artistsJson),
      leads: parseJson(lkp.leadsJson),
      supervisors: parseJson(lkp.supervisorsJson)
    },
    artists,
    leads,
    supervisors,
    clientMetrics,
    trend,
    events: (eventsRes.recordset || []).map((e) => ({
      ...e,
      reworkId: Number(e.reworkId),
      taskId: Number(e.taskId),
      shotId: Number(e.shotId),
      assignmentId: e.assignmentId ? Number(e.assignmentId) : null,
      artistId: e.artistId ? Number(e.artistId) : null,
      reviewerId: e.reviewerId ? Number(e.reviewerId) : null,
      reworkRound: Number(e.reworkRound || 1),
      isCompleted: Boolean(e.isCompleted)
    }))
  };
}

module.exports = {
  getReviewPerformanceAnalytics
};
