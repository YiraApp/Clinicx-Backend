import { Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn, Relation, BeforeInsert } from "typeorm/index.js";
import { User } from "./user.model.js";
import { Role } from "./role.model.js";
import { Organization } from "../Organizations/organization.model.js";
import { Hospital } from "../Organizations/hospital.model.js";

@Entity({ name: "UserRoles" })
export class UserRole {
    @PrimaryGeneratedColumn()
    UserRoleId: number;

    @Column("uniqueidentifier")
    UserId: string;

    @ManyToOne(() => User)
    @JoinColumn({ name: "UserId" })
    User: Relation<User>;

    @Column("uniqueidentifier")
    RoleId: string;

    @ManyToOne(() => Role)
    @JoinColumn({ name: "RoleId" })
    Role: Role;

    @Column({ type: "int", nullable: true })
    OrganizationId?: number;

    @ManyToOne(() => Organization)
    @JoinColumn({ name: "OrganizationId" })
    Organization?: Organization;

    @Column({ type: "int", nullable: true })
    HospitalId?: number;

    @ManyToOne(() => Hospital)
    @JoinColumn({ name: "HospitalId" })
    Hospital?: Hospital;

    @Column({ type: "bit", default: true })
    Status: boolean;

    @Column({ type: "bit", default: false })
    IsDeleted: boolean;

    @Column({ type: "datetime", default: () => "getdate()" })
    CreatedAt: Date;

    @Column({ type: "varchar", length: 50, nullable: true })
    CreatedBy?: string;

    @Column({ type: "datetime", nullable: true })
    UpdatedAt?: Date;

    @Column({ type: "varchar", length: 50, nullable: true })
    UpdatedBy?: string;

    /**
     * Stamp the role in app time (India, process.env.TZ), like the paths that already set it. Left to
     * the column default, getdate() on Azure SQL is UTC, so Org Admin, Hospital Admin and Front Desk
     * roles were stored 5.5 hours behind patient roles and a sign-up near midnight could land on the
     * wrong day in "new" counts (QA report B7).
     */
    @BeforeInsert()
    stampCreatedAt() {
        if (!this.CreatedAt) this.CreatedAt = new Date();
    }
}
