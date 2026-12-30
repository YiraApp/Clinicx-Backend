import { patientPrescriptionRepository } from "../../repositories/Appointments/patient-prescription.repository.js";
import { PatientPrescription } from "../../models/Appointments/patient-prescription.model.js";
import { dumpDataDetailsService } from "./dump-data-details.service.js";
import { prescriptionRevisionService, type PrescriptionEditor, type PrescriptionRevisionInfo } from "../Prescriptions/prescription-revision.service.js";

export class PatientPrescriptionService {
    async addPrescription(data: Partial<PatientPrescription>): Promise<PatientPrescription> {
        return await patientPrescriptionRepository.create(data);
    }

    /** Each prescription carries `revision`: its latest "Reviewed and Revised" details, or null. */
    async getPatientPrescriptions(patientId: string, orgId?: number, hospitalId?: number, appointmentId?: string, doctorId?: string): Promise<PatientPrescription[]> {
        const list = await patientPrescriptionRepository.findByPatient(patientId, orgId, hospitalId, appointmentId, doctorId);
        await dumpDataDetailsService.withDrugGroups(list);
        return await prescriptionRevisionService.withRevisions(list);
    }

    async getPrescriptionById(id: string): Promise<PatientPrescription | null> {
        return await patientPrescriptionRepository.findById(id);
    }

    async getPrescriptionsByAppointment(appointmentId: string, orgId?: number, hospitalId?: number): Promise<PatientPrescription[]> {
        const list = await patientPrescriptionRepository.findByAppointment(appointmentId, orgId, hospitalId);
        return await prescriptionRevisionService.withRevisions(list);
    }

    /**
     * Saves an edit. A prescription can be edited at any time; when the edit changes it, the version
     * it replaces is kept as a revision and the new revision is returned (null when nothing changed).
     */
    async updatePrescription(id: string, data: Partial<PatientPrescription>, editor?: PrescriptionEditor): Promise<PrescriptionRevisionInfo | null> {
        return await prescriptionRevisionService.updateWithRevision(id, () => patientPrescriptionRepository.update(id, data), editor);
    }

    async deletePrescription(id: string): Promise<void> {
        await patientPrescriptionRepository.delete(id);
    }
}

export const patientPrescriptionService = new PatientPrescriptionService();
