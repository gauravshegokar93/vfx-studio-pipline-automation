const express = require('express');
const router = express.Router();

const authMiddleware = require('../middleware/authMiddleware');
const { sql, config } = require('../config/db');
const { getUsersLeaveCoverageForDate } = require('../services/leaveHolidayService');
const { logTaskHistory, createNotification } = require('../utils/historyHelper');
const { syncTaskMasterStatusInTx } = require('../utils/taskStatusHelper');

// secured: roles that can WRITE assignments
function secured(handler) {
  return authMiddleware(['Super Admin', 'Admin', 'Production Head', 'Project Manager', 'Team Lead', 'Lead'], handler);
}

// securedReadOnly: roles that can READ assignment data
function securedReadOnly(handler) {
  return authMiddleware(['Super Admin', 'Admin', 'Production Head', 'Project Manager', 'Team Lead', 'Lead', 'Artist', 'QC Artist'], handler);
}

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

// Supported roles for task assignments (from Staff Directory & RoleMaster)
const STUDIO_MANAGEMENT_ROLES = ['Super Admin', 'Admin', 'Production Head', 'Project Manager'];
const SUPPORTED_ASSIGNMENT_ROLES = [
  'Artist',
  'QC Artist',
  'Team Lead',
  'Lead',
  'Production Head',
  'Project Manager',
  'Super Admin',
  'Admin'
];

// Helper: Department compatibility check using REAL DepartmentMaster names
// WorkflowStageMaster: Roto(1), Paint(2), Comp(3), CG(4)
// DepartmentMaster (Active Production): Roto, Paint, Comp, CG
function validateDepartmentCompatibility(stageName, deptName, roleName) {
  // Studio management roles oversee all pipeline stages
  if (roleName && STUDIO_MANAGEMENT_ROLES.includes(roleName)) {
    return { valid: true };
  }

  const sName = (stageName || '').trim().toLowerCase();
  const dName = (deptName || '').trim().toLowerCase();

  // Cross-department management departments
  if (dName === 'production' || dName === 'administration' || !dName) {
    if (roleName && !['artist', 'qc artist'].includes(roleName.toLowerCase())) {
      return { valid: true };
    }
  }

  // Roto tasks → Roto dept
  if (sName === 'roto') {
    if (dName === 'roto') return { valid: true };
    return { valid: false, message: `Cannot assign Roto task to user in '${deptName}' department. Expected Roto department.` };
  }

  // Paint tasks → Paint dept
  if (sName === 'paint') {
    if (dName === 'paint') return { valid: true };
    return { valid: false, message: `Cannot assign Paint task to user in '${deptName}' department. Expected Paint department.` };
  }

  // Comp tasks → Comp dept
  if (sName === 'comp' || sName === 'compositing') {
    if (dName === 'comp') return { valid: true };
    return { valid: false, message: `Cannot assign Comp task to user in '${deptName}' department. Expected Comp department.` };
  }

  // CG tasks → CG dept
  if (sName === 'cg') {
    if (dName === 'cg') return { valid: true };
    return { valid: false, message: `Cannot assign CG task to user in '${deptName}' department. Expected CG department.` };
  }

  // Unknown stage — allow with a warning (don't block unknown stages)
  return { valid: true };
}

// 1. POST /api/assignments - Assign task to artist
async function assignTask(req, res) {
  const { taskId, userId, targetBid, targetHours, remarks } = req.body || {};

  const parsedTaskId = parseInt(taskId, 10);
  const parsedUserId = parseInt(userId, 10);
  const parsedTargetHours = targetBid !== undefined && targetBid !== null && !isNaN(parseFloat(targetBid))
    ? parseFloat(targetBid) * 8
    : (parseFloat(targetHours) || 0);
  const parsedTargetBid = parsedTargetHours / 8;

  if (isNaN(parsedTaskId) || parsedTaskId <= 0) {
    return res.status(400).json({ success: false, message: 'taskId must be a valid positive number' });
  }

  if (isNaN(parsedUserId) || parsedUserId <= 0) {
    return res.status(400).json({ success: false, message: 'userId must be a valid positive number' });
  }

  if (parsedTargetHours <= 0) {
    return res.status(400).json({ success: false, message: 'Target bid must be greater than 0' });
  }

  const assignedBy = req.user?.userId;
  if (!assignedBy) {
    return res.status(401).json({ success: false, message: 'Unauthenticated user' });
  }

  let pool;
  let transaction;

  try {
    pool = await sql.connect(config);
    transaction = new sql.Transaction(pool);
    await transaction.begin();

    // A & B: Verify TaskMaster exists and is active
    const taskReq = new sql.Request(transaction);
    taskReq.input('TaskId', sql.BigInt, parsedTaskId);
    const taskResult = await taskReq.query(`
      SELECT
        t.TaskID, t.TaskCode, t.WorkflowStageID, wsm.StageName,
        t.EstimatedHours, t.DueDate, t.PriorityID, t.StatusID, t.IsActive, t.IsDeleted
      FROM TaskMaster t
      LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
      WHERE t.TaskID = @TaskId
    `);

    if (taskResult.recordset.length === 0) {
      await transaction.rollback();
      return res.status(404).json({ success: false, message: `Task not found with ID ${parsedTaskId}` });
    }

    const task = taskResult.recordset[0];
    if (task.IsActive === false || task.IsDeleted === true) {
      await transaction.rollback();
      return res.status(400).json({ success: false, message: 'Cannot assign an inactive or deleted task' });
    }

    // C & D: Verify UserMaster (Artist) exists and is active
    const userReq = new sql.Request(transaction);
    userReq.input('UserId', sql.BigInt, parsedUserId);
    const userResult = await userReq.query(`
      SELECT
        u.UserId, u.FullName, u.RoleId, r.RoleName, r.IsActive as RoleIsActive,
        u.HomeDepartmentId, d.DepartmentName, u.IsActive,
        u.HomeTeamId, tm.TeamName, tm.DepartmentId as TeamDepartmentId, tm.IsActive as TeamIsActive
      FROM UserMaster u
      LEFT JOIN RoleMaster r ON u.RoleId = r.RoleId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      LEFT JOIN TeamMaster tm ON u.HomeTeamId = tm.TeamId
      WHERE u.UserId = @UserId
    `);

    if (userResult.recordset.length === 0) {
      await transaction.rollback();
      return res.status(404).json({ success: false, message: `User not found with ID ${parsedUserId}` });
    }

    const artist = userResult.recordset[0];
    if (artist.IsActive === false) {
      await transaction.rollback();
      return res.status(400).json({ success: false, message: 'Cannot assign task to an inactive user' });
    }

    // E: Verify User Role — must be an active supported role in the system
    if (!artist.RoleName || !SUPPORTED_ASSIGNMENT_ROLES.includes(artist.RoleName)) {
      await transaction.rollback();
      return res.status(400).json({ success: false, message: `User ${artist.FullName} has unsupported role (${artist.RoleName || 'None'}) for task assignments` });
    }

    if (artist.RoleIsActive === false) {
      await transaction.rollback();
      return res.status(400).json({ success: false, message: `Cannot assign task to user with inactive role (${artist.RoleName})` });
    }

    // F: Verify Department Compatibility (with role awareness)
    const deptCheck = validateDepartmentCompatibility(task.StageName, artist.DepartmentName, artist.RoleName);
    if (!deptCheck.valid) {
      await transaction.rollback();
      return res.status(400).json({ success: false, message: deptCheck.message });
    }

    // F1: Verify Lead Permissions - Leads can only assign within their department
    const leadDept = await getLeadDepartment(pool, req.user);
    if (leadDept) {
      if (leadDept.stageId && Number(task.WorkflowStageID) !== Number(leadDept.stageId)) {
        await transaction.rollback();
        return res.status(403).json({ success: false, message: `Forbidden: Leads can only assign tasks within their department (${leadDept.deptName})` });
      }
      if (leadDept.deptId && Number(artist.HomeDepartmentId) !== Number(leadDept.deptId) && !STUDIO_MANAGEMENT_ROLES.includes(artist.RoleName)) {
        await transaction.rollback();
        return res.status(403).json({ success: false, message: `Forbidden: Leads can only assign users within their department (${leadDept.deptName})` });
      }
    }

    // F2: Verify Allocation to Prevent Over-Allocation
    const allocReq = new sql.Request(transaction);
    allocReq.input('TaskId', sql.BigInt, parsedTaskId);
    const allocResult = await allocReq.query(`
      SELECT ISNULL(SUM(TargetHours), 0) AS totalTargetHours
      FROM TaskAssignment
      WHERE TaskID = @TaskId
    `);
    const existingTargetHours = allocResult.recordset[0].totalTargetHours;

    // Check if new assignment exceeds the estimated task hours
    const availableHours = Math.max(0, (task.EstimatedHours || 0) - existingTargetHours);
    const availableBid = availableHours / 8;
    if ((existingTargetHours + parsedTargetHours) > ((task.EstimatedHours || 0) + 0.001)) {
      await transaction.rollback();
      return res.status(400).json({
        success: false,
        message: `Requested allocation exceeds the available ${availableBid.toFixed(2)} Bid.`
      });
    }

    // G: Verify Team Validation
    if (artist.HomeTeamId) {
      if (artist.TeamIsActive === false) {
        await transaction.rollback();
        return res.status(400).json({ success: false, message: 'Artist team is not active.' });
      }
      if (String(artist.TeamDepartmentId) !== String(artist.HomeDepartmentId)) {
        await transaction.rollback();
        return res.status(400).json({ success: false, message: "Selected artist's team does not belong to their department." });
      }
    }

    // H: Check Today's Approved Leave Coverage (Block Full Day; warn Half Day)
    let assignLeaveWarning = null;
    try {
      const { coverageMap } = await getUsersLeaveCoverageForDate(transaction, [parsedUserId]);
      const cov = coverageMap.get(parsedUserId);
      if (cov?.onLeave) {
        const primaryLeave = cov.leaves?.[0] || {};
        if (cov.dayPortion === 'FULL_DAY') {
          await transaction.rollback();
          return res.status(409).json({
            success: false,
            code: 'ARTIST_ON_APPROVED_LEAVE',
            message: `Cannot assign task: ${artist.FullName} is on approved Full Day ${primaryLeave.leaveType || ''} leave today (${cov.date}).`,
            leaveToday: cov
          });
        }
        assignLeaveWarning = `${artist.FullName} has an approved ${cov.dayPortionLabel} (${primaryLeave.leaveType || 'Leave'}) leave today (${cov.date}).`;
      }
    } catch (leaveErr) {
      console.warn('[assignTask] Non-fatal leave check error:', leaveErr?.message);
    }

    // 7. Duplicate Assignment Protection
    const checkAssignReq = new sql.Request(transaction);
    checkAssignReq.input('TaskId', sql.BigInt, parsedTaskId);
    checkAssignReq.input('UserId', sql.BigInt, parsedUserId);
    const existingAssign = await checkAssignReq.query(`
      SELECT AssignmentID, UserID FROM TaskAssignment WHERE TaskID = @TaskId AND UserID = @UserId
    `);

    if (existingAssign.recordset.length > 0) {
      await transaction.rollback();
      return res.status(409).json({
        success: false,
        message: `Task ${parsedTaskId} is already assigned to User ${parsedUserId}`
      });
    }

    // 8. Resolve Assigned StatusId
    const statusReq = new sql.Request(transaction);
    const statusResult = await statusReq.query(`
      SELECT TOP 1 StatusId FROM StatusMaster WHERE StatusName = 'Assigned'
    `);
    const assignedStatusId = statusResult.recordset[0]?.StatusId || 1;

    // 8. Insert into TaskAssignment
    const insertAssignReq = new sql.Request(transaction);
    insertAssignReq.input('TaskId', sql.BigInt, parsedTaskId);
    insertAssignReq.input('UserId', sql.BigInt, parsedUserId);
    insertAssignReq.input('AssignedBy', sql.BigInt, assignedBy);
    insertAssignReq.input('TargetHours', sql.Decimal(18, 2), parsedTargetHours);
    insertAssignReq.input('StatusID', sql.BigInt, assignedStatusId);
    insertAssignReq.input('Remarks', sql.VarChar(500), remarks || null);

    await insertAssignReq.query(`
      INSERT INTO TaskAssignment (TaskID, UserID, AssignedBy, AssignedDate, TargetHours, StatusID, Remarks)
      VALUES (@TaskId, @UserId, @AssignedBy, SYSDATETIME(), @TargetHours, @StatusID, @Remarks)
    `);

    // Ensure TaskMaster Status is set to Assigned if unassigned
    if (!task.StatusID) {
      const updateTaskStatusReq = new sql.Request(transaction);
      updateTaskStatusReq.input('TaskId', sql.BigInt, parsedTaskId);
      updateTaskStatusReq.input('StatusID', sql.BigInt, assignedStatusId);
      updateTaskStatusReq.input('ModifiedBy', sql.BigInt, assignedBy);
      await updateTaskStatusReq.query(`
        UPDATE TaskMaster
        SET StatusID = @StatusID,
            ModifiedBy = @ModifiedBy,
            ModifiedDate = GETDATE()
        WHERE TaskID = @TaskId
      `);
    }

    // 9. Insert into TaskAssignmentHistory
    const insertHistReq = new sql.Request(transaction);
    insertHistReq.input('TaskId', sql.BigInt, parsedTaskId);
    insertHistReq.input('AssignedToUserID', sql.BigInt, parsedUserId);
    insertHistReq.input('AssignedByUserID', sql.BigInt, assignedBy);
    insertHistReq.input('AssignmentType', sql.NVarChar(50), 'Assign');
    insertHistReq.input('DueDate', sql.DateTime, task.DueDate || null);
    insertHistReq.input('EstimatedHours', sql.Decimal(18, 2), task.EstimatedHours || null);
    insertHistReq.input('PriorityID', sql.BigInt, task.PriorityID || null);
    insertHistReq.input('StatusID', sql.BigInt, assignedStatusId);
    insertHistReq.input('Remarks', sql.NVarChar(1000), remarks || null);

    await insertHistReq.query(`
      INSERT INTO TaskAssignmentHistory (
        TaskID, AssignedToUserID, AssignedByUserID, AssignmentType,
        AssignedDate, DueDate, EstimatedHours, PriorityID, StatusID, Remarks, CreatedOn
      )
      VALUES (
        @TaskId, @AssignedToUserID, @AssignedByUserID, @AssignmentType,
        GETDATE(), @DueDate, @EstimatedHours, @PriorityID, @StatusID, @Remarks, GETDATE()
      )
    `);

    // 10. Synchronize TaskMaster Status via authoritative assignment rule
    const syncRes = await syncTaskMasterStatusInTx(transaction, parsedTaskId, assignedBy);

    // 11. Log History & Notify
    await logTaskHistory(transaction, parsedTaskId, task.StatusID, syncRes.newStatusId, assignedBy, 'Assigned to artist');
    await createNotification(transaction, parsedUserId, 'NEW_ASSIGNMENT', 'New Assignment', `You have been assigned to task ${task.TaskCode || parsedTaskId}.`, parsedTaskId);

    await transaction.commit();

    return res.json({
      success: true,
      message: 'Task assigned successfully',
      leaveWarning: assignLeaveWarning,
      assignment: {
        taskId: parsedTaskId,
        userId: parsedUserId,
        assignedBy: assignedBy,
        targetBid: parsedTargetBid,
        targetHours: parsedTargetHours,
        status: 'Assigned'
      }
    });

  } catch (err) {
    if (transaction) {
      try {
        await transaction.rollback();
      } catch (rollbackErr) {
        console.error('[assignTask] Rollback error:', rollbackErr);
      }
    }
    console.error('[assignTask] Transaction error:', err);
    return res.status(500).json({ success: false, message: 'Failed to assign task', error: err.message });
  }
}

// 1B. PUT /api/assignments/:taskId/target - Adjust Target Bid or assign remaining bid
async function adjustTarget(req, res) {
  const { taskId } = req.params;
  const { userId, targetBid, targetHours, remarks } = req.body || {};

  const parsedTaskId = parseInt(taskId, 10);
  let parsedUserId = userId !== undefined && userId !== null ? parseInt(userId, 10) : NaN;
  const parsedTargetHours = targetBid !== undefined && targetBid !== null && !isNaN(parseFloat(targetBid))
    ? parseFloat(targetBid) * 8
    : (parseFloat(targetHours) || 0);
  const parsedTargetBid = parsedTargetHours / 8;

  if (isNaN(parsedTaskId) || parsedTaskId <= 0) {
    return res.status(400).json({ success: false, message: 'taskId must be a valid positive number' });
  }

  if (parsedTargetHours <= 0) {
    return res.status(400).json({ success: false, message: 'Target bid must be greater than 0' });
  }

  const assignedBy = req.user?.userId;
  if (!assignedBy) {
    return res.status(401).json({ success: false, message: 'Unauthenticated user' });
  }

  let pool;
  let transaction;

  try {
    pool = await sql.connect(config);
    transaction = new sql.Transaction(pool);
    await transaction.begin();

    // Verify TaskMaster exists and is active
    const taskReq = new sql.Request(transaction);
    taskReq.input('TaskId', sql.BigInt, parsedTaskId);
    const taskResult = await taskReq.query(`
      SELECT t.TaskID, t.TaskCode, t.EstimatedHours, t.DueDate, t.PriorityID, t.StatusID, t.IsActive, t.IsDeleted,
             t.WorkflowStageID, wsm.StageName
      FROM TaskMaster t
      LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
      WHERE t.TaskID = @TaskId
    `);

    if (taskResult.recordset.length === 0) {
      await transaction.rollback();
      return res.status(404).json({ success: false, message: `Task not found with ID ${parsedTaskId}` });
    }

    const task = taskResult.recordset[0];
    if (task.IsActive === false || task.IsDeleted === true) {
      await transaction.rollback();
      return res.status(400).json({ success: false, message: 'Cannot adjust target for an inactive or deleted task' });
    }

    // Query all existing assignments for this task
    const assignReq = new sql.Request(transaction);
    assignReq.input('TaskId', sql.BigInt, parsedTaskId);
    const assignResult = await assignReq.query(`
      SELECT ta.AssignmentID, ta.UserID, ta.TargetHours, ta.StatusID, u.FullName
      FROM TaskAssignment ta
      LEFT JOIN UserMaster u ON ta.UserID = u.UserId
      WHERE ta.TaskID = @TaskId
    `);
    const existingAssignments = assignResult.recordset || [];

    // If userId not provided in request, resolve from single existing assignment
    if (isNaN(parsedUserId) || parsedUserId <= 0) {
      if (existingAssignments.length === 1) {
        parsedUserId = existingAssignments[0].UserID;
      } else if (existingAssignments.length === 0) {
        await transaction.rollback();
        return res.status(400).json({ success: false, message: 'userId is required for unassigned tasks' });
      } else {
        await transaction.rollback();
        return res.status(400).json({ success: false, message: 'userId is required when a task has multiple assigned artists' });
      }
    }

    // Find if the target user already has an assignment on this task
    const currentAssignment = existingAssignments.find(a => Number(a.UserID) === Number(parsedUserId));

    // Calculate other assigned artists' total target hours
    const otherTargetHours = existingAssignments
      .filter(a => Number(a.UserID) !== Number(parsedUserId))
      .reduce((sum, a) => sum + (Number(a.TargetHours) || 0), 0);

    const availableHours = Math.max(0, (task.EstimatedHours || 0) - otherTargetHours);
    const availableBid = availableHours / 8;
    if ((otherTargetHours + parsedTargetHours) > ((task.EstimatedHours || 0) + 0.001)) {
      await transaction.rollback();
      return res.status(400).json({
        success: false,
        message: `Requested allocation exceeds the available ${availableBid.toFixed(2)} Bid.`
      });
    }

    if (currentAssignment) {
      // 1. UPDATE EXISTING ASSIGNMENT
      const updateAssignReq = new sql.Request(transaction);
      updateAssignReq.input('AssignmentID', sql.BigInt, currentAssignment.AssignmentID);
      updateAssignReq.input('TargetHours', sql.Decimal(18, 2), parsedTargetHours);
      updateAssignReq.input('Remarks', sql.VarChar(500), remarks || null);

      await updateAssignReq.query(`
        UPDATE TaskAssignment
        SET TargetHours = @TargetHours,
            Remarks = ISNULL(@Remarks, Remarks)
        WHERE AssignmentID = @AssignmentID
      `);

      // Log TaskAssignmentHistory
      const insertHistReq = new sql.Request(transaction);
      insertHistReq.input('TaskId', sql.BigInt, parsedTaskId);
      insertHistReq.input('AssignedToUserID', sql.BigInt, currentAssignment.UserID);
      insertHistReq.input('AssignedByUserID', sql.BigInt, assignedBy);
      insertHistReq.input('AssignmentType', sql.NVarChar(50), 'Adjust Target');
      insertHistReq.input('DueDate', sql.DateTime, task.DueDate || null);
      insertHistReq.input('EstimatedHours', sql.Decimal(18, 2), task.EstimatedHours || null);
      insertHistReq.input('PriorityID', sql.BigInt, task.PriorityID || null);
      insertHistReq.input('StatusID', sql.BigInt, task.StatusID);
      insertHistReq.input('Remarks', sql.NVarChar(1000), remarks || `Target adjusted to ${parsedTargetBid.toFixed(2)} Bid`);

      await insertHistReq.query(`
        INSERT INTO TaskAssignmentHistory (
          TaskID, AssignedToUserID, AssignedByUserID, AssignmentType,
          AssignedDate, DueDate, EstimatedHours, PriorityID, StatusID, Remarks, CreatedOn
        )
        VALUES (
          @TaskId, @AssignedToUserID, @AssignedByUserID, @AssignmentType,
          GETDATE(), @DueDate, @EstimatedHours, @PriorityID, @StatusID, @Remarks, GETDATE()
        )
      `);

      // Log Task History
      await logTaskHistory(transaction, parsedTaskId, task.StatusID, task.StatusID, assignedBy, `Target allocation for ${currentAssignment.FullName || 'artist'} adjusted to ${parsedTargetBid.toFixed(2)} Bid (${parsedTargetHours}h)`);

    } else {
      // 2. ASSIGN REMAINING ALLOCATION TO ANOTHER ELIGIBLE ARTIST
      const artistReq = new sql.Request(transaction);
      artistReq.input('UserId', sql.BigInt, parsedUserId);
      const artistResult = await artistReq.query(`
        SELECT u.UserId, u.FullName, u.Email, u.IsActive, u.HomeDepartmentId, u.HomeTeamId,
               d.DepartmentName, rm.RoleName, rm.IsActive AS RoleIsActive
        FROM UserMaster u
        LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
        LEFT JOIN UserRole ur ON u.UserId = ur.UserId
        LEFT JOIN RoleMaster rm ON ur.RoleId = rm.RoleId
        WHERE u.UserId = @UserId
      `);

      if (artistResult.recordset.length === 0) {
        await transaction.rollback();
        return res.status(404).json({ success: false, message: `User not found with ID ${parsedUserId}` });
      }

      const artist = artistResult.recordset[0];
      if (artist.IsActive === false) {
        await transaction.rollback();
        return res.status(400).json({ success: false, message: `Cannot assign task to inactive user (${artist.FullName})` });
      }

      if (!artist.RoleName || !SUPPORTED_ASSIGNMENT_ROLES.includes(artist.RoleName)) {
        await transaction.rollback();
        return res.status(400).json({ success: false, message: `User ${artist.FullName} has unsupported role (${artist.RoleName || 'None'}) for task assignments` });
      }

      if (artist.RoleIsActive === false) {
        await transaction.rollback();
        return res.status(400).json({ success: false, message: `Cannot assign task to user with inactive role (${artist.RoleName})` });
      }

      // Department compatibility
      const deptCheck = validateDepartmentCompatibility(task.StageName, artist.DepartmentName, artist.RoleName);
      if (!deptCheck.valid) {
        await transaction.rollback();
        return res.status(400).json({ success: false, message: deptCheck.message });
      }

      // Lead permissions
      const leadDept = await getLeadDepartment(pool, req.user);
      if (leadDept) {
        if (leadDept.stageId && Number(task.WorkflowStageID) !== Number(leadDept.stageId)) {
          await transaction.rollback();
          return res.status(403).json({ success: false, message: `Forbidden: Leads can only assign tasks within their department (${leadDept.deptName})` });
        }
        if (leadDept.deptId && Number(artist.HomeDepartmentId) !== Number(leadDept.deptId) && !STUDIO_MANAGEMENT_ROLES.includes(artist.RoleName)) {
          await transaction.rollback();
          return res.status(403).json({ success: false, message: `Forbidden: Leads can only assign users within their department (${leadDept.deptName})` });
        }
      }

      // Create new assignment
      const insertAssignReq = new sql.Request(transaction);
      insertAssignReq.input('TaskId', sql.BigInt, parsedTaskId);
      insertAssignReq.input('UserId', sql.BigInt, parsedUserId);
      insertAssignReq.input('AssignedBy', sql.BigInt, assignedBy);
      insertAssignReq.input('StatusID', sql.BigInt, 1);
      insertAssignReq.input('TargetHours', sql.Decimal(18, 2), parsedTargetHours);
      insertAssignReq.input('Remarks', sql.VarChar(500), remarks || null);

      await insertAssignReq.query(`
        INSERT INTO TaskAssignment (TaskID, UserID, AssignedBy, AssignedDate, StatusID, TargetHours, Remarks)
        VALUES (@TaskId, @UserId, @AssignedBy, GETDATE(), @StatusID, @TargetHours, @Remarks)
      `);

      // Synchronize TaskMaster StatusID with authoritative assignment statuses
      await syncTaskMasterStatusInTx(transaction, parsedTaskId, assignedBy);

      // Log TaskAssignmentHistory
      const insertHistReq = new sql.Request(transaction);
      insertHistReq.input('TaskId', sql.BigInt, parsedTaskId);
      insertHistReq.input('AssignedToUserID', sql.BigInt, parsedUserId);
      insertHistReq.input('AssignedByUserID', sql.BigInt, assignedBy);
      insertHistReq.input('AssignmentType', sql.NVarChar(50), 'Assign');
      insertHistReq.input('DueDate', sql.DateTime, task.DueDate || null);
      insertHistReq.input('EstimatedHours', sql.Decimal(18, 2), task.EstimatedHours || null);
      insertHistReq.input('PriorityID', sql.BigInt, task.PriorityID || null);
      insertHistReq.input('StatusID', sql.BigInt, 1);
      insertHistReq.input('Remarks', sql.NVarChar(1000), remarks || `Assigned ${parsedTargetBid.toFixed(2)} Bid via Adjust Target`);

      await insertHistReq.query(`
        INSERT INTO TaskAssignmentHistory (
          TaskID, AssignedToUserID, AssignedByUserID, AssignmentType,
          AssignedDate, DueDate, EstimatedHours, PriorityID, StatusID, Remarks, CreatedOn
        )
        VALUES (
          @TaskId, @AssignedToUserID, @AssignedByUserID, @AssignmentType,
          GETDATE(), @DueDate, @EstimatedHours, @PriorityID, @StatusID, @Remarks, GETDATE()
        )
      `);

      // Log Task History
      await logTaskHistory(transaction, parsedTaskId, task.StatusID, 1, assignedBy, `Assigned to ${artist.FullName} with target ${parsedTargetBid.toFixed(2)} Bid (${parsedTargetHours}h) via Adjust Target`);

      // Notification
      await createNotification(transaction, parsedUserId, 'TASK_ASSIGNED', 'New Task Assignment', `You have been assigned to task ${task.TaskCode} with target ${parsedTargetBid.toFixed(2)} Bid.`, parsedTaskId);
    }

    await transaction.commit();

    return res.json({
      success: true,
      message: currentAssignment ? 'Target adjusted successfully' : 'New assignment created successfully via Adjust Target',
      adjustment: {
        taskId: parsedTaskId,
        userId: parsedUserId,
        targetBid: parsedTargetBid,
        targetHours: parsedTargetHours,
        isNewAssignment: !currentAssignment
      }
    });

  } catch (err) {
    if (transaction) {
      try {
        await transaction.rollback();
      } catch (rollbackErr) {
        console.error('[adjustTarget] Rollback error:', rollbackErr);
      }
    }
    console.error('[adjustTarget] Transaction error:', err);
    return res.status(500).json({ success: false, message: 'Failed to adjust target', error: err.message });
  }
}

// 2. GET /api/assignments/history/:taskId - Fetch assignment history log
async function getAssignmentHistory(req, res) {
  try {
    const { taskId } = req.params;
    const parsedTaskId = parseInt(taskId, 10);

    if (isNaN(parsedTaskId)) {
      return res.status(400).json({ success: false, message: 'Invalid taskId. Must be a bigint number.' });
    }

    const pool = await sql.connect(config);
    const request = pool.request();
    request.input('TaskId', sql.BigInt, parsedTaskId);

    const query = `
      SELECT
        tah.AssignmentID AS assignmentId,
        tah.TaskID AS taskId,
        tah.AssignedToUserID AS assignedToUserId,
        artist.FullName AS assignedArtistName,
        tah.AssignedByUserID AS assignedByUserId,
        ISNULL(assigner.FullName, 'System') AS assignedByName,
        tah.AssignmentType AS assignmentType,
        tah.AssignedDate AS assignedDate,
        tah.DueDate AS dueDate,
        tah.EstimatedHours AS estimatedHours,
        pm.PriorityName AS priority,
        st.StatusName AS status,
        tah.Remarks AS remarks
      FROM TaskAssignmentHistory tah
      INNER JOIN UserMaster artist ON tah.AssignedToUserID = artist.UserId
      LEFT JOIN UserMaster assigner ON tah.AssignedByUserID = assigner.UserId
      LEFT JOIN StatusMaster st ON tah.StatusID = st.StatusId
      LEFT JOIN PriorityMaster pm ON tah.PriorityID = pm.PriorityId
      WHERE tah.TaskID = @TaskId
      ORDER BY tah.AssignedDate DESC;
    `;

    const result = await request.query(query);
    return res.json({ success: true, items: result.recordset || [] });
  } catch (err) {
    console.error('[getAssignmentHistory] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch assignment history', error: err.message });
  }
}

// 3. GET /api/assignments/workload/:artistId - Fetch allocated workload for artist
async function getArtistWorkload(req, res) {
  try {
    const { artistId } = req.params;
    const parsedArtistId = parseInt(artistId, 10);

    if (isNaN(parsedArtistId)) {
      return res.status(400).json({ success: false, message: 'Invalid artistId. Must be a bigint number.' });
    }

    const pool = await sql.connect(config);
    const request = pool.request();
    request.input('ArtistId', sql.BigInt, parsedArtistId);

    const artistCheck = await request.query(`
      SELECT UserId, FullName FROM UserMaster WHERE UserId = @ArtistId
    `);

    if (artistCheck.recordset.length === 0) {
      return res.status(404).json({ success: false, message: `Artist not found with ID ${parsedArtistId}` });
    }

    const artistName = artistCheck.recordset[0].FullName;

    const workloadReq = pool.request();
    workloadReq.input('ArtistId', sql.BigInt, parsedArtistId);
    const workloadResult = await workloadReq.query(`
      SELECT
        ISNULL(SUM(ta.TargetHours), 0) AS allocatedHours,
        COUNT(ta.AssignmentID) AS assignedTaskCount
      FROM TaskAssignment ta
      INNER JOIN TaskMaster t ON ta.TaskID = t.TaskID
      WHERE ta.UserID = @ArtistId AND t.IsActive = 1 AND (t.IsDeleted = 0 OR t.IsDeleted IS NULL)
    `);

    const stats = workloadResult.recordset[0] || { allocatedHours: 0, assignedTaskCount: 0 };

    return res.json({
      success: true,
      artistId: parsedArtistId,
      artistName: artistName,
      allocatedHours: Number(stats.allocatedHours),
      assignedTaskCount: Number(stats.assignedTaskCount)
    });
  } catch (err) {
    console.error('[getArtistWorkload] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch artist workload', error: err.message });
  }
}

// 4. GET /api/assignments/eligible-artists - Fetch eligible artists for a task
async function getEligibleArtists(req, res) {
  try {
    const { taskId } = req.query;
    const parsedTaskId = parseInt(taskId, 10);

    if (isNaN(parsedTaskId) || parsedTaskId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid taskId.' });
    }

    const pool = await sql.connect(config);
    const taskResult = await pool.request()
      .input('TaskId', sql.BigInt, parsedTaskId)
      .query(`
        SELECT t.TaskID, wsm.StageName
        FROM TaskMaster t
        LEFT JOIN WorkflowStageMaster wsm ON t.WorkflowStageID = wsm.StageId
        WHERE t.TaskID = @TaskId
      `);

    if (taskResult.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'Task not found' });
    }
    const task = taskResult.recordset[0];

    // Verify Lead Permissions
    const leadDept = await getLeadDepartment(pool, req.user);
    if (leadDept && leadDept.stageId) {
      const taskStageCheck = await pool.request()
        .input('TaskId', sql.BigInt, parsedTaskId)
        .query('SELECT WorkflowStageID FROM TaskMaster WHERE TaskID = @TaskId');
      const taskStageId = taskStageCheck.recordset[0]?.WorkflowStageID;
      if (taskStageId && Number(taskStageId) !== Number(leadDept.stageId)) {
        return res.status(403).json({ success: false, message: `Forbidden: Leads can only view eligible artists for tasks in their department (${leadDept.deptName})` });
      }
    }

    const usersResult = await pool.request().query(`
      SELECT
        u.UserId, u.FullName, r.RoleName, r.IsActive as RoleIsActive,
        d.DepartmentName, d.DepartmentId,
        tm.TeamName, tm.DepartmentId as TeamDepartmentId, tm.IsActive as TeamIsActive,
        rm.FullName as ReportingManagerName
      FROM UserMaster u
      INNER JOIN RoleMaster r ON u.RoleId = r.RoleId
      LEFT JOIN DepartmentMaster d ON u.HomeDepartmentId = d.DepartmentId
      LEFT JOIN TeamMaster tm ON u.HomeTeamId = tm.TeamId
      LEFT JOIN UserMaster rm ON u.ReportingManagerId = rm.UserId
      WHERE u.IsActive = 1 AND r.IsActive = 1
      ORDER BY r.RoleId ASC, u.FullName ASC
    `);

    const eligibleArtists = [];
    for (const artist of usersResult.recordset) {
      // 1. Must be included in SUPPORTED_ASSIGNMENT_ROLES
      if (!artist.RoleName || !SUPPORTED_ASSIGNMENT_ROLES.includes(artist.RoleName)) {
        continue;
      }

      // 2. Validate department compatibility with role awareness
      const deptCheck = validateDepartmentCompatibility(task.StageName, artist.DepartmentName, artist.RoleName);
      if (!deptCheck.valid) continue;

      // 3. If caller is a Lead, only show users in their department or studio management
      if (leadDept && leadDept.deptId && artist.DepartmentId && Number(artist.DepartmentId) !== Number(leadDept.deptId) && !STUDIO_MANAGEMENT_ROLES.includes(artist.RoleName)) {
        continue;
      }

      if (artist.TeamName) {
        if (artist.TeamIsActive === false) continue;
        if (artist.DepartmentId && String(artist.TeamDepartmentId) !== String(artist.DepartmentId)) continue;
      }

      eligibleArtists.push({
        UserId: artist.UserId,
        userId: artist.UserId,
        FullName: artist.FullName,
        fullName: artist.FullName,
        RoleName: artist.RoleName,
        roleName: artist.RoleName,
        DepartmentName: artist.DepartmentName,
        departmentName: artist.DepartmentName,
        TeamName: artist.TeamName,
        teamName: artist.TeamName,
        ReportingManagerName: artist.ReportingManagerName,
        compatible: true
      });
    }

    let eligibleCoverageMap = new Map();
    let eligibleHoliday = null;
    try {
      const covRes = await getUsersLeaveCoverageForDate(
        pool,
        eligibleArtists.map(a => Number(a.userId))
      );
      eligibleCoverageMap = covRes.coverageMap || new Map();
      if (covRes.holidayInfo) {
        eligibleHoliday = {
          holidayNames: covRes.holidayInfo.holidayNames,
          firstHalf: covRes.holidayInfo.firstHalf,
          secondHalf: covRes.holidayInfo.secondHalf,
          items: (covRes.holidayInfo.items || []).map(h => ({
            id: String(h.HolidayId),
            name: h.HolidayName,
            description: h.Description || null
          }))
        };
      }
    } catch (leaveErr) {
      console.warn('[getEligibleArtists] Non-fatal leave coverage error:', leaveErr?.message);
    }
    const enrichedArtists = eligibleArtists.map(a => {
      const cov = eligibleCoverageMap.get(Number(a.userId));
      const onLeave = Boolean(cov?.onLeave);
      return {
        ...a,
        onLeaveToday: onLeave,
        leaveStatusToday: onLeave ? cov : null,
        holidayToday: eligibleHoliday
      };
    });

    return res.json({
      success: true,
      items: enrichedArtists,
      holidayToday: eligibleHoliday
    });
  } catch (err) {
    console.error('[getEligibleArtists] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch eligible artists' });
  }
}

// 5. DELETE /api/assignments/:assignmentId - Unassign artist from task
async function unassignTask(req, res) {
  const { assignmentId } = req.params;
  const parsedAssignmentId = parseInt(assignmentId, 10);

  if (isNaN(parsedAssignmentId) || parsedAssignmentId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid assignmentId' });
  }

  const assignedBy = req.user?.userId;
  if (!assignedBy) {
    return res.status(401).json({ success: false, message: 'Unauthenticated user' });
  }

  let pool;
  let transaction;

  try {
    pool = await sql.connect(config);
    transaction = new sql.Transaction(pool);
    await transaction.begin();

    // 1. Check if assignment exists
    const checkReq = new sql.Request(transaction);
    checkReq.input('AssignmentID', sql.BigInt, parsedAssignmentId);
    const assignResult = await checkReq.query(`
      SELECT ta.AssignmentID, ta.TaskID, ta.UserID, ta.TargetHours, ta.StatusID,
             u.FullName, tm.EstimatedHours, tm.PriorityID, tm.DueDate, tm.WorkflowStageID
      FROM TaskAssignment ta
      JOIN UserMaster u ON ta.UserID = u.UserId
      JOIN TaskMaster tm ON ta.TaskID = tm.TaskID
      WHERE ta.AssignmentID = @AssignmentID
    `);

    if (assignResult.recordset.length === 0) {
      await transaction.rollback();
      return res.status(404).json({ success: false, message: 'Assignment not found' });
    }

    const assignment = assignResult.recordset[0];
    const taskId = assignment.TaskID;
    const userId = assignment.UserID;

    // Verify Lead Permissions
    const leadDept = await getLeadDepartment(pool, req.user);
    if (leadDept && leadDept.stageId) {
      if (Number(assignment.WorkflowStageID) !== Number(leadDept.stageId)) {
        await transaction.rollback();
        return res.status(403).json({ success: false, message: `Forbidden: Leads can only remove assignments within their department (${leadDept.deptName})` });
      }
    }

    // 2. Check actual hours worked from TimeLog (preserves work logs)
    const actualReq = new sql.Request(transaction);
    actualReq.input('TaskID', sql.BigInt, taskId);
    actualReq.input('UserID', sql.BigInt, userId);
    const actualResult = await actualReq.query(`
      SELECT ISNULL(SUM(HoursWorked), 0) AS ActualHours FROM TimeLog WHERE TaskID = @TaskID AND UserID = @UserID
    `);
    const actualHours = Number(actualResult.recordset[0]?.ActualHours) || 0;
    const targetHours = Number(assignment.TargetHours) || 0;
    const releasedHours = Math.max(0, targetHours - actualHours);

    // 3. Log unassignment to TaskAssignmentHistory - ALWAYS preserves audit history!
    const insertHistReq = new sql.Request(transaction);
    insertHistReq.input('TaskId', sql.BigInt, taskId);
    insertHistReq.input('AssignedToUserID', sql.BigInt, userId);
    insertHistReq.input('AssignedByUserID', sql.BigInt, assignedBy);
    insertHistReq.input('AssignmentType', sql.NVarChar(50), 'Unassigned');
    insertHistReq.input('DueDate', sql.DateTime, assignment.DueDate || null);
    insertHistReq.input('EstimatedHours', sql.Decimal(18, 2), assignment.EstimatedHours || null);
    insertHistReq.input('PriorityID', sql.BigInt, assignment.PriorityID || null);
    insertHistReq.input('StatusID', sql.BigInt, assignment.StatusID);
    insertHistReq.input('Remarks', sql.NVarChar(1000), `Artist ${assignment.FullName} unassigned. Released: ${(releasedHours/8).toFixed(2)} Bid (${releasedHours.toFixed(2)}h). Actual work logged: ${(actualHours/8).toFixed(2)} Bid (${actualHours.toFixed(2)}h) preserved.`);

    await insertHistReq.query(`
      INSERT INTO TaskAssignmentHistory (
        TaskID, AssignedToUserID, AssignedByUserID, AssignmentType,
        AssignedDate, DueDate, EstimatedHours, PriorityID, StatusID, Remarks, CreatedOn
      )
      VALUES (
        @TaskId, @AssignedToUserID, @AssignedByUserID, @AssignmentType,
        GETDATE(), @DueDate, @EstimatedHours, @PriorityID, @StatusID, @Remarks, GETDATE()
      )
    `);

    // 4. Remove active assignment row from TaskAssignment
    const deleteReq = new sql.Request(transaction);
    deleteReq.input('AssignmentID', sql.BigInt, parsedAssignmentId);
    await deleteReq.query(`
      DELETE FROM TaskAssignment WHERE AssignmentID = @AssignmentID
    `);

    // 5. Synchronize TaskMaster Status based on remaining active assignments
    await syncTaskMasterStatusInTx(transaction, taskId, assignedBy);

    await transaction.commit();

    return res.json({
      success: true,
      message: 'Artist unassigned successfully',
      assignmentId: parsedAssignmentId,
      taskId: taskId,
      userId: userId,
      releasedTargetHours: releasedHours,
      actualHoursPreserved: actualHours
    });
  } catch (err) {
    if (transaction) {
      try { await transaction.rollback(); } catch (e) {}
    }
    console.error('[unassignTask] Error:', err);
    return res.status(500).json({ success: false, message: 'Failed to unassign task', error: err.message });
  }
}

// 6. POST /api/assignments/:assignmentId/reassign - Reassign remaining bid
async function reassignRemainingBid(req, res) {
  const { assignmentId } = req.params;
  const { newUserId } = req.body;
  const parsedAssignmentId = parseInt(assignmentId, 10);
  const parsedNewUserId = parseInt(newUserId, 10);

  if (isNaN(parsedAssignmentId) || parsedAssignmentId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid assignmentId' });
  }
  if (isNaN(parsedNewUserId) || parsedNewUserId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid newUserId' });
  }

  const assignedBy = req.user?.userId;
  if (!assignedBy) {
    return res.status(401).json({ success: false, message: 'Unauthenticated user' });
  }

  let pool;
  let transaction;

  try {
    pool = await sql.connect(config);
    transaction = new sql.Transaction(pool);
    await transaction.begin();

    // 1. Check if original assignment exists
    const checkReq = new sql.Request(transaction);
    checkReq.input('AssignmentID', sql.BigInt, parsedAssignmentId);
    const assignResult = await checkReq.query(`
      SELECT ta.AssignmentID, ta.TaskID, ta.UserID as OriginalUserID, ta.TargetHours, ta.StatusID,
             u.FullName as OriginalArtistName, tm.EstimatedHours, tm.PriorityID, tm.DueDate
      FROM TaskAssignment ta
      JOIN UserMaster u ON ta.UserID = u.UserId
      JOIN TaskMaster tm ON ta.TaskID = tm.TaskID
      WHERE ta.AssignmentID = @AssignmentID
    `);

    if (assignResult.recordset.length === 0) {
      await transaction.rollback();
      return res.status(404).json({ success: false, message: 'Original assignment not found' });
    }

    const origAssign = assignResult.recordset[0];
    const taskId = origAssign.TaskID;
    const origUserId = origAssign.OriginalUserID;

    // Verify Lead Permissions
    const leadDept = await getLeadDepartment(pool, req.user);
    if (leadDept && leadDept.stageId) {
      const taskCheck = await transaction.request()
        .input('TaskId', sql.BigInt, taskId)
        .query('SELECT WorkflowStageID FROM TaskMaster WHERE TaskID = @TaskId');
      const taskStageId = taskCheck.recordset[0]?.WorkflowStageID;
      if (Number(taskStageId) !== Number(leadDept.stageId)) {
        await transaction.rollback();
        return res.status(403).json({ success: false, message: `Forbidden: Leads can only reassign tasks within their department (${leadDept.deptName})` });
      }

      const newArtistDept = await transaction.request()
        .input('UserId', sql.BigInt, parsedNewUserId)
        .query('SELECT HomeDepartmentId FROM UserMaster WHERE UserId = @UserId');
      if (Number(newArtistDept.recordset[0]?.HomeDepartmentId) !== Number(leadDept.deptId)) {
        await transaction.rollback();
        return res.status(403).json({ success: false, message: `Forbidden: Leads can only reassign to artists within their department (${leadDept.deptName})` });
      }
    }

    if (origUserId === parsedNewUserId) {
      await transaction.rollback();
      return res.status(400).json({ success: false, message: 'New user cannot be the same as the original user' });
    }

    // 2. Validate new user exists and is active
    const userReq = new sql.Request(transaction);
    userReq.input('NewUserId', sql.BigInt, parsedNewUserId);
    const userResult = await userReq.query(`
      SELECT UserId, FullName, IsActive FROM UserMaster WHERE UserId = @NewUserId
    `);
    if (userResult.recordset.length === 0 || !userResult.recordset[0].IsActive) {
      await transaction.rollback();
      return res.status(400).json({ success: false, message: 'New user is invalid or inactive' });
    }

    // Check Today's Approved Leave Coverage for target artist
    let reassignLeaveWarning = null;
    try {
      const { coverageMap } = await getUsersLeaveCoverageForDate(transaction, [parsedNewUserId]);
      const cov = coverageMap.get(parsedNewUserId);
      if (cov?.onLeave) {
        const primaryLeave = cov.leaves?.[0] || {};
        if (cov.dayPortion === 'FULL_DAY') {
          await transaction.rollback();
          return res.status(409).json({
            success: false,
            code: 'ARTIST_ON_APPROVED_LEAVE',
            message: `Cannot reassign task: ${userResult.recordset[0].FullName || 'Artist'} is on approved Full Day ${primaryLeave.leaveType || ''} leave today (${cov.date}).`,
            leaveToday: cov
          });
        }
        reassignLeaveWarning = `${userResult.recordset[0].FullName || 'Artist'} has an approved ${cov.dayPortionLabel} (${primaryLeave.leaveType || 'Leave'}) leave today (${cov.date}).`;
      }
    } catch (leaveErr) {
      console.warn('[reassignRemainingBid] Non-fatal leave check error:', leaveErr?.message);
    }

    // 3. Duplicate Assignment Protection for new user
    const checkDupReq = new sql.Request(transaction);
    checkDupReq.input('TaskId', sql.BigInt, taskId);
    checkDupReq.input('NewUserId', sql.BigInt, parsedNewUserId);
    const dupResult = await checkDupReq.query(`
      SELECT 1 FROM TaskAssignment WHERE TaskID = @TaskId AND UserID = @NewUserId
    `);
    if (dupResult.recordset.length > 0) {
      await transaction.rollback();
      return res.status(409).json({ success: false, message: 'New user is already assigned to this task' });
    }

    // 4. Calculate actual hours for ORIGINAL USER ONLY
    const actualReq = new sql.Request(transaction);
    actualReq.input('TaskId', sql.BigInt, taskId);
    actualReq.input('OriginalUserId', sql.BigInt, origUserId);
    const actualResult = await actualReq.query(`
      SELECT ISNULL(SUM(HoursWorked), 0) AS ActualHours FROM TimeLog WHERE TaskID = @TaskId AND UserID = @OriginalUserId
    `);
    const actualHours = actualResult.recordset[0].ActualHours;

    // 5. Calculate remaining hours
    const remainingHours = origAssign.TargetHours - actualHours;
    if (remainingHours <= 0) {
      await transaction.rollback();
      return res.status(400).json({ success: false, message: 'No remaining allocation to reassign' });
    }

    // 6. Transfer remaining allocation
    if (actualHours === 0) {
      // Case 1: Zero actuals. Delete original assignment.
      const deleteReq = new sql.Request(transaction);
      deleteReq.input('AssignmentID', sql.BigInt, parsedAssignmentId);
      await deleteReq.query(`
        DELETE FROM TaskAssignment WHERE AssignmentID = @AssignmentID
      `);

      // Log unassignment for original artist
      const insertUnassignHistReq = new sql.Request(transaction);
      insertUnassignHistReq.input('TaskId', sql.BigInt, taskId);
      insertUnassignHistReq.input('AssignedToUserID', sql.BigInt, origUserId);
      insertUnassignHistReq.input('AssignedByUserID', sql.BigInt, assignedBy);
      insertUnassignHistReq.input('AssignmentType', sql.NVarChar(50), 'Unassigned');
      insertUnassignHistReq.input('DueDate', sql.DateTime, origAssign.DueDate || null);
      insertUnassignHistReq.input('EstimatedHours', sql.Decimal(18, 2), origAssign.EstimatedHours || null);
      insertUnassignHistReq.input('PriorityID', sql.BigInt, origAssign.PriorityID || null);
      insertUnassignHistReq.input('StatusID', sql.BigInt, origAssign.StatusID);
      insertUnassignHistReq.input('Remarks', sql.NVarChar(1000), `Reassigned remaining bid to User ${parsedNewUserId}`);

      await insertUnassignHistReq.query(`
        INSERT INTO TaskAssignmentHistory (
          TaskID, AssignedToUserID, AssignedByUserID, AssignmentType,
          AssignedDate, DueDate, EstimatedHours, PriorityID, StatusID, Remarks, CreatedOn
        )
        VALUES (
          @TaskId, @AssignedToUserID, @AssignedByUserID, @AssignmentType,
          GETDATE(), @DueDate, @EstimatedHours, @PriorityID, @StatusID, @Remarks, GETDATE()
        )
      `);
    } else {
      // Case 2: Partial actuals. Reduce original assignment TargetHours.
      const updateReq = new sql.Request(transaction);
      updateReq.input('AssignmentID', sql.BigInt, parsedAssignmentId);
      updateReq.input('TargetHours', sql.Decimal(18, 2), actualHours);
      await updateReq.query(`
        UPDATE TaskAssignment SET TargetHours = @TargetHours WHERE AssignmentID = @AssignmentID
      `);

      // Log target adjustment for original artist
      const insertAdjustHistReq = new sql.Request(transaction);
      insertAdjustHistReq.input('TaskId', sql.BigInt, taskId);
      insertAdjustHistReq.input('AssignedToUserID', sql.BigInt, origUserId);
      insertAdjustHistReq.input('AssignedByUserID', sql.BigInt, assignedBy);
      insertAdjustHistReq.input('AssignmentType', sql.NVarChar(50), 'Adjust Target');
      insertAdjustHistReq.input('DueDate', sql.DateTime, origAssign.DueDate || null);
      insertAdjustHistReq.input('EstimatedHours', sql.Decimal(18, 2), origAssign.EstimatedHours || null);
      insertAdjustHistReq.input('PriorityID', sql.BigInt, origAssign.PriorityID || null);
      insertAdjustHistReq.input('StatusID', sql.BigInt, origAssign.StatusID);
      insertAdjustHistReq.input('Remarks', sql.NVarChar(1000), `Target reduced to ${actualHours}h due to reassignment of ${remainingHours}h to User ${parsedNewUserId}`);

      await insertAdjustHistReq.query(`
        INSERT INTO TaskAssignmentHistory (
          TaskID, AssignedToUserID, AssignedByUserID, AssignmentType,
          AssignedDate, DueDate, EstimatedHours, PriorityID, StatusID, Remarks, CreatedOn
        )
        VALUES (
          @TaskId, @AssignedToUserID, @AssignedByUserID, @AssignmentType,
          GETDATE(), @DueDate, @EstimatedHours, @PriorityID, @StatusID, @Remarks, GETDATE()
        )
      `);
    }

    // 7. Verify Total Allocation to Prevent Over-Allocation
    const allocReq = new sql.Request(transaction);
    allocReq.input('TaskId', sql.BigInt, taskId);
    const allocResult = await allocReq.query(`
      SELECT ISNULL(SUM(TargetHours), 0) AS totalTargetHours
      FROM TaskAssignment
      WHERE TaskID = @TaskId
    `);
    const existingTargetHours = allocResult.recordset[0].totalTargetHours;

    // Requested reassignment would cause total TargetHours to exceed TaskMaster.EstimatedHours
    if ((existingTargetHours + remainingHours) > ((origAssign.EstimatedHours || 0) + 0.001)) {
      await transaction.rollback();
      return res.status(400).json({ success: false, message: 'Requested reassignment would cause TaskAssignment total TargetHours to exceed TaskMaster.EstimatedHours' });
    }

    // 8. Resolve Assigned StatusId for new assignment
    const statusReq = new sql.Request(transaction);
    const statusResult = await statusReq.query(`
      SELECT TOP 1 StatusId FROM StatusMaster WHERE StatusName = 'Assigned'
    `);
    const assignedStatusId = statusResult.recordset[0]?.StatusId || 1;

    // 9. Insert into TaskAssignment for new user
    const insertAssignReq = new sql.Request(transaction);
    insertAssignReq.input('TaskId', sql.BigInt, taskId);
    insertAssignReq.input('NewUserId', sql.BigInt, parsedNewUserId);
    insertAssignReq.input('AssignedBy', sql.BigInt, assignedBy);
    insertAssignReq.input('TargetHours', sql.Decimal(18, 2), remainingHours);
    insertAssignReq.input('StatusID', sql.BigInt, assignedStatusId);
    insertAssignReq.input('Remarks', sql.VarChar(500), 'Reassigned remaining bid from original artist');

    await insertAssignReq.query(`
      INSERT INTO TaskAssignment (TaskID, UserID, AssignedBy, AssignedDate, TargetHours, StatusID, Remarks)
      VALUES (@TaskId, @NewUserId, @AssignedBy, SYSDATETIME(), @TargetHours, @StatusID, @Remarks)
    `);

    // 10. Insert into TaskAssignmentHistory for new user
    const insertHistReq = new sql.Request(transaction);
    insertHistReq.input('TaskId', sql.BigInt, taskId);
    insertHistReq.input('NewUserId', sql.BigInt, parsedNewUserId);
    insertHistReq.input('AssignedByUserID', sql.BigInt, assignedBy);
    insertHistReq.input('AssignmentType', sql.NVarChar(50), 'Assign');
    insertHistReq.input('DueDate', sql.DateTime, origAssign.DueDate || null);
    insertHistReq.input('EstimatedHours', sql.Decimal(18, 2), origAssign.EstimatedHours || null);
    insertHistReq.input('PriorityID', sql.BigInt, origAssign.PriorityID || null);
    insertHistReq.input('StatusID', sql.BigInt, assignedStatusId);
    insertHistReq.input('Remarks', sql.NVarChar(1000), `Reassigned from ${origAssign.OriginalArtistName}. Transferred Remaining: ${remainingHours.toFixed(2)} Hours (${(remainingHours/8).toFixed(2)} Bid)`);

    await insertHistReq.query(`
      INSERT INTO TaskAssignmentHistory (
        TaskID, AssignedToUserID, AssignedByUserID, AssignmentType,
        AssignedDate, DueDate, EstimatedHours, PriorityID, StatusID, Remarks, CreatedOn
      )
      VALUES (
        @TaskId, @NewUserId, @AssignedByUserID, @AssignmentType,
        GETDATE(), @DueDate, @EstimatedHours, @PriorityID, @StatusID, @Remarks, GETDATE()
      )
    `);

    // 11. Synchronize TaskMaster Status via shared authoritative rule
    const syncRes = await syncTaskMasterStatusInTx(transaction, taskId, assignedBy);
    if (syncRes.previousStatusId !== syncRes.newStatusId) {
      await logTaskHistory(transaction, taskId, syncRes.previousStatusId, syncRes.newStatusId, assignedBy, 'Updated task status after reassignment of remaining bid');
    }

    await transaction.commit();

    return res.json({
      success: true,
      message: 'Remaining bid reassigned successfully',
      leaveWarning: reassignLeaveWarning,
      taskId: taskId,
      originalUserId: origUserId,
      newUserId: parsedNewUserId,
      transferredHours: remainingHours,
      transferredBid: remainingHours / 8
    });

  } catch (err) {
    if (transaction) {
      try {
        await transaction.rollback();
      } catch (rollbackErr) {
        console.error('[reassignRemainingBid] Rollback error:', rollbackErr);
      }
    }
    console.error('[reassignRemainingBid] Transaction error:', err);
    return res.status(500).json({ success: false, message: 'Failed to reassign remaining bid', error: err.message });
  }
}

/**
 * POST /api/assignments/:assignmentId/complete-zero-bid
 * Super Admin ONLY: Marks a pending/active zero-Bid (TargetHours = 0) artist assignment
 * as Completed (StatusID = 4) and recalculates TaskMaster and ShotMaster completion.
 */
async function completeZeroBidAssignment(req, res) {
  const adminUserId = req.user?.userId;
  const requesterRole = (req.user?.roleName || '').trim();

  // Strict Super Admin enforcement (authMiddleware treats Admin like Super Admin, so block explicitly here)
  if (!adminUserId || requesterRole !== 'Super Admin') {
    return res.status(403).json({
      success: false,
      message: 'Forbidden: Only Super Admin can mark zero-Bid assignments as Completed.'
    });
  }

  const assignmentId = parseInt(req.params.assignmentId, 10);
  if (isNaN(assignmentId) || assignmentId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid assignment ID.' });
  }

  const rawTaskId = req.body?.taskId;
  let expectedTaskId = null;
  if (rawTaskId !== undefined && rawTaskId !== null && rawTaskId !== '') {
    expectedTaskId = parseInt(rawTaskId, 10);
    if (isNaN(expectedTaskId) || expectedTaskId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid taskId provided.' });
    }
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
        message: 'Forbidden: Only an active Super Admin can mark zero-Bid assignments as Completed.'
      });
    }

    // Resolve Completed StatusId (StatusName = 'Completed' -> 4)
    const statusReq = new sql.Request(transaction);
    const statusRes = await statusReq.query(`
      SELECT TOP 1 StatusId FROM StatusMaster WHERE StatusName = 'Completed'
    `);
    const completedStatusId = statusRes.recordset[0]?.StatusId || 4;

    // Fetch and lock assignment, task, and shot
    const assignReq = new sql.Request(transaction);
    assignReq.input('AssignmentID', sql.BigInt, assignmentId);
    const assignRes = await assignReq.query(`
      SELECT ta.AssignmentID,
             ta.TaskID,
             ta.UserID AS ArtistUserID,
             ta.TargetHours,
             ta.StatusID AS AssignmentStatusID,
             u.FullName AS ArtistName,
             tm.TaskCode,
             tm.ShotID,
             tm.StatusID AS TaskStatusID,
             tm.EstimatedHours,
             tm.DueDate,
             tm.PriorityID,
             sh.ShotCode,
             sh.StatusId AS ShotStatusID
      FROM TaskAssignment ta WITH (UPDLOCK, HOLDLOCK)
      JOIN TaskMaster tm WITH (UPDLOCK, HOLDLOCK) ON ta.TaskID = tm.TaskID
      LEFT JOIN ShotMaster sh WITH (UPDLOCK, HOLDLOCK) ON tm.ShotID = sh.ShotId
      LEFT JOIN UserMaster u ON ta.UserID = u.UserId
      WHERE ta.AssignmentID = @AssignmentID
    `);

    if (assignRes.recordset.length === 0) {
      await transaction.rollback();
      return res.status(404).json({ success: false, message: 'Assignment not found.' });
    }

    const row = assignRes.recordset[0];

    if (expectedTaskId !== null && Number(row.TaskID) !== expectedTaskId) {
      await transaction.rollback();
      return res.status(400).json({ success: false, message: 'Assignment does not belong to the specified task.' });
    }

    // Strictly validate TargetHours === 0 on database record (never trust frontend)
    const dbTargetHours = Number(row.TargetHours || 0);
    if (Math.abs(dbTargetHours) > 0.0001) {
      await transaction.rollback();
      return res.status(400).json({
        success: false,
        message: `Only assignments with zero allocated Target Bid can be marked complete via this action (current Target Hours: ${dbTargetHours.toFixed(2)}).`
      });
    }

    // Verify assignment is not already Completed
    if (Number(row.AssignmentStatusID) === Number(completedStatusId)) {
      await transaction.rollback();
      return res.status(409).json({
        success: false,
        message: 'This zero-Bid assignment is already marked as Completed.'
      });
    }

    // 1. Update ONLY this assignment row to Completed
    const updateAssignReq = new sql.Request(transaction);
    updateAssignReq.input('AssignmentID', sql.BigInt, assignmentId);
    updateAssignReq.input('CompletedStatusID', sql.BigInt, completedStatusId);
    await updateAssignReq.query(`
      UPDATE TaskAssignment
      SET StatusID = @CompletedStatusID
      WHERE AssignmentID = @AssignmentID
    `);

    const artistLabel = row.ArtistName || `User #${row.ArtistUserID}`;
    const baseRemark = `Zero-Bid assignment for ${artistLabel} marked Completed by Super Admin (${dbUser.FullName || 'Super Admin'})`;
    const auditRemark = customRemarks ? `${baseRemark}: ${customRemarks}` : baseRemark;

    // 2. Record audit trail in TaskAssignmentHistory
    const histReq = new sql.Request(transaction);
    histReq.input('TaskID', sql.BigInt, row.TaskID);
    histReq.input('AssignedToUserID', sql.BigInt, row.ArtistUserID);
    histReq.input('AssignedByUserID', sql.BigInt, adminUserId);
    histReq.input('AssignmentType', sql.NVarChar(50), 'Zero-Bid Complete');
    histReq.input('DueDate', sql.DateTime, row.DueDate || null);
    histReq.input('EstimatedHours', sql.Decimal(18, 2), 0);
    histReq.input('PriorityID', sql.BigInt, row.PriorityID || null);
    histReq.input('StatusID', sql.BigInt, completedStatusId);
    histReq.input('Remarks', sql.NVarChar(1000), auditRemark.slice(0, 1000));
    await histReq.query(`
      INSERT INTO TaskAssignmentHistory (
        TaskID, AssignedToUserID, AssignedByUserID, AssignmentType,
        AssignedDate, DueDate, EstimatedHours, PriorityID, StatusID, Remarks, CreatedOn
      )
      VALUES (
        @TaskID, @AssignedToUserID, @AssignedByUserID, @AssignmentType,
        GETDATE(), @DueDate, @EstimatedHours, @PriorityID, @StatusID, @Remarks, GETDATE()
      )
    `);

    // 3. Recompute TaskMaster status via authoritative assignment rule
    const syncRes = await syncTaskMasterStatusInTx(transaction, row.TaskID, adminUserId);
    const newTaskStatusId = syncRes.newStatusId ?? Number(row.TaskStatusID);
    const taskStatusUpdated = syncRes.previousStatusId !== syncRes.newStatusId;

    // Always log to TaskHistory so Task Timeline shows who performed the action and when
    await logTaskHistory(
      transaction,
      row.TaskID,
      row.TaskStatusID,
      newTaskStatusId,
      adminUserId,
      auditRemark.slice(0, 500)
    );

    // 4. Recompute ShotMaster status if this task is on a shot and is now Completed
    let shotStatusUpdated = false;
    let newShotStatusId = row.ShotStatusID !== null && row.ShotStatusID !== undefined ? Number(row.ShotStatusID) : null;

    if (row.ShotID && Number(newTaskStatusId) === Number(completedStatusId)) {
      const pendingShotReq = new sql.Request(transaction);
      pendingShotReq.input('ShotID', sql.BigInt, row.ShotID);
      pendingShotReq.input('CompletedStatusID', sql.BigInt, completedStatusId);
      const pendingShotRes = await pendingShotReq.query(`
        SELECT COUNT(*) AS IncompleteTaskCount
        FROM TaskMaster tm WITH (UPDLOCK, HOLDLOCK)
        WHERE tm.ShotID = @ShotID
          AND ISNULL(tm.IsActive, 1) = 1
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
    }

    await transaction.commit();

    return res.json({
      success: true,
      message: `Zero-Bid assignment for ${artistLabel} marked as Completed.`,
      assignmentId,
      taskId: Number(row.TaskID),
      taskCode: row.TaskCode,
      shotId: row.ShotID ? Number(row.ShotID) : null,
      shotCode: row.ShotCode || null,
      artistUserId: Number(row.ArtistUserID),
      artistName: artistLabel,
      previousAssignmentStatusId: Number(row.AssignmentStatusID),
      assignmentStatusId: Number(completedStatusId),
      taskStatusUpdated,
      taskStatusId: newTaskStatusId,
      shotStatusUpdated,
      shotStatusId: newShotStatusId,
      completedBy: Number(adminUserId)
    });
  } catch (err) {
    if (transaction) {
      try {
        await transaction.rollback();
      } catch (rollbackErr) {
        console.error('[completeZeroBidAssignment] Rollback error:', rollbackErr);
      }
    }
    console.error('[completeZeroBidAssignment] Error:', err);
    return res.status(500).json({
      success: false,
      message: 'Failed to mark zero-Bid assignment as Completed.',
      error: err.message
    });
  }
}

router.post('/', secured(assignTask));
router.put('/:taskId/target', secured(adjustTarget));
router.get('/eligible-artists', securedReadOnly(getEligibleArtists));
router.get('/history/:taskId', securedReadOnly(getAssignmentHistory));
router.get('/workload/:artistId', securedReadOnly(getArtistWorkload));
router.delete('/:assignmentId', secured(unassignTask));
router.post('/:assignmentId/reassign', secured(reassignRemainingBid));
router.post('/:assignmentId/complete-zero-bid', authMiddleware(['Super Admin'], completeZeroBidAssignment));

router.completeZeroBidAssignment = completeZeroBidAssignment;

module.exports = router;
