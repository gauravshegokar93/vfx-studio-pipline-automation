const { sql, config } = require('../config/db');
const { hasWorkStatusTable } = require('./workStatusService');
const { getUsersLeaveCoverageForDate } = require('./leaveHolidayService');

const HEARTBEAT_INTERVAL_SEC = parseInt(process.env.MONITOR_HEARTBEAT_SEC || '45', 10);
const STALE_SESSION_TIMEOUT_SEC = parseInt(process.env.MONITOR_STALE_TIMEOUT_SEC || '120', 10);

const STUDIO_MANAGEMENT_ROLES = ['Super Admin', 'Admin', 'Production Head'];
const TEAM_LEAD_ROLES = ['Team Lead', 'Lead'];
const MONITORED_EMPLOYEE_ROLE_WHERE = "((r.RoleName IN ('Artist', 'Team Lead', 'Lead') OR u.RoleId IN (4, 5)) AND ISNULL(r.RoleName, '') <> 'Super Admin' AND ISNULL(u.RoleId, 0) <> 1)";

/**
 * Resolve trusted authorization scope from SQL Server (never trusts frontend-supplied departmentId).
 */
async function resolveMonitorScope(pool, reqUser, requestedDeptId = null) {
  if (!reqUser || !reqUser.userId) {
    return { authorized: false, status: 401, message: 'Unauthorized.' };
  }

  const userRes = await pool.request()
    .input('UserId', sql.BigInt, reqUser.userId)
    .query(`
      SELECT
        u.UserId,
        u.IsActive,
        u.HomeDepartmentId,
        r.RoleName,
        d.DepartmentName
      FROM UserMaster u
      LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      WHERE u.UserId = @UserId
    `);

  const dbUser = userRes.recordset?.[0];
  if (!dbUser || !Boolean(dbUser.IsActive)) {
    return { authorized: false, status: 403, message: 'Forbidden: Account not found or inactive.' };
  }

  const roleName = dbUser.RoleName;

  if (STUDIO_MANAGEMENT_ROLES.includes(roleName)) {
    let deptFilter = null;
    if (requestedDeptId && requestedDeptId !== 'all') {
      const parsed = parseInt(String(requestedDeptId), 10);
      if (isNaN(parsed) || parsed <= 0) {
        return { authorized: false, status: 400, message: 'Invalid departmentId parameter.' };
      }
      deptFilter = parsed;
    }

    return {
      authorized: true,
      isStudioWide: true,
      roleName,
      userId: Number(dbUser.UserId),
      departmentId: deptFilter,
      leadDepartmentId: null,
      departmentName: deptFilter ? null : 'All Departments'
    };
  }

  if (TEAM_LEAD_ROLES.includes(roleName)) {
    const leadDeptId = dbUser.HomeDepartmentId ? Number(dbUser.HomeDepartmentId) : null;
    if (!leadDeptId) {
      // Fail closed if Team Lead has no department mapped
      return { authorized: false, status: 403, message: 'Forbidden: Team Lead has no assigned department.' };
    }

    if (requestedDeptId && requestedDeptId !== 'all') {
      const parsedReqDept = parseInt(String(requestedDeptId), 10);
      if (isNaN(parsedReqDept) || parsedReqDept !== leadDeptId) {
        return {
          authorized: false,
          status: 403,
          message: `Forbidden: Team Leads may only monitor artists within their own department (${dbUser.DepartmentName || leadDeptId}).`
        };
      }
    }

    return {
      authorized: true,
      isStudioWide: false,
      roleName,
      userId: Number(dbUser.UserId),
      departmentId: leadDeptId,
      leadDepartmentId: leadDeptId,
      departmentName: dbUser.DepartmentName || 'Department'
    };
  }

  return { authorized: false, status: 403, message: 'Forbidden: Role not permitted to access Artist Monitoring.' };
}

/**
 * Record active browser tab heartbeat in UserActivity & ensure LoginHistory session is open.
 */
async function recordSessionHeartbeat({ userId, tabId, screen = '', ipAddress = '', userAgent = '' }) {
  const pool = await sql.connect(config);
  const cleanTabId = String(tabId || 'default-tab').slice(0, 120);
  const cleanScreen = String(screen || '/').slice(0, 100);
  const cleanIp = String(ipAddress || '').slice(0, 100);
  const cleanBrowser = String(userAgent || '').slice(0, 200);

  // 1. Ensure an active LoginHistory row exists for this user's active session
  const openLh = await pool.request()
    .input('UserId', sql.BigInt, userId)
    .query(`
      SELECT TOP 1 LoginHistoryID, SessionID
      FROM LoginHistory
      WHERE UserID = @UserId AND LogoutDateTime IS NULL
      ORDER BY LoginHistoryID DESC
    `);

  let sessionIdRef = openLh.recordset?.[0]?.SessionID ? parseInt(openLh.recordset[0].SessionID, 10) : null;

  if (!openLh.recordset || openLh.recordset.length === 0) {
    const sessRes = await pool.request()
      .input('UserId', sql.BigInt, userId)
      .query(`
        SELECT TOP 1 SessionId
        FROM UserSessions
        WHERE UserId = @UserId AND IsRevoked = 0 AND ExpiresAt > GETDATE()
        ORDER BY SessionId DESC
      `);
    sessionIdRef = sessRes.recordset?.[0]?.SessionId ? Number(sessRes.recordset[0].SessionId) : null;

    await pool.request()
      .input('UserId', sql.BigInt, userId)
      .input('IPAddress', sql.VarChar(100), cleanIp)
      .input('BrowserName', sql.VarChar(200), cleanBrowser)
      .input('SessionID', sql.VarChar(200), sessionIdRef ? String(sessionIdRef) : '')
      .query(`
        INSERT INTO LoginHistory (UserID, LoginDateTime, IPAddress, BrowserName, SessionID, LoginStatus, CreatedDate)
        VALUES (@UserId, GETDATE(), @IPAddress, @BrowserName, @SessionID, 'Active', GETDATE());
      `);
  }

  // 2. Upsert single UserActivity row per (UserID, TabId) to prevent table bloat
  const existingAct = await pool.request()
    .input('UserId', sql.BigInt, userId)
    .input('TabId', sql.VarChar(1000), cleanTabId)
    .query(`
      SELECT TOP 1 ActivityID
      FROM UserActivity
      WHERE UserID = @UserId
        AND ModuleName = 'ArtistMonitoring'
        AND Description = @TabId
        AND ActivityType IN ('TAB_HEARTBEAT', 'TAB_CLOSED')
      ORDER BY ActivityID DESC
    `);

  if (existingAct.recordset && existingAct.recordset.length > 0) {
    await pool.request()
      .input('ActivityID', sql.BigInt, existingAct.recordset[0].ActivityID)
      .input('ScreenName', sql.VarChar(100), cleanScreen)
      .input('IPAddress', sql.VarChar(100), cleanIp)
      .input('BrowserInfo', sql.NVarChar(200), cleanBrowser)
      .input('RefId', sql.BigInt, !isNaN(sessionIdRef) ? sessionIdRef : null)
      .query(`
        UPDATE UserActivity
        SET ActivityType = 'TAB_HEARTBEAT',
            ScreenName = @ScreenName,
            IPAddress = @IPAddress,
            BrowserInfo = @BrowserInfo,
            ReferenceID = @RefId,
            ActivityDate = GETDATE()
        WHERE ActivityID = @ActivityID;
      `);
  } else {
    await pool.request()
      .input('UserId', sql.BigInt, userId)
      .input('ScreenName', sql.VarChar(100), cleanScreen)
      .input('TabId', sql.VarChar(1000), cleanTabId)
      .input('IPAddress', sql.VarChar(100), cleanIp)
      .input('BrowserInfo', sql.NVarChar(200), cleanBrowser)
      .input('RefId', sql.BigInt, !isNaN(sessionIdRef) ? sessionIdRef : null)
      .query(`
        INSERT INTO UserActivity (UserID, ModuleName, ScreenName, ActivityType, ReferenceID, Description, IPAddress, ActivityDate, BrowserInfo)
        VALUES (@UserId, 'ArtistMonitoring', @ScreenName, 'TAB_HEARTBEAT', @RefId, @TabId, @IPAddress, GETDATE(), @BrowserInfo);
      `);
  }

  return {
    success: true,
    heartbeatIntervalSec: HEARTBEAT_INTERVAL_SEC,
    staleTimeoutSec: STALE_SESSION_TIMEOUT_SEC
  };
}

/**
 * Record browser tab closure; only closes LoginHistory if it was the last active tab.
 */
async function recordTabClose({ userId, tabId, isLastTab = false }) {
  const pool = await sql.connect(config);
  const cleanTabId = String(tabId || 'default-tab').slice(0, 120);

  await pool.request()
    .input('UserId', sql.BigInt, userId)
    .input('TabId', sql.VarChar(1000), cleanTabId)
    .query(`
      UPDATE UserActivity
      SET ActivityType = 'TAB_CLOSED',
          ActivityDate = GETDATE()
      WHERE UserID = @UserId
        AND ModuleName = 'ArtistMonitoring'
        AND Description = @TabId
        AND ActivityType = 'TAB_HEARTBEAT';
    `);

  // Check if any OTHER tab still has an active fresh heartbeat
  const otherTabs = await pool.request()
    .input('UserId', sql.BigInt, userId)
    .input('TabId', sql.VarChar(1000), cleanTabId)
    .input('StaleSec', sql.Int, STALE_SESSION_TIMEOUT_SEC)
    .query(`
      SELECT COUNT(DISTINCT Description) AS ActiveOtherTabs
      FROM UserActivity
      WHERE UserID = @UserId
        AND ModuleName = 'ArtistMonitoring'
        AND ActivityType = 'TAB_HEARTBEAT'
        AND Description <> @TabId
        AND DATEDIFF(SECOND, ActivityDate, GETDATE()) <= @StaleSec;
    `);

  const activeOtherTabs = otherTabs.recordset?.[0]?.ActiveOtherTabs || 0;

  if (Boolean(isLastTab) && activeOtherTabs === 0) {
    await pool.request()
      .input('UserId', sql.BigInt, userId)
      .query(`
        UPDATE LoginHistory
        SET LogoutDateTime = GETDATE(),
            LoginStatus = 'Closed'
        WHERE UserID = @UserId AND LogoutDateTime IS NULL;
      `);
  }

  return { success: true, activeOtherTabs };
}

/**
 * Build SQL date bounds (defaults to Today when no range provided).
 */
function parseDateBounds({ startDate, endDate, defaultToToday = true } = {}) {
  const now = new Date();
  let start = null;
  let end = null;

  if (startDate && endDate) {
    start = new Date(`${startDate}T00:00:00`);
    end = new Date(`${endDate}T23:59:59.999`);
  } else if (startDate) {
    start = new Date(`${startDate}T00:00:00`);
    end = new Date(`${startDate}T23:59:59.999`);
  } else if (defaultToToday) {
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const todayStr = `${yyyy}-${mm}-${dd}`;
    start = new Date(`${todayStr}T00:00:00`);
    end = new Date(`${todayStr}T23:59:59.999`);
  }

  if (start && end && !isNaN(start.getTime()) && !isNaN(end.getTime())) {
    return { start, end };
  }
  return null;
}

/**
 * 3. GET /api/artist-monitoring/overview
 * Complete Studio / Department Artist Monitoring overview with zero Cartesian double-counting.
 */
async function getMonitoringOverview(scope, queryParams = {}) {
  const pool = await sql.connect(config);
  const request = pool.request();

  const {
    artistId,
    projectId,
    startDate,
    endDate,
    loginStatus = 'all',
    workStatus = 'all',
    taskStatus = 'all',
    includeInactive = 'true',
    search = '',
    sortBy = 'fullName',
    sortDir = 'asc',
    page = '1',
    pageSize = '25'
  } = queryParams;

  const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
  const size = Math.min(100, Math.max(1, parseInt(String(pageSize), 10) || 25));

  // Attendance bounds default to Today if no custom range provided
  const attendanceBounds = parseDateBounds({ startDate, endDate, defaultToToday: true });
  const hasTaskDateFilter = Boolean(startDate || endDate);
  const taskBounds = hasTaskDateFilter ? parseDateBounds({ startDate, endDate, defaultToToday: false }) : null;

  request.input('StaleTimeoutSec', sql.Int, STALE_SESSION_TIMEOUT_SEC);
  request.input('AttStart', sql.DateTime2, attendanceBounds.start);
  request.input('AttEnd', sql.DateTime2, attendanceBounds.end);

  const userWhere = [MONITORED_EMPLOYEE_ROLE_WHERE];

  // Team Leads never see outside their department; Super Admin may filter or see all
  if (scope.departmentId) {
    request.input('ScopeDeptId', sql.BigInt, scope.departmentId);
    userWhere.push('u.HomeDepartmentId = @ScopeDeptId');
  }

  // Team Leads only monitor active artists by default unless includeInactive is explicitly requested by Super Admin
  if (!scope.isStudioWide || includeInactive === 'false') {
    userWhere.push('u.IsActive = 1');
  }

  if (artistId && artistId !== 'all') {
    const parsedArtistId = parseInt(String(artistId), 10);
    if (!isNaN(parsedArtistId) && parsedArtistId > 0) {
      request.input('FilterArtistId', sql.BigInt, parsedArtistId);
      userWhere.push('u.UserId = @FilterArtistId');
    }
  }

  if (search && String(search).trim() !== '') {
    request.input('SearchQuery', sql.NVarChar(200), `%${String(search).trim()}%`);
    userWhere.push('(u.FullName LIKE @SearchQuery OR u.EmployeeCode LIKE @SearchQuery OR u.Email LIKE @SearchQuery)');
  }

  const hasProjectFilter = projectId && projectId !== 'all' && !isNaN(parseInt(String(projectId), 10));
  if (hasProjectFilter) {
    request.input('ProjectId', sql.BigInt, parseInt(String(projectId), 10));
  }

  if (taskBounds) {
    request.input('TaskStart', sql.DateTime2, taskBounds.start);
    request.input('TaskEnd', sql.DateTime2, taskBounds.end);
  }

  const userWhereSql = `WHERE ${userWhere.join(' AND ')}`;
  const projJoinFilter = hasProjectFilter ? 'AND pm.ProjectId = @ProjectId' : '';
  const taskDateFilter = taskBounds ? 'AND t.CreatedDate >= @TaskStart AND t.CreatedDate <= @TaskEnd' : '';
  const tlDateFilter = taskBounds ? 'AND tl.WorkDate >= CAST(@TaskStart AS DATE) AND tl.WorkDate <= CAST(@TaskEnd AS DATE)' : '';
  const wsTableExists = await hasWorkStatusTable(pool);

  const workStatusCtes = wsTableExists ? `,
    WorkStatusActive AS (
      SELECT
        ws.UserID,
        ws.StatusType AS ActiveStatusType,
        ws.StartTime AS ActiveStatusStart,
        CASE WHEN DATEDIFF(SECOND, ws.StartTime, GETDATE()) > 0
             THEN DATEDIFF(SECOND, ws.StartTime, GETDATE()) ELSE 0 END AS ActiveStatusElapsedSec,
        ROW_NUMBER() OVER (PARTITION BY ws.UserID ORDER BY ws.StartTime DESC, ws.StatusLogID DESC) AS rn
      FROM ArtistWorkStatusLog ws
      INNER JOIN FilteredArtists fa ON ws.UserID = fa.UserId
      WHERE ws.EndTime IS NULL
    ),
    WorkStatusTodayAgg AS (
      SELECT
        ws.UserID,
        SUM(CASE WHEN ws.StatusType = 'BREAK' THEN
          CASE
            WHEN ws.EndTime IS NOT NULL THEN ISNULL(ws.DurationSeconds, CASE WHEN DATEDIFF(SECOND, ws.StartTime, ws.EndTime) > 0 THEN DATEDIFF(SECOND, ws.StartTime, ws.EndTime) ELSE 0 END)
            ELSE CASE WHEN DATEDIFF(SECOND, ws.StartTime, GETDATE()) > 0 THEN DATEDIFF(SECOND, ws.StartTime, GETDATE()) ELSE 0 END
          END
        ELSE 0 END) AS TodayBreakSeconds,
        SUM(CASE WHEN ws.StatusType = 'IDLE' THEN
          CASE
            WHEN ws.EndTime IS NOT NULL THEN ISNULL(ws.DurationSeconds, CASE WHEN DATEDIFF(SECOND, ws.StartTime, ws.EndTime) > 0 THEN DATEDIFF(SECOND, ws.StartTime, ws.EndTime) ELSE 0 END)
            ELSE CASE WHEN DATEDIFF(SECOND, ws.StartTime, GETDATE()) > 0 THEN DATEDIFF(SECOND, ws.StartTime, GETDATE()) ELSE 0 END
          END
        ELSE 0 END) AS TodayIdleSeconds
      FROM ArtistWorkStatusLog ws
      INNER JOIN FilteredArtists fa ON ws.UserID = fa.UserId
      WHERE ws.WorkDate = CAST(GETDATE() AS DATE)
      GROUP BY ws.UserID
    )` : '';

  const workStatusCols = wsTableExists ? `,
      wsa.ActiveStatusType AS activeWorkStatusType,
      wsa.ActiveStatusStart AS activeWorkStatusStart,
      ISNULL(wsa.ActiveStatusElapsedSec, 0) AS activeWorkStatusElapsedSec,
      ISNULL(wst.TodayBreakSeconds, 0) AS todayBreakSeconds,
      ISNULL(wst.TodayIdleSeconds, 0) AS todayIdleSeconds` : `,
      NULL AS activeWorkStatusType,
      NULL AS activeWorkStatusStart,
      0 AS activeWorkStatusElapsedSec,
      0 AS todayBreakSeconds,
      0 AS todayIdleSeconds`;

  const workStatusJoins = wsTableExists ? `
    LEFT JOIN WorkStatusActive wsa ON fa.UserId = wsa.UserID AND wsa.rn = 1
    LEFT JOIN WorkStatusTodayAgg wst ON fa.UserId = wst.UserID` : '';

  // Main aggregated query — separated CTEs guarantee zero Cartesian multiplication
  const result = await request.query(`
    WITH FilteredArtists AS (
      SELECT
        u.UserId,
        u.EmployeeCode,
        u.FullName,
        u.Email,
        u.HomeDepartmentId AS DepartmentId,
        ISNULL(d.DepartmentName, 'Unassigned') AS DepartmentName,
        u.IsActive
      FROM UserMaster u
      LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      ${userWhereSql}
    ),
    ScopedTasks AS (
      SELECT
        ta.AssignmentID,
        ta.TaskID,
        ta.UserID,
        ISNULL(ta.TargetHours, 0) AS TargetHours,
        ta.StatusID AS AssignmentStatusID,
        t.EstimatedHours,
        t.WorkflowStageID
      FROM TaskAssignment ta
      INNER JOIN FilteredArtists fa ON ta.UserID = fa.UserId
      INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
      LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
      LEFT JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
      WHERE (t.IsActive = 1 OR t.IsActive IS NULL)
        AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
        ${projJoinFilter}
        ${taskDateFilter}
    ),
    DistinctTaskEstimates AS (
      SELECT
        UserID,
        SUM(EstimatedHours) AS EstimatedHours
      FROM (
        SELECT DISTINCT UserID, TaskID, ISNULL(EstimatedHours, 0) AS EstimatedHours
        FROM ScopedTasks
      ) dt
      GROUP BY UserID
    ),
    AssignmentAgg AS (
      SELECT
        st.UserID,
        COUNT(st.AssignmentID) AS TotalAssignments,
        COUNT(DISTINCT st.TaskID) AS UniqueTasks,
        SUM(CASE WHEN st.AssignmentStatusID = 4 THEN 1 ELSE 0 END) AS CompletedCount,
        SUM(CASE WHEN st.AssignmentStatusID = 2 THEN 1 ELSE 0 END) AS InProgressCount,
        SUM(CASE WHEN st.AssignmentStatusID = 3 THEN 1 ELSE 0 END) AS ReviewCount,
        SUM(CASE WHEN st.AssignmentStatusID = 5 THEN 1 ELSE 0 END) AS ReworkCount,
        SUM(CASE WHEN st.AssignmentStatusID = 1 OR st.AssignmentStatusID IS NULL THEN 1 ELSE 0 END) AS PendingCount,
        SUM(CASE WHEN st.AssignmentStatusID IN (1, 2, 3, 5) OR st.AssignmentStatusID IS NULL THEN 1 ELSE 0 END) AS ActiveAssignments,
        SUM(st.TargetHours) AS TargetHours
      FROM ScopedTasks st
      GROUP BY st.UserID
    ),
    TimeLogAgg AS (
      SELECT
        tl.UserID,
        COUNT(tl.TimeLogID) AS TimeLogCount,
        SUM(
          CASE
            WHEN tl.EndTime IS NOT NULL THEN ISNULL(tl.HoursWorked, 0)
            ELSE CAST(DATEDIFF(SECOND, tl.StartTime, GETDATE()) AS DECIMAL(18, 4)) / 3600.0
          END
        ) AS TotalActualHours,
        SUM(
          CASE
            WHEN tl.WorkDate = CAST(GETDATE() AS DATE) THEN
              CASE
                WHEN tl.EndTime IS NOT NULL THEN ISNULL(tl.HoursWorked, 0)
                ELSE CAST(DATEDIFF(SECOND, tl.StartTime, GETDATE()) AS DECIMAL(18, 4)) / 3600.0
              END
            ELSE 0
          END
        ) AS TodayWorkingHours,
        MAX(CASE WHEN tl.EndTime IS NULL THEN 1 ELSE 0 END) AS HasActiveTimer
      FROM TimeLog tl
      INNER JOIN FilteredArtists fa ON tl.UserID = fa.UserId
      INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
      LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
      LEFT JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
      WHERE (t.IsActive = 1 OR t.IsActive IS NULL)
        AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
        ${projJoinFilter}
        ${tlDateFilter}
      GROUP BY tl.UserID
    ),
    ActiveTimerDetail AS (
      SELECT
        tl.UserID,
        tl.TaskID AS ActiveTaskId,
        t.TaskCode AS ActiveTaskCode,
        tl.StartTime AS ActiveTimerStart,
        ROW_NUMBER() OVER (PARTITION BY tl.UserID ORDER BY tl.TimeLogID DESC) AS rn
      FROM TimeLog tl
      INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
      WHERE tl.EndTime IS NULL
    ),
    ActivityAgg AS (
      SELECT
        ua.UserID,
        MAX(ua.ActivityDate) AS LastActivityAt,
        COUNT(DISTINCT CASE
          WHEN ua.ActivityType = 'TAB_HEARTBEAT'
           AND DATEDIFF(SECOND, ua.ActivityDate, GETDATE()) <= @StaleTimeoutSec
          THEN ua.Description
        END) AS ActiveTabCount
      FROM UserActivity ua
      INNER JOIN FilteredArtists fa ON ua.UserID = fa.UserId
      WHERE ua.ModuleName = 'ArtistMonitoring'
      GROUP BY ua.UserID
    ),
    LoginSessionsBounded AS (
      SELECT
        lh.UserID,
        lh.LoginHistoryID,
        lh.LoginDateTime,
        lh.LogoutDateTime,
        CASE
          WHEN lh.LogoutDateTime IS NOT NULL THEN lh.LogoutDateTime
          WHEN ISNULL(aa.ActiveTabCount, 0) > 0 THEN GETDATE()
          WHEN DATEDIFF(SECOND, lh.LoginDateTime, GETDATE()) <= @StaleTimeoutSec THEN GETDATE()
          WHEN aa.LastActivityAt IS NOT NULL AND aa.LastActivityAt > lh.LoginDateTime THEN aa.LastActivityAt
          ELSE lh.LoginDateTime
        END AS EffectiveEnd
      FROM LoginHistory lh
      INNER JOIN FilteredArtists fa ON lh.UserID = fa.UserId
      LEFT JOIN ActivityAgg aa ON lh.UserID = aa.UserID
      WHERE lh.LoginDateTime >= @AttStart AND lh.LoginDateTime <= @AttEnd
    ),
    LoginAgg AS (
      SELECT
        UserID,
        MIN(LoginDateTime) AS FirstLoginAt,
        MAX(LogoutDateTime) AS LastLogoutAt,
        COUNT(LoginHistoryID) AS SessionCount,
        MAX(CASE WHEN LogoutDateTime IS NULL THEN 1 ELSE 0 END) AS HasOpenSession,
        SUM(CASE WHEN EffectiveEnd > LoginDateTime THEN DATEDIFF(SECOND, LoginDateTime, EffectiveEnd) ELSE 0 END) AS TotalLoginSeconds
      FROM LoginSessionsBounded
      GROUP BY UserID
    )${workStatusCtes}
    SELECT
      fa.UserId AS userId,
      fa.EmployeeCode AS employeeCode,
      fa.FullName AS fullName,
      fa.Email AS email,
      fa.DepartmentId AS departmentId,
      fa.DepartmentName AS departmentName,
      fa.IsActive AS isActive,
      CASE
        WHEN ISNULL(aa.ActiveTabCount, 0) > 0 THEN 1
        WHEN ISNULL(la.HasOpenSession, 0) = 1
         AND la.FirstLoginAt IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM LoginHistory lh_open
           WHERE lh_open.UserID = fa.UserId
             AND lh_open.LogoutDateTime IS NULL
             AND DATEDIFF(SECOND, lh_open.LoginDateTime, GETDATE()) <= @StaleTimeoutSec
         ) THEN 1
        ELSE 0
      END AS isOnline,
      la.FirstLoginAt AS firstLoginAt,
      aa.LastActivityAt AS lastActivityAt,
      la.LastLogoutAt AS lastLogoutAt,
      ISNULL(la.TotalLoginSeconds, 0) AS totalLoginSeconds,
      ISNULL(la.SessionCount, 0) AS sessionCount,
      ISNULL(aa.ActiveTabCount, 0) AS activeTabCount,
      ISNULL(agg.TotalAssignments, 0) AS totalAssignments,
      ISNULL(agg.UniqueTasks, 0) AS uniqueTasks,
      ISNULL(agg.CompletedCount, 0) AS completedTasks,
      ISNULL(agg.InProgressCount, 0) AS inProgressTasks,
      ISNULL(agg.ReviewCount, 0) AS reviewTasks,
      ISNULL(agg.ReworkCount, 0) AS reworkTasks,
      ISNULL(agg.PendingCount, 0) AS pendingTasks,
      ISNULL(agg.ActiveAssignments, 0) AS activeAssignments,
      ISNULL(dte.EstimatedHours, 0) AS estimatedHours,
      ISNULL(agg.TargetHours, 0) AS targetHours,
      ISNULL(tl.TotalActualHours, 0) AS actualWorkingHours,
      ISNULL(tl.TodayWorkingHours, 0) AS todayWorkingHours,
      ISNULL(tl.TimeLogCount, 0) AS timeLogCount,
      ISNULL(tl.HasActiveTimer, 0) AS hasActiveTimer,
      atd.ActiveTaskId AS activeTaskId,
      atd.ActiveTaskCode AS activeTaskCode,
      atd.ActiveTimerStart AS activeTimerStart${workStatusCols}
    FROM FilteredArtists fa
    LEFT JOIN AssignmentAgg agg ON fa.UserId = agg.UserID
    LEFT JOIN DistinctTaskEstimates dte ON fa.UserId = dte.UserID
    LEFT JOIN TimeLogAgg tl ON fa.UserId = tl.UserID
    LEFT JOIN ActiveTimerDetail atd ON fa.UserId = atd.UserID AND atd.rn = 1
    LEFT JOIN ActivityAgg aa ON fa.UserId = aa.UserID
    LEFT JOIN LoginAgg la ON fa.UserId = la.UserID${workStatusJoins}
    ORDER BY fa.FullName ASC;
  `);

  // Studio-wide distinct Task Estimated Hours (prevents double-counting multi-artist tasks in Studio KPIs)
  const distinctStudioReq = pool.request();
  if (scope.departmentId) distinctStudioReq.input('ScopeDeptId', sql.BigInt, scope.departmentId);
  if (artistId && artistId !== 'all' && !isNaN(parseInt(String(artistId), 10))) {
    distinctStudioReq.input('FilterArtistId', sql.BigInt, parseInt(String(artistId), 10));
  }
  if (search && String(search).trim() !== '') {
    distinctStudioReq.input('SearchQuery', sql.NVarChar(200), `%${String(search).trim()}%`);
  }
  if (hasProjectFilter) distinctStudioReq.input('ProjectId', sql.BigInt, parseInt(String(projectId), 10));
  if (taskBounds) {
    distinctStudioReq.input('TaskStart', sql.DateTime2, taskBounds.start);
    distinctStudioReq.input('TaskEnd', sql.DateTime2, taskBounds.end);
  }

  const distinctTasksRes = await distinctStudioReq.query(`
    SELECT
      COUNT(DISTINCT dt.TaskID) AS uniqueTaskCount,
      ISNULL(SUM(dt.EstimatedHours), 0) AS uniqueEstimatedHours
    FROM (
      SELECT DISTINCT t.TaskID, ISNULL(t.EstimatedHours, 0) AS EstimatedHours
      FROM TaskAssignment ta
      INNER JOIN UserMaster u ON ta.UserID = u.UserId
      LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
      INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
      LEFT JOIN ShotMaster sm ON t.ShotID = sm.ShotId
      LEFT JOIN SequenceMaster seq ON sm.SequenceId = seq.SequenceId
      LEFT JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
      LEFT JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
      ${userWhereSql}
        AND (t.IsActive = 1 OR t.IsActive IS NULL)
        AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
        ${projJoinFilter}
        ${taskDateFilter}
    ) dt;
  `);

  // Fetch filter dropdown options (departments constrained for Team Lead)
  const deptOptReq = pool.request();
  let deptSql = `SELECT DepartmentId AS id, DepartmentName AS name, DepartmentCode AS code FROM DepartmentMaster WHERE IsActive = 1`;
  if (scope.leadDepartmentId) {
    deptOptReq.input('LeadDeptId', sql.BigInt, scope.leadDepartmentId);
    deptSql += ` AND DepartmentId = @LeadDeptId`;
  }
  deptSql += ` ORDER BY DisplayOrder ASC, DepartmentName ASC`;
  const [deptsRes, projsRes] = await Promise.all([
    deptOptReq.query(deptSql),
    pool.request().query(`SELECT ProjectId AS id, ProjectCode AS projectCode, ProjectName AS projectName FROM ProjectMaster ORDER BY ProjectName ASC`)
  ]);

  const rowUserIds = Array.from(
    new Set((result.recordset || []).map(r => Number(r.userId)).filter(id => Number.isFinite(id) && id > 0))
  );
  let leaveCoverageMap = new Map();
  let holidaySummary = null;
  try {
    const covRes = await getUsersLeaveCoverageForDate(pool, rowUserIds);
    leaveCoverageMap = covRes.coverageMap || new Map();
    if (covRes.holidayInfo) {
      holidaySummary = {
        holidayNames: covRes.holidayInfo.holidayNames,
        firstHalf: covRes.holidayInfo.firstHalf,
        secondHalf: covRes.holidayInfo.secondHalf
      };
    }
  } catch (leaveErr) {
    console.warn('[artistMonitoringService] Non-fatal leave coverage lookup:', leaveErr?.message);
  }

  // Shape rows & compute Bid formulas cleanly
  let rows = (result.recordset || []).map(r => {
    const userCov = leaveCoverageMap.get(Number(r.userId));
    const userLeave = userCov?.onLeave
      ? {
          leaveId: userCov.leaves?.[0]?.leaveId ? Number(userCov.leaves[0].leaveId) : null,
          leaveType: userCov.leaves?.[0]?.leaveType || 'Leave',
          dayPortion: userCov.dayPortion,
          dayPortionLabel: userCov.dayPortionLabel,
          isFullDay: userCov.dayPortion === 'FULL_DAY',
          startDate: userCov.leaves?.[0]?.startDate || userCov.date,
          endDate: userCov.leaves?.[0]?.endDate || userCov.date
        }
      : null;
    const estBid = Number((Number(r.estimatedHours || 0) / 8.0).toFixed(2));
    const tgtBid = Number((Number(r.targetHours || 0) / 8.0).toFixed(2));
    const actHrs = Number(Number(r.actualWorkingHours || 0).toFixed(2));
    const utilBid = Number((actHrs / 8.0).toFixed(2));
    const remBid = Number((tgtBid - utilBid).toFixed(2));
    const utilPct = tgtBid > 0 ? Number(((utilBid / tgtBid) * 100).toFixed(1)) : 0;
    const totalAssign = Number(r.totalAssignments || 0);
    const completedAssign = Number(r.completedTasks || 0);
    const compPct = totalAssign > 0 ? Number(((completedAssign / totalAssign) * 100).toFixed(1)) : 0;

    return {
      userId: Number(r.userId),
      employeeCode: r.employeeCode || '-',
      fullName: r.fullName,
      email: r.email,
      departmentId: r.departmentId ? Number(r.departmentId) : null,
      departmentName: r.departmentName,
      isActive: Boolean(r.isActive),
      isOnline: Boolean(r.isOnline),
      firstLoginAt: r.firstLoginAt || null,
      lastActivityAt: r.lastActivityAt || null,
      lastLogoutAt: r.lastLogoutAt || null,
      totalLoginSeconds: Number(r.totalLoginSeconds || 0),
      sessionCount: Number(r.sessionCount || 0),
      activeTabCount: Number(r.activeTabCount || 0),
      totalAssignments: totalAssign,
      uniqueTasks: Number(r.uniqueTasks || 0),
      completedTasks: completedAssign,
      inProgressTasks: Number(r.inProgressTasks || 0),
      reviewTasks: Number(r.reviewTasks || 0),
      reworkTasks: Number(r.reworkTasks || 0),
      pendingTasks: Number(r.pendingTasks || 0),
      activeAssignments: Number(r.activeAssignments || 0),
      estimatedBid: estBid,
      targetBid: tgtBid,
      utilizedBid: utilBid,
      remainingBid: remBid,
      utilizationPercent: utilPct,
      completionPercent: compPct,
      actualWorkingHours: actHrs,
      todayWorkingHours: Number(Number(r.todayWorkingHours || 0).toFixed(2)),
      timeLogCount: Number(r.timeLogCount || 0),
      hasActiveTimer: Boolean(r.hasActiveTimer),
      activeTimer: r.hasActiveTimer ? {
        taskId: Number(r.activeTaskId),
        taskCode: r.activeTaskCode,
        startTime: r.activeTimerStart
      } : null,
      ...(() => {
        const activeType = r.activeWorkStatusType;
        const online = Boolean(r.isOnline);
        if (activeType === 'BREAK') {
          return {
            workStatus: 'On Break',
            workStatusCode: 'BREAK',
            workStatusStartedAt: r.activeWorkStatusStart || null,
            workStatusDurationSeconds: Number(r.activeWorkStatusElapsedSec || 0)
          };
        }
        if (activeType === 'IDLE') {
          return {
            workStatus: 'Idle',
            workStatusCode: 'IDLE',
            workStatusStartedAt: r.activeWorkStatusStart || null,
            workStatusDurationSeconds: Number(r.activeWorkStatusElapsedSec || 0)
          };
        }
        if (online) {
          const startedAt = r.activeTimerStart || r.firstLoginAt || r.lastActivityAt || null;
          const durSec = startedAt ? Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000)) : 0;
          return {
            workStatus: 'Working',
            workStatusCode: 'WORKING',
            workStatusStartedAt: startedAt,
            workStatusDurationSeconds: durSec
          };
        }
        if (userLeave?.isFullDay) {
          return {
            workStatus: 'On Leave',
            workStatusCode: 'ON_LEAVE',
            workStatusStartedAt: null,
            workStatusDurationSeconds: 0
          };
        }
        return {
          workStatus: 'Offline',
          workStatusCode: 'OFFLINE',
          workStatusStartedAt: r.lastLogoutAt || r.lastActivityAt || null,
          workStatusDurationSeconds: 0
        };
      })(),
      leaveToday: userLeave,
      holidayToday: holidaySummary,
      todayBreakSeconds: Number(r.todayBreakSeconds || 0),
      todayIdleSeconds: Number(r.todayIdleSeconds || 0)
    };
  });

  // Apply post-aggregation filters (loginStatus, workStatus & taskStatus)
  if (loginStatus === 'online') {
    rows = rows.filter(r => r.isOnline);
  } else if (loginStatus === 'offline') {
    rows = rows.filter(r => !r.isOnline);
  }

  if (workStatus === 'working') {
    rows = rows.filter(r => r.workStatusCode === 'WORKING');
  } else if (workStatus === 'break') {
    rows = rows.filter(r => r.workStatusCode === 'BREAK');
  } else if (workStatus === 'idle') {
    rows = rows.filter(r => r.workStatusCode === 'IDLE');
  } else if (workStatus === 'offline') {
    rows = rows.filter(r => r.workStatusCode === 'OFFLINE');
  }

  if (taskStatus === 'assigned' || taskStatus === 'pending') {
    rows = rows.filter(r => r.pendingTasks > 0);
  } else if (taskStatus === 'in_progress') {
    rows = rows.filter(r => r.inProgressTasks > 0);
  } else if (taskStatus === 'review') {
    rows = rows.filter(r => r.reviewTasks > 0);
  } else if (taskStatus === 'rework') {
    rows = rows.filter(r => r.reworkTasks > 0);
  } else if (taskStatus === 'completed') {
    rows = rows.filter(r => r.completedTasks > 0);
  }

  // Compute KPI totals over the matched artist rows (and distinct studio estimates if unfiltered by post-filters)
  const kpis = {
    totalArtists: rows.length,
    onlineArtists: rows.filter(r => r.isOnline).length,
    offlineArtists: rows.filter(r => !r.isOnline).length,
    workingArtists: rows.filter(r => r.workStatusCode === 'WORKING').length,
    onBreakArtists: rows.filter(r => r.workStatusCode === 'BREAK').length,
    idleArtists: rows.filter(r => r.workStatusCode === 'IDLE').length,
    onLeaveArtists: rows.filter(r => Boolean(r.leaveToday)).length,
    totalTodayBreakSeconds: rows.reduce((s, r) => s + r.todayBreakSeconds, 0),
    totalTodayIdleSeconds: rows.reduce((s, r) => s + r.todayIdleSeconds, 0),
    totalTasksAssigned: rows.reduce((s, r) => s + r.totalAssignments, 0),
    totalUniqueTasks: loginStatus === 'all' && workStatus === 'all' && taskStatus === 'all'
      ? Number(distinctTasksRes.recordset?.[0]?.uniqueTaskCount || 0)
      : rows.reduce((s, r) => s + r.uniqueTasks, 0),
    completedTasks: rows.reduce((s, r) => s + r.completedTasks, 0),
    inProgressTasks: rows.reduce((s, r) => s + r.inProgressTasks, 0),
    reviewTasks: rows.reduce((s, r) => s + r.reviewTasks, 0),
    reworkTasks: rows.reduce((s, r) => s + r.reworkTasks, 0),
    pendingTasks: rows.reduce((s, r) => s + r.pendingTasks, 0),
    totalEstimatedBid: loginStatus === 'all' && workStatus === 'all' && taskStatus === 'all'
      ? Number((Number(distinctTasksRes.recordset?.[0]?.uniqueEstimatedHours || 0) / 8.0).toFixed(2))
      : Number(rows.reduce((s, r) => s + r.estimatedBid, 0).toFixed(2)),
    totalTargetBid: Number(rows.reduce((s, r) => s + r.targetBid, 0).toFixed(2)),
    totalUtilizedBid: Number(rows.reduce((s, r) => s + r.utilizedBid, 0).toFixed(2)),
    remainingBid: 0,
    totalActualWorkingHours: Number(rows.reduce((s, r) => s + r.actualWorkingHours, 0).toFixed(2))
  };
  kpis.remainingBid = Number((kpis.totalTargetBid - kpis.totalUtilizedBid).toFixed(2));

  // Safe sorting whitelist
  const allowedSortFields = new Set([
    'fullName', 'departmentName', 'isOnline', 'firstLoginAt', 'lastActivityAt',
    'totalLoginSeconds', 'totalAssignments', 'completedTasks', 'inProgressTasks',
    'reviewTasks', 'reworkTasks', 'targetBid', 'utilizedBid', 'remainingBid',
    'actualWorkingHours', 'completionPercent', 'utilizationPercent',
    'workStatus', 'todayBreakSeconds', 'todayIdleSeconds'
  ]);
  const sortField = allowedSortFields.has(sortBy) ? sortBy : 'fullName';
  const dirMul = sortDir === 'desc' ? -1 : 1;

  rows.sort((a, b) => {
    const av = a[sortField];
    const bv = b[sortField];
    if (av === null || av === undefined) return 1 * dirMul;
    if (bv === null || bv === undefined) return -1 * dirMul;
    if (typeof av === 'string' && typeof bv === 'string') return av.localeCompare(bv) * dirMul;
    if (typeof av === 'boolean' && typeof bv === 'boolean') return (Number(av) - Number(bv)) * dirMul;
    return (Number(av) - Number(bv)) * dirMul;
  });

  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / size));
  const safePage = Math.min(pageNum, totalPages);
  const startIdx = (safePage - 1) * size;
  const paginatedItems = rows.slice(startIdx, startIdx + size);

  const selectedDeptObj = scope.departmentId
    ? (deptsRes.recordset || []).find(d => Number(d.id) === Number(scope.departmentId))
    : null;

  return {
    success: true,
    scope: {
      isStudioWide: scope.isStudioWide,
      departmentId: scope.departmentId,
      departmentName: selectedDeptObj?.name || scope.departmentName || 'All Departments'
    },
    config: {
      heartbeatIntervalSec: HEARTBEAT_INTERVAL_SEC,
      staleTimeoutSec: STALE_SESSION_TIMEOUT_SEC
    },
    kpis,
    filters: {
      departments: deptsRes.recordset || [],
      projects: projsRes.recordset || []
    },
    items: paginatedItems,
    pagination: {
      page: safePage,
      pageSize: size,
      total,
      totalPages
    }
  };
}

/**
 * 4. GET /api/artist-monitoring/artists/:artistId
 * Individual Artist Details: Profile, Attendance, Task Stats, Bid Summary, Time Tracking, Project Performance.
 */
async function getArtistDetails(scope, artistIdParam) {
  const artistId = parseInt(String(artistIdParam), 10);
  if (isNaN(artistId) || artistId <= 0) {
    return { error: 'INVALID_ARTIST_ID', status: 400, message: 'Invalid artistId.' };
  }

  const pool = await sql.connect(config);

  const profileRes = await pool.request()
    .input('ArtistId', sql.BigInt, artistId)
    .query(`
      SELECT
        u.UserId AS userId,
        u.EmployeeCode AS employeeCode,
        u.FullName AS fullName,
        u.Email AS email,
        u.HomeDepartmentId AS departmentId,
        ISNULL(d.DepartmentName, 'Unassigned') AS departmentName,
        r.RoleName AS roleName,
        u.IsActive AS isActive,
        u.JoiningDate AS joiningDate,
        u.CreatedOn AS createdOn
      FROM UserMaster u
      LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      WHERE u.UserId = @ArtistId AND ${MONITORED_EMPLOYEE_ROLE_WHERE}
    `);

  const profile = profileRes.recordset?.[0];
  if (!profile) {
    return { error: 'ARTIST_NOT_FOUND', status: 404, message: 'Artist not found.' };
  }

  if (!scope.isStudioWide && Number(profile.departmentId) !== Number(scope.departmentId)) {
    return {
      error: 'FORBIDDEN',
      status: 403,
      message: `Forbidden: You may only view details for artists in your department (${scope.departmentName}).`
    };
  }

  // Check optional Break/Idle table safely
  const wsTableExists = await hasWorkStatusTable(pool);

  // Parallel queries for Attendance, Tasks, TimeLogs, Project Performance, Work Status
  const [actRes, sessionHistRes, taskBreakdownRes, todayTimeLogsRes, workStatusRes] = await Promise.all([
    pool.request()
      .input('ArtistId', sql.BigInt, artistId)
      .input('StaleTimeoutSec', sql.Int, STALE_SESSION_TIMEOUT_SEC)
      .query(`
        SELECT
          MAX(ActivityDate) AS LastActivityAt,
          COUNT(DISTINCT CASE
            WHEN ActivityType = 'TAB_HEARTBEAT'
             AND DATEDIFF(SECOND, ActivityDate, GETDATE()) <= @StaleTimeoutSec
            THEN Description
          END) AS ActiveTabCount
        FROM UserActivity
        WHERE UserID = @ArtistId AND ModuleName = 'ArtistMonitoring';
      `),
    pool.request()
      .input('ArtistId', sql.BigInt, artistId)
      .input('StaleTimeoutSec', sql.Int, STALE_SESSION_TIMEOUT_SEC)
      .query(`
        SELECT TOP 50
          lh.LoginHistoryID AS loginHistoryId,
          lh.LoginDateTime AS loginDateTime,
          lh.LogoutDateTime AS logoutDateTime,
          lh.LoginStatus AS loginStatus,
          lh.IPAddress AS ipAddress,
          lh.BrowserName AS browserName,
          lh.SessionID AS sessionId,
          CASE
            WHEN lh.LogoutDateTime IS NOT NULL THEN DATEDIFF(SECOND, lh.LoginDateTime, lh.LogoutDateTime)
            WHEN DATEDIFF(SECOND, lh.LoginDateTime, GETDATE()) <= @StaleTimeoutSec THEN DATEDIFF(SECOND, lh.LoginDateTime, GETDATE())
            ELSE ISNULL((
              SELECT CASE
                WHEN MAX(ua.ActivityDate) > lh.LoginDateTime
                THEN DATEDIFF(SECOND, lh.LoginDateTime, MAX(ua.ActivityDate))
                ELSE 0
              END
              FROM UserActivity ua
              WHERE ua.UserID = @ArtistId AND ua.ModuleName = 'ArtistMonitoring'
            ), 0)
          END AS durationSeconds
        FROM LoginHistory lh
        WHERE lh.UserID = @ArtistId
        ORDER BY lh.LoginDateTime DESC;
      `),
    pool.request()
      .input('ArtistId', sql.BigInt, artistId)
      .query(`
        SELECT
          ta.AssignmentID AS assignmentId,
          t.TaskID AS taskId,
          t.TaskCode AS taskCode,
          t.TaskName AS taskName,
          s.ShotCode AS shotCode,
          pm.ProjectId AS projectId,
          pm.ProjectCode AS projectCode,
          pm.ProjectName AS projectName,
          wsm.StageName AS stageName,
          ta.StatusID AS statusId,
          ISNULL(st.StatusName, 'Assigned') AS statusName,
          ISNULL(t.EstimatedHours, 0) AS estimatedHours,
          ISNULL(ta.TargetHours, 0) AS targetHours,
          ISNULL(tl.ActualHours, 0) AS actualHours,
          ISNULL(tl.TodayHours, 0) AS todayHours,
          ISNULL(tl.EntryCount, 0) AS timeLogCount,
          ISNULL(tl.HasActiveTimer, 0) AS hasActiveTimer,
          ta.AssignedDate AS assignedDate
        FROM TaskAssignment ta
        INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
        LEFT JOIN ShotMaster s ON t.ShotID = s.ShotId
        LEFT JOIN SequenceMaster seq ON s.SequenceId = seq.SequenceId
        LEFT JOIN ReelMaster rm ON seq.ReelId = rm.ReelId
        LEFT JOIN ProjectMaster pm ON rm.ProjectId = pm.ProjectId
        LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
        LEFT JOIN StatusMaster st ON ta.StatusID = st.StatusId
        LEFT JOIN (
          SELECT
            TaskID,
            COUNT(TimeLogID) AS EntryCount,
            SUM(CASE WHEN EndTime IS NOT NULL THEN ISNULL(HoursWorked, 0) ELSE CAST(DATEDIFF(SECOND, StartTime, GETDATE()) AS DECIMAL(18, 4)) / 3600.0 END) AS ActualHours,
            SUM(CASE WHEN WorkDate = CAST(GETDATE() AS DATE) THEN (CASE WHEN EndTime IS NOT NULL THEN ISNULL(HoursWorked, 0) ELSE CAST(DATEDIFF(SECOND, StartTime, GETDATE()) AS DECIMAL(18, 4)) / 3600.0 END) ELSE 0 END) AS TodayHours,
            MAX(CASE WHEN EndTime IS NULL THEN 1 ELSE 0 END) AS HasActiveTimer
          FROM TimeLog
          WHERE UserID = @ArtistId
          GROUP BY TaskID
        ) tl ON t.TaskID = tl.TaskID
        WHERE ta.UserID = @ArtistId
          AND (t.IsActive = 1 OR t.IsActive IS NULL)
          AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
        ORDER BY ta.AssignedDate DESC, ta.AssignmentID DESC;
      `),
    pool.request()
      .input('ArtistId', sql.BigInt, artistId)
      .query(`
        SELECT TOP 30
          tl.TimeLogID AS timeLogId,
          tl.TaskID AS taskId,
          t.TaskCode AS taskCode,
          tl.WorkDate AS workDate,
          tl.StartTime AS startTime,
          tl.EndTime AS endTime,
          CASE
            WHEN tl.EndTime IS NOT NULL THEN ISNULL(tl.HoursWorked, 0)
            ELSE CAST(DATEDIFF(SECOND, tl.StartTime, GETDATE()) AS DECIMAL(18, 4)) / 3600.0
          END AS hoursWorked,
          tl.Remarks AS remarks,
          CASE WHEN tl.EndTime IS NULL THEN 1 ELSE 0 END AS isActive
        FROM TimeLog tl
        INNER JOIN TaskMaster t ON tl.TaskID = t.TaskID
        WHERE tl.UserID = @ArtistId
        ORDER BY tl.StartTime DESC, tl.TimeLogID DESC;
      `),
    wsTableExists ? pool.request()
      .input('ArtistId', sql.BigInt, artistId)
      .query(`
        SELECT TOP 30
          ws.StatusLogID AS statusLogId,
          ws.StatusType AS statusType,
          ws.WorkDate AS workDate,
          ws.StartTime AS startTime,
          ws.EndTime AS endTime,
          CASE
            WHEN ws.EndTime IS NOT NULL THEN ISNULL(ws.DurationSeconds, CASE WHEN DATEDIFF(SECOND, ws.StartTime, ws.EndTime) > 0 THEN DATEDIFF(SECOND, ws.StartTime, ws.EndTime) ELSE 0 END)
            ELSE CASE WHEN DATEDIFF(SECOND, ws.StartTime, GETDATE()) > 0 THEN DATEDIFF(SECOND, ws.StartTime, GETDATE()) ELSE 0 END
          END AS durationSeconds,
          t.TaskCode AS relatedTaskCode,
          pm.ProjectName AS relatedProjectName,
          ws.CloseReason AS closeReason,
          CASE WHEN ws.EndTime IS NULL THEN 1 ELSE 0 END AS isActive
        FROM ArtistWorkStatusLog ws
        LEFT JOIN TaskMaster t ON ws.RelatedTaskID = t.TaskID
        LEFT JOIN ProjectMaster pm ON ws.RelatedProjectID = pm.ProjectId
        WHERE ws.UserID = @ArtistId
        ORDER BY ws.StartTime DESC, ws.StatusLogID DESC;
      `) : Promise.resolve({ recordset: [] })
  ]);

  const actRow = actRes.recordset?.[0] || {};
  const sessions = sessionHistRes.recordset || [];
  const activeTabCount = Number(actRow.ActiveTabCount || 0);
  const hasRecentOpenLogin = sessions.some(s => !s.logoutDateTime && (Date.now() - new Date(s.loginDateTime).getTime()) <= STALE_SESSION_TIMEOUT_SEC * 1000);
  const isOnline = activeTabCount > 0 || hasRecentOpenLogin;

  const todayDateStr = new Date().toISOString().slice(0, 10);
  const todaySessions = sessions.filter(s => {
    const d = new Date(s.loginDateTime);
    const localStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const now = new Date();
    const todayLocalStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    return localStr === todayLocalStr;
  });

  // Group daily attendance history
  const dailyMap = new Map();
  sessions.forEach(s => {
    const d = new Date(s.loginDateTime);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!dailyMap.has(key)) {
      dailyMap.set(key, {
        date: key,
        firstLoginAt: s.loginDateTime,
        lastLogoutAt: s.logoutDateTime || null,
        sessionCount: 0,
        totalLoginSeconds: 0
      });
    }
    const entry = dailyMap.get(key);
    entry.sessionCount += 1;
    entry.totalLoginSeconds += Math.max(0, Number(s.durationSeconds || 0));
    if (new Date(s.loginDateTime) < new Date(entry.firstLoginAt)) entry.firstLoginAt = s.loginDateTime;
    if (s.logoutDateTime && (!entry.lastLogoutAt || new Date(s.logoutDateTime) > new Date(entry.lastLogoutAt))) {
      entry.lastLogoutAt = s.logoutDateTime;
    }
  });

  const taskRows = (taskBreakdownRes.recordset || []).map(t => {
    const tgtBid = Number((Number(t.targetHours || 0) / 8.0).toFixed(2));
    const estBid = Number((Number(t.estimatedHours || 0) / 8.0).toFixed(2));
    const actHrs = Number(Number(t.actualHours || 0).toFixed(2));
    const utilBid = Number((actHrs / 8.0).toFixed(2));
    return {
      assignmentId: Number(t.assignmentId),
      taskId: Number(t.taskId),
      taskCode: t.taskCode,
      taskName: t.taskName,
      shotCode: t.shotCode || '-',
      projectId: t.projectId ? Number(t.projectId) : null,
      projectCode: t.projectCode || '-',
      projectName: t.projectName || 'Unassigned Project',
      stageName: t.stageName || '-',
      statusId: Number(t.statusId || 1),
      statusName: t.statusName,
      estimatedBid: estBid,
      targetBid: tgtBid,
      utilizedBid: utilBid,
      remainingBid: Number((tgtBid - utilBid).toFixed(2)),
      actualHours: actHrs,
      todayHours: Number(Number(t.todayHours || 0).toFixed(2)),
      timeLogCount: Number(t.timeLogCount || 0),
      hasActiveTimer: Boolean(t.hasActiveTimer),
      assignedDate: t.assignedDate
    };
  });

  // Compute unique tasks & estimates
  const uniqueTaskMap = new Map();
  taskRows.forEach(t => {
    if (!uniqueTaskMap.has(t.taskId)) uniqueTaskMap.set(t.taskId, t.estimatedBid);
  });

  const taskStats = {
    totalAssignments: taskRows.length,
    uniqueTasks: uniqueTaskMap.size,
    completed: taskRows.filter(t => t.statusId === 4).length,
    inProgress: taskRows.filter(t => t.statusId === 2).length,
    review: taskRows.filter(t => t.statusId === 3).length,
    rework: taskRows.filter(t => t.statusId === 5).length,
    pending: taskRows.filter(t => t.statusId === 1 || !t.statusId).length,
    activeAssignments: taskRows.filter(t => t.statusId !== 4).length
  };

  const totalEstBid = Number(Array.from(uniqueTaskMap.values()).reduce((s, v) => s + v, 0).toFixed(2));
  const totalTgtBid = Number(taskRows.reduce((s, t) => s + t.targetBid, 0).toFixed(2));
  const totalActualHours = Number(taskRows.reduce((s, t) => s + t.actualHours, 0).toFixed(2));
  const todayWorkingHours = Number(taskRows.reduce((s, t) => s + t.todayHours, 0).toFixed(2));
  const totalUtilBid = Number((totalActualHours / 8.0).toFixed(2));

  const bidSummary = {
    estimatedBid: totalEstBid,
    targetBid: totalTgtBid,
    utilizedBid: totalUtilBid,
    remainingBid: Number((totalTgtBid - totalUtilBid).toFixed(2)),
    utilizationPercent: totalTgtBid > 0 ? Number(((totalUtilBid / totalTgtBid) * 100).toFixed(1)) : 0,
    completionPercent: taskStats.totalAssignments > 0 ? Number(((taskStats.completed / taskStats.totalAssignments) * 100).toFixed(1)) : 0
  };

  // Project-wise summary
  const projMap = new Map();
  taskRows.forEach(t => {
    const key = t.projectId || 0;
    if (!projMap.has(key)) {
      projMap.set(key, {
        projectId: t.projectId,
        projectCode: t.projectCode,
        projectName: t.projectName,
        totalAssignments: 0,
        completed: 0,
        inProgress: 0,
        review: 0,
        rework: 0,
        pending: 0,
        targetBid: 0,
        actualHours: 0
      });
    }
    const p = projMap.get(key);
    p.totalAssignments += 1;
    if (t.statusId === 4) p.completed += 1;
    else if (t.statusId === 2) p.inProgress += 1;
    else if (t.statusId === 3) p.review += 1;
    else if (t.statusId === 5) p.rework += 1;
    else p.pending += 1;
    p.targetBid += t.targetBid;
    p.actualHours += t.actualHours;
  });

  const projectPerformance = Array.from(projMap.values()).map(p => {
    const utilBid = Number((p.actualHours / 8.0).toFixed(2));
    const tgtBid = Number(p.targetBid.toFixed(2));
    return {
      ...p,
      targetBid: tgtBid,
      utilizedBid: utilBid,
      remainingBid: Number((tgtBid - utilBid).toFixed(2)),
      actualHours: Number(p.actualHours.toFixed(2)),
      completionPercent: p.totalAssignments > 0 ? Number(((p.completed / p.totalAssignments) * 100).toFixed(1)) : 0
    };
  });

  const logs = todayTimeLogsRes.recordset || [];
  const activeLog = logs.find(l => l.isActive === 1);

  const wsRows = workStatusRes.recordset || [];
  const activeWs = wsRows.find(w => w.isActive === 1) || null;
  const nowDate = new Date();
  const todayLocalDate = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')}`;
  let todayBreakSeconds = 0;
  let todayIdleSeconds = 0;
  wsRows.forEach(w => {
    if (!w.workDate) return;
    const wd = new Date(w.workDate);
    const wdStr = `${wd.getFullYear()}-${String(wd.getMonth() + 1).padStart(2, '0')}-${String(wd.getDate()).padStart(2, '0')}`;
    if (wdStr === todayLocalDate) {
      if (w.statusType === 'BREAK') todayBreakSeconds += Math.max(0, Number(w.durationSeconds || 0));
      if (w.statusType === 'IDLE') todayIdleSeconds += Math.max(0, Number(w.durationSeconds || 0));
    }
  });

  let currentWorkStatus = isOnline ? 'Working' : 'Offline';
  let statusCode = isOnline ? 'WORKING' : 'OFFLINE';
  let wsStartedAt = isOnline ? (activeLog?.startTime || todaySessions[todaySessions.length - 1]?.loginDateTime || actRow.LastActivityAt || null) : null;
  let wsElapsedSeconds = wsStartedAt ? Math.max(0, Math.floor((Date.now() - new Date(wsStartedAt).getTime()) / 1000)) : 0;

  if (activeWs) {
    currentWorkStatus = activeWs.statusType === 'BREAK' ? 'On Break' : 'Idle';
    statusCode = activeWs.statusType;
    wsStartedAt = activeWs.startTime;
    wsElapsedSeconds = Math.max(0, Number(activeWs.durationSeconds || 0));
  }

  return {
    success: true,
    profile: {
      userId: Number(profile.userId),
      employeeCode: profile.employeeCode || '-',
      fullName: profile.fullName,
      email: profile.email,
      departmentId: profile.departmentId ? Number(profile.departmentId) : null,
      departmentName: profile.departmentName,
      roleName: profile.roleName,
      isActive: Boolean(profile.isActive),
      joiningDate: profile.joiningDate || profile.createdOn || null
    },
    attendance: {
      isOnline,
      activeTabCount,
      todayDate: todayDateStr,
      firstLoginAt: todaySessions.length > 0 ? todaySessions[todaySessions.length - 1].loginDateTime : null,
      lastActivityAt: actRow.LastActivityAt || null,
      lastLogoutAt: todaySessions.find(s => s.logoutDateTime)?.logoutDateTime || null,
      totalLoginSecondsToday: todaySessions.reduce((s, r) => s + Math.max(0, Number(r.durationSeconds || 0)), 0),
      sessionHistory: sessions,
      dailyHistory: Array.from(dailyMap.values())
    },
    taskStats,
    bidSummary,
    timeTracking: {
      totalActualHours,
      todayWorkingHours,
      timeLogCount: taskRows.reduce((s, t) => s + t.timeLogCount, 0),
      activeTimer: activeLog ? {
        timeLogId: Number(activeLog.timeLogId),
        taskId: Number(activeLog.taskId),
        taskCode: activeLog.taskCode,
        startTime: activeLog.startTime,
        elapsedHours: Number(Number(activeLog.hoursWorked || 0).toFixed(2))
      } : null,
      taskBreakdown: taskRows,
      recentLogs: logs.map(l => ({
        timeLogId: Number(l.timeLogId),
        taskId: Number(l.taskId),
        taskCode: l.taskCode,
        workDate: l.workDate,
        startTime: l.startTime,
        endTime: l.endTime,
        hoursWorked: Number(Number(l.hoursWorked || 0).toFixed(2)),
        remarks: l.remarks,
        isActive: Boolean(l.isActive)
      }))
    },
    projectPerformance,
    workStatus: {
      currentStatus: currentWorkStatus,
      statusCode,
      startedAt: wsStartedAt,
      elapsedSeconds: wsElapsedSeconds,
      todayBreakSeconds,
      todayIdleSeconds,
      history: wsRows.map(w => ({
        statusLogId: Number(w.statusLogId),
        statusType: w.statusType,
        workDate: w.workDate,
        startTime: w.startTime,
        endTime: w.endTime,
        durationSeconds: Math.max(0, Number(w.durationSeconds || 0)),
        relatedTaskCode: w.relatedTaskCode || null,
        relatedProjectName: w.relatedProjectName || null,
        closeReason: w.closeReason || null,
        isActive: Boolean(w.isActive)
      }))
    }
  };
}

/**
 * 5. GET /api/artist-monitoring/reports
 * Daily Morning & Evening Attendance and Productivity Summary.
 */
async function getMorningEveningReport(scope, { type = 'morning', date } = {}) {
  const pool = await sql.connect(config);
  const reportType = type === 'evening' ? 'evening' : 'morning';
  const bounds = parseDateBounds({ startDate: date, endDate: date, defaultToToday: true });
  const targetDateStr = `${bounds.start.getFullYear()}-${String(bounds.start.getMonth() + 1).padStart(2, '0')}-${String(bounds.start.getDate()).padStart(2, '0')}`;

  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const isToday = targetDateStr === todayStr;

  const req = pool.request();
  req.input('TargetStart', sql.DateTime2, bounds.start);
  req.input('TargetEnd', sql.DateTime2, bounds.end);
  req.input('TargetDate', sql.Date, targetDateStr);
  req.input('StaleTimeoutSec', sql.Int, STALE_SESSION_TIMEOUT_SEC);

  const where = [MONITORED_EMPLOYEE_ROLE_WHERE, 'u.IsActive = 1'];
  if (scope.departmentId) {
    req.input('ScopeDeptId', sql.BigInt, scope.departmentId);
    where.push('u.HomeDepartmentId = @ScopeDeptId');
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;

  const res = await req.query(`
    WITH ScopedArtists AS (
      SELECT
        u.UserId,
        u.EmployeeCode,
        u.FullName,
        u.HomeDepartmentId AS DepartmentId,
        ISNULL(d.DepartmentName, 'Unassigned') AS DepartmentName
      FROM UserMaster u
      LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      ${whereSql}
    ),
    ActivitySummary AS (
      SELECT
        ua.UserID,
        MAX(ua.ActivityDate) AS LastActivityAt,
        COUNT(DISTINCT CASE
          WHEN ua.ActivityType = 'TAB_HEARTBEAT'
           AND DATEDIFF(SECOND, ua.ActivityDate, GETDATE()) <= @StaleTimeoutSec
          THEN ua.Description
        END) AS ActiveTabCount
      FROM UserActivity ua
      INNER JOIN ScopedArtists sa ON ua.UserID = sa.UserId
      WHERE ua.ModuleName = 'ArtistMonitoring'
        AND ua.ActivityDate >= @TargetStart AND ua.ActivityDate <= @TargetEnd
      GROUP BY ua.UserID
    ),
    LoginBounded AS (
      SELECT
        lh.UserID,
        lh.LoginHistoryID,
        lh.LoginDateTime,
        lh.LogoutDateTime,
        CASE
          WHEN lh.LogoutDateTime IS NOT NULL THEN lh.LogoutDateTime
          WHEN ISNULL(act.ActiveTabCount, 0) > 0 THEN GETDATE()
          WHEN DATEDIFF(SECOND, lh.LoginDateTime, GETDATE()) <= @StaleTimeoutSec THEN GETDATE()
          WHEN act.LastActivityAt IS NOT NULL AND act.LastActivityAt > lh.LoginDateTime THEN act.LastActivityAt
          ELSE lh.LoginDateTime
        END AS EffectiveEnd
      FROM LoginHistory lh
      INNER JOIN ScopedArtists sa ON lh.UserID = sa.UserId
      LEFT JOIN ActivitySummary act ON lh.UserID = act.UserID
      WHERE lh.LoginDateTime >= @TargetStart AND lh.LoginDateTime <= @TargetEnd
    ),
    LoginStats AS (
      SELECT
        UserID,
        COUNT(LoginHistoryID) AS SessionCount,
        MIN(LoginDateTime) AS FirstLoginAt,
        MAX(LogoutDateTime) AS LastLogoutAt,
        MAX(CASE WHEN LogoutDateTime IS NULL THEN 1 ELSE 0 END) AS HasOpenSession,
        SUM(CASE WHEN EffectiveEnd > LoginDateTime THEN DATEDIFF(SECOND, LoginDateTime, EffectiveEnd) ELSE 0 END) AS TotalLoginSeconds
      FROM LoginBounded
      GROUP BY UserID
    ),
    WorkloadStats AS (
      SELECT
        ta.UserID,
        COUNT(ta.AssignmentID) AS TotalAssigned,
        SUM(CASE WHEN ta.StatusID IN (1, 2, 5) OR ta.StatusID IS NULL THEN 1 ELSE 0 END) AS PendingWorkload,
        SUM(CASE WHEN ta.StatusID = 2 THEN 1 ELSE 0 END) AS ActiveTasks,
        SUM(CASE WHEN ta.StatusID = 3 THEN 1 ELSE 0 END) AS ReviewTasks,
        SUM(CASE WHEN ta.StatusID = 5 THEN 1 ELSE 0 END) AS ReworkTasks,
        SUM(ISNULL(ta.TargetHours, 0)) AS TargetHours
      FROM TaskAssignment ta
      INNER JOIN ScopedArtists sa ON ta.UserID = sa.UserId
      INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
      WHERE (t.IsActive = 1 OR t.IsActive IS NULL) AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
      GROUP BY ta.UserID
    ),
    TodayHistoryStats AS (
      SELECT
        ta.UserID,
        COUNT(DISTINCT CASE WHEN th.NewStatusID = 4 AND ta.StatusID = 4 THEN th.TaskID END) AS CompletedToday,
        COUNT(DISTINCT CASE WHEN th.NewStatusID = 3 AND th.ChangedBy = ta.UserID THEN th.TaskID END) AS SubmittedReviewToday
      FROM TaskHistory th
      INNER JOIN TaskAssignment ta ON th.TaskID = ta.TaskID
      INNER JOIN ScopedArtists sa ON ta.UserID = sa.UserId
      WHERE th.ChangedDate >= @TargetStart AND th.ChangedDate <= @TargetEnd
      GROUP BY ta.UserID
    ),
    TodayTimeLogStats AS (
      SELECT
        tl.UserID,
        SUM(
          CASE
            WHEN tl.EndTime IS NOT NULL THEN ISNULL(tl.HoursWorked, 0)
            ELSE CAST(DATEDIFF(SECOND, tl.StartTime, GETDATE()) AS DECIMAL(18, 4)) / 3600.0
          END
        ) AS WorkedHoursToday
      FROM TimeLog tl
      INNER JOIN ScopedArtists sa ON tl.UserID = sa.UserId
      WHERE tl.WorkDate = @TargetDate
      GROUP BY tl.UserID
    )
    SELECT
      sa.UserId AS userId,
      sa.EmployeeCode AS employeeCode,
      sa.FullName AS fullName,
      sa.DepartmentId AS departmentId,
      sa.DepartmentName AS departmentName,
      ISNULL(ls.SessionCount, 0) AS sessionCount,
      ls.FirstLoginAt AS firstLoginAt,
      act.LastActivityAt AS lastActivityAt,
      ls.LastLogoutAt AS lastLogoutAt,
      ISNULL(ls.TotalLoginSeconds, 0) AS totalLoginSeconds,
      CASE
        WHEN ISNULL(act.ActiveTabCount, 0) > 0 THEN 1
        WHEN ISNULL(ls.HasOpenSession, 0) = 1
         AND EXISTS (
           SELECT 1 FROM LoginHistory lh2
           WHERE lh2.UserID = sa.UserId AND lh2.LogoutDateTime IS NULL
             AND DATEDIFF(SECOND, lh2.LoginDateTime, GETDATE()) <= @StaleTimeoutSec
         ) THEN 1
        ELSE 0
      END AS isOnline,
      ISNULL(ws.TotalAssigned, 0) AS totalAssigned,
      ISNULL(ws.PendingWorkload, 0) AS pendingWorkload,
      ISNULL(ws.ActiveTasks, 0) AS activeTasks,
      ISNULL(ws.ReviewTasks, 0) AS reviewTasks,
      ISNULL(ws.ReworkTasks, 0) AS reworkTasks,
      ISNULL(ws.TargetHours, 0) AS targetHours,
      ISNULL(ths.CompletedToday, 0) AS completedToday,
      ISNULL(ths.SubmittedReviewToday, 0) AS submittedReviewToday,
      ISNULL(ttl.WorkedHoursToday, 0) AS workedHoursToday
    FROM ScopedArtists sa
    LEFT JOIN ActivitySummary act ON sa.UserId = act.UserID
    LEFT JOIN LoginStats ls ON sa.UserId = ls.UserID
    LEFT JOIN WorkloadStats ws ON sa.UserId = ws.UserID
    LEFT JOIN TodayHistoryStats ths ON sa.UserId = ths.UserID
    LEFT JOIN TodayTimeLogStats ttl ON sa.UserId = ttl.UserID
    ORDER BY sa.DepartmentName ASC, sa.FullName ASC;
  `);

  const artists = (res.recordset || []).map(r => {
    const hasLoggedIn = Number(r.sessionCount || 0) > 0;
    const isOnlineNow = isToday && Boolean(r.isOnline);
    const hasLoggedOut = hasLoggedIn && !isOnlineNow && Boolean(r.lastLogoutAt);
    const workedHours = Number(Number(r.workedHoursToday || 0).toFixed(2));
    const utilizedBid = Number((workedHours / 8.0).toFixed(2));
    const targetBid = Number((Number(r.targetHours || 0) / 8.0).toFixed(2));

    return {
      userId: Number(r.userId),
      employeeCode: r.employeeCode || '-',
      fullName: r.fullName,
      departmentId: r.departmentId ? Number(r.departmentId) : null,
      departmentName: r.departmentName,
      hasLoggedIn,
      isOnline: isOnlineNow,
      hasLoggedOut,
      firstLoginAt: r.firstLoginAt || null,
      lastActivityAt: r.lastActivityAt || null,
      lastLogoutAt: r.lastLogoutAt || null,
      totalLoginSeconds: Number(r.totalLoginSeconds || 0),
      totalAssigned: Number(r.totalAssigned || 0),
      pendingWorkload: Number(r.pendingWorkload || 0),
      activeTasks: Number(r.activeTasks || 0),
      reviewTasks: Number(r.reviewTasks || 0),
      reworkTasks: Number(r.reworkTasks || 0),
      completedToday: Number(r.completedToday || 0),
      submittedReviewToday: Number(r.submittedReviewToday || 0),
      workedHoursToday: workedHours,
      utilizedBidToday: utilizedBid,
      targetBid
    };
  });

  // Department-wise availability summary
  const deptMap = new Map();
  artists.forEach(a => {
    const k = a.departmentName || 'Unassigned';
    if (!deptMap.has(k)) {
      deptMap.set(k, { departmentName: k, totalArtists: 0, loggedIn: 0, notLoggedIn: 0, online: 0, pendingWorkload: 0, activeTasks: 0 });
    }
    const d = deptMap.get(k);
    d.totalArtists += 1;
    if (a.hasLoggedIn) d.loggedIn += 1;
    else d.notLoggedIn += 1;
    if (a.isOnline) d.online += 1;
    d.pendingWorkload += a.pendingWorkload;
    d.activeTasks += a.activeTasks;
  });

  const hasAttendanceRecords = artists.some(a => a.hasLoggedIn);

  const summary = {
    totalArtists: artists.length,
    loggedInCount: artists.filter(a => a.hasLoggedIn).length,
    notLoggedInCount: artists.filter(a => !a.hasLoggedIn).length,
    onlineCount: artists.filter(a => a.isOnline).length,
    loggedOutCount: artists.filter(a => a.hasLoggedOut).length,
    pendingWorkloadTotal: artists.reduce((s, a) => s + a.pendingWorkload, 0),
    activeTasksTotal: artists.reduce((s, a) => s + a.activeTasks, 0),
    completedTodayTotal: artists.reduce((s, a) => s + a.completedToday, 0),
    submittedReviewTodayTotal: artists.reduce((s, a) => s + a.submittedReviewToday, 0),
    reworkTotal: artists.reduce((s, a) => s + a.reworkTasks, 0),
    totalWorkedHoursToday: Number(artists.reduce((s, a) => s + a.workedHoursToday, 0).toFixed(2)),
    totalUtilizedBidToday: Number(artists.reduce((s, a) => s + a.utilizedBidToday, 0).toFixed(2)),
    totalTargetBid: Number(artists.reduce((s, a) => s + a.targetBid, 0).toFixed(2)),
    hasAttendanceRecords
  };

  return {
    success: true,
    type: reportType,
    date: targetDateStr,
    isToday,
    departmentAvailability: Array.from(deptMap.values()),
    summary,
    artists
  };
}

module.exports = {
  HEARTBEAT_INTERVAL_SEC,
  STALE_SESSION_TIMEOUT_SEC,
  STUDIO_MANAGEMENT_ROLES,
  TEAM_LEAD_ROLES,
  resolveMonitorScope,
  recordSessionHeartbeat,
  recordTabClose,
  getMonitoringOverview,
  getArtistDetails,
  getMorningEveningReport
};
