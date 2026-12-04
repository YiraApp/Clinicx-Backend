import { AppDataSource } from "../../config/database.js";
import { DietFoodItem } from "../../models/Diet/diet-food-item.model.js";
import { DietFoodRecipe } from "../../models/Diet/diet-food-recipe.model.js";

/**
 * What a patient sees when they open a food in their diet plan: the food's details (serving and
 * nutrition) and its recipe. Foods typed into a plan by hand (no food id) are matched to a food of
 * the master list with the same name.
 */
export interface FoodRecipeView {
    food: {
        id: number;
        name: string;
        category: string;
        foodType: string;
        servingSize: string | null;
        calories: number;
        protein: number;
        carbs: number;
        fat: number;
        fiber: number;
        imageUrl: string | null;
    } | null;
    recipe: {
        recipeName: string;
        prepMinutes: number | null;
        cookMinutes: number | null;
        ingredients: { item: string; amount: string }[];
        steps: string[];
        tips: string | null;
        jainFriendly: boolean;
        source: string;
    } | null;
}

const parseList = <T>(json: string | null | undefined): T[] => {
    try {
        const v = JSON.parse(json || "[]");
        return Array.isArray(v) ? v : [];
    } catch {
        return [];
    }
};

export class DietFoodRecipeService {
    private get foods() {
        return AppDataSource.getRepository(DietFoodItem);
    }

    private get recipes() {
        return AppDataSource.getRepository(DietFoodRecipe);
    }

    async forFood(input: { foodItemId?: unknown; name?: unknown; organizationId?: number | null }): Promise<FoodRecipeView> {
        const id = Number(input.foodItemId);
        const name = typeof input.name === "string" ? input.name.trim().slice(0, 200) : "";
        let food: DietFoodItem | null = null;

        if (Number.isInteger(id) && id > 0) {
            food = await this.foods.findOne({ where: { Id: id, IsActive: true } });
            // An organization's own food is shown only within that organization
            if (food && food.OrganizationId != null && food.OrganizationId !== input.organizationId) food = null;
        }
        if (!food && name) {
            food = await this.foods.createQueryBuilder("f")
                .where("f.OrganizationId IS NULL AND f.IsActive = 1 AND LOWER(f.Name) = LOWER(:name)", { name })
                .getOne();
        }
        if (!food) return { food: null, recipe: null };

        const recipe = await this.recipes.findOne({ where: { FoodItemId: food.Id } });
        return {
            food: {
                id: food.Id,
                name: food.Name,
                category: food.Category,
                foodType: food.FoodType,
                servingSize: food.ServingSize ?? null,
                calories: Math.round(food.CaloriesPerServing || 0),
                protein: food.ProteinG ?? 0,
                carbs: food.CarbsG ?? 0,
                fat: food.FatG ?? 0,
                fiber: food.FiberG ?? 0,
                imageUrl: food.ImageUrl ?? null,
            },
            recipe: recipe ? {
                recipeName: recipe.RecipeName,
                prepMinutes: recipe.PrepMinutes ?? null,
                cookMinutes: recipe.CookMinutes ?? null,
                ingredients: parseList<{ item: string; amount: string }>(recipe.Ingredients),
                steps: parseList<string>(recipe.Steps),
                tips: recipe.Tips ?? null,
                jainFriendly: !!recipe.IsJainFriendly,
                source: recipe.Source,
            } : null,
        };
    }

    /** Ids of the foods (among [ids]) whose recipe makes them Jain-friendly. */
    async jainFriendlyIds(ids: number[]): Promise<Set<number>> {
        const found = new Set<number>();
        // In chunks: SQL Server takes at most 2100 parameters in one query
        for (let i = 0; i < ids.length; i += 1000) {
            const chunk = ids.slice(i, i + 1000);
            const rows: Array<{ FoodItemId: number }> = await this.recipes.createQueryBuilder("r")
                .select("r.FoodItemId", "FoodItemId")
                .where("r.IsJainFriendly = 1 AND r.FoodItemId IN (:...chunk)", { chunk })
                .getRawMany();
            rows.forEach(r => found.add(Number(r.FoodItemId)));
        }
        return found;
    }
}

export const dietFoodRecipeService = new DietFoodRecipeService();
