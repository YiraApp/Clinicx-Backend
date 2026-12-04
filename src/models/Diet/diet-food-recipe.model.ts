import { Entity, PrimaryGeneratedColumn, Column, OneToOne, JoinColumn, Relation } from "typeorm/index.js";
import { DietFoodItem } from "./diet-food-item.model.js";

/**
 * How to make one serving of a food: shown to the patient (and doctor) when they open a food in a
 * diet plan. Recipes for the master food list come from src/services/Diet/data/food-recipes.ts
 * (Source "ai-seed"), copied in at startup.
 */
@Entity({ name: "DietFoodRecipes" })
export class DietFoodRecipe {
    @PrimaryGeneratedColumn()
    Id: number;

    @Column({ type: "int" })
    FoodItemId: number;

    @OneToOne(() => DietFoodItem, { onDelete: "CASCADE" })
    @JoinColumn({ name: "FoodItemId" })
    FoodItem?: Relation<DietFoodItem>;

    @Column({ type: "nvarchar", length: 200 })
    RecipeName: string;

    @Column({ type: "int", nullable: true })
    PrepMinutes?: number | null;

    @Column({ type: "int", nullable: true })
    CookMinutes?: number | null;

    @Column({ type: "nvarchar", length: "MAX" })
    Ingredients: string;                // JSON: [{ "item": "Rice", "amount": "1/2 cup (50 g)" }]

    @Column({ type: "nvarchar", length: "MAX" })
    Steps: string;                      // JSON: ["Wash the rice.", ...]

    @Column({ type: "nvarchar", length: 1000, nullable: true })
    Tips?: string | null;

    /** Vegetarian with no onion, garlic, potato or other root vegetables, mushroom, honey or egg. */
    @Column({ type: "bit", default: 0 })
    IsJainFriendly: boolean;

    @Column({ type: "nvarchar", length: 30 })
    Source: string;                     // "ai-seed"

    @Column({ type: "datetime", default: () => "GETDATE()" })
    CreatedAt: Date;

    @Column({ type: "datetime", nullable: true })
    UpdatedAt?: Date | null;
}
