import { test } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-for-public-data";

const {
    mobile10, publicDoctor, publicHospital, publicPaymentConfiguration, publicProfileGroups, publicRole, publicSlot,
    publicBookingSettings, publicDefaultOrganization, signLookupToken, verifyLookupToken,
} = await import("./public-data.js");

const PERSONAL = ["Email", "MobileNumber", "PhoneNumber", "Address", "City", "State", "Pincode", "HelplineNumber", "DateOfBirth", "AbhaNumber", "UserSignature"];
const holdsNone = (value: unknown, keys: string[]) => {
    const text = JSON.stringify(value);
    for (const key of keys) assert.ok(!text.includes(`"${key}"`), `${key} must not be returned`);
};

test("a hospital is its id, name, organization and logo: no phone, email, address or city (WASA finding 1)", () => {
    const row = {
        Id: 19, Name: "Yira Hospitals", OrganizationId: 1, ImageUrl: "https://x/logo.png", HospitalCode: "YH",
        Email: "a@b.c", MobileNumber: "9000000000", Address: "Street", City: "Hyderabad", State: "TS", Pincode: "500001",
        HelplineNumber: "1800", Organization: { Email: "o@b.c", MobileNumber: "9111111111", Address: "Org street" },
    };
    assert.deepEqual(publicHospital(row), { Id: 19, Name: "Yira Hospitals", OrganizationId: 1, ImageUrl: "https://x/logo.png" });
});

test("a doctor keeps the booking card's details and loses the user record's personal fields", () => {
    const doctor = publicDoctor({
        Id: 57, UserId: "u-1", Specialty: "Dental", ConsultationFee: 500, RegistrationNumber: "REG1",
        User: { Id: "u-1", FirstName: "Asha", LastName: "Rao", Email: "d@x.y", PhoneNumber: "9222222222", DateOfBirth: "1980-01-01", AbhaNumber: "91-1", UserSignature: "sig", ImagePath: "https://x/p.png" },
        hospitals: [{ providerId: 57, hospitalId: 19, hospitalName: "Yira Hospitals", consultationFee: 500, specialty: "Dental" }],
    });
    assert.equal(doctor.FullName, "Asha Rao");
    assert.equal(doctor.PhotoUrl, "https://x/p.png");
    assert.equal(doctor.hospitals[0]?.providerId, 57);
    holdsNone(doctor, PERSONAL);
});

test("a slot is its time and availability, never the appointment or the patient on it", () => {
    const slot = publicSlot({ Id: 1, SlotDate: "2026-12-09", StartTime: "10:00", EndTime: "10:15", IsBooked: true, IsAvailable: false, Status: "Booked", Appointments: [{ User: { FirstName: "P", PhoneNumber: "9333333333" } }] });
    assert.deepEqual(Object.keys(slot).sort(), ["EndTime", "Id", "IsAvailable", "IsBooked", "SlotDate", "StartTime", "Status"]);
    holdsNone(slot, ["Appointments", "User", "PhoneNumber"]);
});

test("the payment configuration gives only the publishable key id and currency", () => {
    const config = publicPaymentConfiguration(19, { RazorpayKeyId: "rzp_test_1", CurrencyCode: "INR", IsActive: true, GstNumber: "GST", InvoicePrefix: "INV", HasRazorpayKeySecret: true });
    assert.deepEqual(config, { HospitalId: 19, RazorpayKeyId: "rzp_test_1", CurrencyCode: "INR" });
    assert.equal(publicPaymentConfiguration(19, { RazorpayKeyId: "rzp", IsActive: false }).RazorpayKeyId, null);
});

test("roles, the default organization and booking settings carry no extra fields", () => {
    assert.deepEqual(publicRole({ Id: "r", RoleName: "Patient", NormalizedName: "PATIENT", Menus: [1] }), { Id: "r", RoleName: "Patient", NormalizedName: "PATIENT" });
    assert.deepEqual(publicDefaultOrganization({ Id: 1, OrganizationId: 1, HospitalId: 19, OrganizationName: "yira", HospitalName: "Yira Hospitals", CreatedBy: "x" }),
        { OrganizationId: 1, OrganizationName: "yira", HospitalId: 19, HospitalName: "Yira Hospitals" });
    assert.equal(publicDefaultOrganization(null), null);
    assert.deepEqual(publicBookingSettings(19, { OnlinePayments: true, ConsultationFeeForPackages: false, bookingNotificationEmails: "a@b.c" }),
        { HospitalId: 19, OnlinePayments: true, ConsultationFeeForPackages: false });
});

test("profiles after the OTP keep what the pages show, without phone, blood group or employee id", () => {
    const groups = publicProfileGroups([{
        primary: { id: "p1", name: "A B", firstName: "A", lastName: "B", email: "a@b.c", phone: "9000000001", gender: "Male", dateOfBirth: "1990-01-01", relation: "Self", isPrimary: true, bloodGroup: "O+", employeeId: "E1", tokenNumber: "T1", isRegisteredAtHospital: true },
        relations: [{ id: "c1", name: "C B", relation: "Son", phone: "9000000001", bloodGroup: "A+" }],
    }]);
    assert.equal(groups[0]?.primary?.id, "p1");
    assert.equal(groups[0]?.relations[0]?.relation, "Son");
    holdsNone(groups, ["phone", "bloodGroup", "employeeId"]);
});

test("a lookup token proves one mobile number, for 30 minutes", () => {
    const token = signLookupToken("+91 99088 75796");
    assert.equal(verifyLookupToken(token, "9908875796"), "9908875796");
    assert.equal(verifyLookupToken(token), "9908875796");
    assert.equal(verifyLookupToken(token, "9000000000"), null, "another number");
    assert.equal(verifyLookupToken(undefined, "9908875796"), null);
    assert.equal(verifyLookupToken("garbage", "9908875796"), null);
    const expired = jwt.sign({ typ: "patient-lookup", mobile: "9908875796", exp: Math.floor(Date.now() / 1000) - 10 }, "x");
    assert.equal(verifyLookupToken(expired, "9908875796"), null);
});

test("a sign-in token is never a lookup token, and a lookup token is never a sign-in token", () => {
    const signIn = jwt.sign({ userId: "u-1", typ: "patient-lookup", mobile: "9908875796" }, process.env.JWT_SECRET!);
    assert.equal(verifyLookupToken(signIn, "9908875796"), null, "signed with JWT_SECRET itself");
    assert.throws(() => jwt.verify(signLookupToken("9908875796"), process.env.JWT_SECRET!));
});

test("mobile10 keeps the last ten digits", () => {
    assert.equal(mobile10("+91 99088-75796"), "9908875796");
    assert.equal(mobile10(undefined), "");
});

test("a payment link is TXN_ and 16 hex characters; anything else is not looked up", async () => {
    const { isPaymentLinkId } = await import("./public-data.js");
    assert.equal(isPaymentLinkId("TXN_0123456789ABCDEF"), true);
    assert.equal(isPaymentLinkId("TXN_0123"), false);
    assert.equal(isPaymentLinkId("TXN_0123456789abcdef"), false, "lower case is not what sendPaymentLink makes");
    assert.equal(isPaymentLinkId("../payments/1"), false);
});

test("a payment link shows the patient's first name and last initial only", async () => {
    const { publicPaymentLink } = await import("./public-data.js");
    const link = publicPaymentLink({ transactionId: "TXN_0123456789ABCDEF", appointmentId: 5, patientId: "p", amount: 10, status: "Pending", patientName: "Asha Kumari Rao", providerName: "Dr. X Y", date: "2026-12-09", email: "a@b.c" });
    assert.equal(link.patientName, "Asha R.");
    assert.equal((link as any).email, undefined);
    assert.equal(publicPaymentLink({ patientName: "" }).patientName, "Patient");
});
