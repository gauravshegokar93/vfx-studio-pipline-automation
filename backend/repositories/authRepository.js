const { sql, config } = require('../config/db');

async function withDb(callback) {
    const pool = await sql.connect(config);
    try {
        return await callback(pool);
    } finally {
        // mssql pooling handled automatically
    }
}

// ==========================================
// Invalidate Refresh Token
// ==========================================

async function invalidateRefreshToken(userId, refreshToken) {
    return withDb(async (pool) => {
        const request = pool.request();
        request.input('UserId', sql.BigInt, userId);
        request.input('RefreshToken', sql.NVarChar(4000), String(refreshToken));
        const sessionRes = await request.query(`
            UPDATE UserSessions
            SET IsRevoked = 1
            OUTPUT DELETED.SessionId
            WHERE RefreshToken = @RefreshToken AND UserId = @UserId;
        `);

        try {
            const sessionId = sessionRes.recordset?.[0]?.SessionId;
            const closeReq = pool.request();
            closeReq.input('UserId', sql.BigInt, userId);
            if (sessionId) {
                closeReq.input('SessionId', sql.VarChar(200), String(sessionId));
                await closeReq.query(`
                    UPDATE LoginHistory
                    SET LogoutDateTime = GETDATE(),
                        LoginStatus = 'LoggedOut'
                    WHERE UserID = @UserId AND SessionID = @SessionId AND LogoutDateTime IS NULL;
                `);
            } else {
                await closeReq.query(`
                    UPDATE LoginHistory
                    SET LogoutDateTime = GETDATE(),
                        LoginStatus = 'LoggedOut'
                    WHERE UserID = @UserId AND LogoutDateTime IS NULL;
                `);
            }

            // If no other unrevoked sessions remain or explicit logout, mark active tab heartbeats closed
            const actReq = pool.request();
            actReq.input('UserId', sql.BigInt, userId);
            await actReq.query(`
                UPDATE UserActivity
                SET ActivityType = 'TAB_CLOSED',
                    ActivityDate = GETDATE()
                WHERE UserID = @UserId AND ModuleName = 'ArtistMonitoring' AND ActivityType = 'TAB_HEARTBEAT';
            `);
        } catch (auditErr) {
            console.error('[authRepository.invalidateRefreshToken] Audit close warning:', auditErr.message);
        }
    });
}

// ==========================================
// Invalidate All Sessions
// ==========================================

async function invalidateAllSessions(userId) {
    return withDb(async (pool) => {
        const request = pool.request();
        request.input('UserId', sql.BigInt, userId);
        await request.query(`
            UPDATE UserSessions
            SET IsRevoked = 1
            WHERE UserId = @UserId;
        `);

        try {
            const closeReq = pool.request();
            closeReq.input('UserId', sql.BigInt, userId);
            await closeReq.query(`
                UPDATE LoginHistory
                SET LogoutDateTime = GETDATE(),
                    LoginStatus = 'LoggedOut'
                WHERE UserID = @UserId AND LogoutDateTime IS NULL;

                UPDATE UserActivity
                SET ActivityType = 'TAB_CLOSED',
                    ActivityDate = GETDATE()
                WHERE UserID = @UserId AND ModuleName = 'ArtistMonitoring' AND ActivityType = 'TAB_HEARTBEAT';
            `);
        } catch (auditErr) {
            console.error('[authRepository.invalidateAllSessions] Audit close warning:', auditErr.message);
        }
    });
}

// ==========================================
// Exports
// ==========================================

module.exports = {
    withDb,
    invalidateRefreshToken,
    invalidateAllSessions
};
