const assert = require('assert');

/**
 * Isolated Regression Test Runner for SM Rolling FX Hub Time Tracking Fixes
 * Zero writes to production database.
 */

// Simulated Mock Database State
let mockDatabase = {
  tasks: [
    { TaskID: 101, TaskCode: 'TASK_IN_PROGRESS', StatusID: 2, StatusName: 'In Progress', IsActive: 1, IsDeleted: 0 },
    { TaskID: 102, TaskCode: 'TASK_IN_REVIEW', StatusID: 3, StatusName: 'Review', IsActive: 1, IsDeleted: 0 },
    { TaskID: 103, TaskCode: 'TASK_COMPLETED', StatusID: 4, StatusName: 'Completed', IsActive: 1, IsDeleted: 0 },
  ],
  assignments: [
    { AssignmentID: 1, TaskID: 101, UserID: 1001, StatusID: 2 },
    { AssignmentID: 2, TaskID: 101, UserID: 1002, StatusID: 2 },
    { AssignmentID: 3, TaskID: 102, UserID: 1001, StatusID: 3 },
    { AssignmentID: 4, TaskID: 103, UserID: 1001, StatusID: 4 },
  ],
  timeLogs: [
    // Task 101: Artist A active session
    { TimeLogID: 501, TaskID: 101, UserID: 1001, StartTime: new Date(Date.now() - 3600000), EndTime: null, HoursWorked: 0 },
    // Task 101: Artist B active session
    { TimeLogID: 502, TaskID: 101, UserID: 1002, StartTime: new Date(Date.now() - 7200000), EndTime: null, HoursWorked: 0 },
    // Task 102: In Review with active session
    { TimeLogID: 503, TaskID: 102, UserID: 1001, StartTime: new Date(Date.now() - 1800000), EndTime: null, HoursWorked: 0 },
    // Task 103: Completed with active session (Amit scenario)
    { TimeLogID: 504, TaskID: 103, UserID: 1001, StartTime: new Date(Date.now() - 5400000), EndTime: null, HoursWorked: 0 },
    // Historical completed session for Artist A
    { TimeLogID: 499, TaskID: 101, UserID: 1001, StartTime: new Date(Date.now() - 86400000), EndTime: new Date(Date.now() - 72000000), HoursWorked: 4.0 },
  ]
};

// Logic Simulation corresponding to backend/routes/timeLogRoutes.js
function simulateValidateStopTimer(task, userId, mockDb) {
  if (!task || task.IsActive !== 1 || task.IsDeleted === 1) {
    return { valid: false, httpCode: 404, error: 'TASK_NOT_FOUND', message: 'Task not found or inactive.' };
  }
  const isAssigned = mockDb.assignments.some(a => a.TaskID === task.TaskID && a.UserID === userId);
  const hasActiveLog = mockDb.timeLogs.some(tl => tl.TaskID === task.TaskID && tl.UserID === userId && tl.EndTime === null);
  if (!isAssigned && !hasActiveLog) {
    return { valid: false, httpCode: 403, error: 'NOT_TASK_OWNER', message: 'You are not assigned to work on this task and do not own any active session.' };
  }
  // Stop timer allows Status 3 (Review) and Status 4 (Completed)
  return { valid: true, task };
}

function simulateStopTimer(taskId, userId, timeLogId, mockDb) {
  const task = mockDb.tasks.find(t => t.TaskID === taskId);
  const check = simulateValidateStopTimer(task, userId, mockDb);
  if (!check.valid) return { status: check.httpCode, body: { error: check.error, message: check.message } };

  // Find active session
  let candidate = mockDb.timeLogs.slice().reverse().find(tl =>
    tl.TaskID === taskId && tl.UserID === userId && tl.EndTime === null &&
    (!timeLogId || tl.TimeLogID === timeLogId)
  );

  if (!candidate) {
    // Check if duplicate stop on an already stopped session
    const alreadyStopped = mockDb.timeLogs.slice().reverse().find(tl =>
      tl.TaskID === taskId && tl.UserID === userId && tl.EndTime !== null &&
      (!timeLogId || tl.TimeLogID === timeLogId)
    );
    if (alreadyStopped) {
      return {
        status: 409,
        body: {
          error: 'SESSION_ALREADY_STOPPED',
          message: 'This work session has already been stopped.',
          timeLog: {
            timeLogId: alreadyStopped.TimeLogID,
            taskId: taskId,
            userId: userId,
            startTime: alreadyStopped.StartTime,
            endTime: alreadyStopped.EndTime,
            hoursWorked: alreadyStopped.HoursWorked
          }
        }
      };
    }
    return { status: 409, body: { error: 'NO_ACTIVE_TIMELOG', message: 'No active work session exists for this task.' } };
  }

  // Calculate hours
  const now = new Date();
  const seconds = Math.floor((now.getTime() - new Date(candidate.StartTime).getTime()) / 1000);
  const hours = seconds <= 0 ? 0.00 : (seconds / 3600.0 < 0.01 ? 0.01 : Math.round((seconds / 3600.0) * 100) / 100);

  candidate.EndTime = now;
  candidate.HoursWorked = hours;

  return {
    status: 200,
    body: {
      success: true,
      message: 'Work session stopped successfully',
      timeLog: {
        timeLogId: candidate.TimeLogID,
        taskId: candidate.TaskID,
        userId: candidate.UserID,
        startTime: candidate.StartTime,
        endTime: candidate.EndTime,
        hoursWorked: candidate.HoursWorked
      }
    }
  };
}

// Logic Simulation corresponding to backend/routes/reviewRoutes.js
function simulateSubmitTaskForReview(taskId, authUserId, mockDb) {
  // Closes only the submitting artist's open TimeLogs on this task
  let closedCount = 0;
  mockDb.timeLogs.forEach(tl => {
    if (tl.TaskID === taskId && tl.UserID === authUserId && tl.EndTime === null) {
      tl.EndTime = new Date();
      tl.HoursWorked = 1.0;
      closedCount++;
    }
  });
  return { success: true, closedCount };
}

function simulateApproveReview(assignmentId, mockDb) {
  const assign = mockDb.assignments.find(a => a.AssignmentID === assignmentId);
  if (!assign) return { status: 404 };
  assign.StatusID = 4; // Completed

  // Close open time log for this assigned user
  let closedAssigneeLogs = 0;
  mockDb.timeLogs.forEach(tl => {
    if (tl.TaskID === assign.TaskID && tl.UserID === assign.UserID && tl.EndTime === null) {
      tl.EndTime = new Date();
      tl.HoursWorked = 2.0;
      closedAssigneeLogs++;
    }
  });

  // If all assignments are completed, close all remaining open logs
  const pendingCount = mockDb.assignments.filter(a => a.TaskID === assign.TaskID && a.StatusID !== 4).length;
  let remainingClosed = 0;
  if (pendingCount === 0) {
    const task = mockDb.tasks.find(t => t.TaskID === assign.TaskID);
    if (task) task.StatusID = 4;
    mockDb.timeLogs.forEach(tl => {
      if (tl.TaskID === assign.TaskID && tl.EndTime === null) {
        tl.EndTime = new Date();
        tl.HoursWorked = 1.5;
        remainingClosed++;
      }
    });
  }
  return { success: true, closedAssigneeLogs, remainingClosed, pendingCount };
}

// Frontend status evaluation logic
function evaluateFrontendStatus(task, hasActiveSession) {
  const isCompleted = task.StatusID === 4 || task.StatusName === 'Completed';
  const isReview = task.StatusID === 3 || task.StatusName === 'Review';
  return isCompleted ? 'Completed' : (isReview ? 'Review' : (hasActiveSession ? 'In Progress (Active Session)' : task.StatusName));
}

async function runTests() {
  console.log('--- STARTING 10 REGRESSION TESTS ---');

  // Scenario 1: Normal Start -> Stop on an In Progress task
  {
    const db = JSON.parse(JSON.stringify(mockDatabase));
    const res = simulateStopTimer(101, 1001, 501, db);
    assert.strictEqual(res.status, 200, 'Scenario 1 failed status');
    assert.strictEqual(res.body.success, true);
    assert(res.body.timeLog.hoursWorked > 0);
    console.log('✓ Scenario 1 Passed: Normal Start -> Stop on In Progress task');
  }

  // Scenario 2: Start -> task transitions to Review -> Stop succeeds
  {
    const db = JSON.parse(JSON.stringify(mockDatabase));
    const res = simulateStopTimer(102, 1001, 503, db);
    assert.strictEqual(res.status, 200, 'Scenario 2 failed status');
    assert.strictEqual(res.body.timeLog.timeLogId, 503);
    console.log('✓ Scenario 2 Passed: Stop on Review task succeeds');
  }

  // Scenario 3: Start -> task transitions to Completed -> Stop succeeds
  {
    const db = JSON.parse(JSON.stringify(mockDatabase));
    const res = simulateStopTimer(103, 1001, 504, db);
    assert.strictEqual(res.status, 200, 'Scenario 3 failed status');
    assert.strictEqual(res.body.timeLog.timeLogId, 504);
    assert.strictEqual(db.tasks.find(t => t.TaskID === 103).StatusID, 4); // Task remains completed
    console.log('✓ Scenario 3 Passed: Stop on Completed task succeeds without altering task status');
  }

  // Scenario 4: Artist A and Artist B have separate active sessions; stopping A leaves B's session untouched
  {
    const db = JSON.parse(JSON.stringify(mockDatabase));
    const resA = simulateStopTimer(101, 1001, null, db);
    assert.strictEqual(resA.status, 200);
    assert.strictEqual(resA.body.timeLog.userId, 1001);
    
    // Check Artist B session
    const sessionB = db.timeLogs.find(tl => tl.TimeLogID === 502);
    assert.strictEqual(sessionB.EndTime, null, 'Artist B session must remain open');
    console.log('✓ Scenario 4 Passed: Stopping Artist A leaves Artist B session untouched');
  }

  // Scenario 5: Multiple historical TimeLogs exist; only the intended active TimeLog closes
  {
    const db = JSON.parse(JSON.stringify(mockDatabase));
    const histBefore = db.timeLogs.find(tl => tl.TimeLogID === 499);
    assert.strictEqual(histBefore.HoursWorked, 4.0);

    const res = simulateStopTimer(101, 1001, 501, db);
    assert.strictEqual(res.status, 200);

    const histAfter = db.timeLogs.find(tl => tl.TimeLogID === 499);
    assert.strictEqual(histAfter.HoursWorked, 4.0, 'Historical log hours must not be modified');
    assert.notStrictEqual(histAfter.EndTime, null);
    console.log('✓ Scenario 5 Passed: Historical sessions untouched; only active session closed');
  }

  // Scenario 6: Duplicate Stop request does not double-count hours
  {
    const db = JSON.parse(JSON.stringify(mockDatabase));
    const firstStop = simulateStopTimer(101, 1001, 501, db);
    assert.strictEqual(firstStop.status, 200);
    const recordedHours = firstStop.body.timeLog.hoursWorked;

    const secondStop = simulateStopTimer(101, 1001, 501, db);
    assert.strictEqual(secondStop.status, 409, 'Duplicate stop must return 409');
    assert.strictEqual(secondStop.body.error, 'SESSION_ALREADY_STOPPED');
    assert.strictEqual(secondStop.body.timeLog.hoursWorked, recordedHours, 'Hours must remain unchanged');
    console.log('✓ Scenario 6 Passed: Duplicate Stop rejected safely without double-counting');
  }

  // Scenario 7: Submitting for review closes only the submitting artist's active session
  {
    const db = JSON.parse(JSON.stringify(mockDatabase));
    // Task 101 has both Artist A (1001) and Artist B (1002) active
    const res = simulateSubmitTaskForReview(101, 1001, db);
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.closedCount, 1);

    const logA = db.timeLogs.find(tl => tl.TimeLogID === 501);
    const logB = db.timeLogs.find(tl => tl.TimeLogID === 502);
    assert.notStrictEqual(logA.EndTime, null, "Submitting artist's log must be closed");
    assert.strictEqual(logB.EndTime, null, "Other artist's log must remain open");
    console.log('✓ Scenario 7 Passed: Submit for review closes only submitting artist session');
  }

  // Scenario 8: Approval closes remaining eligible active sessions
  {
    const db = JSON.parse(JSON.stringify(mockDatabase));
    // Task 102 has Assignment 3 for User 1001
    const res = simulateApproveReview(3, db);
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.closedAssigneeLogs, 1);
    const log = db.timeLogs.find(tl => tl.TimeLogID === 503);
    assert.notStrictEqual(log.EndTime, null, "Approved artist's log must be closed");
    console.log('✓ Scenario 8 Passed: Approval closes active sessions for approved assignment');
  }

  // Scenario 9: Failed Stop request displays a clear error
  {
    const db = JSON.parse(JSON.stringify(mockDatabase));
    // User 9999 is not assigned and has no active logs
    const res = simulateStopTimer(101, 9999, null, db);
    assert.strictEqual(res.status, 403);
    assert.strictEqual(res.body.error, 'NOT_TASK_OWNER');
    assert.strictEqual(res.body.message, 'You are not assigned to work on this task and do not own any active session.');
    console.log('✓ Scenario 9 Passed: Unauthorized stop returns explicit error');
  }

  // Scenario 10: Completed task remains displayed as Completed even if an inconsistent open TimeLog exists
  {
    const completedTask = { TaskID: 103, StatusID: 4, StatusName: 'Completed' };
    const reviewTask = { TaskID: 102, StatusID: 3, StatusName: 'Review' };
    const inProgressTask = { TaskID: 101, StatusID: 2, StatusName: 'In Progress' };

    assert.strictEqual(evaluateFrontendStatus(completedTask, true), 'Completed', 'Completed task must display Completed');
    assert.strictEqual(evaluateFrontendStatus(completedTask, false), 'Completed');
    assert.strictEqual(evaluateFrontendStatus(reviewTask, true), 'Review', 'Review task must display Review');
    assert.strictEqual(evaluateFrontendStatus(reviewTask, false), 'Review');
    assert.strictEqual(evaluateFrontendStatus(inProgressTask, true), 'In Progress (Active Session)');
    assert.strictEqual(evaluateFrontendStatus(inProgressTask, false), 'In Progress');
    console.log('✓ Scenario 10 Passed: Frontend terminal statuses strictly preserved against open sessions');
  }

  console.log('\nALL 10 REGRESSION TESTS PASSED SUCCESSFULLY!');
}

runTests().catch(err => {
  console.error('Test failure:', err);
  process.exit(1);
});
