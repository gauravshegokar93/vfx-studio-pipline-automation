-- Manual Artist Idle & Break Tracking Table
-- Target DB: VFX_ERP (Additive schema only. Does NOT modify TimeLog, TaskMaster, or existing production tables.)
-- Filtered indexes require ANSI_NULLS ON and QUOTED_IDENTIFIER ON (safe for both SSMS and sqlcmd).

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

IF OBJECT_ID('dbo.ArtistWorkStatusLog', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.ArtistWorkStatusLog (
        StatusLogID       BIGINT IDENTITY(1,1) NOT NULL
            CONSTRAINT PK_ArtistWorkStatusLog PRIMARY KEY,
        UserID            BIGINT NOT NULL
            CONSTRAINT FK_ArtistWorkStatusLog_User FOREIGN KEY REFERENCES dbo.UserMaster(UserId),
        StatusType        VARCHAR(20) NOT NULL
            CONSTRAINT CK_ArtistWorkStatusLog_Type CHECK (StatusType IN ('BREAK', 'IDLE')),
        WorkDate          DATE NOT NULL,
        StartTime         DATETIME2 NOT NULL,
        EndTime           DATETIME2 NULL,
        DurationSeconds   INT NULL,
        RelatedTaskID     BIGINT NULL
            CONSTRAINT FK_ArtistWorkStatusLog_Task FOREIGN KEY REFERENCES dbo.TaskMaster(TaskID),
        RelatedProjectID  BIGINT NULL
            CONSTRAINT FK_ArtistWorkStatusLog_Project FOREIGN KEY REFERENCES dbo.ProjectMaster(ProjectId),
        DepartmentID      BIGINT NULL
            CONSTRAINT FK_ArtistWorkStatusLog_Dept FOREIGN KEY REFERENCES dbo.DepartmentMaster(DepartmentId),
        CloseReason       VARCHAR(30) NULL,
        Notes             NVARCHAR(500) NULL,
        CreatedDate       DATETIME2 NOT NULL
            CONSTRAINT DF_ArtistWorkStatusLog_CreatedDate DEFAULT (GETDATE())
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'UX_ArtistWorkStatusLog_ActiveUser'
      AND object_id = OBJECT_ID('dbo.ArtistWorkStatusLog')
)
BEGIN
    CREATE UNIQUE INDEX UX_ArtistWorkStatusLog_ActiveUser
        ON dbo.ArtistWorkStatusLog(UserID)
        WHERE EndTime IS NULL;
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_ArtistWorkStatusLog_User_WorkDate'
      AND object_id = OBJECT_ID('dbo.ArtistWorkStatusLog')
)
BEGIN
    CREATE INDEX IX_ArtistWorkStatusLog_User_WorkDate
        ON dbo.ArtistWorkStatusLog(UserID, WorkDate, StatusType)
        INCLUDE (StartTime, EndTime, DurationSeconds, RelatedProjectID, RelatedTaskID);
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'IX_ArtistWorkStatusLog_Project_WorkDate'
      AND object_id = OBJECT_ID('dbo.ArtistWorkStatusLog')
)
BEGIN
    CREATE INDEX IX_ArtistWorkStatusLog_Project_WorkDate
        ON dbo.ArtistWorkStatusLog(RelatedProjectID, WorkDate, StatusType)
        WHERE RelatedProjectID IS NOT NULL;
END
GO
