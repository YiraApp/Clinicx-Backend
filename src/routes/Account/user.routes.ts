import { Router } from "express";
import { userController } from "../../controllers/Account/user.controller.js";
import { otpController } from "../../controllers/Account/otp.controller.js";
import { authMiddleware } from "../../middlewares/auth.middleware.js";
import { createRoleMiddleware, staffJwtMiddleware } from "../../middlewares/staff-jwt.middleware.js";

/** Changing another user's email, phone or password: the user-management pages' admins only. */
const userAdminsOnly = createRoleMiddleware(["Yira System Admin", "Org Admin", "Hospital Admin"]);

const userRouter = Router();

/**
 * Get all users with advanced filtering, pagination, and sorting.
 */
userRouter.get("/getUsers", userController.getUsers.bind(userController));
userRouter.get("/exportUsers", userController.exportUsers.bind(userController));
userRouter.get("/getOrgUsers", userController.getOrgUsers.bind(userController));
userRouter.get("/getHospUsers", userController.getHospUsers.bind(userController));

/**
 * Global OTP sending endpoint - works for both email and mobile
 * Body: { contact: string (email or phone), purpose?: string (default: VERIFICATION) }
 */
userRouter.post("/sendOTP", otpController.sendOTP.bind(otpController));

/**
 * Global OTP verification endpoint - works for both email and mobile
 * Body: { contact: string, sessionId: string, otp: string, purpose?: string }
 */
userRouter.post("/verifyOTP", otpController.verifyOTP.bind(otpController));

/**
 * Update existing user and sync roles.
 */
userRouter.post("/updateUser", staffJwtMiddleware, userAdminsOnly, userController.updateUser.bind(userController));

/**
 * Check if a primary account exists for a phone number.
 */
// Says whether a phone number has an account, and its roles: staff only.
userRouter.get("/checkPrimary/:phoneNumber", staffJwtMiddleware, userController.getPrimaryAccount.bind(userController));

/**
 * Check if an email is available or belongs to another primary user account.
 */
userRouter.get("/check-email", userController.checkEmailAvailability.bind(userController));
userRouter.post("/check-email", userController.checkEmailAvailability.bind(userController));

/**
 * Toggle user activation status.
 */
userRouter.patch("/toggleStatus/:id", userController.toggleStatus.bind(userController));

/**
 * Update user password securely.
 * Body: { userId: string, newPassword: string }
 */
userRouter.post("/updatePassword", userController.updatePassword.bind(userController));

/**
 * Patient profile endpoints.
 */
userRouter.get("/patient/profile", authMiddleware, userController.getPatientProfile.bind(userController));
userRouter.post("/patient/profile", authMiddleware, userController.updatePatientProfile.bind(userController));
userRouter.get("/relations", authMiddleware, userController.getRelations.bind(userController));
userRouter.get("/roles/:userId", authMiddleware, userController.getUserRoles.bind(userController));

export { userRouter };
