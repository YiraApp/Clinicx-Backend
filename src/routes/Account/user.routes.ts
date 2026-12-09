import { Router } from "express";
import { userController } from "../../controllers/Account/user.controller.js";
import { otpController } from "../../controllers/Account/otp.controller.js";
import { authMiddleware } from "../../middlewares/auth.middleware.js";
import { staffJwtMiddleware } from "../../middlewares/staff-jwt.middleware.js";
import { checkEmailGuard, userSaveGuard } from "../../middlewares/user-save-guard.js";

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
 * Update existing user and sync roles. Admins: any user. Other staff, patients and signed-out
 * registration pages: patients only, as user-save-guard.ts sets out.
 */
userRouter.post("/updateUser", userSaveGuard, userController.updateUser.bind(userController));

/**
 * Check if a primary account exists for a phone number.
 */
// Says whether a phone number has an account, and its roles: staff only.
userRouter.get("/checkPrimary/:phoneNumber", staffJwtMiddleware, userController.getPrimaryAccount.bind(userController));
// The same lookup with the number in the body, out of URLs and logs (WASA 8 Dec 2026, finding 4).
userRouter.post("/checkPrimary", staffJwtMiddleware, userController.getPrimaryAccount.bind(userController));

/**
 * Check if an email is available or belongs to another primary user account. POST only, the email and phone in the
 * body: the GET form put them in the URL (WASA 8 Dec 2026, finding 4). checkEmailGuard sets what a signed-out visitor
 * may learn; the attempt limiter caps it per IP.
 */
userRouter.post("/check-email", checkEmailGuard, userController.checkEmailAvailability.bind(userController));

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
