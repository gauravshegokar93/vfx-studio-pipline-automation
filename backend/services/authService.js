const authRepository = require('../repositories/authRepository');
const workStatusService = require('./workStatusService');

// ==========================================
// Logout
// ==========================================

async function logout(userId, refreshToken) {

    if (refreshToken) {
        await authRepository.invalidateRefreshToken(userId, refreshToken);
    } else {
        await authRepository.invalidateAllSessions(userId);
    }

    await workStatusService.closeActiveWorkStatusOnLogout(userId);

    return {
        success: true,
        message: 'Logout successful.'
    };

}

// ==========================================
// Exports
// ==========================================

module.exports = {
    logout
};
