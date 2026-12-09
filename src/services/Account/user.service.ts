import bcrypt from "bcrypt";
import { v4 as uuidv4 } from "uuid";
import { User } from "../../models/Account/user.model.js";
import { userRepository } from "../../repositories/Account/user.repository.js";
import { userOTPRepository } from "../../repositories/Account/userotp.repository.js";
import { OTPType, OTPPurpose } from "../../enums/OTPType.enum.js";
import type { CreateUserRequest } from "../../dtos/Request/Account/CreateUserRequest.js";
import type { CreateUserResponse } from "../../dtos/Response/Account/CreateUserResponse.js";
import type { IUserService } from "../../interfaces/Service/Account/IUserService.js";
import { mailService } from "../../services/Mail/mail.service.js";
import { userRoleRepository } from "../../repositories/Account/userrole.repository.js";
import { UserRole } from "../../models/Account/userrole.model.js";
import type { UpdateUserRequest } from "../../dtos/Request/Account/UpdateUserRequest.js";
import { generateTemporaryPassword } from "../../utils/password.utils.js";
import { assertStrongPassword, ownerOf } from "../../utils/password-policy.js";
import { assertPasswordNotReused, rememberReplacedPassword } from "./password-history.service.js";
import { roleRepository } from "../../repositories/Account/role.repository.js";
import { organizationRepository } from "../../repositories/Organizations/organization.repository.js";
import { hospitalRepository } from "../../repositories/Organizations/hospital.repository.js";
import { addressRepository } from "../../repositories/Account/address.repository.js";
import { Address } from "../../models/Account/address.model.js";
import { tokenRepository } from "../../repositories/Account/token.repository.js";
import { AppDataSource } from "../../config/database.js";
import { PatientRegistration } from "../../models/Organizations/patient-registration.model.js";
import { PatientInsurance } from "../../models/Organizations/patient-insurance.model.js";
import { PatientPrescription } from "../../models/Appointments/patient-prescription.model.js";
import { PatientMedicalRecord } from "../../models/Appointments/patient-medical-record.model.js";
import { HealthcareProvider } from "../../models/Organizations/healthcare-provider.model.js";
import { HealthcareProviderScheduleSlot } from "../../models/Organizations/healthcare-provider-schedule-slot.model.js";

/**
 * Service implementation for User operations.
 */

export class UserService implements IUserService {
    private async saveAddress(addressData: any, existingAddressId?: number, addressType?: boolean): Promise<number | undefined> {
        console.log("[UserService] saveAddress called with:", { addressData, existingAddressId, addressType });
        if (!addressData || !addressData.AddressLine1) {
            console.log("[UserService] saveAddress skipped: Missing addressData or AddressLine1");
            return undefined;
        }

        let address: Address | null = null;
        if (existingAddressId) {
            address = await addressRepository.findById(existingAddressId);
        }

        if (!address) {
            address = new Address();
        }

        address.AddressLine1 = addressData.AddressLine1;
        address.AddressLine2 = addressData.AddressLine2;
        address.City = addressData.City;
        address.State = addressData.State;
        address.Pincode = addressData.Pincode;
        address.Landmark = addressData.Landmark;
        address.Country = addressData.Country;
        if (addressType !== undefined) address.AddressType = addressType;

        const savedAddress = await addressRepository.save(address);
        return savedAddress.Id;
    }

    async createUser(data: CreateUserRequest, isEntityUser: boolean = false): Promise<CreateUserResponse> {
        // 1. Check if a primary user exists for this phone number
        const primaryUser = await userRepository.findPrimaryByPhone(data.PhoneNumber);

        // 1b. Check if email is provided and already belongs to another primary user account
        if (data.Email && data.Email.trim() !== "") {
            const existingEmailUser = await userRepository.findPrimaryByEmail(data.Email.trim());
            if (existingEmailUser && (!primaryUser || existingEmailUser.Id !== primaryUser.Id)) {
                throw new Error("An account with this email address already exists for another user.");
            }
        }

        // 2. Count existing users for this phone number
        const userCount = await userRepository.countUsersByPhone(data.PhoneNumber);

        // 3. Business Rule: Max 6 users per phone number
        if (userCount >= 6) {
            throw new Error("Maximum of 6 users allowed per phone number account.");
        }

        const newUser = new User();
        newUser.Id = uuidv4();
        newUser.PhoneNumber = data.PhoneNumber;
        newUser.FirstName = data.FirstName;
        newUser.CountryCode = data?.CountryCode || "91";

        if (data.LastName) newUser.LastName = data.LastName;
        if (data.Email) newUser.Email = data.Email;
        if (data.Gender) newUser.Gender = data.Gender;
        if (data.DateOfBirth) newUser.DateOfBirth = data.DateOfBirth;
        if (data.BloodGroup) newUser.BloodGroup = data.BloodGroup;
        if (data.Height) newUser.Height = data.Height;
        if (data.Weight) newUser.Weight = data.Weight;
        if (data.TokenNumber || (data as any).Token) newUser.TokenNumber = data.TokenNumber || (data as any).Token;
        if (data.EmployeeId || (data as any).employeeId) newUser.EmployeeId = data.EmployeeId || (data as any).employeeId;

        newUser.Status = true;
        newUser.IsDeleted = false;

        // 4. Hashing password (auto-generate if missing)
        let passwordToUse = data.Password;
        // A password the admin typed must meet the server's rule (WASA 8 Dec 2026, finding 8)
        if (passwordToUse) assertStrongPassword(passwordToUse, ownerOf(data));
        if (!passwordToUse) {
            passwordToUse = generateTemporaryPassword(8);
        }

        const salt = await bcrypt.genSalt(10);
        newUser.PasswordHash = await bcrypt.hash(passwordToUse, salt);

        if (data.IsMobileVerified !== undefined) newUser.IsMobileVerified = data.IsMobileVerified;
        if (data.IsEmailVerified !== undefined) newUser.IsEmailVerified = data.IsEmailVerified;

        if (data.IsEmailVerified !== undefined) newUser.IsEmailVerified = data.IsEmailVerified;

        // 5. Handle Addresses
        let permData = data.PermanentAddress;
        if (!permData && data.AddressLine1) {
            permData = {
                AddressLine1: data.AddressLine1,
                AddressLine2: data.AddressLine2,
                City: data.City,
                State: data.State,
                Pincode: data.Pincode,
                Landmark: data.Landmark,
                Country: data.Country
            };
        }

        const permId = await this.saveAddress(permData, undefined, true);
        if (permId) newUser.PermanentAddressId = permId;

        const tempId = await this.saveAddress(data.TemporaryAddress, undefined, false);
        if (tempId) newUser.TemporaryAddressId = tempId;




        // 5. Check if this is the first user (Primary) or a linked user (Secondary)
        if (!primaryUser) {
            // First user for this phone number -> BECOMES PRIMARY
            newUser.IsPrimary = true;
            newUser.Relation = "Self"; // Standard for primary
        } else {
            // Secondary user -> MUST have a relation, unless it's an entity user (Admin/Staff)
            if (isEntityUser) {
                newUser.IsPrimary = false;
                newUser.Relation = data.Relation || "Admin"; // Default to Admin for organization users
                newUser.ParentUserId = primaryUser.Id;
            } else {
                if (!data.Relation || data.Relation.toLowerCase() === "self") {
                    throw new Error("Relation is mandatory for secondary users and cannot be 'Self'.");
                }
                newUser.IsPrimary = false;
                newUser.Relation = data.Relation;
                newUser.ParentUserId = primaryUser.Id;
            }
        }

        // 6. Save the user
        const savedUser = await userRepository.save(newUser);

        // 7. Send Welcome Email (Non-blocking to prevent transaction timeouts)
        if (savedUser.Email) {
            mailService.sendDynamicEmail("WELCOME_EMAIL", savedUser.Email, {
                FirstName: savedUser.FirstName,
                LastName: savedUser.LastName || "",
                RoleMessage: data.RoleMessage || (isEntityUser ? "Your account has been set up with administrative privileges." : "Welcome to the Clinicx family!"),
                Email: savedUser.Email,
                Password: passwordToUse, // Show the used password (either provided or generated)
                Role: data.RoleName || (isEntityUser ? "Staff/Admin" : "User"),
                OrganizationName: data.OrganizationName || "Clinicx",
                LoginURL: data.LoginURL || process.env.CLIENT_URL || "https://clinicx.azurewebsites.net/"
            }).catch(mailError => {
                console.error(`[Mail] Background sending failed for ${savedUser.Email}:`, mailError);
            });
        }

        return {
            Id: savedUser.Id,
            PhoneNumber: savedUser.PhoneNumber,
            IsPrimary: savedUser.IsPrimary,
            Message: savedUser.IsPrimary
                ? "Primary user created successfully."
                : `Secondary user created and linked to primary account (${savedUser.Relation}).`
        };
    }

    async getUsers(page: number = 1, pageSize: number = 10, filters?: any): Promise<any> {
        return await userRepository.getUsers(page, pageSize, filters);
    }

    async getOrgUsers(page: number = 1, pageSize: number = 10, filters: any): Promise<any> {
        return await userRepository.getOrgUsers(page, pageSize, filters);
    }

    async getHospUsers(page: number = 1, pageSize: number = 10, filters: any): Promise<any> {
        return await userRepository.getHospUsers(page, pageSize, filters);
    }

    async updateUser(data: UpdateUserRequest): Promise<any> {
        let user: User | null = null;

        // 1. Find or Create User
        const isSecondaryRelation = Boolean(data.ParentUserId) || 
                                    (Boolean(data.Relation) && data.Relation !== "Admin" && data.Relation !== "Self" && data.Relation !== "Primary") ||
                                    (data as any).IsPrimary === false;

        if (data.Id) {
            user = await userRepository.findById(data.Id);
            if (!user) {
                throw new Error("User with provided ID not found.");
            }
        } else if (isSecondaryRelation) {
            // For a family member/relation, ALWAYS create a brand new user under the primary user account
            // NEVER reuse or overwrite the primary user!
            const createResult = await this.createUser({
                FirstName: data.FirstName,
                LastName: data.LastName,
                Email: data.Email,
                Password: data.Password,
                PhoneNumber: data.PhoneNumber,
                Gender: data.Gender,
                CountryCode: data.CountryCode,
                DateOfBirth: data.DateOfBirth,
                BloodGroup: data.BloodGroup,
                EmployeeId: data.EmployeeId || (data as any).employeeId,
                Relation: data.Relation || "Other",
                ParentUserId: data.ParentUserId,
                IsPrimary: false
            } as any, true);
            user = await userRepository.findById(createResult.Id);
        } else {
            // Primary account creation or update
            if (data.PhoneNumber) {
                user = await userRepository.findPrimaryByPhone(data.PhoneNumber);
            }
            if (!user && data.Email) {
                // A new user whose email already belongs to an account with another phone: refuse, do not
                // take that account over (its phone would stay the old one and the new user would not exist)
                const byEmail = await userRepository.findPrimaryByEmail(data.Email.trim());
                if (byEmail) {
                    const typedPhone = String(data.PhoneNumber || "").replace(/\D/g, "").slice(-10);
                    const theirPhone = String(byEmail.PhoneNumber || "").replace(/\D/g, "").slice(-10);
                    if (typedPhone && theirPhone && typedPhone !== theirPhone) {
                        throw new Error(
                            `An account with this email already exists with another phone number (ending ${theirPhone.slice(-4)}). ` +
                            "Use a different email, or edit that user to change their phone number."
                        );
                    }
                    if (typedPhone && !theirPhone) byEmail.PhoneNumber = data.PhoneNumber;
                    user = byEmail;
                }
            }

            if (!user) {
                const createResult = await this.createUser({
                    FirstName: data.FirstName,
                    LastName: data.LastName,
                    Email: data.Email,
                    Password: data.Password,
                    PhoneNumber: data.PhoneNumber,
                    Gender: data.Gender,
                    CountryCode: data.CountryCode,
                    DateOfBirth: data.DateOfBirth,
                    BloodGroup: data.BloodGroup,
                    EmployeeId: data.EmployeeId || (data as any).employeeId,
                    Relation: data.Relation || "Admin",
                    IsPrimary: true
                } as any, true);
                user = await userRepository.findById(createResult.Id);
            }
        }

        if (!user) {
            throw new Error("User could not be found or created.");
        }

        console.log("data.PhoneNumber", data.PhoneNumber);
        console.log("user.PhoneNumber", user.PhoneNumber);
        // 2. Enforce Business Rule (Max 6 users) if phone number is changed for an existing user
        if (data.Id && data.PhoneNumber !== user.PhoneNumber) {
            const userCount = await userRepository.countUsersByPhone(data.PhoneNumber);
            if (userCount >= 6) {
                throw new Error("Maximum of 6 users allowed per phone number account.");
            }
            user.PhoneNumber = data.PhoneNumber;
            if (user.IsPrimary) {
                await AppDataSource.getRepository(User).update({ ParentUserId: user.Id }, { PhoneNumber: data.PhoneNumber });
            }
        }

        // 2b. Check if email is provided and already belongs to another primary user account
        if (data.Email && data.Email.trim() !== "") {
            const existingEmailUser = await userRepository.findPrimaryByEmail(data.Email.trim());
            if (existingEmailUser && existingEmailUser.Id !== user.Id) {
                throw new Error("An account with this email address already exists for another user.");
            }
        }

        // 3. Update basic fields
        user.FirstName = data.FirstName ?? null;
        user.LastName = data.LastName ?? null;
        if (data.Email !== undefined) {
            user.Email = data.Email && data.Email.trim() !== "" ? data.Email.trim() : null;
        }
        user.CountryCode = data.CountryCode ?? "91";
        user.Gender = data.Gender ?? null;
        user.DateOfBirth = data.DateOfBirth ?? null;
        user.BloodGroup = data.BloodGroup ?? null;
        user.Relation = data.Relation ?? "Admin";
        user.ParentUserId = data.ParentUserId ?? null;
        user.Status = data.Status !== undefined ? data.Status : true;
        user.Height = data.Height ?? null;
        user.Weight = data.Weight ?? null;
        if (data.TokenNumber !== undefined || (data as any).Token !== undefined) {
            user.TokenNumber = data.TokenNumber || (data as any).Token || null;
        } else if (!user.TokenNumber) {
            const isPatient = (data as any).RoleId?.toLowerCase() === "4fc67429-28ae-4106-93ef-436228282ed0" || 
                              (data.workspaces && data.workspaces.some((w: any) => w.roleId?.toLowerCase() === "4fc67429-28ae-4106-93ef-436228282ed0" || w.roleId?.toLowerCase() === "patient"));
            if (isPatient || data.HospitalId || (data.workspaces && data.workspaces[0]?.hospitalId)) {
                try {
                    const { patientRegistrationService } = await import("../Organizations/patient-registration.service.js");
                    const targetHospId = data.HospitalId || (data.workspaces && data.workspaces[0]?.hospitalId) || undefined;
                    const tokenData = await patientRegistrationService.getNextTokenNumber(targetHospId ? Number(targetHospId) : undefined);
                    if (tokenData?.tokenNumber) {
                        user.TokenNumber = tokenData.tokenNumber;
                    }
                } catch (tokenErr) {
                    console.warn("[UserService] Could not auto-generate token for patient:", tokenErr);
                }
            }
        }
        if (data.EmployeeId !== undefined || (data as any).employeeId !== undefined) {
            user.EmployeeId = data.EmployeeId || (data as any).employeeId || null;
        }

        // 4. Update addresses
        let permData = data.PermanentAddress;
        if (!permData && data.AddressLine1) {
            permData = {
                AddressLine1: data.AddressLine1,
                AddressLine2: data.AddressLine2,
                City: data.City,
                State: data.State,
                Pincode: data.Pincode,
                Landmark: data.Landmark,
                Country: data.Country
            };
        }

        const permId = await this.saveAddress(permData, user.PermanentAddressId, true);
        if (permId) user.PermanentAddressId = permId;

        const tempId = await this.saveAddress(data.TemporaryAddress, user.TemporaryAddressId, false);
        if (tempId) user.TemporaryAddressId = tempId;

        user.EmergencyContactName = data.EmergencyContactName ?? null;
        user.EmergencyContactPhone = data.EmergencyContactPhone ?? null;
        user.UpdatedAt = new Date();

        await userRepository.save(user);

        // 4. Manage Roles Safely
        const currentRoles = await userRoleRepository.findAllByUserId(user.Id);
        const requestedAssignments = [...(data.workspaces || [])]; // Create a copy as we will splice

        const rolesToUpdate: UserRole[] = [];

        const shouldPreserveExistingRoles = Boolean(data.preserveExistingRoles);

        // Provider role detection
        const providerRole = await roleRepository.findByNormalizedName("PROVIDER");
        const providerRoleId = providerRole ? providerRole.Id.toLowerCase() : "fe80173f-9db3-4703-84a8-5c23e7cc493c";

        const isProviderRole = (roleId?: string, roleName?: string) => {
            if (!roleId && !roleName) return false;
            const rId = (roleId || "").toLowerCase();
            const rName = (roleName || "").toLowerCase();
            return rId === providerRoleId || rName === "provider" || rName.includes("provider") || rName.includes("doctor");
        };

        const providersToActivateHospIds: number[] = [];
        const providersToDeactivateHospIds: number[] = [];

        // Identify existing roles and mark for update (reactivate or deactivate)
        currentRoles.forEach(cr => {
            const crRoleId = (cr.RoleId || "").toLowerCase();
            const matchIndex = requestedAssignments.findIndex(ra => {
                const raRoleId = (ra.roleId || "").toLowerCase();
                const roleMatches = raRoleId === crRoleId || (isProviderRole(raRoleId) && isProviderRole(crRoleId));
                const orgMatches = Number(ra.organizationId) === cr.OrganizationId;
                const hospMatches = ra.hospitalId ? Number(ra.hospitalId) === cr.HospitalId : !cr.HospitalId;

                return (ra.userRoleId && Number(ra.userRoleId) === cr.UserRoleId) ||
                    (roleMatches && orgMatches && hospMatches);
            });

            if (matchIndex !== -1) {
                // Found a match - should be active
                const ra = requestedAssignments[matchIndex];

                // Reactivate if currently inactive
                if (!cr.Status) {
                    cr.Status = true;
                    cr.UpdatedAt = new Date();
                    rolesToUpdate.push(cr);
                }

                if (isProviderRole(cr.RoleId, cr.Role?.RoleName) && cr.HospitalId) {
                    providersToActivateHospIds.push(cr.HospitalId);
                }

                // Remove from requested list so we don't treat it as a new creation
                requestedAssignments.splice(matchIndex, 1);
            } else {
                // NOT in requested assignments - only deactivate if NOT preserving existing roles
                if (!shouldPreserveExistingRoles) {
                    if (cr.Status) {
                        cr.Status = false;
                        cr.UpdatedAt = new Date();
                        rolesToUpdate.push(cr);
                    }

                    if (isProviderRole(cr.RoleId, cr.Role?.RoleName) && cr.HospitalId) {
                        providersToDeactivateHospIds.push(cr.HospitalId);
                    }
                }
            }
        });

        // Any remaining requestedAssignments are new
        for (const ra of requestedAssignments) {
            let finalRoleId = ra.roleId;

            // If it's not a valid GUID, try to resolve by name
            const guidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
            if (!guidRegex.test(finalRoleId)) {
                const resolvedRole = await roleRepository.findByNormalizedName(finalRoleId);
                if (resolvedRole) {
                    finalRoleId = resolvedRole.Id;
                } else {
                    console.warn(`[UserService] Role name "${finalRoleId}" could not be resolved to a GUID.`);
                    continue; // Skip invalid roles
                }
            }

            const newRole = new UserRole();
            newRole.UserId = user!.Id;
            newRole.RoleId = finalRoleId;
            newRole.OrganizationId = Number(ra.organizationId);
            if (ra.hospitalId) newRole.HospitalId = Number(ra.hospitalId);
            newRole.Status = true;
            newRole.IsDeleted = false;
            newRole.CreatedAt = new Date();
            rolesToUpdate.push(newRole);

            if (isProviderRole(finalRoleId) && ra.hospitalId) {
                providersToActivateHospIds.push(Number(ra.hospitalId));
            }
        }

        if (rolesToUpdate.length > 0) {
            await userRoleRepository.saveAll(rolesToUpdate);

            // Revoke all existing sessions to force immediate role reflection on all devices
            if (data.revokeTokens !== false) {
                await tokenRepository.revokeAllUserTokens(user.Id);
            } else {
                console.log(`[UserService] Skipping token revocation for user ${user.Id} because revokeTokens=false`);
            }

            // Only notify for roles that are currently active (newly assigned or reactivated)
            const activeNewRoles = rolesToUpdate.filter(r => r.Status);

            if (activeNewRoles.length > 0 && user!.Email) {
                for (const ur of activeNewRoles) {
                    const role = await roleRepository.findById(ur.RoleId);
                    let orgName = "N/A";
                    let hospitalName = "N/A (Organization Level)";

                    if (ur.OrganizationId) {
                        const org = await organizationRepository.findById(ur.OrganizationId);
                        if (org) orgName = org.Name;
                    }

                    if (ur.HospitalId) {
                        const hospital = await hospitalRepository.findById(ur.HospitalId);
                        if (hospital) hospitalName = hospital.Name;
                    }

                    mailService.sendDynamicEmail("NEW_ROLE_ASSIGNED", user!.Email, {
                        firstName: user!.FirstName,
                        roleName: role?.RoleName || "Member",
                        organizationName: orgName,
                        hospitalName: hospitalName,
                        link: `${process.env.FRONTEND_URL}/login`
                    }).catch(mailErr => {
                        console.error("[UserService] Failed to send role assignment email in background:", mailErr);
                    });
                }
            }
        }

        // Synchronize HealthcareProviders table if provider sync is enabled
        if (!data.skipProviderSync) {
            const hpRepo = AppDataSource.getRepository(HealthcareProvider);
            const slotRepo = AppDataSource.getRepository(HealthcareProviderScheduleSlot);

            // 1. Activate or create HealthcareProvider records for added/kept hospitals
            for (const hospId of providersToActivateHospIds) {
                try {
                    const existingHp = await hpRepo.findOne({
                        where: { UserId: user!.Id, HospitalId: hospId }
                    });

                    if (existingHp) {
                        if (existingHp.IsDeleted || !existingHp.Status) {
                            existingHp.IsDeleted = false;
                            existingHp.Status = user!.Status ?? true;
                            existingHp.UpdatedAt = new Date();
                            await hpRepo.save(existingHp);
                            console.log(`[UserService] Reactivated HealthcareProvider (Id: ${existingHp.Id}) for User ${user!.Id} in Hospital ${hospId}`);
                        }
                    } else {
                        const newHp = hpRepo.create({
                            UserId: user!.Id,
                            HospitalId: hospId,
                            Specialty: "General Medicine",
                            Department: "General",
                            RegistrationNumber: user!.PhoneNumber || `REG-${user!.Id.substring(0, 8).toUpperCase()}`,
                            Qualification: "MBBS",
                            Experience: "",
                            ConsultationFee: 0,
                            Bio: "",
                            Status: user!.Status ?? true,
                            IsDeleted: false,
                            CreatedAt: new Date(),
                            UpdatedAt: new Date()
                        });
                        await hpRepo.save(newHp);
                        console.log(`[UserService] Created new HealthcareProvider (Id: ${newHp.Id}) for User ${user!.Id} in Hospital ${hospId}`);
                    }
                } catch (hpErr: any) {
                    console.error(`[UserService] Failed to activate/create HealthcareProvider for User ${user!.Id} in Hospital ${hospId}:`, hpErr.message);
                }
            }

            // 2. Deactivate / soft-delete HealthcareProvider records for removed hospitals
            for (const hospId of providersToDeactivateHospIds) {
                if (providersToActivateHospIds.includes(hospId)) continue;

                try {
                    const existingHp = await hpRepo.findOne({
                        where: { UserId: user!.Id, HospitalId: hospId, IsDeleted: false }
                    });

                    if (existingHp) {
                        existingHp.Status = false;
                        existingHp.IsDeleted = true;
                        existingHp.UpdatedAt = new Date();
                        await hpRepo.save(existingHp);
                        console.log(`[UserService] Deactivated HealthcareProvider (Id: ${existingHp.Id}) for User ${user!.Id} in Hospital ${hospId}`);

                        const today = new Date().toISOString().split("T")[0];
                        await slotRepo
                            .createQueryBuilder()
                            .update(HealthcareProviderScheduleSlot)
                            .set({ IsDeleted: true, IsAvailable: false, UpdatedAt: new Date() })
                            .where("ProviderId = :id AND SlotDate >= :today AND IsBooked = 0 AND IsDeleted = 0", {
                                id: existingHp.Id,
                                today
                            })
                            .execute();
                    }
                } catch (hpErr: any) {
                    console.error(`[UserService] Failed to deactivate HealthcareProvider for User ${user!.Id} in Hospital ${hospId}:`, hpErr.message);
                }
            }
        }

        return {
            message: "User updated successfully.",
            userId: user!.Id,
            tokenNumber: user!.TokenNumber
        };
    }

    async getPrimaryAccount(phoneNumber: string): Promise<any> {
        const primaryUser = await userRepository.findPrimaryByPhone(phoneNumber);
        if (!primaryUser) {
            return { exists: false, message: "No primary account found for this phone number." };
        }

        // 1. Resolve Provider Role ID dynamically
        const providerRole = await roleRepository.findByNormalizedName("PROVIDER");
        const providerRoleId = providerRole?.Id || "FE80173F-9DB3-4703-84A8-5C23E7CC493C"; // Fallback to verified ID

        // check if user is already a healthcare provider
        const isHealthcareProvider = await userRoleRepository.findByUserIdAndRoleId(primaryUser.Id, providerRoleId);
        const roles = await userRoleRepository.findAllByUserId(primaryUser.Id);

        const providerAssignments = roles
            .filter(r => r.RoleId === providerRoleId)
            .map(r => ({
                roleId: r.RoleId,
                roleName: r.Role?.RoleName || r.RoleId,
                status: r.Status,
                organizationId: r.OrganizationId,
                organizationName: r.Organization?.Name || null,
                hospitalId: r.HospitalId,
                hospitalName: r.Hospital?.Name || null
            }));

        const userPayload = {
            id: primaryUser.Id,
            firstName: primaryUser.FirstName,
            lastName: primaryUser.LastName,
            email: primaryUser.Email,
            phoneNumber: primaryUser.PhoneNumber,
            employeeId: primaryUser.EmployeeId || null,
            roles: roles.map(r => ({
                roleId: r.RoleId,
                roleName: r.Role?.RoleName || r.RoleId,
                organizationId: r.OrganizationId,
                hospitalId: r.HospitalId,
                status: r.Status,
                organizationName: r.Organization?.Name || null,
                hospitalName: r.Hospital?.Name || null
            })),
            providerAssignments
        };

        const familyMembers = await this.getUserRelations(primaryUser.Id).catch(() => []);

        if (isHealthcareProvider) {
            return {
                exists: true,
                message: "User is already a healthcare provider.",
                user: userPayload,
                familyMembers
            };
        }

        return {
            exists: true,
            user: userPayload,
            familyMembers
        };
    }

    async checkEmailAvailability(params: {
        email: string;
        phone?: string;
        userId?: string;
        parentUserId?: string;
        isDependent?: boolean;
    }): Promise<{
        available: boolean;
        isCurrentProfile?: boolean;
        isSharedFamilyEmail?: boolean;
        message?: string;
        existingUser?: any;
    }> {
        const { email, phone, userId, parentUserId, isDependent } = params;
        const cleanEmail = (email || "").trim().toLowerCase();
        if (!cleanEmail) {
            return { available: false, message: "Email address is required." };
        }

        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(cleanEmail)) {
            return { available: false, message: "Please enter a valid email address." };
        }

        const cleanPhone = phone ? phone.replace(/\D/g, "").slice(-10) : "";

        const { User } = await import("../../models/Account/user.model.js");
        const { AppDataSource } = await import("../../config/database.js");
        const userRepo = AppDataSource.getRepository(User);

        const usersWithEmail = await userRepo.createQueryBuilder("u")
            .where("u.IsDeleted = 0")
            .andWhere("LOWER(u.Email) = :email", { email: cleanEmail })
            .getMany();

        if (usersWithEmail.length === 0) {
            return { available: true, message: "Email is available." };
        }

        // 1. If currently selected user profile ID matches one of the users holding this email
        if (userId) {
            const exactMatch = usersWithEmail.find(u => u.Id.toLowerCase() === userId.toLowerCase());
            if (exactMatch) {
                return { available: true, isCurrentProfile: true, message: "Email belongs to this profile." };
            }
        }

        // 2. If this email belongs to ANY user under the SAME phone number / family group -> ALLOWED
        if (cleanPhone) {
            const sameFamilyUser = usersWithEmail.find(u => {
                const uPhoneClean = (u.PhoneNumber || "").replace(/\D/g, "").slice(-10);
                return uPhoneClean === cleanPhone;
            });

            if (sameFamilyUser) {
                return {
                    available: true,
                    isSharedFamilyEmail: !sameFamilyUser.IsPrimary || isDependent || Boolean(parentUserId),
                    message: "Email belongs to your registered family account."
                };
            }
        }

        // 3. Match by parentUserId
        if (parentUserId) {
            const parentUser = await userRepo.findOne({ where: { Id: parentUserId, IsDeleted: false } });
            if (parentUser && parentUser.Email && parentUser.Email.trim().toLowerCase() === cleanEmail) {
                return {
                    available: true,
                    isSharedFamilyEmail: true,
                    message: "Shared family email address (allowed for child/dependent)."
                };
            }
        }

        // 4. Check for PRIMARY users only!
        // Dependent / patient users (IsPrimary = false) do not block account creation
        const existingPrimaryUser = usersWithEmail.find(u => u.IsPrimary === true);
        if (!existingPrimaryUser) {
            return {
                available: true,
                message: "Email is available."
            };
        }

        // 5. If an existing PRIMARY user has this email under a matching phone number
        const existingPrimaryPhone = (existingPrimaryUser.PhoneNumber || "").replace(/\D/g, "").slice(-10);
        if (cleanPhone && existingPrimaryPhone === cleanPhone) {
            return {
                available: true,
                isCurrentProfile: true,
                message: "Email belongs to your primary account."
            };
        }

        // 6. Duplicate! Email belongs to another primary user
        return {
            available: false,
            message: "This email is already registered with another account. Please use a different email address.",
            existingUser: {
                id: existingPrimaryUser.Id,
                isPrimary: true
            }
        };
    }

    async exportUsers(filters: any): Promise<any[]> {
        return await userRepository.getAllUsersForExport(filters);
    }

    async toggleStatus(id: string, status: boolean): Promise<void> {
        const user = await userRepository.findById(id);
        if (!user) throw new Error("User not found.");
        await userRepository.updateStatus(id, status);

        // Also sync HealthcareProvider status for this user across all their hospitals
        try {
            const hpRepo = AppDataSource.getRepository(HealthcareProvider);
            await hpRepo.update(
                { UserId: id, IsDeleted: false },
                { Status: status, UpdatedAt: new Date() }
            );
        } catch (e: any) {
            console.error(`[UserService] Failed to sync HealthcareProvider status for user ${id}:`, e.message);
        }
    }

    async updatePassword(userId: string, newPassword: string): Promise<void> {
        const user = await userRepository.findById(userId);
        if (!user) throw new Error("User not found.");
        assertStrongPassword(newPassword, ownerOf(user));
        // Not the current password or one of the last ones (WASA 8 Dec 2026, finding 12)
        await assertPasswordNotReused(user, newPassword);

        const replacedHash = user.PasswordHash;
        const salt = await bcrypt.genSalt(10);
        user.PasswordHash = await bcrypt.hash(newPassword, salt);
        user.UpdatedAt = new Date();

        await userRepository.save(user);
        await rememberReplacedPassword(user.Id, replacedHash);
    }

    /**
     * Fetches details of the authenticated patient's profile.
     */
    async getPatientProfile(userId: string): Promise<any> {
        // 1. Fetch user with addresses
        const userRepo = AppDataSource.getRepository(User);
        const user = await userRepo.findOne({
            where: { Id: userId },
            relations: ["PermanentAddress", "TemporaryAddress"]
        });

        if (!user) {
            throw new Error("Patient not found");
        }

        // 2. Fetch patient registration details (allergies, medical history)
        const patientRegRepo = AppDataSource.getRepository(PatientRegistration);
        const patientReg = await patientRegRepo.findOne({
            where: { UserId: userId, IsDeleted: false, Status: true }
        });

        // 3. Fetch patient insurance details
        const patientInsRepo = AppDataSource.getRepository(PatientInsurance);
        const patientIns = await patientInsRepo.findOne({
            where: { UserId: userId, IsDeleted: false, Status: true }
        });

        // 4. Fetch latest prescriptions for medications
        const prescriptionRepo = AppDataSource.getRepository(PatientPrescription);
        const prescriptions = await prescriptionRepo.find({
            where: { PatientId: userId },
            relations: ["Medications"],
            order: { CreatedAt: "DESC", Date: "DESC" },
            take: 10
        });

        const formatDate = (d: Date | null): string | null => {
            if (!d) return null;
            return d.toISOString().split("T")[0];
        };

        const currentMedications: any[] = [];
        const seenMeds = new Set<string>();
        const now = new Date();

        for (const presc of prescriptions) {
            if (!presc.Medications) continue;
            const rxDate = presc.Date ? new Date(presc.Date) : (presc.CreatedAt ? new Date(presc.CreatedAt) : new Date());

            for (const med of presc.Medications) {
                const medKey = `${med.Medication.trim().toLowerCase()}-${(med.Dosage || "").trim().toLowerCase()}`;
                
                let isActive = true;
                let endDateVal: Date | null = null;
                
                let durationVal = med.DurationValue;
                let durationUnit = med.DurationUnit ? med.DurationUnit.toLowerCase().trim() : "";

                // If DurationValue is not set but DurationUnit contains a text duration (e.g. "10 days")
                if (!durationVal && durationUnit) {
                    const match = durationUnit.match(/^(\d+)\s*(.*)$/);
                    if (match) {
                        durationVal = parseInt(match[1], 10);
                        durationUnit = match[2].trim();
                    }
                }

                if (durationVal && durationUnit) {
                    const endDate = new Date(rxDate.getTime());

                    if (durationUnit.includes("day") || durationUnit === "d") {
                        endDate.setDate(endDate.getDate() + durationVal);
                    } else if (durationUnit.includes("week") || durationUnit === "w") {
                        endDate.setDate(endDate.getDate() + (durationVal * 7));
                    } else if (durationUnit.includes("month") || durationUnit === "m") {
                        endDate.setMonth(endDate.getMonth() + durationVal);
                    } else {
                        endDate.setDate(endDate.getDate() + durationVal);
                    }

                    isActive = endDate >= now;
                    endDateVal = endDate;
                }

                if (isActive) {
                    if (!seenMeds.has(medKey)) {
                        seenMeds.add(medKey);
                        currentMedications.push({
                            name: med.Medication,
                            dosage: med.Dosage ?? null,
                            frequency: med.FrequencyType ?? null,
                            startDate: formatDate(rxDate),
                            endDate: formatDate(endDateVal),
                            duration: med.DurationValue && med.DurationUnit ? `${med.DurationValue} ${med.DurationUnit}` : null
                        });
                    }
                }
            }
        }

        // Parse lists of allergies and chronic conditions safely
        const parseList = (str: string | null | undefined): string[] => {
            if (!str) return [];
            try {
                if (str.trim().startsWith("[") && str.trim().endsWith("]")) {
                    return JSON.parse(str);
                }
            } catch {}
            return str.split(",").map(s => s.trim()).filter(Boolean);
        };

        const allergies = patientReg ? parseList(patientReg.Allergies) : [];
        const chronicConditions = patientReg ? parseList(patientReg.MedicalHistory) : [];

        const addressStr = user.PermanentAddress
            ? [user.PermanentAddress.AddressLine1, user.PermanentAddress.AddressLine2, user.PermanentAddress.City, user.PermanentAddress.State, user.PermanentAddress.Pincode, user.PermanentAddress.Country]
                .filter(Boolean)
                .join(", ")
            : null;

        const dateOfBirthStr = user.DateOfBirth 
            ? (typeof user.DateOfBirth === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(user.DateOfBirth)
                ? user.DateOfBirth
                : new Date(user.DateOfBirth).toISOString().split('T')[0])
            : null;

        // Fetch latest vitals from PatientMedicalRecord if not set on the user directly
        let bloodPressure = user.BloodPressure || null;
        let heartRate = user.HeartRate || null;
        let temperature = user.Temperature || null;

        if (!bloodPressure || !heartRate || !temperature) {
            const pmrRepo = AppDataSource.getRepository(PatientMedicalRecord);
            const latestRecord = await pmrRepo.findOne({
                where: { PatientId: userId },
                order: { Date: "DESC", CreatedAt: "DESC" }
            });
            if (latestRecord) {
                if (!bloodPressure) bloodPressure = latestRecord.BloodPressure || null;
                if (!heartRate) heartRate = latestRecord.HeartRate || null;
                if (!temperature) temperature = latestRecord.Temperature || null;
            }
        }

        const responseData = {
            personalInfo: {
                firstName: user.FirstName ?? null,
                lastName: user.LastName ?? null,
                email: user.Email ?? null,
                phone: user.PhoneNumber ?? null,
                dateOfBirth: dateOfBirthStr,
                gender: user.Gender ?? null,
                address: addressStr || null,
                emergencyContact: {
                    name: user.EmergencyContactName ?? null,
                    relationship: user.EmergencyContactRelation ?? null,
                    phone: user.EmergencyContactPhone ?? null
                }
            },
            medicalInfo: {
                bloodGroup: user.BloodGroup ?? null,
                height: user.Height != null ? String(user.Height) : null,
                weight: user.Weight != null ? String(user.Weight) : null,
                bloodPressure: bloodPressure,
                heartRate: heartRate,
                temperature: temperature,
                spO2: user.SpO2 ?? null,
                allergies: allergies,
                chronicConditions: chronicConditions,
                currentMedications: currentMedications
            },
            insurance: {
                provider: patientIns?.InsuranceProvider ?? null,
                policyNumber: patientIns?.InsuranceNumber ?? null,
                validUntil: null,
                coverage: null
            },
            preferences: {
                notifications: {
                    appointments: true,
                    medications: true,
                    testResults: true,
                    healthTips: false,
                    marketing: false
                },
                privacy: {
                    shareDataWithProviders: true,
                    allowResearch: false,
                    twoFactorAuth: true
                }
            }
        };

        return responseData;
    }

    /**
     * Updates details of the authenticated patient's profile.
     */
    async updatePatientProfile(userId: string, profileData: any): Promise<any> {
        const userRepo = AppDataSource.getRepository(User);
        const user = await userRepo.findOne({
            where: { Id: userId },
            relations: ["PermanentAddress"]
        });

        if (!user) {
            throw new Error("Patient not found");
        }

        // 1. Update basic personal info
        const personal = profileData.personalInfo || {};
        if (personal.firstName !== undefined) user.FirstName = personal.firstName;
        if (personal.lastName !== undefined) user.LastName = personal.lastName;
        if (personal.email !== undefined) user.Email = personal.email;
        if (personal.phone !== undefined) {
            user.PhoneNumber = personal.phone;
            if (user.IsPrimary) {
                await AppDataSource.getRepository(User).update({ ParentUserId: user.Id }, { PhoneNumber: personal.phone });
            }
        }
        if (personal.dateOfBirth !== undefined) user.DateOfBirth = personal.dateOfBirth;
        if (personal.gender !== undefined) user.Gender = personal.gender;

        // Emergency Contact
        const emergency = personal.emergencyContact || {};
        if (emergency.name !== undefined) user.EmergencyContactName = emergency.name;
        if (emergency.relationship !== undefined) user.EmergencyContactRelation = emergency.relationship;
        if (emergency.phone !== undefined) user.EmergencyContactPhone = emergency.phone;

        // Medical basic info
        const medical = profileData.medicalInfo || {};
        if (medical.bloodGroup !== undefined) user.BloodGroup = medical.bloodGroup;
        if (medical.height !== undefined) user.Height = medical.height ? Number(medical.height) : null;
        if (medical.weight !== undefined) user.Weight = medical.weight ? Number(medical.weight) : null;
        if (medical.bloodPressure !== undefined) user.BloodPressure = medical.bloodPressure;
        if (medical.heartRate !== undefined) user.HeartRate = medical.heartRate;
        if (medical.temperature !== undefined) user.Temperature = medical.temperature;
        if (medical.spO2 !== undefined) user.SpO2 = medical.spO2;

        // 2. Parse and save Address if provided
        if (personal.address !== undefined) {
            let address = user.PermanentAddress;
            if (!address) {
                address = new Address();
                address.AddressType = true;
            }
            address.AddressLine1 = personal.address;
            const savedAddress = await AppDataSource.getRepository(Address).save(address);
            user.PermanentAddressId = savedAddress.Id;
        }

        user.UpdatedAt = new Date();
        await userRepo.save(user);

        // 3. Save Allergies and Chronic Conditions into PatientRegistration
        const patientRegRepo = AppDataSource.getRepository(PatientRegistration);
        let patientReg = await patientRegRepo.findOne({
            where: { UserId: userId, IsDeleted: false, Status: true }
        });

        if (!patientReg) {
            patientReg = new PatientRegistration();
            patientReg.UserId = userId;
            patientReg.Status = true;
            patientReg.IsDeleted = false;
        }

        if (medical.allergies !== undefined) {
            patientReg.Allergies = Array.isArray(medical.allergies) 
                ? JSON.stringify(medical.allergies) 
                : String(medical.allergies);
        }

        if (medical.chronicConditions !== undefined) {
            patientReg.MedicalHistory = Array.isArray(medical.chronicConditions)
                ? JSON.stringify(medical.chronicConditions)
                : String(medical.chronicConditions);
        }

        await patientRegRepo.save(patientReg);

        // 4. Save Insurance Details
        const insurance = profileData.insurance || {};
        if (insurance.provider !== undefined || insurance.policyNumber !== undefined) {
            const patientInsRepo = AppDataSource.getRepository(PatientInsurance);
            let patientIns = await patientInsRepo.findOne({
                where: { UserId: userId, IsDeleted: false, Status: true }
            });

            if (!patientIns) {
                patientIns = new PatientInsurance();
                patientIns.UserId = userId;
                patientIns.Status = true;
                patientIns.IsDeleted = false;
                
                const userRoleRepo = AppDataSource.getRepository(UserRole);
                const userRole = await userRoleRepo.findOne({ where: { UserId: userId } });
                patientIns.OrganizationId = userRole?.OrganizationId || 1;
            }

            if (insurance.provider !== undefined) {
                patientIns.InsuranceProvider = insurance.provider;
            }
            if (insurance.policyNumber !== undefined) {
                patientIns.InsuranceNumber = insurance.policyNumber;
            }

            if (patientIns.InsuranceProvider && patientIns.InsuranceNumber) {
                await patientInsRepo.save(patientIns);
            }
        }

        return { message: "Profile updated successfully" };
    }

    async getUserRelations(userId: string): Promise<any[]> {
        const userRepo = AppDataSource.getRepository(User);
        const user = await userRepo.findOne({
            where: { Id: userId, IsDeleted: false }
        });

        if (!user) {
            throw new Error("User not found");
        }

        const cleanPhone = user.PhoneNumber ? user.PhoneNumber.replace(/\D/g, '').slice(-10) : '';
        const parentId = user.ParentUserId || user.Id;

        const qb = userRepo.createQueryBuilder('u')
            .where('u.IsDeleted = 0')
            .andWhere(
                '(u.Id = :userId OR u.Id = :parentId OR u.ParentUserId = :parentId OR u.ParentUserId = :userId' +
                (cleanPhone && cleanPhone.length === 10 ? ' OR RIGHT(REPLACE(u.PhoneNumber, \' \', \'\'), 10) = :cleanPhone' : '') + ')',
                { userId: user.Id, parentId, cleanPhone }
            )
            .orderBy('u.IsPrimary', 'DESC')
            .addOrderBy('u.CreatedAt', 'ASC');

        const familyMembers = await qb.getMany();

        if (familyMembers.length === 0) return [];

        // Filter family members who have at least one Patient role in UserRoles
        const patientRoles = await AppDataSource.query(
            `SELECT UserId FROM UserRoles ur
             LEFT JOIN Roles r ON ur.RoleId = r.Id
             WHERE ur.UserId IN (${familyMembers.map(m => `'${m.Id}'`).join(",")}) 
               AND r.RoleName = 'Patient' 
               AND ur.IsDeleted = 0`
        );
        const patientUserIds = new Set(patientRoles.map((r: any) => r.UserId));

        // Filter the family members list - always include the current user/query user
        const patientFamilyMembers = familyMembers.filter(m => patientUserIds.has(m.Id) || m.Id === userId);

        if (patientFamilyMembers.length === 0) return [];

        // Primary user is the one marked IsPrimary, or fall back to parentId, or current user
        const primaryMember = patientFamilyMembers.find(m => m.IsPrimary) || 
                              patientFamilyMembers.find(m => m.Id === parentId) || 
                              patientFamilyMembers.find(m => m.Id === userId) || 
                              patientFamilyMembers[0]!;
        const childMembers = patientFamilyMembers.filter(m => m.Id !== primaryMember.Id);

        const primaryResponse = {
            id: primaryMember.Id,
            firstName: primaryMember.FirstName,
            lastName: primaryMember.LastName,
            name: `${primaryMember.FirstName || ""} ${primaryMember.LastName || ""}`.trim(),
            phone: primaryMember.PhoneNumber,
            email: primaryMember.Email,
            gender: primaryMember.Gender,
            dateOfBirth: primaryMember.DateOfBirth,
            employeeId: primaryMember.EmployeeId || null,
            relation: (primaryMember.Relation && primaryMember.Relation.toLowerCase() !== "self") ? primaryMember.Relation : "Self",
            isPrimary: primaryMember.IsPrimary,
            relations: childMembers.map((member: User) => ({
                id: member.Id,
                firstName: member.FirstName,
                lastName: member.LastName,
                name: `${member.FirstName || ""} ${member.LastName || ""}`.trim(),
                phone: member.PhoneNumber || primaryMember.PhoneNumber,
                email: member.Email,
                gender: member.Gender,
                dateOfBirth: member.DateOfBirth,
                employeeId: member.EmployeeId || null,
                relation: (member.Relation && member.Relation.toLowerCase() !== "self") ? member.Relation : (member.IsPrimary ? "Self" : "Dependent"),
                isPrimary: member.IsPrimary
            }))
        };

        return [primaryResponse];
    }

    async getUserRoles(userId: string): Promise<any[]> {
        const userRoles = await userRoleRepository.findByUserId(userId);
        return userRoles.map(ur => ({
            UserRoleId: ur.UserRoleId,
            RoleId: ur.RoleId,
            RoleName: ur.Role?.RoleName ?? null,
            OrganizationId: ur.OrganizationId ?? null,
            OrganizationName: ur.Organization?.Name ?? null,
            OrganizationCode: ur.Organization?.OrgCode ?? null,
            HospitalId: ur.HospitalId ?? null,
            HospitalName: ur.Hospital?.Name ?? null,
            HospitalCode: ur.Hospital?.HospitalCode ?? null,
            Status: ur.Status
        }));
    }
}

export const userService = new UserService();
