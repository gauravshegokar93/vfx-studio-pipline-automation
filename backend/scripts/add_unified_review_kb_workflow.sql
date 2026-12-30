/*
  Additive & Backward-Compatible Migration:
  Unified Review Workflow (13 States) + Event-Level KB Attribution (Lead / Supervisor / Client)
  Target DB: VFX_ERP_Test (Staging ONLY)

  Guarantees:
  - Preserves StatusMaster IDs 1-5 unchanged (Assigned, In Progress, Review, Completed, Rework).
  - Never modifies or deletes historical TaskReview, TaskRework, TaskHistory, TimeLog, or ShotClientSubmission rows.
  - Never guesses Lead vs Supervisor KB source for historical TaskRework rows (KBSource remains NULL -> LEGACY_INTERNAL / CLIENT at read time).
  - Safe & fully idempotent.
*/

SET NOCOUNT ON;
GO

-- 1. TaskAssignment additive workflow state columns (TaskAssignment is primary per-artist workflow owner)
IF COL_LENGTH('dbo.TaskAssignment', 'WorkflowStatus') IS NULL
BEGIN
  ALTER TABLE dbo.TaskAssignment ADD WorkflowStatus VARCHAR(40) NULL;
END
GO

IF COL_LENGTH('dbo.TaskAssignment', 'PreviousWorkflowStatus') IS NULL
BEGIN
  ALTER TABLE dbo.TaskAssignment ADD PreviousWorkflowStatus VARCHAR(40) NULL;
END
GO

IF COL_LENGTH('dbo.TaskAssignment', 'HoldReason') IS NULL
BEGIN
  ALTER TABLE dbo.TaskAssignment ADD HoldReason NVARCHAR(1000) NULL;
END
GO

IF COL_LENGTH('dbo.TaskAssignment', 'OmitReason') IS NULL
BEGIN
  ALTER TABLE dbo.TaskAssignment ADD OmitReason NVARCHAR(1000) NULL;
END
GO

IF COL_LENGTH('dbo.TaskAssignment', 'WorkflowUpdatedBy') IS NULL
BEGIN
  ALTER TABLE dbo.TaskAssignment ADD WorkflowUpdatedBy BIGINT NULL;
END
GO

IF COL_LENGTH('dbo.TaskAssignment', 'WorkflowUpdatedAt') IS NULL
BEGIN
  ALTER TABLE dbo.TaskAssignment ADD WorkflowUpdatedAt DATETIME2 NULL;
END
GO

-- 2. TaskMaster derived workflow state columns (Synchronized via single authoritative rollup helper)
IF COL_LENGTH('dbo.TaskMaster', 'WorkflowStatus') IS NULL
BEGIN
  ALTER TABLE dbo.TaskMaster ADD WorkflowStatus VARCHAR(40) NULL;
END
GO

IF COL_LENGTH('dbo.TaskMaster', 'PreviousWorkflowStatus') IS NULL
BEGIN
  ALTER TABLE dbo.TaskMaster ADD PreviousWorkflowStatus VARCHAR(40) NULL;
END
GO

IF COL_LENGTH('dbo.TaskMaster', 'HoldReason') IS NULL
BEGIN
  ALTER TABLE dbo.TaskMaster ADD HoldReason NVARCHAR(1000) NULL;
END
GO

IF COL_LENGTH('dbo.TaskMaster', 'OmitReason') IS NULL
BEGIN
  ALTER TABLE dbo.TaskMaster ADD OmitReason NVARCHAR(1000) NULL;
END
GO

IF COL_LENGTH('dbo.TaskMaster', 'WorkflowUpdatedBy') IS NULL
BEGIN
  ALTER TABLE dbo.TaskMaster ADD WorkflowUpdatedBy BIGINT NULL;
END
GO

IF COL_LENGTH('dbo.TaskMaster', 'WorkflowUpdatedAt') IS NULL
BEGIN
  ALTER TABLE dbo.TaskMaster ADD WorkflowUpdatedAt DATETIME2 NULL;
END
GO

-- 3. TaskReview additive assignment + stage + transition columns
IF COL_LENGTH('dbo.TaskReview', 'AssignmentID') IS NULL
BEGIN
  ALTER TABLE dbo.TaskReview ADD AssignmentID BIGINT NULL;
END
GO

IF COL_LENGTH('dbo.TaskReview', 'ReviewStage') IS NULL
BEGIN
  ALTER TABLE dbo.TaskReview ADD ReviewStage VARCHAR(30) NULL;
END
GO

IF COL_LENGTH('dbo.TaskReview', 'PreviousWorkflowStatus') IS NULL
BEGIN
  ALTER TABLE dbo.TaskReview ADD PreviousWorkflowStatus VARCHAR(40) NULL;
END
GO

IF COL_LENGTH('dbo.TaskReview', 'NewWorkflowStatus') IS NULL
BEGIN
  ALTER TABLE dbo.TaskReview ADD NewWorkflowStatus VARCHAR(40) NULL;
END
GO

IF OBJECT_ID('dbo.FK_TaskReview_Assignment', 'F') IS NULL AND COL_LENGTH('dbo.TaskReview', 'AssignmentID') IS NOT NULL
BEGIN
  ALTER TABLE dbo.TaskReview
    ADD CONSTRAINT FK_TaskReview_Assignment FOREIGN KEY (AssignmentID) REFERENCES dbo.TaskAssignment(AssignmentID);
END
GO

-- 4. TaskRework additive exact KB attribution columns (Never altering existing historical rows)
IF COL_LENGTH('dbo.TaskRework', 'AssignmentID') IS NULL
BEGIN
  ALTER TABLE dbo.TaskRework ADD AssignmentID BIGINT NULL;
END
GO

IF COL_LENGTH('dbo.TaskRework', 'ShotID') IS NULL
BEGIN
  ALTER TABLE dbo.TaskRework ADD ShotID BIGINT NULL;
END
GO

IF COL_LENGTH('dbo.TaskRework', 'KBSource') IS NULL
BEGIN
  ALTER TABLE dbo.TaskRework ADD KBSource VARCHAR(30) NULL;
END
GO

IF COL_LENGTH('dbo.TaskRework', 'PreviousStatus') IS NULL
BEGIN
  ALTER TABLE dbo.TaskRework ADD PreviousStatus VARCHAR(40) NULL;
END
GO

IF COL_LENGTH('dbo.TaskRework', 'NewStatus') IS NULL
BEGIN
  ALTER TABLE dbo.TaskRework ADD NewStatus VARCHAR(40) NULL;
END
GO

IF COL_LENGTH('dbo.TaskRework', 'ClientSubmissionID') IS NULL
BEGIN
  ALTER TABLE dbo.TaskRework ADD ClientSubmissionID BIGINT NULL;
END
GO

IF OBJECT_ID('dbo.FK_TaskRework_Assignment', 'F') IS NULL AND COL_LENGTH('dbo.TaskRework', 'AssignmentID') IS NOT NULL
BEGIN
  ALTER TABLE dbo.TaskRework
    ADD CONSTRAINT FK_TaskRework_Assignment FOREIGN KEY (AssignmentID) REFERENCES dbo.TaskAssignment(AssignmentID);
END
GO

IF OBJECT_ID('dbo.FK_TaskRework_Shot', 'F') IS NULL AND COL_LENGTH('dbo.TaskRework', 'ShotID') IS NOT NULL
BEGIN
  ALTER TABLE dbo.TaskRework
    ADD CONSTRAINT FK_TaskRework_Shot FOREIGN KEY (ShotID) REFERENCES dbo.ShotMaster(ShotId);
END
GO

IF OBJECT_ID('dbo.FK_TaskRework_ClientSubmission', 'F') IS NULL AND COL_LENGTH('dbo.TaskRework', 'ClientSubmissionID') IS NOT NULL
BEGIN
  ALTER TABLE dbo.TaskRework
    ADD CONSTRAINT FK_TaskRework_ClientSubmission FOREIGN KEY (ClientSubmissionID) REFERENCES dbo.ShotClientSubmission(SubmissionID);
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_TaskRework_KBSource' AND parent_object_id = OBJECT_ID('dbo.TaskRework'))
BEGIN
  ALTER TABLE dbo.TaskRework
    ADD CONSTRAINT CK_TaskRework_KBSource
    CHECK (KBSource IS NULL OR KBSource IN ('LEAD', 'SUPERVISOR', 'CLIENT'));
END
GO

-- 5. Dedicated workflow audit trail preserving full transition + assignment attribution permanently
IF OBJECT_ID('dbo.TaskWorkflowAuditLog', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.TaskWorkflowAuditLog (
    AuditID BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TaskWorkflowAuditLog PRIMARY KEY,
    ShotID BIGINT NULL,
    TaskID BIGINT NOT NULL,
    AssignmentID BIGINT NULL,
    ActorUserID BIGINT NOT NULL,
    ActorRole VARCHAR(60) NULL,
    TargetArtistUserID BIGINT NULL,
    ActionName VARCHAR(60) NOT NULL,
    PreviousWorkflowStatus VARCHAR(40) NULL,
    NewWorkflowStatus VARCHAR(40) NOT NULL,
    ReviewID BIGINT NULL,
    ReworkID BIGINT NULL,
    ClientSubmissionID BIGINT NULL,
    Remarks NVARCHAR(2000) NULL,
    CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_TaskWorkflowAuditLog_CreatedAt DEFAULT (GETDATE()),

    CONSTRAINT FK_TaskWorkflowAuditLog_Task FOREIGN KEY (TaskID) REFERENCES dbo.TaskMaster(TaskID),
    CONSTRAINT FK_TaskWorkflowAuditLog_Assignment FOREIGN KEY (AssignmentID) REFERENCES dbo.TaskAssignment(AssignmentID),
    CONSTRAINT FK_TaskWorkflowAuditLog_Actor FOREIGN KEY (ActorUserID) REFERENCES dbo.UserMaster(UserId),
    CONSTRAINT FK_TaskWorkflowAuditLog_TargetArtist FOREIGN KEY (TargetArtistUserID) REFERENCES dbo.UserMaster(UserId)
  );
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_TaskWorkflowAuditLog_Task' AND object_id = OBJECT_ID('dbo.TaskWorkflowAuditLog'))
BEGIN
  CREATE NONCLUSTERED INDEX IX_TaskWorkflowAuditLog_Task
    ON dbo.TaskWorkflowAuditLog (TaskID, CreatedAt DESC, AuditID DESC);
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_TaskRework_TaskSource' AND object_id = OBJECT_ID('dbo.TaskRework'))
BEGIN
  CREATE NONCLUSTERED INDEX IX_TaskRework_TaskSource
    ON dbo.TaskRework (TaskID, IsDeleted, KBSource, RequestedDate DESC)
    INCLUDE (AssignmentID, ShotID, AssignedToUserID, RequestedBy, ReviewID, ClientSubmissionID);
END
GO
