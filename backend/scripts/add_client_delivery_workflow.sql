/*
  Additive Migration: Complete Client Workflow (ClientMaster enhancements + ShotClientSubmission + ShotClientSubmissionHistory)
  Target DB: VFX_ERP_Test (Staging verified first)
  Safe & Idempotent: Preserves all existing records, tables, TaskReview, TaskRework, and TimeLog history.
*/

SET NOCOUNT ON;
GO

-- 1. Extend existing ClientMaster cleanly (without altering existing rows or PK/FKs)
IF COL_LENGTH('dbo.ClientMaster', 'Remarks') IS NULL
BEGIN
  ALTER TABLE dbo.ClientMaster ADD Remarks NVARCHAR(1000) NULL;
END
GO

IF COL_LENGTH('dbo.ClientMaster', 'IsActive') IS NULL
BEGIN
  ALTER TABLE dbo.ClientMaster ADD IsActive BIT NOT NULL CONSTRAINT DF_ClientMaster_IsActive DEFAULT (1);
END
GO

IF COL_LENGTH('dbo.ClientMaster', 'CreatedBy') IS NULL
BEGIN
  ALTER TABLE dbo.ClientMaster ADD CreatedBy BIGINT NULL;
END
GO

IF COL_LENGTH('dbo.ClientMaster', 'CreatedAt') IS NULL
BEGIN
  ALTER TABLE dbo.ClientMaster ADD CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_ClientMaster_CreatedAt DEFAULT (GETDATE());
END
GO

IF COL_LENGTH('dbo.ClientMaster', 'UpdatedBy') IS NULL
BEGIN
  ALTER TABLE dbo.ClientMaster ADD UpdatedBy BIGINT NULL;
END
GO

IF COL_LENGTH('dbo.ClientMaster', 'UpdatedAt') IS NULL
BEGIN
  ALTER TABLE dbo.ClientMaster ADD UpdatedAt DATETIME2 NULL;
END
GO

-- 2. Create ShotClientSubmission table
IF OBJECT_ID('dbo.ShotClientSubmission', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.ShotClientSubmission (
    SubmissionID BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ShotClientSubmission PRIMARY KEY,
    ShotID BIGINT NOT NULL,
    TaskID BIGINT NULL,
    ProjectID BIGINT NOT NULL,
    WorkflowStageID BIGINT NOT NULL,
    ClientID BIGINT NOT NULL,
    VersionLabel NVARCHAR(50) NOT NULL,
    ClientStatus VARCHAR(30) NOT NULL,
    RevisionRound INT NOT NULL CONSTRAINT DF_ShotClientSubmission_RevisionRound DEFAULT (0),
    IsResubmission BIT NOT NULL CONSTRAINT DF_ShotClientSubmission_IsResubmission DEFAULT (0),
    PreviousSubmissionID BIGINT NULL,
    SentDate DATETIME2 NOT NULL CONSTRAINT DF_ShotClientSubmission_SentDate DEFAULT (GETDATE()),
    ClientReviewedDate DATETIME2 NULL,
    SubmittedBy BIGINT NOT NULL,
    ReviewedByUserID BIGINT NULL,
    DeliveryReference NVARCHAR(500) NULL,
    Remarks NVARCHAR(1000) NULL,
    ClientFeedback NVARCHAR(2000) NULL,
    TaskReworkID BIGINT NULL,
    IsDeleted BIT NOT NULL CONSTRAINT DF_ShotClientSubmission_IsDeleted DEFAULT (0),
    CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_ShotClientSubmission_CreatedAt DEFAULT (GETDATE()),
    UpdatedAt DATETIME2 NULL,

    CONSTRAINT CK_ShotClientSubmission_ClientStatus
      CHECK (ClientStatus IN ('SENT', 'REVIEW_PENDING', 'ARTIST_RESUBMITTED', 'LEAD_ACCEPTED', 'APPROVED', 'CLIENT_REVISION')),
    CONSTRAINT FK_ShotClientSubmission_Shot
      FOREIGN KEY (ShotID) REFERENCES dbo.ShotMaster(ShotId),
    CONSTRAINT FK_ShotClientSubmission_Task
      FOREIGN KEY (TaskID) REFERENCES dbo.TaskMaster(TaskID),
    CONSTRAINT FK_ShotClientSubmission_Project
      FOREIGN KEY (ProjectID) REFERENCES dbo.ProjectMaster(ProjectId),
    CONSTRAINT FK_ShotClientSubmission_Stage
      FOREIGN KEY (WorkflowStageID) REFERENCES dbo.WorkflowStageMaster(StageId),
    CONSTRAINT FK_ShotClientSubmission_Client
      FOREIGN KEY (ClientID) REFERENCES dbo.ClientMaster(ClientId),
    CONSTRAINT FK_ShotClientSubmission_Prev
      FOREIGN KEY (PreviousSubmissionID) REFERENCES dbo.ShotClientSubmission(SubmissionID),
    CONSTRAINT FK_ShotClientSubmission_SubmittedBy
      FOREIGN KEY (SubmittedBy) REFERENCES dbo.UserMaster(UserId),
    CONSTRAINT FK_ShotClientSubmission_ReviewedBy
      FOREIGN KEY (ReviewedByUserID) REFERENCES dbo.UserMaster(UserId),
    CONSTRAINT FK_ShotClientSubmission_TaskRework
      FOREIGN KEY (TaskReworkID) REFERENCES dbo.TaskRework(ReworkID)
  );
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_ShotClientSubmission_ActiveShotStageVer' AND object_id = OBJECT_ID('dbo.ShotClientSubmission'))
BEGIN
  CREATE UNIQUE NONCLUSTERED INDEX UX_ShotClientSubmission_ActiveShotStageVer
    ON dbo.ShotClientSubmission (ShotID, WorkflowStageID, VersionLabel)
    WHERE IsDeleted = 0;
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_ShotClientSubmission_FilterLookup' AND object_id = OBJECT_ID('dbo.ShotClientSubmission'))
BEGIN
  CREATE NONCLUSTERED INDEX IX_ShotClientSubmission_FilterLookup
    ON dbo.ShotClientSubmission (IsDeleted, ProjectID, WorkflowStageID, ClientID, ClientStatus, SentDate DESC)
    INCLUDE (ShotID, TaskID, VersionLabel, ClientReviewedDate, TaskReworkID);
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_ShotClientSubmission_ShotLatest' AND object_id = OBJECT_ID('dbo.ShotClientSubmission'))
BEGIN
  CREATE NONCLUSTERED INDEX IX_ShotClientSubmission_ShotLatest
    ON dbo.ShotClientSubmission (ShotID, IsDeleted, SentDate DESC, SubmissionID DESC)
    INCLUDE (WorkflowStageID, ClientStatus, ProjectID, ClientID, VersionLabel);
END
GO

-- 3. Create ShotClientSubmissionHistory audit table
IF OBJECT_ID('dbo.ShotClientSubmissionHistory', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.ShotClientSubmissionHistory (
    HistoryID BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ShotClientSubmissionHistory PRIMARY KEY,
    SubmissionID BIGINT NOT NULL,
    ShotID BIGINT NOT NULL,
    ActionType VARCHAR(50) NOT NULL,
    FromStatus VARCHAR(30) NULL,
    ToStatus VARCHAR(30) NOT NULL,
    ActorUserID BIGINT NOT NULL,
    Remarks NVARCHAR(2000) NULL,
    ActionDate DATETIME2 NOT NULL CONSTRAINT DF_ShotClientSubmissionHistory_ActionDate DEFAULT (GETDATE()),

    CONSTRAINT FK_ShotClientSubmissionHistory_Submission
      FOREIGN KEY (SubmissionID) REFERENCES dbo.ShotClientSubmission(SubmissionID),
    CONSTRAINT FK_ShotClientSubmissionHistory_Shot
      FOREIGN KEY (ShotID) REFERENCES dbo.ShotMaster(ShotId),
    CONSTRAINT FK_ShotClientSubmissionHistory_Actor
      FOREIGN KEY (ActorUserID) REFERENCES dbo.UserMaster(UserId)
  );
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_ShotClientSubmissionHistory_Submission' AND object_id = OBJECT_ID('dbo.ShotClientSubmissionHistory'))
BEGIN
  CREATE NONCLUSTERED INDEX IX_ShotClientSubmissionHistory_Submission
    ON dbo.ShotClientSubmissionHistory (SubmissionID, ActionDate ASC, HistoryID ASC);
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_ShotClientSubmissionHistory_Shot' AND object_id = OBJECT_ID('dbo.ShotClientSubmissionHistory'))
BEGIN
  CREATE NONCLUSTERED INDEX IX_ShotClientSubmissionHistory_Shot
    ON dbo.ShotClientSubmissionHistory (ShotID, ActionDate DESC, HistoryID DESC);
END
GO
